"""Servo sizing: shared calculation cases, routes and the MCP tools."""
import json
import math
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc, sizing_engine, sizings
from tests.test_plc_writes import RoutedClient, with_mcp

CASES = json.loads((Path(__file__).resolve().parent / 'fixtures' / 'sizing_cases.json').read_text(encoding='utf-8'))['cases']
SCREW = CASES[0]['sizing']
FIGURES = ['cycle', 'shaftInertia', 'loadInertia', 'maxSpeed', 'peak', 'rms', 'peakPower', 'regenEnergy']


class SizingEngineTests(unittest.TestCase):
    def test_matches_the_shared_cases(self):
        """The same fixture runs through app/desktop/src/plc/sizing/engine.ts in sizingEngine.spec.ts."""
        for case in CASES:
            with self.subTest(case['name']):
                data = sizings.Sizing.model_validate(case['sizing']).model_dump()
                result, expect = sizing_engine.analyze(data), case['expect']
                for key in FIGURES:
                    self.assertTrue(math.isclose(result[key], expect[key], rel_tol=1e-9, abs_tol=1e-12), (key, result[key], expect[key]))
                self.assertEqual(len(result['phases']), expect['phases'])
                self.assertEqual([i['kind'] for i in result['issues']], expect['issues'])
                for got, want in zip(result['motors'], expect['motors'], strict=True):
                    self.assertEqual([i['kind'] for i in got['issues']], want['issues'])
                    for key in ('peak', 'rms', 'ratio', 'regenPower'):
                        self.assertTrue(math.isclose(got[key], want[key], rel_tol=1e-9, abs_tol=1e-12), (got['id'], key))
                if expect['best']:
                    self.assertTrue(math.isclose(result['best']['inertiaRatio'], expect['best']['inertiaRatio'], rel_tol=1e-9))
                else:
                    self.assertNotIn('best', result)

    def test_hand_figures_and_texts(self):
        """Screw module checked by hand: 20 kg, lead 20 mm, 300 mm in 600 ms with 100 ms ramps."""
        result = sizing_engine.analyze(SCREW)
        self.assertAlmostEqual(result['maxSpeed'], 1800, places=6)
        self.assertAlmostEqual(result['shaftInertia'], 20 * (0.02 / (2 * math.pi)) ** 2 / 1e-4 + math.pi * 7850 * 0.6 * 0.016 ** 4 / 32 / 1e-4, places=9)
        small = result['motors'][0]
        self.assertEqual(small['issues'][0]['text'], '惯量比 17.4 超过上限 10，响应和稳定性会变差')
        bad = sizing_engine.analyze(CASES[-1]['sizing'])
        self.assertIn('不超过时间的一半（350 ms）', bad['issues'][1]['text'])
        summary = sizing_engine.summary(result)
        self.assertEqual(summary['phases'], 8)
        self.assertEqual(summary['peak'], sizing_engine.rnd(result['peak'], 4))


class SizingRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(sizings.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/sizings').json()['sizings'], [])
        created = self.client.post('/api/plc/sizings', json=SCREW)
        self.assertEqual(created.status_code, 200, created.text)
        sid = created.json()['id']
        listed = self.client.get('/api/plc/sizings').json()['sizings'][0]
        self.assertEqual((listed['kind'], listed['motor'], listed['maxSpeed']), ('ballscrew', '示例 400 W', 1800))
        saved = self.client.post(f'/api/plc/sizings/{sid}', json={**SCREW, 'selected': 'm3'}).json()
        self.assertEqual(saved['created_at'], created.json()['created_at'])
        analysis = self.client.get(f'/api/plc/sizings/{sid}/analysis').json()
        self.assertEqual(analysis['motors'][0]['issues'][0]['kind'], 'inertia')
        exported = self.client.post(f'/api/plc/sizings/{sid}/exports', json={'filename': 'a.csv', 'content': '段\r\n'}).json()
        self.assertTrue(Path(exported['file']).read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.delete(f'/api/plc/sizings/{sid}').json(), {'deleted': sid})
        self.assertEqual(self.client.get(f'/api/plc/sizings/{sid}').status_code, 404)

    def test_validation(self):
        dup = {**SCREW, 'moves': SCREW['moves'] + [SCREW['moves'][0]]}
        self.assertEqual(self.client.post('/api/plc/sizings/check', json=dup).status_code, 422)
        self.assertEqual(self.client.post('/api/plc/sizings/check', json={**SCREW, 'drive': {**SCREW['drive'], 'ratio': 0}}).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/sizings/../../x').status_code, 404)
        checked = self.client.post('/api/plc/sizings/check', json=CASES[-1]['sizing']).json()
        self.assertEqual([i['kind'] for i in checked['analysis']['issues']], ['mechanism', 'accel', 'time'])

    def test_continuous_torque_limit_and_unknown_rotor_in_public_analysis(self):
        motor = dict(SCREW['motors'][0], id='A', peakTorque=1, inertia=1)
        profile = dict(SCREW, selected='A', safety=1.5, moves=[{'id': 'd1', 'kind': 'dwell', 'time': 1, 'distance': 0, 'accel': 0}],
                       drive=dict(SCREW['drive'], ratio=1),
                       mechanism=dict(SCREW['mechanism'], mass=1, angle=90, lead=10, screwLength=0))
        # Holding 1 kg on a vertical screw requires mg × lead/(2π). One dwell at constant torque means RMS = hold torque.
        demand = 9.80665 * (0.01 / (2 * math.pi))
        for margin, level in [(1 / 2.18, 'error'), (1, 'warn'), (1.2, 'warn')]:
            with self.subTest(margin):
                motor['ratedTorque'] = margin * demand
                response = self.client.post('/api/plc/sizings/check', json=dict(profile, motors=[motor]))
                self.assertEqual(response.status_code, 200, response.text)
                checked = response.json()['analysis']
                item = checked['motors'][0]
                self.assertEqual(item['rmsMargin'], round(margin, 4))
                self.assertEqual(next(i['level'] for i in item['issues'] if i['kind'] == 'rms'), level)
                self.assertEqual(item['ok'], level != 'error')
                self.assertEqual('best' in checked, level != 'error')
        motor['inertia'] = 0
        item = self.client.post('/api/plc/sizings/check', json=dict(profile, motors=[motor])).json()['analysis']['motors'][0]
        self.assertIsNone(item['ratio'])


class SizingToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(sizings.router)
        self.routed = RoutedClient(TestClient(app))

    def tearDown(self):
        plc.PLC_ROOT = self.saved
        self.temp.cleanup()

    async def call(self, name, args):
        result = await self.mcp.call_tool(name, args)
        self.assertFalse(result.is_error, (name, result.content))
        return result.structured_content

    @with_mcp
    async def test_check_save_and_read(self):
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertFalse(tools['plc_save_sizing'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_sizing'].annotations.read_only_hint)
        checked = await self.call('plc_save_sizing', {'sizing_data': SCREW})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['analysis']['maxSpeed'], 1800)
        saved = await self.call('plc_save_sizing', {'sizing_data': SCREW, 'dry_run': False})
        read = await self.call('plc_get_sizing', {'sizing': saved['id']})
        self.assertEqual(read['sizing']['name'], '丝杠水平模组')
        self.assertEqual([m['ok'] for m in read['analysis']['motors']], [True, True, True])
        self.assertTrue((await self.mcp.call_tool('plc_get_sizing', {'sizing': 'x'})).is_error)


if __name__ == '__main__':
    unittest.main()
