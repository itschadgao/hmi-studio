"""Batch 4: MCP write tools that let an agent start from an Excel point table, run against the real routes in-process."""
import functools
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import cam_engine, cams, frameworks, plc, plc_history
from backend.fblib import routes as library_routes
from backend.hmi_client import HmiClientError

SAMPLES = Path(__file__).resolve().parent.parent / 'plc_defaults' / 'samples' / 'io'
SAMPLE_B = SAMPLES / 'sample-B-分表德文地址.xlsx'
REFERENCE = Path(__file__).resolve().parent / 'cam_reference.json'

MOTOR_FB = '''FUNCTION_BLOCK "FB_TestMotor"
{ S7_Optimized_Access := 'TRUE' }
VERSION : 0.1
   VAR_INPUT
      Start : Bool;   // 启动
      Stop : Bool;
   END_VAR
   VAR_OUTPUT
      Run : Bool;
   END_VAR
BEGIN
   #Run := (#Start OR #Run) AND NOT #Stop;
END_FUNCTION_BLOCK
'''


class RoutedClient:
    """HmiClient stand-in that sends MCP requests straight to the FastAPI routes."""
    standalone = True
    server = 'http://127.0.0.1:1'

    def __init__(self, client: TestClient):
        self.client = client
        self.calls = []

    def health(self):
        return {'ok': True}

    def reply(self, response):
        if response.status_code >= 400:
            try:
                detail = response.json().get('detail')
            except ValueError:
                detail = response.text
            raise HmiClientError(f'APP HTTP {response.status_code}: {detail}')
        return response.json()

    def request(self, path, method='GET', body=None):
        self.calls.append((path, method))
        return self.reply(self.client.request(method, '/api' + path, json=body))

    def upload(self, path, data):
        self.calls.append((path, 'UPLOAD'))
        return self.reply(self.client.post('/api' + path, content=data))


def with_mcp(test):
    """Open the MCP client inside the test's own task; anyio refuses to close it from another one."""
    @functools.wraps(test)
    async def run(self):
        from mcp import Client
        from backend.mcp_server import build_server
        async with Client(build_server(self.routed)) as self.mcp:
            await test(self)
    return run


class WriteToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.saved = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = self.root / 'plc'
        plc.store_root = lambda: self.root / 'workspace'
        library_routes._library = None
        app = FastAPI()
        for router in (plc.router, plc_history.router, library_routes.router, frameworks.router, cams.router):
            app.include_router(router)
        self.routed = RoutedClient(TestClient(app))

    def tearDown(self):
        plc.PLC_ROOT, plc.store_root = self.saved
        library_routes._library = None
        self.temp.cleanup()

    async def call(self, name, args):
        result = await self.mcp.call_tool(name, args)
        self.assertFalse(result.is_error, (name, result.content))
        return result.structured_content

    async def refused(self, name, args):
        result = await self.mcp.call_tool(name, args)
        self.assertTrue(result.is_error, (name, args))
        return result.content[0].text

    @with_mcp
    async def test_project_and_excel_import_in_two_steps(self):
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        for name in ('plc_create_project', 'plc_update_project', 'plc_import_points', 'plc_rename_points', 'plc_import_blocks',
                     'plc_update_block', 'plc_save_template', 'plc_save_cam'):
            self.assertFalse(tools[name].annotations.read_only_hint, name)
        for name in ('plc_list_frameworks', 'plc_list_cams', 'plc_get_cam'):
            self.assertTrue(tools[name].annotations.read_only_hint, name)

        made = await self.call('plc_create_project', {'name': '二号线', 'platform': 'codesys', 'cpu': 'CODESYS Control Win'})
        pid = made['id']
        self.assertIn('platform 只能是', await self.refused('plc_create_project', {'name': 'x', 'platform': 's7'}))
        updated = await self.call('plc_update_project', {'project': pid, 'platform': 'tia', 'address': '192.168.0.1'})
        self.assertEqual((updated['platform'], updated['address'], updated['cpu']), ('tia', '192.168.0.1', 'CODESYS Control Win'))
        self.assertIn('至少', await self.refused('plc_update_project', {'project': pid}))

        step1 = await self.call('plc_import_points', {'project': pid, 'file_path': str(SAMPLE_B)})
        self.assertEqual(step1['step'], 1)
        self.assertEqual([s['name'] for s in step1['sheets']], ['DI', 'DO', 'AI', 'AO'])
        self.assertEqual(step1['sheets'][0]['columns'][0]['role'], 'address')
        self.assertLessEqual(len(step1['sheets'][0]['sample_rows']), 5)
        self.assertIsNone(step1['same_name'])
        self.assertEqual(list(plc.work_dir(pid).glob('*.points.json')), [])
        mapping = step1['mapping']
        mapping['sheets'] = [s for s in mapping['sheets'] if s['name'] != 'AO']
        step2 = await self.call('plc_import_points', {'project': pid, 'source': step1['source'], 'mapping': mapping})
        workfile = step2['workfile']
        self.assertEqual(workfile, 'sample-B-分表德文地址.points.json')
        points = json.loads((plc.work_dir(pid) / workfile).read_text(encoding='utf-8'))['points']
        self.assertNotIn('AO', {p['signal'] for p in points})

        # The same file again offers itself as a new version; one call with the confirmed mapping replaces it.
        again = await self.call('plc_import_points', {'project': pid, 'file_path': str(SAMPLE_B)})
        self.assertEqual(again['same_name'], workfile)
        self.assertIn(f'replace="{workfile}"', again['next'])
        first = points[0]
        self.routed.request(f'/plc/projects/{pid}/workfiles/{workfile}/names', 'POST', {'names': [{'id': first['id'], 'name': 'DI_Kept_Name'}]})
        replaced = await self.call('plc_import_points', {'project': pid, 'file_path': str(SAMPLE_B), 'mapping': again['mapping'], 'replace': workfile})
        self.assertEqual((replaced['replaced'], replaced['names_kept']), (workfile, 1))
        self.assertEqual(len((await self.call('plc_list_point_history', {'project': pid, 'workfile': workfile}))['versions']), 1)

        renamed = await self.call('plc_rename_points', {'project': pid, 'workfile': workfile})
        self.assertIn('pending', renamed)
        self.assertEqual((await self.call('plc_list_frameworks', {'project': pid}))['frameworks'], [])

        self.assertIn('完整路径', await self.refused('plc_import_points', {'project': pid, 'file_path': 'IO.xlsx'}))
        self.assertIn('只支持', await self.refused('plc_import_points', {'project': pid, 'file_path': str(REFERENCE)}))
        self.assertIn('找不到', await self.refused('plc_import_points', {'project': pid, 'file_path': str(self.root / 'none.xlsx')}))
        self.assertIn('先只传', await self.refused('plc_import_points', {'project': pid, 'source': 'a.xlsx'}))
        self.assertIn('replace', await self.refused('plc_import_points', {'project': pid, 'source': 'a.xlsx', 'mapping': {}, 'replace': '../x'}))

        prompt = await self.mcp.get_prompt('plc_start_from_excel', {'file_path': 'D:\\IO.xlsx'})
        text = prompt.messages[0].content.text
        for name in ('plc_create_project', 'plc_import_points', 'plc_add_terms', 'plc_analyze_io'):
            self.assertIn(name, text)

    @with_mcp
    async def test_block_import_preview_then_commit(self):
        source = self.root / 'FB_TestMotor.scl'
        source.write_text(MOTOR_FB, encoding='gb18030')
        preview = await self.call('plc_import_blocks', {'file_paths': [str(source)]})
        self.assertEqual(preview['counts'], {'new': 1})
        self.assertNotIn('FB_TestMotor', [b['name'] for b in (await self.call('plc_list_blocks', {}))['blocks']])
        done = await self.call('plc_import_blocks', {'import_id': preview['import_id']})
        self.assertEqual((done['added'], done['names']), (1, ['FB_TestMotor']))
        await self.call('plc_update_block', {'name': 'FB_TestMotor', 'description': '测试电机', 'tags': ['电机']})
        block = await self.call('plc_get_block', {'name': 'FB_TestMotor', 'include_source': True})
        self.assertEqual(block['description'], '测试电机')
        self.assertIn('启动', json.dumps(block, ensure_ascii=False))
        self.assertIn('只支持', await self.refused('plc_import_blocks', {'file_paths': [str(SAMPLE_B)]}))
        self.assertIn('import_id', await self.refused('plc_import_blocks', {'import_id': '../x'}))

    @with_mcp
    async def test_user_templates(self):
        builtin = self.routed.request('/plc/templates')['templates'][0]
        full = self.routed.request('/plc/templates/' + builtin['id'])
        copy = await self.call('plc_save_template', {'template': {**full, 'name': '我的结构'}, 'based_on': builtin['id']})
        self.assertRegex(copy['id'], r'^u[0-9a-f]{10}$')
        self.assertIn('ok', copy)
        changed = await self.call('plc_save_template', {'template': {**full, 'name': '我的结构 2'}, 'template_id': copy['id']})
        self.assertEqual((changed['id'], changed['name']), (copy['id'], '我的结构 2'))
        self.assertIn('自建模板', await self.refused('plc_save_template', {'template': full, 'template_id': builtin['id']}))

    @with_mcp
    async def test_cams_check_save_and_sample(self):
        profile = {'name': '推料', 'cycle': 360, 'unit': 'mm', 'rpm': 60, 'sampleCount': 360, 'vLimit': 0, 'aLimit': 0,
                   'mechType': 'screw', 'screwLead': 10, 'loadMass': 15,
                   'points': [{'x': 0, 'y': 0, 'curve': 'linear'}, {'x': 180, 'y': 100, 'curve': 'quintic'}, {'x': 360, 'y': 0}]}
        checked = await self.call('plc_save_cam', {'profile': profile})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['diagnosis']['level'], 'rigid')
        self.assertEqual(len(checked['segments']), 2)
        self.assertEqual((await self.call('plc_list_cams', {}))['cams'], [])
        saved = await self.call('plc_save_cam', {'profile': profile, 'dry_run': False})
        cid = saved['id']
        fixed = {**profile, 'points': [{'x': 0, 'y': 0, 'curve': 'cycloidal'}, {'x': 180, 'y': 100, 'curve': 'cycloidal'}, {'x': 360, 'y': 0}]}
        resaved = await self.call('plc_save_cam', {'profile': fixed, 'cam': cid, 'dry_run': False})
        self.assertEqual((resaved['id'], resaved['diagnosis']['level']), (cid, 'ok'))
        read = await self.call('plc_get_cam', {'cam': cid, 'samples': 5})
        rows = read['analysis']['samples']['rows']
        self.assertEqual([r[0] for r in rows], [0, 90, 180, 270, 360])
        self.assertAlmostEqual(rows[2][1], 100)
        self.assertEqual(read['profile']['points'][-1]['curve'], None)
        self.assertEqual(len((await self.call('plc_list_cams', {}))['cams']), 1)
        bad = {**profile, 'points': [{'x': 0, 'y': 0}, {'x': 0, 'y': 1}, {'x': 360, 'y': 0}]}
        self.assertIn('422', await self.refused('plc_save_cam', {'profile': bad}))
        self.assertIn('cam', await self.refused('plc_get_cam', {'cam': 'x'}))


class CamEngineTests(unittest.TestCase):
    def test_matches_the_desktop_engine(self):
        """Reference values come from app/desktop/src/plc/cam/engine.ts on its presets and two mixed profiles."""
        for case in json.loads(REFERENCE.read_text(encoding='utf-8')):
            p = case['profile']
            m = cam_engine.metrics(p)
            self.assertAlmostEqual(m['v_max'], case['metrics']['vMax'], delta=1e-3 * max(1, case['metrics']['vMax']))
            self.assertAlmostEqual(m['a_max'], case['metrics']['aMax'], delta=1e-3 * max(1, case['metrics']['aMax']))
            diagnosis = cam_engine.diagnose(p)
            self.assertEqual(diagnosis['level'], case['diagnosis']['level'], p['name'])
            self.assertEqual([i['message'] for i in diagnosis['issues']], [i['message'] for i in case['diagnosis']['issues']])
            for x, state in zip([0.5, 33.3, 91, 179.9, 250, 359.5], case['states']):
                got = cam_engine.evaluate(p, x * p['cycle'] / 360)
                for a, b in zip(got, (state['s'], state['v'], state['a'], state['j'])):
                    self.assertAlmostEqual(a, b, delta=1e-6 * max(1, abs(b)))
            for seg, (v, a, ms) in zip(cam_engine.segments(p), case['segments']):
                self.assertAlmostEqual(seg['v_max'], v, delta=1e-3 * max(1, v))
                self.assertAlmostEqual(seg['duration_ms'], ms, delta=0.01)


if __name__ == '__main__':
    unittest.main()
