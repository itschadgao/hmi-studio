"""IO point table routes: upload → workfile → naming → terms → export, against the merged plc_kernel."""
import json
import os
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc

SAMPLES = Path(__file__).resolve().parents[1] / 'plc_defaults' / 'samples' / 'io'


class PlcRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = {k: os.environ.get(k) for k in ('PLC_STUDIO_DATA', 'PLC_STUDIO_WORK')}
        self.root = plc.PLC_ROOT
        self.store_root = plc.store_root
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        self.workspace = Path(self.temp.name) / 'workspace'
        plc.store_root = lambda: self.workspace
        app = FastAPI()
        app.include_router(plc.router)
        self.client = TestClient(app)
        created = self.client.post('/api/plc/projects', json={'name': '1号线', 'platform': 'tia', 'cpu': 'CPU 1515-2 PN'})
        self.assertEqual(created.status_code, 200, created.text)
        self.pid = created.json()['id']
        self.base = '/api/plc/projects/' + self.pid

    def tearDown(self):
        plc.PLC_ROOT = self.root
        plc.store_root = self.store_root
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.temp.cleanup()

    def upload(self, filename):
        sample = next(SAMPLES.glob(filename))
        reply = self.client.post(self.base + '/sources', params={'name': sample.name}, content=sample.read_bytes())
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    def test_smart_project_exports_a_symbol_table_but_no_program(self):
        from backend import frameworks, plc_plan
        self.client.app.include_router(frameworks.router)
        self.client.app.include_router(plc_plan.router)
        self.assertEqual(self.client.post(self.base, json={'platform': 's7_200_smart'}).json()['platform'], 's7_200_smart')
        source = self.upload('sample-B-*.xlsx')
        name = self.client.post(self.base + '/workfiles', json={'source': source['source'], 'mapping': source['mapping']}).json()['workfile']
        done = self.client.post(self.base + f'/workfiles/{name}/exports', json={'formats': ['s7_200_smart'], 'force': True})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertTrue(done.json()['files'][0].endswith('-SMART符号表.xlsx'))
        for reply in (self.client.get(self.base + '/frameworks/preview', params={'template': 'standard'}),
                      self.client.post(self.base + '/frameworks', json={'template': 'standard', 'values': {}})):
            self.assertEqual(reply.status_code, 409, reply.text)
            self.assertIn('S7-200 SMART', reply.json()['detail'])
        suggested = self.client.get(self.base + '/devices/framework').json()
        self.assertEqual(suggested['suggestions'], [])
        from backend import plc_insight
        self.assertFalse([s for s in plc_insight.next_steps([{'errors': 0, 'pending_names': 0}], [], 's7_200_smart') if 'plc_generate_framework' in s])

    def test_replaced_and_damaged_tables_can_be_told_apart_and_deleted(self):
        source = self.upload('sample-B-*.xlsx')
        body = {'source': source['source'], 'mapping': source['mapping']}
        name = self.client.post(self.base + '/workfiles', json=body).json()['workfile']
        replaced = self.client.post(self.base + '/workfiles', json={**body, 'replace': name})
        self.assertEqual(replaced.status_code, 200, replaced.text)
        name = replaced.json()['workfile']
        work = plc.work_dir(self.pid)
        self.assertEqual(len(list((work / 'history').glob('*.points.json'))), 1)
        (work / 'bad.points.json').write_text('{', encoding='utf-8')
        listed = self.client.get(self.base + '/workfiles').json()
        self.assertEqual([f['filename'] for f in listed['workfiles']], [name])
        self.assertEqual([f['filename'] for f in listed['corrupted']], ['bad.points.json'])
        self.assertEqual(self.client.get('/api/plc/projects').json()['projects'][0]['points'], 64)
        for target in ('bad.points.json', name):
            self.assertEqual(self.client.delete(self.base + '/workfiles/' + target).status_code, 200)
        listed = self.client.get(self.base + '/workfiles').json()
        self.assertEqual((listed['workfiles'], listed['corrupted']), ([], []))
        # The archived version is kept.
        self.assertEqual(len(list((work / 'history').glob('*.points.json'))), 1)

    def test_pipeline_names_terms_and_exports(self):
        self.assertEqual(self.client.get(self.base + '/workfiles').json()['workfiles'], [])
        self.assertTrue((plc.PLC_ROOT / 'rules' / 'naming.md').is_file())
        source = self.upload('sample-B-*.xlsx')
        self.assertEqual([s['name'] for s in source['mapping']['sheets']], ['DI', 'DO', 'AI', 'AO'])

        created = self.client.post(self.base + '/workfiles', json={'source': source['source'], 'mapping': source['mapping']})
        self.assertEqual(created.status_code, 200, created.text)
        name = created.json()['workfile']
        self.assertTrue(name.endswith('.points.json'))
        self.assertEqual(created.json()['points'], 64)
        again = self.client.post(self.base + '/workfiles', json={'source': source['source'], 'mapping': source['mapping']})
        self.assertNotEqual(again.json()['workfile'], name)

        listed = self.client.get(self.base + '/workfiles').json()['workfiles']
        self.assertEqual(len(listed), 2)
        points = self.client.get(self.base + '/workfiles/' + name).json()['points']
        first = points[0]
        renamed = self.client.post(f'{self.base}/workfiles/{name}/names',
                                   json={'names': [{'id': first['id'], 'name': 'DI_Custom_1'}]})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        point = next(p for p in self.client.get(self.base + '/workfiles/' + name).json()['points'] if p['id'] == first['id'])
        self.assertEqual((point['name'], point['name_status']), ('DI_Custom_1', 'manual'))

        self.assertIn('terms', self.client.get(f'{self.base}/workfiles/{name}/pending-terms').json())
        terms = self.client.post(f'{self.base}/workfiles/{name}/terms',
                                 json={'terms': [{'zh': '测试设备', 'en': 'Test Device', 'abbr': 'TstDev'}]})
        self.assertEqual(terms.status_code, 200, terms.text)
        self.assertIn('TstDev', (plc.PLC_ROOT / 'rules' / 'naming.md').read_text(encoding='utf-8'))

        exported = self.client.post(f'{self.base}/workfiles/{name}/exports',
                                    json={'formats': ['tia', 'codesys', 'organized'], 'force': True})
        self.assertEqual(exported.status_code, 200, exported.text)
        files = [Path(f) for f in exported.json()['files']]
        self.assertTrue(any(f.suffix == '.xlsx' and 'TIA' in f.name for f in files))
        self.assertTrue(any(f.suffix == '.st' for f in files))
        self.assertTrue(all(f.is_file() for f in files))
        self.assertIsInstance(exported.json()['warnings'], list)

        self.assertEqual(self.client.delete(self.base + '/workfiles/' + name).status_code, 200)
        self.assertEqual(self.client.get(self.base + '/workfiles/' + name).status_code, 404)

    def test_projects_hold_their_own_point_tables(self):
        listed = self.client.get('/api/plc/projects').json()['projects']
        self.assertEqual([(p['name'], p['platform'], p['cpu'], p['workfiles']) for p in listed], [('1号线', 'tia', 'CPU 1515-2 PN', 0)])
        source = self.upload('sample-B-*.xlsx')
        self.client.post(self.base + '/workfiles', json={'source': source['source'], 'mapping': source['mapping']})
        other = self.client.post('/api/plc/projects', json={'name': '2号线', 'platform': 'codesys'}).json()['id']
        self.assertEqual(self.client.get(f'/api/plc/projects/{other}/workfiles').json()['workfiles'], [])
        summary = self.client.get(self.base).json()
        self.assertEqual((summary['workfiles'], summary['points']), (1, 64))
        self.assertTrue((self.workspace / 'plc-projects' / self.pid / 'work' / 'sources').is_dir())

        hmi = self.workspace / 'projects'
        hmi.mkdir(parents=True)
        (hmi / 'a.json').write_text(json.dumps({'id': 'a', 'name': '1号线画面', 'plcProjects': [self.pid]}), encoding='utf-8')
        (hmi / 'b.json').write_text(json.dumps({'id': 'b', 'name': '别的画面'}), encoding='utf-8')
        self.assertEqual(self.client.get(self.base).json()['hmi_projects'], [{'id': 'a', 'name': '1号线画面'}])

        changed = self.client.post(self.base, json={'name': ' 1号线（改） ', 'address': '192.168.0.1'}).json()
        self.assertEqual((changed['name'], changed['address'], changed['cpu']), ('1号线（改）', '192.168.0.1', 'CPU 1515-2 PN'))
        self.assertEqual(self.client.post(self.base, json={'platform': 'plc5'}).status_code, 422)
        self.assertEqual(self.client.delete(f'/api/plc/projects/{other}').status_code, 200)
        self.assertEqual(self.client.get(f'/api/plc/projects/{other}').status_code, 404)
        self.assertEqual(len(list((self.workspace / 'plc-projects' / '.trash').iterdir())), 1)
        self.assertEqual(self.client.get('/api/plc/projects/zzz/workfiles').status_code, 400)

    def test_old_point_tables_are_copied_into_a_project_once(self):
        legacy = plc.PLC_ROOT / 'work'
        legacy.mkdir(parents=True)
        (legacy / 'old.points.json').write_text('{}', encoding='utf-8')
        (legacy / 'library-exports').mkdir()
        original = plc.DATA_ROOT
        plc.DATA_ROOT = self.workspace
        try:
            for _ in range(2):
                names = [p['name'] for p in self.client.get('/api/plc/projects').json()['projects']]
                self.assertEqual(names.count(plc.LEGACY_NAME), 1)
        finally:
            plc.DATA_ROOT = original
        migrated = next(p for p in (self.workspace / 'plc-projects').iterdir() if (p / 'work' / 'old.points.json').is_file())
        self.assertFalse((migrated / 'work' / 'library-exports').exists())
        self.assertTrue((legacy / 'old.points.json').is_file())

    def test_rejects_bad_input(self):
        self.assertEqual(self.client.post(self.base + '/sources', params={'name': 'a.exe'}, content=b'x').status_code, 400)
        self.assertEqual(self.client.get(self.base + '/workfiles/..%5Cx.points.json').status_code, 400)
        self.assertEqual(self.client.get(self.base + '/workfiles/missing.points.json').status_code, 404)
        bad = self.client.post(self.base + '/workfiles', json={'source': '../../secret.xlsx', 'mapping': {'sheets': []}})
        self.assertEqual(bad.status_code, 400)
        broken = self.client.post(self.base + '/sources', params={'name': 'broken.xlsx'}, content=b'not a workbook')
        self.assertEqual(broken.status_code, 400)


class PlcMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_point_table_tools_are_listed_and_names_are_checked(self):
        from mcp import Client
        from backend.hmi_client import HmiClient
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient(standalone=True))) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertTrue({'plc_list_projects', 'plc_get_project', 'plc_list_workfiles', 'plc_get_workfile', 'plc_set_names', 'plc_add_terms', 'plc_export'} <= tools.keys())
            self.assertTrue(tools['plc_get_workfile'].annotations.read_only_hint)
            self.assertFalse(tools['plc_export'].annotations.read_only_hint)
            bad = await client.call_tool('plc_get_workfile', {'project': '../x', 'name': 'a.points.json'})
            self.assertTrue(bad.is_error)


if __name__ == '__main__':
    unittest.main()
