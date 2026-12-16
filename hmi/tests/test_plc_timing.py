"""Machine timing charts: shared scheduling cases, routes and the MCP tools."""
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc, timing_engine, timings
from tests.test_plc_writes import RoutedClient, with_mcp

CASES = json.loads((Path(__file__).resolve().parent / 'fixtures' / 'timing_cases.json').read_text(encoding='utf-8'))['cases']
CHART = CASES[0]['chart']


class TimingEngineTests(unittest.TestCase):
    def test_matches_the_shared_cases(self):
        """The same fixture runs through app/desktop/src/plc/timing/engine.ts in timingEngine.spec.ts."""
        for case in CASES:
            with self.subTest(case['name']):
                chart = timings.TimingChart.model_validate(case['chart']).model_dump() if case['name'] != 'loop' else case['chart']
                result = timing_engine.analyze(chart)
                expect = case['expect']
                self.assertEqual(result['cycle'], expect['cycle'])
                for aid, (start, end) in expect['times'].items():
                    self.assertEqual((result['times'][aid]['start'], result['times'][aid]['end']), (start, end))
                self.assertEqual(sorted(a for a, t in result['times'].items() if t['critical']), expect['critical'])
                for aid, slack in expect['slack'].items():
                    self.assertEqual(result['times'][aid]['slack'], slack)
                self.assertEqual([i['kind'] for i in result['issues']], expect['issues'])

    def test_loop_text_and_schedule_rows(self):
        result = timing_engine.analyze(CASES[2]['chart'])
        self.assertIn('甲 一 → 甲 二 → 甲 一', next(i['text'] for i in result['issues'] if i['kind'] == 'loop'))
        rows = timing_engine.analyze(CHART)['schedule']
        self.assertEqual([r['id'] for r in rows], ['a1', 'a2', 'a4', 'a3'])
        self.assertIn('超过目标 1000 ms（多 50 ms）', timing_engine.analyze(CHART)['issues'][-1]['text'])


class TimingRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(timings.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/timings').json()['timings'], [])
        created = self.client.post('/api/plc/timings', json=CHART)
        self.assertEqual(created.status_code, 200, created.text)
        tid = created.json()['id']
        listed = self.client.get('/api/plc/timings').json()['timings']
        self.assertEqual((listed[0]['cycle'], listed[0]['actions'], listed[0]['mechanisms']), (1050, 4, 2))
        changed = {**CHART, 'targetCycle': 1200}
        saved = self.client.post(f'/api/plc/timings/{tid}', json=changed).json()
        self.assertEqual(saved['created_at'], created.json()['created_at'])
        self.assertEqual(self.client.get(f'/api/plc/timings/{tid}/analysis').json()['issues'][-1]['kind'], 'overlap')
        exported = self.client.post(f'/api/plc/timings/{tid}/exports', json={'filename': 'FB_T.csv', 'content': '序号\r\n'}).json()
        self.assertTrue(Path(exported['file']).read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.delete(f'/api/plc/timings/{tid}').json(), {'deleted': tid})
        self.assertEqual(self.client.get(f'/api/plc/timings/{tid}').status_code, 404)
        self.assertEqual(len(list((plc.PLC_ROOT / 'timings' / '.trash').glob('*.json'))), 1)

    def test_validation(self):
        dup = {**CHART, 'actions': CHART['actions'] + [CHART['actions'][0]]}
        self.assertEqual(self.client.post('/api/plc/timings/check', json=dup).status_code, 422)
        self.assertEqual(self.client.post('/api/plc/timings/check', json={**CHART, 'mechanisms': []}).status_code, 422)
        bad_id = {**CHART, 'actions': [{**CHART['actions'][0], 'id': '../x'}]}
        self.assertEqual(self.client.post('/api/plc/timings/check', json=bad_id).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/timings/../../x').status_code, 404)
        checked = self.client.post('/api/plc/timings/check', json=CHART).json()
        self.assertEqual(checked['analysis']['cycle'], 1050)


class TimingToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(timings.router)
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
        self.assertFalse(tools['plc_save_timing'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_timing'].annotations.read_only_hint)
        checked = await self.call('plc_save_timing', {'chart': CHART})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['analysis']['cycle'], 1050)
        self.assertNotIn('times', checked['analysis'])
        self.assertEqual((await self.call('plc_list_timings', {}))['timings'], [])
        saved = await self.call('plc_save_timing', {'chart': CHART, 'dry_run': False})
        read = await self.call('plc_get_timing', {'timing': saved['id']})
        self.assertEqual(read['chart']['name'], 't')
        self.assertEqual([r['critical'] for r in read['analysis']['schedule']], [True, True, False, True])
        result = await self.mcp.call_tool('plc_get_timing', {'timing': 'x'})
        self.assertTrue(result.is_error)


if __name__ == '__main__':
    unittest.main()
