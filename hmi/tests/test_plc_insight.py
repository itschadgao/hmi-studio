"""Read-only PLC project views for agents: overview, point queries, compact tables, IO analysis and rules."""
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc, plc_insight

SAMPLE_A = Path(__file__).resolve().parent.parent / 'plc_defaults' / 'samples' / 'io' / 'sample-A-单表合并标题.xlsx'


class InsightTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        cls.saved = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = root / 'plc'
        plc.store_root = lambda: root / 'workspace'
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(plc_insight.router)
        cls.client = TestClient(app)
        cls.pid = cls.client.post('/api/plc/projects', json={'name': '一号线', 'platform': 'tia', 'cpu': 'CPU 1515-2 PN'}).json()['id']
        uploaded = cls.client.post(f'/api/plc/projects/{cls.pid}/sources', params={'name': SAMPLE_A.name},
                                   content=SAMPLE_A.read_bytes()).json()
        made = cls.client.post(f'/api/plc/projects/{cls.pid}/workfiles', json={'source': uploaded['source'], 'mapping': uploaded['mapping']})
        assert made.status_code == 200, made.text
        cls.workfile = made.json()['workfile']

    @classmethod
    def tearDownClass(cls):
        plc.PLC_ROOT, plc.store_root = cls.saved
        cls.temp.cleanup()

    def get(self, path, **params):
        response = self.client.get(f'/api/plc/projects/{self.pid}' + path, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_overview_counts_and_next_steps(self):
        data = self.get('/overview')
        self.assertEqual(data['project']['cpu'], 'CPU 1515-2 PN')
        self.assertEqual(len(data['workfiles']), 1)
        summary = data['workfiles'][0]
        self.assertEqual(summary['points'], 67)
        self.assertEqual({s: summary['signals'][s]['total'] for s in plc_insight.SIGNALS}, {'DI': 33, 'DO': 22, 'AI': 8, 'AO': 4})
        self.assertEqual(data['totals']['points'], 67)
        self.assertEqual(set(summary['columns']), {'cabinet', 'module', 'channel', 'comment'})
        self.assertTrue(any('plc_analyze_io' in step for step in data['next_steps']))

    def test_point_filters_and_paging(self):
        do_pumps = self.get(f'/workfiles/{self.workfile}/points', signal='DO', keyword='泵', limit=2)
        self.assertEqual(do_pumps['returned'], 2)
        self.assertEqual(do_pumps['next_offset'], 2)
        self.assertTrue(all(p['signal'] == 'DO' and '泵' in p['description'] for p in do_pumps['points']))
        rest = self.get(f'/workfiles/{self.workfile}/points', signal='DO', keyword='泵', offset=2, limit=500)
        self.assertEqual(rest['returned'], do_pumps['matched'] - 2)
        self.assertIsNone(rest['next_offset'])

        words = self.get(f'/workfiles/{self.workfile}/points', address_from='IW64', address_to='IW70')
        self.assertEqual([p['address'] for p in words['points']], ['IW64', 'IW66', 'IW68', 'IW70'])
        pump = self.get(f'/workfiles/{self.workfile}/points', device='Pmp1', raw='true')
        self.assertTrue(pump['matched'] >= 3)
        self.assertTrue(all(p['device'] == 'Pmp1' and p['cabinet'] for p in pump['points']))
        self.assertIn('raw', pump['points'][0])
        problems = self.get(f'/workfiles/{self.workfile}/points', problems='true')
        self.assertTrue(problems['matched'] >= 2)

        bad = self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{self.workfile}/points', params={'address_from': '???'})
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{self.workfile}/points', params={'limit': 0}).status_code, 400)

    def test_compact_tables(self):
        table = self.get(f'/workfiles/{self.workfile}/table', columns='id,address,name,module', signal='AI')
        lines = table['text'].strip().splitlines()
        self.assertEqual(lines[0], '| id | address | name | module |')
        self.assertEqual(len(lines), 2 + 8)
        csv = self.get(f'/workfiles/{self.workfile}/table', columns='address,name', format='csv', signal='AO')
        self.assertEqual(csv['text'].splitlines()[0], 'address,name')
        self.assertEqual(csv['matched'], 4)
        bad = self.client.get(f'/api/plc/projects/{self.pid}/workfiles/{self.workfile}/table', params={'columns': 'id,secret'})
        self.assertEqual(bad.status_code, 400)
        self.assertIn('secret', bad.json()['detail'])

    def test_io_analysis(self):
        data = self.get('/analysis')
        report = data['workfiles'][0]
        self.assertEqual(report['signals']['DI']['total'], 33)
        self.assertEqual(data['totals']['AO']['total'], 4)
        areas = {(a['area'], a['kind']): a for a in report['areas']}
        self.assertIn('IW64–IW78', areas[('I', '字（模拟量）')]['ranges'])
        self.assertEqual(report['modules']['source'], '点表的模块列')
        sm4 = next(m for m in report['modules']['modules'] if m['cabinet'] == '2AP' and m['module'] == 'SM4')
        self.assertEqual(sm4['addresses']['AI'], 'IW64–IW78')
        codes = {f['code']: f for f in report['findings']}
        # The sample repeats address I0.1 and the name DI_Pmp2_Run_Fb on purpose.
        self.assertEqual(codes['ADDR_DUPLICATE']['level'], 'error')
        self.assertIn('NAME_DUPLICATE', codes)
        self.assertNotIn('duplicate_address', codes)
        self.assertGreater(report['devices']['count'], 10)
        self.assertEqual(self.get('/analysis', workfile=self.workfile)['workfiles'][0]['name'], self.workfile)

    def test_rules(self):
        response = self.client.get('/api/plc/rules/full')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn('## 命名格式', data['text'])
        self.assertEqual(data['format']['separator'], '_')
        self.assertIn('Pmp', [t['abbr'] for t in data['dictionary']['设备']])


class DeviceTests(unittest.TestCase):
    def test_device_from_description_terms(self):
        categories = {'Pmp': '设备', 'Mix': '设备', 'Mtr': '设备', 'Vlv': '设备', 'Feed': '设备', 'Rdy': '状态', 'Stop': '动作', 'ClsLs': '状态'}
        point = lambda *tokens: {'tokens': [{'kind': k, 'en': e} for k, e in tokens]}  # noqa: E731
        self.assertEqual(plc_insight.device_of(point(('number', '1'), ('term', 'Pmp'), ('term', 'Rdy')), categories), 'Pmp1')
        self.assertEqual(plc_insight.device_of(point(('number', '1'), ('term', 'Mix'), ('term', 'Mtr'), ('term', 'Stop')), categories), 'Mix1_Mtr')
        self.assertEqual(plc_insight.device_of(point(('term', 'Feed'), ('term', 'Vlv'), ('term', 'ClsLs')), categories), 'Feed_Vlv')
        self.assertEqual(plc_insight.device_of(point(('term', 'Pmp'), ('number', '2'), ('term', 'Rdy')), categories), 'Pmp2')
        self.assertEqual(plc_insight.device_of(point(('term', 'Rdy'),), categories), '')


class FakeClient:
    standalone = True
    server = 'http://127.0.0.1:1'

    def __init__(self):
        self.calls = []

    def health(self):
        return {'ok': True}

    def request(self, path, method='GET', body=None):
        self.calls.append(path)
        if path == '/license/summary':
            return {'valid': True, 'products': ['hmi', 'plc']}
        if path.endswith('/overview'):
            return {'project': {'id': '0123456789ab'}, 'workfiles': []}
        return {'path': path}


class InsightMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_tools_and_prompts(self):
        from mcp import Client
        from backend.mcp_server import build_server
        fake = FakeClient()
        async with Client(build_server(fake)) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            for name in ('plc_get_overview', 'plc_query_points', 'plc_points_table', 'plc_analyze_io', 'plc_get_rules', 'plc_get_template'):
                self.assertTrue(tools[name].annotations.read_only_hint, name)

            overview = await client.call_tool('plc_get_overview', {'project': '0123456789ab'})
            self.assertEqual(overview.structured_content['license']['products'], ['hmi', 'plc'])
            status = await client.call_tool('hmi_status', {})
            self.assertTrue(status.structured_content['license']['valid'])

            await client.call_tool('plc_query_points', {'project': '0123456789ab', 'workfile': 'a.points.json', 'signal': 'DI,DO',
                                                        'address_from': 'I0.0', 'problems_only': True, 'offset': 100})
            query = parse_qs(urlparse(fake.calls[-1]).query)
            self.assertEqual(query['signal'], ['DI,DO'])
            self.assertEqual(query['problems'], ['true'])
            self.assertEqual(query['offset'], ['100'])
            self.assertNotIn('raw', query)

            await client.call_tool('plc_analyze_io', {'project': '0123456789ab', 'workfile': 'a.points.json', 'workspace_id': 'b' * 32})
            self.assertEqual(fake.calls[-1].count('?'), 1)
            self.assertEqual(parse_qs(urlparse(fake.calls[-1]).query), {'workfile': ['a.points.json'], 'workspaceId': ['b' * 32]})

            bad = await client.call_tool('plc_analyze_io', {'project': '0123456789ab', 'workfile': '../x'})
            self.assertTrue(bad.is_error)
            bad = await client.call_tool('plc_query_points', {'project': 'nope', 'workfile': 'a.points.json'})
            self.assertTrue(bad.is_error)

            prompts = {p.name for p in (await client.list_prompts()).prompts}
            self.assertEqual({'plc_implementation_review', 'plc_point_table_review'} - prompts, set())
            prompt = await client.get_prompt('plc_implementation_review', {'project': '0123456789ab', 'focus': '变频泵'})
            text = prompt.messages[0].content.text
            self.assertIn('plc_analyze_io', text)
            self.assertIn('变频泵', text)


if __name__ == '__main__':
    unittest.main()
