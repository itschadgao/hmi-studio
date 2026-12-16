"""Point-to-point motion planning: shared cases, routes and the MCP tools."""
import json
import math
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import motion_engine, motions, plc
from tests.test_plc_writes import RoutedClient, with_mcp

CASES = json.loads((Path(__file__).resolve().parent / 'fixtures' / 'motion_cases.json').read_text(encoding='utf-8'))['cases']
SINGLE = CASES[0]['motion']
GANTRY = CASES[1]['motion']


def close(a, b):
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9)


class MotionEngineTests(unittest.TestCase):
    def test_matches_the_shared_cases(self):
        """The same fixture runs through app/desktop/src/plc/motion/engine.ts in motionEngine.spec.ts."""
        for case in CASES:
            with self.subTest(case['name']):
                result, expect = motion_engine.plan(motion_engine.normalize(case['motion'])), case['expect']
                self.assertEqual([i['kind'] for i in result['issues']], expect['issues'])
                self.assertTrue(close(result['time'], expect['time']))
                for got, want in zip(result['axes'], expect['axes'], strict=True):
                    for key in ('time', 'fastest', 'trapezoid', 'vPeak', 'aPeak', 'dPeak', 'jPeak'):
                        self.assertTrue(close(got[key], want[key]), (got['id'], key, got[key], want[key]))
                    self.assertEqual([s['kind'] for s in got['segments']], [s[0] for s in want['segments']])
                    for seg, w in zip(got['segments'], want['segments'], strict=True):
                        self.assertTrue(close(seg['dt'], w[1]) and close(seg['a0'], w[2]) and close(seg['j'], w[3]))
                    for st in want['states']:
                        state = motion_engine.state_at(got, st['t'])
                        for key in ('p', 'v', 'a', 'j'):
                            self.assertTrue(close(state[key], st[key]), (got['id'], key, st['t']))

    def test_hand_figures_and_summary(self):
        result = motion_engine.plan(motion_engine.normalize(SINGLE))
        self.assertAlmostEqual(result['time'], 0.75, places=12)
        summary = motion_engine.summary(motion_engine.normalize(GANTRY))
        y = summary['axes'][1]
        self.assertEqual((y['name'], y['acceleration']), ('Y', 3000))
        self.assertEqual(len(y['segments']), 7)

    def test_tiny_distance_or_huge_speed_limit_still_has_a_finite_triangle(self):
        for distance, vmax in [(1e-120, 100), (1, 1e100)]:
            with self.subTest(distance=distance, vmax=vmax):
                axis = dict(SINGLE['axes'][0], start=0, end=distance, vmax=vmax, amax=10, dmax=10, jerk=0)
                result = motion_engine.plan(motion_engine.normalize(dict(SINGLE, axes=[axis])))
                p = result['axes'][0]
                # Equal acceleration and deceleration give v=sqrt(10s) and T=2sqrt(s/10).
                self.assertAlmostEqual(result['time'] / (2 * math.sqrt(distance / 10)), 1, places=12)
                self.assertAlmostEqual(p['vPeak'] / math.sqrt(10 * distance), 1, places=12)
                self.assertAlmostEqual(motion_engine.state_at(p, result['time'])['p'] / distance, 1, places=12)


class MotionRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(motions.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/motions').json()['motions'], [])
        created = self.client.post('/api/plc/motions', json=GANTRY)
        self.assertEqual(created.status_code, 200, created.text)
        mid = created.json()['id']
        listed = self.client.get('/api/plc/motions').json()['motions'][0]
        self.assertEqual((listed['mode'], listed['axes'], listed['time']), ('linear', 2, 0.965))
        saved = self.client.post(f'/api/plc/motions/{mid}', json={**GANTRY, 'timeMode': 'fixed', 'duration': 1.5}).json()
        self.assertEqual(saved['created_at'], created.json()['created_at'])
        analysis = self.client.get(f'/api/plc/motions/{mid}/analysis').json()
        self.assertEqual(analysis['time'], 1.5)
        exported = self.client.post(f'/api/plc/motions/{mid}/exports', json={'filename': 'a.csv', 'content': 't\r\n'}).json()
        self.assertTrue(Path(exported['file']).read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.delete(f'/api/plc/motions/{mid}').json(), {'deleted': mid})
        self.assertEqual(self.client.get(f'/api/plc/motions/{mid}').status_code, 404)

    def test_validation(self):
        dup = {**GANTRY, 'axes': GANTRY['axes'] + [GANTRY['axes'][0]]}
        self.assertEqual(self.client.post('/api/plc/motions/check', json=dup).status_code, 422)
        bad = {**SINGLE, 'axes': [{**SINGLE['axes'][0], 'vmax': 0}]}
        self.assertEqual(self.client.post('/api/plc/motions/check', json=bad).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/motions/../../x').status_code, 404)
        short = self.client.post('/api/plc/motions/check', json={**SINGLE, 'timeMode': 'fixed', 'duration': 0.5}).json()
        self.assertEqual([i['kind'] for i in short['analysis']['issues']], ['time'])


class MotionToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(motions.router)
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
        self.assertFalse(tools['plc_save_motion'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_motion'].annotations.read_only_hint)
        checked = await self.call('plc_save_motion', {'motion_data': SINGLE})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['analysis']['time'], 0.75)
        saved = await self.call('plc_save_motion', {'motion_data': SINGLE, 'dry_run': False})
        read = await self.call('plc_get_motion', {'motion': saved['id']})
        self.assertEqual(read['motion']['name'], '单轴丝杠')
        self.assertEqual(read['analysis']['axes'][0]['velocity'], 500)
        self.assertEqual((await self.call('plc_list_motions', {}))['motions'][0]['id'], saved['id'])
        self.assertTrue((await self.mcp.call_tool('plc_get_motion', {'motion': 'x'})).is_error)


if __name__ == '__main__':
    unittest.main()
