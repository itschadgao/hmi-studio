"""PID loop tuning: shared simulation cases, routes and the MCP tools."""
import json
import math
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import pid_engine, pid_loops, plc
from tests.test_plc_writes import RoutedClient, with_mcp

FIXTURE = json.loads((Path(__file__).resolve().parent / 'fixtures' / 'pid_cases.json').read_text(encoding='utf-8'))
CASES = FIXTURE['cases']
OVEN = CASES[0]['loop']


def close(a, b):
    if a is None or b is None or isinstance(a, bool):
        return a == b
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9)


class PidEngineTests(unittest.TestCase):
    def simple_loop(self):
        return pid_engine.normalize({
            'name': '数学基准', 'process': {'kind': 'fopdt', 'gain': 1, 't1': 2, 't2': 0, 'deadTime': 0},
            'controller': {'kp': 0, 'ti': 0, 'td': 0, 'n': 10, 'b': 1, 'dOnPv': True, 'ts': 0.1, 'outMin': -10, 'outMax': 10},
            'scenario': {'pv0': 0, 'u0': 0, 'setpoint': 1, 'stepAt': 0, 'disturbance': 0, 'noise': 0, 'duration': 2},
        })

    def test_matches_the_shared_cases(self):
        """The same fixture runs through app/desktop/src/plc/pid/engine.ts in pidEngine.spec.ts, noise included."""
        for case in CASES:
            with self.subTest(case['name']):
                loop, expect = pid_engine.normalize(case['loop']), case['expect']
                sim = pid_engine.simulate(loop)
                self.assertEqual([i['kind'] for i in sim['issues']], expect['issues'])
                self.assertEqual(len(sim['trace']['t']), expect['length'])
                self.assertEqual(sim['substeps'], expect['substeps'])
                for key, value in expect['metrics'].items():
                    self.assertTrue(close(sim['metrics'][key], value), (key, sim['metrics'][key], value))
                for point in expect['samples']:
                    for key in ('t', 'sp', 'pv', 'pvTrue', 'u'):
                        self.assertTrue(close(sim['trace'][key][point['i']], point[key]), (key, point['i']))
                for got, want in zip(pid_engine.rules(loop), expect['rules'], strict=True):
                    self.assertEqual(got['key'], want['key'])
                    for key in ('kp', 'ti', 'td'):
                        self.assertTrue(close(got['gains'][key], want[key]), (got['key'], key))

    def test_identification_and_summary(self):
        ident = FIXTURE['identify']
        self.assertEqual(pid_engine.identify(pid_engine.parse_series(ident['text']), ident['stepAt'], ident['du']), ident['expect'])
        self.assertEqual(pid_engine.identify([], 0, 1), {'error': '数据少于 10 行'})
        summary = pid_engine.summary(pid_engine.normalize(OVEN))
        self.assertEqual(summary['points'], 2401)
        self.assertEqual([r['key'] for r in summary['rules']], ['zn-pi', 'zn-pid', 'cc', 'simc', 'lambda'])
        self.assertFalse(summary['metrics']['unstable'])
        offset = pid_engine.simulate(pid_engine.normalize(CASES[4]['loop']))
        self.assertEqual(offset['issues'][0]['text'], 'Ti = 0（纯比例）有静差 5')

    def test_step_at_first_scan_and_left_rectangle_iae(self):
        loop = self.simple_loop()
        loop['controller']['kp'] = 1
        s = pid_engine.simulate(loop)
        # Unit proportional command at k=0, then exact first-order response after 0.1 s.
        self.assertEqual(s['trace']['u'][0], 1)
        self.assertAlmostEqual(s['trace']['pvTrue'][1], 1 - math.exp(-0.05), places=12)
        loop['controller']['kp'] = 0
        loop['scenario']['setpoint'] = 9
        # Constant error 9, with 20 full intervals and an optional fractional tail.
        for duration in (2, 2.04):
            loop['scenario']['duration'] = duration
            self.assertAlmostEqual(pid_engine.simulate(loop)['metrics']['iae'], 9 * duration, places=12)

    def test_anti_windup_and_delay_window(self):
        loop = self.simple_loop()
        loop['controller'].update(kp=1, ti=1, b=0)
        loop['scenario'].update(u0=10, setpoint=20)
        # No proportional demand with b=0. PI requests 10+0.1×20=12 but restores U=10 every time.
        s = pid_engine.simulate(loop)
        self.assertTrue(all(u == 10 for u in s['trace']['u']))
        self.assertEqual(s['metrics']['saturated'], 1)
        loop['controller']['ti'] = 0
        self.assertEqual(pid_engine.simulate(loop)['metrics']['saturated'], 0)
        loop = self.simple_loop()
        loop['process']['deadTime'] = 86_400
        loop['controller']['ts'] = 1e-16
        loop['scenario'].update(duration=2e-15, disturbance=1, disturbanceAt=0)
        # 21 samples all precede the input's arrival, so only zero history is visible.
        self.assertEqual(pid_engine.simulate(loop)['trace']['pvTrue'], [0] * 21)

    def test_exact_zero_order_hold_for_two_poles(self):
        loop = self.simple_loop()
        loop['scenario'].update(setpoint=0, disturbance=1, disturbanceAt=0)
        for t2 in (0.4, 1, 1 + 1e-10):
            with self.subTest(t2=t2):
                loop['process'].update(kind='sopdt', t1=1, t2=t2)
                # Closed-form unit response: unequal poles or the limit 1−(1+t)e^(−t) at t=1.
                target = 1 - (math.exp(-1) - t2 * math.exp(-1 / t2)) / (1 - t2) if t2 < 0.9 else 1 - 2 * math.exp(-1)
                self.assertAlmostEqual(pid_engine.simulate(loop)['trace']['pvTrue'][10], target, places=9)


class PidRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(pid_loops.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/pid-loops').json()['loops'], [])
        created = self.client.post('/api/plc/pid-loops', json=OVEN)
        self.assertEqual(created.status_code, 200, created.text)
        lid = created.json()['id']
        self.assertIn('lambda', created.json())
        listed = self.client.get('/api/plc/pid-loops').json()['loops'][0]
        self.assertEqual((listed['kind'], listed['unit'], listed['kp']), ('fopdt', '°C', 6))
        saved = self.client.post(f'/api/plc/pid-loops/{lid}', json={**OVEN, 'reference': {'kp': 2.5, 'ti': 300, 'td': 0}}).json()
        self.assertEqual(saved['created_at'], created.json()['created_at'])
        self.assertEqual(saved['reference'], {'kp': 2.5, 'ti': 300, 'td': 0})
        analysis = self.client.get(f'/api/plc/pid-loops/{lid}/analysis').json()
        self.assertTrue(math.isclose(analysis['metrics']['overshoot'], pid_engine.rnd(CASES[0]['expect']['metrics']['overshoot'], 4)))
        exported = self.client.post(f'/api/plc/pid-loops/{lid}/exports', json={'filename': 'a.csv', 'content': 't\r\n'}).json()
        self.assertTrue(Path(exported['file']).read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.delete(f'/api/plc/pid-loops/{lid}').json(), {'deleted': lid})
        self.assertEqual(self.client.get(f'/api/plc/pid-loops/{lid}').status_code, 404)

    def test_validation(self):
        bad_ts = {**OVEN, 'controller': {**OVEN['controller'], 'ts': 0}}
        self.assertEqual(self.client.post('/api/plc/pid-loops/check', json=bad_ts).status_code, 422)
        self.assertEqual(self.client.post('/api/plc/pid-loops/check', json={**OVEN, 'name': ' '}).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/pid-loops/../../x').status_code, 404)
        flipped = {**OVEN, 'controller': {**OVEN['controller'], 'outMin': 100, 'outMax': 0}}
        checked = self.client.post('/api/plc/pid-loops/check', json=flipped).json()
        self.assertEqual([i['kind'] for i in checked['analysis']['issues']], ['controller', 'scenario'])
        self.assertEqual(checked['analysis']['rules'], [])


class PidToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(pid_loops.router)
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
        self.assertFalse(tools['plc_save_pid_loop'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_pid_loop'].annotations.read_only_hint)
        checked = await self.call('plc_save_pid_loop', {'loop_data': OVEN})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(len(checked['analysis']['rules']), 5)
        saved = await self.call('plc_save_pid_loop', {'loop_data': OVEN, 'dry_run': False})
        read = await self.call('plc_get_pid_loop', {'loop': saved['id']})
        self.assertEqual(read['loop']['name'], '加热炉温度')
        self.assertFalse(read['analysis']['metrics']['unstable'])
        listed = await self.call('plc_list_pid_loops', {})
        self.assertEqual(listed['loops'][0]['id'], saved['id'])
        self.assertTrue((await self.mcp.call_tool('plc_get_pid_loop', {'loop': 'x'})).is_error)


if __name__ == '__main__':
    unittest.main()
