"""IO monitor pages from point tables, point table versions and their comparison."""
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from backend import io_monitor, plc, plc_history
from backend.models import Project
from backend.samples import pump_project
from backend.storage import Store

SAMPLES = Path(__file__).resolve().parent.parent / 'plc_defaults' / 'samples' / 'io'
SAMPLE_A = SAMPLES / 'sample-A-单表合并标题.xlsx'
SAMPLE_B = SAMPLES / 'sample-B-分表德文地址.xlsx'


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.saved = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = self.root / 'plc'
        plc.store_root = lambda: self.root / 'workspace'
        self.store = Store(self.root / 'hmi')
        self.hmi = self.store.save(pump_project(), create=True)
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(plc_history.router)
        app.include_router(io_monitor.create_router(self.store.load))
        self.client = TestClient(app)
        self.pid = self.client.post('/api/plc/projects', json={'name': '一号线', 'platform': 'tia'}).json()['id']

    def tearDown(self):
        plc.PLC_ROOT, plc.store_root = self.saved
        self.temp.cleanup()

    def upload(self, path, replace=None):
        up = self.client.post(f'/api/plc/projects/{self.pid}/sources', params={'name': path.name}, content=path.read_bytes()).json()
        body = {'source': up['source'], 'mapping': up['mapping'], **({'replace': replace} if replace else {})}
        made = self.client.post(f'/api/plc/projects/{self.pid}/workfiles', json=body)
        self.assertEqual(made.status_code, 200, made.text)
        return made.json()

    def monitor(self, **params):
        return self.client.get(f'/api/projects/{self.hmi.id}/io-monitor', params={'plc_project': self.pid, **params})

    def test_pages_by_module_with_variables_and_index(self):
        self.upload(SAMPLE_A)
        reply = self.monitor()
        self.assertEqual(reply.status_code, 200, reply.text)
        summary, project = reply.json()['summary'], Project.model_validate(reply.json()['project'])
        self.assertEqual(summary['group_by'], 'module')
        self.assertEqual(summary['points'], 64)
        self.assertEqual([s['reason'] for s in summary['skipped']], ['名称重复'])
        names = [p.name for p in project.pages]
        self.assertIn('IO总览', names)
        self.assertIn('IO_1AP_SM1', names)
        self.assertEqual(names[: len(self.hmi.pages)], [p.name for p in self.hmi.pages])
        variables = {v.name: v for v in project.variables}
        self.assertEqual(variables['DI_Pmp1_Rdy'].address, '%I0.0')
        self.assertEqual(variables['DI_Pmp1_Rdy'].type, 'switch')
        self.assertEqual(variables['AI_Tk1_Lvl'].address, '%IW64')
        self.assertIn(self.pid, project.plcProjects)
        page = next(p for p in project.pages if p.name == 'IO_1AP_SM1')
        lamps = [c for c in page.controls if c.kind == 'status']
        self.assertEqual(len(lamps), next(p['points'] for p in summary['pages'] if p['name'] == 'IO_1AP_SM1'))
        index = next(p for p in project.pages if p.name == 'IO总览')
        targets = {c.action.pageId for c in index.controls if c.kind == 'button'}
        self.assertTrue({p.id for p in project.pages if p.id.startswith('iomon-') and p.id != 'iomon-index'} <= targets)

    def test_signal_paging_ranges_and_regeneration(self):
        self.upload(SAMPLE_B)
        summary = self.monitor(group_by='module').json()['summary']
        self.assertEqual(summary['group_by'], 'signal')
        self.assertTrue(any('没有模块列' in n for n in summary['notes']))
        reply = self.monitor(signals='AI', per_page=3).json()
        pages = [p for p in reply['summary']['pages'] if p['points']]
        self.assertTrue(all(p['points'] <= 3 for p in pages))
        analog = next(p for p in reply['project']['pages'] if p['id'] == 'iomon-1')
        texts = ' '.join(c['text'] for c in analog['controls'] if c['kind'] == 'label')
        self.assertIn('0–100 %', texts)
        display = next(c for c in analog['controls'] if c['kind'] == 'numeric-display')
        self.assertEqual(display['maximum'], 27648)

        # Saving the result and generating again replaces the earlier monitor pages only.
        saved = self.store.save(Project.model_validate(reply['project']))
        again = self.monitor(signals='DI').json()
        self.assertEqual(again['summary']['pages_replaced'], len(pages) + 1)
        self.assertEqual(len([p for p in again['project']['pages'] if not p['id'].startswith('iomon-')]), len(self.hmi.pages))
        self.assertGreater(saved.revision, 0)

    def test_limits_and_bad_input(self):
        self.upload(SAMPLE_A)
        self.assertEqual(self.monitor(per_page=1).status_code, 422)
        self.assertEqual(self.monitor(signals='XX').status_code, 400)
        self.assertEqual(self.monitor(workfiles='missing.points.json').status_code, 404)
        self.assertEqual(self.client.get(f'/api/projects/{self.hmi.id}/io-monitor', params={'plc_project': 'zz'}).status_code, 400)

    def test_new_version_keeps_history_names_and_compares(self):
        first = self.upload(SAMPLE_A)['workfile']
        points = self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{first}').json()['points']
        manual = next(p for p in points if p['address']['raw'] == 'I0.0')
        self.client.post(f'/api/plc/projects/{self.pid}/workfiles/{first}/names',
                         json={'names': [{'id': manual['id'], 'name': 'DI_Pump1_Manual'}]})
        book = load_workbook(SAMPLE_A)
        sheet = book.active
        header = None
        for row in sheet.iter_rows():
            values = [str(c.value or '') for c in row]
            if '地址' in values:
                header = values
                continue
            if header:
                address, description = row[header.index('地址')], row[header.index('信号描述')]
                if address.value == 'I0.2':
                    description.value = '1#泵远程选择'
                elif address.value == 'Q0.1':
                    address.value = 'Q8.1'
                elif address.value == 'IW66':
                    for cell in row:
                        cell.value = None
        revised = self.root / SAMPLE_A.name
        book.save(revised)

        made = self.upload(revised, replace=first)
        self.assertEqual(made['workfile'], first)
        self.assertEqual(made['names_kept'], 1)
        self.assertEqual([p.name for p in plc.work_dir(self.pid).glob('*.points.json')], [first])
        now = self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{first}').json()['points']
        self.assertEqual(next(p for p in now if p['address']['raw'] == 'I0.0')['name'], 'DI_Pump1_Manual')

        history = self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{first}/history').json()
        self.assertEqual(len(history['versions']), 1)
        self.assertEqual(history['versions'][0]['points'], 67)
        diff = self.client.get(f'/api/plc/projects/{self.pid}/compare', params={'base': history['versions'][0]['version'], 'target': first}).json()
        self.assertEqual(diff['counts']['removed'], 1)
        self.assertEqual(diff['removed'][0]['address'], 'IW66')
        self.assertEqual(diff['counts']['moved'], 1)
        self.assertEqual((diff['moved'][0]['before']['address'], diff['moved'][0]['after']['address']), ('Q0.1', 'Q8.1'))
        self.assertEqual(diff['counts']['renamed'] + diff['counts']['changed'] >= 1, True)
        self.assertEqual(diff['counts']['added'], 0)
        self.assertIn('Tk1', [d['device'] for d in diff['devices']])
        self.assertEqual(self.client.get(f'/api/plc/projects/{self.pid}/compare', params={'base': 'history/../x.points.json', 'target': first}).status_code, 400)


class FakeClient:
    standalone = True
    server = 'http://127.0.0.1:1'

    def __init__(self):
        self.calls = []

    def health(self):
        return {'ok': True}

    def request(self, path, method='GET', body=None):
        self.calls.append((path, method, body))
        if '/io-monitor' in path:
            return {'summary': {'points': 3, 'pages': []}, 'project': {'id': 'x'}}
        if path.endswith('/ai-edit/draft'):
            return {'proposalId': 'p1', 'baseRevision': 1, 'project': {}, 'changes': [{}, {}]}
        return {'path': path}


class MonitorMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_tools(self):
        from mcp import Client
        from backend.mcp_server import build_server
        fake = FakeClient()
        hmi, pid = 'a' * 32, '0123456789ab'
        async with Client(build_server(fake)) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertTrue(tools['plc_compare_points'].annotations.read_only_hint)
            self.assertTrue(tools['plc_list_point_history'].annotations.read_only_hint)
            self.assertFalse(tools['hmi_generate_io_monitor'].annotations.read_only_hint)

            preview = await client.call_tool('hmi_generate_io_monitor', {'hmi_project': hmi, 'plc_project': pid, 'signals': ['DI', 'AI']})
            self.assertTrue(preview.structured_content['dry_run'])
            self.assertIn('signals=DI%2CAI', fake.calls[-1][0])
            self.assertEqual(len(fake.calls), 1)
            staged = await client.call_tool('hmi_generate_io_monitor', {'hmi_project': hmi, 'plc_project': pid, 'dry_run': False})
            path, method, body = fake.calls[-1]
            self.assertTrue(path.endswith(f'/projects/{hmi}/ai-edit/draft'))
            self.assertEqual((method, body), ('PUT', {'project': {'id': 'x'}, 'proposalId': None}))
            self.assertEqual(staged.structured_content['changes'], 2)
            self.assertNotIn('project', staged.structured_content['draft'])
            bad = await client.call_tool('hmi_generate_io_monitor', {'hmi_project': hmi, 'plc_project': pid, 'group_by': 'x'})
            self.assertTrue(bad.is_error)

            await client.call_tool('plc_compare_points', {'project': pid, 'base': 'history/a@1.points.json', 'target': 'a.points.json'})
            self.assertIn('/compare?base=history%2Fa%401.points.json', fake.calls[-1][0])
            bad = await client.call_tool('plc_compare_points', {'project': pid, 'base': '../a', 'target': 'a.points.json'})
            self.assertTrue(bad.is_error)

            prompt = await client.get_prompt('plc_change_impact', {'project': pid, 'workfile': 'a.points.json'})
            text = prompt.messages[0].content.text
            for name in ('plc_compare_points', 'plc_list_point_history', 'hmi_generate_io_monitor'):
                self.assertIn(name, text)


if __name__ == '__main__':
    unittest.main()
