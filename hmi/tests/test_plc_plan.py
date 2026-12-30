"""Planning a PLC project: devices, block matching, program structure, documents, implementation plan and device list."""
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc, plc_plan

SAMPLE_A = Path(__file__).resolve().parent.parent / 'plc_defaults' / 'samples' / 'io' / 'sample-A-单表合并标题.xlsx'
DOCX_BODY = (
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>工艺说明</w:t></w:r></w:p>'
    '<w:p><w:r><w:t>1#泵与2#泵</w:t></w:r><w:r><w:t>一用一备。</w:t></w:r></w:p>'
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>设备</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>功率</w:t></w:r></w:p></w:tc></w:tr>'
    '<w:tr><w:tc><w:p><w:r><w:t>Pmp1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>15kW</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    '</w:body></w:document>')


class PlanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        cls.saved = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = root / 'plc'
        plc.store_root = lambda: root / 'workspace'
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(plc_plan.router)
        cls.client = TestClient(app)
        cls.pid = cls.client.post('/api/plc/projects', json={'name': '一号线', 'platform': 'tia', 'cpu': 'CPU 1515-2 PN'}).json()['id']
        uploaded = cls.client.post(f'/api/plc/projects/{cls.pid}/sources', params={'name': SAMPLE_A.name},
                                   content=SAMPLE_A.read_bytes()).json()
        made = cls.client.post(f'/api/plc/projects/{cls.pid}/workfiles', json={'source': uploaded['source'], 'mapping': uploaded['mapping']})
        assert made.status_code == 200, made.text

    @classmethod
    def tearDownClass(cls):
        plc.PLC_ROOT, plc.store_root = cls.saved
        cls.temp.cleanup()

    def url(self, tail):
        return f'/api/plc/projects/{self.pid}' + tail

    def get(self, tail, **params):
        response = self.client.get(self.url(tail), params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_devices_get_a_type_from_noun_and_signals(self):
        data = self.get('/devices/detected')
        types = {d['device']: d['type'] for d in data['devices']}
        self.assertEqual(types['Pmp1'], 'motor_vfd')
        self.assertEqual(types['Mix1_Mtr'], 'motor_dol')
        self.assertEqual(types['Feed_Vlv'], 'valve_onoff')
        self.assertEqual(types['Reg_Vlv'], 'valve_control')
        self.assertEqual(types['Tk1'], 'measurement')
        self.assertEqual(types['EStop_Pb'], 'operator')
        pump = next(d for d in data['devices'] if d['device'] == 'Pmp1')
        self.assertIn('速度 / 频率给定', pump['signature'])
        self.assertEqual(pump['signals']['AO'], 1)
        self.assertTrue(pump['cabinet'])
        self.assertTrue(all(p['id'] for p in pump['points']))
        self.assertEqual(sum(data['counts'].values()), len(data['devices']))

    def test_block_matching_per_device_type(self):
        data = self.get('/devices/blocks')
        self.assertEqual(data['platform'], 'tia')
        by_type = {c['type']: c for c in data['classes']}
        self.assertEqual(by_type['valve_onoff']['candidates'][0]['block'], 'FB_Valve2Pos')
        self.assertEqual(by_type['valve_onoff']['verdict'], '可用 FB_Valve2Pos')
        self.assertEqual([c['block'] for c in by_type['measurement']['candidates'][:2]], ['FB_Scale', 'FC_AnalogScale'])
        vfd = by_type['motor_vfd']
        self.assertEqual(vfd['candidates'][0]['block'], 'FB_MotorDol')
        self.assertIn('速度 / 频率给定', vfd['candidates'][0]['missing'])
        self.assertTrue(any(d['device'] == 'Pmp1' for d in vfd['devices_not_covered']))
        self.assertTrue(any('RunCmd' in note for note in vfd['candidates'][0]['notes']))
        self.assertIn('没有合适的块', by_type['valve_control']['verdict'])
        self.assertNotIn('operator', by_type)
        self.assertNotIn('algo', {c['category'] for t in data['classes'] for c in t['candidates']})
        self.assertNotIn('FB_PumpRotate', {t['candidates'][0]['block'] for t in data['classes'] if t['candidates']})

    def test_framework_suggestion_uses_device_counts(self):
        data = self.get('/devices/framework')
        self.assertEqual(data['devices']['变频电机'], 3)
        standard = next(s for s in data['suggestions'] if s['template'] == 'standard')
        self.assertTrue(standard['ok'])
        self.assertEqual(standard['values']['motors'], '8')
        self.assertEqual(standard['values']['valves'], '3')
        self.assertTrue(standard['blocks'])
        self.assertNotEqual(data['suggestions'][0]['template'], 'blank')

    def test_documents_list_and_read(self):
        empty = self.get('/documents')
        self.assertEqual(empty['documents'], [])
        folder = Path(empty['folder'])
        folder.mkdir(parents=True, exist_ok=True)
        (folder / '要求.txt').write_bytes('控制要求：泵组\n恒压供水'.encode('gb18030'))
        with zipfile.ZipFile(folder / '工艺.docx', 'w') as archive:
            archive.writestr('word/document.xml', DOCX_BODY)
        from openpyxl import Workbook
        book = Workbook()
        book.active.title = '设备'
        book.active.append(['设备', '功率'])
        book.active.append(['Pmp1', 15])
        book.save(folder / '设备表.xlsx')
        (folder / '图纸.pdf').write_bytes(b'%PDF-1.4')
        (folder / '~$工艺.docx').write_bytes(b'lock')

        files = {f['name']: f for f in self.get('/documents')['documents']}
        self.assertEqual(set(files), {'要求.txt', '工艺.docx', '设备表.xlsx', '图纸.pdf'})
        self.assertFalse(files['图纸.pdf']['readable'])

        self.assertIn('恒压供水', self.get('/documents/read', name='要求.txt')['text'])
        word = self.get('/documents/read', name='工艺.docx')['text']
        self.assertIn('# 工艺说明', word)
        self.assertIn('1#泵与2#泵一用一备。', word)
        self.assertIn('Pmp1\t15kW', word)
        self.assertIn('Pmp1\t15', self.get('/documents/read', name='设备表.xlsx')['text'])
        part = self.get('/documents/read', name='工艺.docx', offset=0, limit=5)
        self.assertEqual(part['returned'], 5)
        self.assertEqual(part['next_offset'], 5)

        self.assertEqual(self.client.get(self.url('/documents/read'), params={'name': '图纸.pdf'}).status_code, 415)
        self.assertEqual(self.client.get(self.url('/documents/read'), params={'name': '../project.json'}).status_code, 404)
        self.assertEqual(self.client.get(self.url('/documents/read'), params={'name': '无.txt'}).status_code, 404)

    def test_plan_keeps_history_and_refuses_stale_writes(self):
        self.assertFalse(self.get('/plan')['exists'])
        first = self.client.post(self.url('/plan'), json={'text': '# 实施方案\n\n- 第一版'}).json()
        self.assertTrue(first['exists'])
        self.assertIn('第一版', first['text'])
        second = self.client.post(self.url('/plan'), json={'text': '# 实施方案\n\n- 第二版', 'base_updated_at': first['updated_at']})
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(second.json()['history'], 1)
        stale = self.client.post(self.url('/plan'), json={'text': '覆盖', 'base_updated_at': '2000-01-01T00:00:00+08:00'})
        self.assertEqual(stale.status_code, 409)
        self.assertIn('第二版', self.get('/plan')['text'])

    def test_device_list_round_trip(self):
        empty = self.get('/devices')
        self.assertEqual(empty['devices'], [])
        self.assertEqual(empty['types']['motor_vfd'], '变频电机')
        saved = self.client.post(self.url('/devices'), json={'devices': [
            {'name': 'Pmp1', 'type': 'motor_vfd', 'points': ['p1', 'p2'], 'block': 'FB_MotorDol'},
            {'name': 'Feed_Vlv', 'type': 'valve_onoff', 'confirmed': True}]})
        self.assertEqual(saved.status_code, 200, saved.text)
        data = saved.json()
        self.assertEqual(data['author'], 'agent')
        self.assertEqual([d['name'] for d in data['devices']], ['Pmp1', 'Feed_Vlv'])
        self.assertTrue(data['devices'][1]['confirmed'])
        same = self.client.post(self.url('/devices'), json={'devices': [{'name': 'A'}, {'name': 'a'}]})
        self.assertEqual(same.status_code, 400)
        edited = self.client.post(self.url('/devices'), json={'devices': [{'name': 'Pmp1', 'comment': '备用'}],
                                                              'base_updated_at': data['updated_at'], 'author': 'engineer'})
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()['author'], 'engineer')

    def test_point_ids_run_on_and_repeated_ones_can_be_told_apart(self):
        pid = self.client.post('/api/plc/projects', json={'name': '双表', 'platform': 'tia'}).json()['id']
        url = f'/api/plc/projects/{pid}'
        up = self.client.post(url + '/sources', params={'name': SAMPLE_A.name}, content=SAMPLE_A.read_bytes()).json()
        body = {'source': up['source'], 'mapping': up['mapping']}
        names = [self.client.post(url + '/workfiles', json=body).json()['workfile'] for _ in range(2)]
        folder = plc.work_dir(pid)
        load = lambda name: plc.json.loads((folder / name).read_text(encoding='utf-8'))
        first, second = (load(name) for name in names)
        self.assertEqual(first['points'][0]['id'], 'P0001')
        self.assertEqual(second['points'][0]['id'], f"P{len(first['points']) + 1:04d}")
        # A new version of a table keeps its own range.
        replaced = self.client.post(url + '/workfiles', json={**body, 'replace': names[1]}).json()['workfile']
        self.assertEqual(load(replaced)['points'][0]['id'], second['points'][0]['id'])
        detected = self.client.get(url + '/devices/detected').json()['devices']
        self.assertTrue(all(p['ref'] == p['id'] for d in detected for p in d['points']))

        # Tables imported before numbering ran on share their IDs and stay as they are.
        for i, point in enumerate(second['points'], 1):
            point['id'] = f'P{i:04d}'
        (folder / names[1]).write_text(plc.json.dumps(second, ensure_ascii=False), encoding='utf-8')
        refs = [p['ref'] for d in self.client.get(url + '/devices/detected').json()['devices'] for p in d['points']]
        self.assertEqual(len(refs), len(set(refs)))
        self.assertIn(names[1] + '#', ''.join(refs))
        save = lambda points: self.client.post(url + '/devices', json={'devices': [{'name': '泵', 'points': points}]}).json()['issues']
        self.assertEqual(save([refs[0]]), [])
        self.assertIn('2 张点表', save(['P0001'])[0])
        self.assertIn('不存在', save(['P9999'])[0])


class FakeClient:
    standalone = True
    server = 'http://127.0.0.1:1'

    def __init__(self):
        self.calls = []

    def health(self):
        return {'ok': True}

    def request(self, path, method='GET', body=None):
        self.calls.append((path, method, body))
        return {'path': path}


class PlanMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_planning_tools(self):
        from mcp import Client
        from backend.mcp_server import build_server
        fake = FakeClient()
        pid = '0123456789ab'
        async with Client(build_server(fake)) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            for name in ('plc_group_devices', 'plc_match_blocks', 'plc_suggest_framework', 'plc_list_documents',
                         'plc_read_document', 'plc_get_plan', 'plc_get_devices'):
                self.assertTrue(tools[name].annotations.read_only_hint, name)
            for name in ('plc_save_plan', 'plc_save_devices'):
                self.assertFalse(tools[name].annotations.read_only_hint, name)

            await client.call_tool('plc_group_devices', {'project': pid, 'workfile': 'a.points.json'})
            self.assertTrue(fake.calls[-1][0].endswith('/devices/detected?workfile=a.points.json'))
            await client.call_tool('plc_match_blocks', {'project': pid})
            self.assertTrue(fake.calls[-1][0].endswith('/devices/blocks'))
            bad = await client.call_tool('plc_suggest_framework', {'project': pid, 'workfile': '../x'})
            self.assertTrue(bad.is_error)
            await client.call_tool('plc_read_document', {'project': pid, 'name': '工艺.docx', 'offset': 10})
            self.assertIn('/documents/read?name=', fake.calls[-1][0])

            await client.call_tool('plc_save_plan', {'project': pid, 'text': '# 方案', 'base_updated_at': 't1'})
            path, method, body = fake.calls[-1]
            self.assertTrue(path.endswith('/plan'))
            self.assertEqual(method, 'POST')
            self.assertEqual(body, {'text': '# 方案', 'author': 'agent', 'base_updated_at': 't1'})
            await client.call_tool('plc_save_devices', {'project': pid, 'devices': [{'name': 'Pmp1'}]})
            self.assertEqual(fake.calls[-1][2], {'devices': [{'name': 'Pmp1'}], 'author': 'agent'})

            prompt = await client.get_prompt('plc_implementation_review', {'project': pid})
            text = prompt.messages[0].content.text
            for name in ('plc_group_devices', 'plc_match_blocks', 'plc_read_document', 'plc_save_plan', 'plc_save_devices'):
                self.assertIn(name, text)


if __name__ == '__main__':
    unittest.main()
