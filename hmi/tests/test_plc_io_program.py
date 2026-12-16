"""IO mapping and alarms written into program frameworks from point tables (backend/io_program.py)."""
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import frameworks, io_program, plc
from backend.fblib import routes as library_routes

SAMPLES = Path(__file__).resolve().parent.parent / 'plc_defaults' / 'samples' / 'io'
SAMPLE_A = SAMPLES / 'sample-A-单表合并标题.xlsx'
SAMPLE_B = SAMPLES / 'sample-B-分表德文地址.xlsx'


class IoProgramTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.saved = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = self.root / 'plc'
        plc.store_root = lambda: self.root / 'workspace'
        library_routes._library = None
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(frameworks.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT, plc.store_root = self.saved
        library_routes._library = None
        self.temp.cleanup()

    def project(self, platform, sample=SAMPLE_B):
        pid = self.client.post('/api/plc/projects', json={'name': '一号线', 'platform': platform}).json()['id']
        up = self.client.post(f'/api/plc/projects/{pid}/sources', params={'name': sample.name}, content=sample.read_bytes()).json()
        made = self.client.post(f'/api/plc/projects/{pid}/workfiles', json={'source': up['source'], 'mapping': up['mapping']})
        self.assertEqual(made.status_code, 200, made.text)
        return pid, made.json()['workfile']

    def preview(self, pid, **params):
        reply = self.client.get(f'/api/plc/projects/{pid}/frameworks/preview', params={'template': 'standard', **params})
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    @staticmethod
    def source(data, source_id):
        return next(b['source'] for b in data['blocks'] if b['source_id'] == source_id)

    def test_tia_mapping_scaling_and_alarms(self):
        pid, wf = self.project('tia')
        data = self.preview(pid, io=wf, alarms='true')
        self.assertTrue(data['ok'], data['checks'])
        io = data['io']
        self.assertEqual((io['inputs'], io['outputs'], io['scaled'], io['raw']), (38, 26, 12, 0))
        inputs, outputs, alarms = self.source(data, 'inputs'), self.source(data, 'outputs'), self.source(data, 'alarms')
        self.assertIn('REGION 数字量输入\n\t    "DB_IoImage".DI_Pmp1_Man := "DI_Pmp1_Man";', inputs)
        self.assertIn('"DB_IoImage".AI_Tk1_Lvl := 0.0 + INT_TO_REAL("AI_Tk1_Lvl") / 27648.0 * (100.0 - 0.0);', inputs)
        self.assertNotIn('// 在此编写', inputs.split('REGION 通讯数据')[0])
        self.assertIn('"DO_Pmp1_Start" := "DB_IoImage".DO_Pmp1_Start;', outputs)
        self.assertIn('REAL_TO_INT(LIMIT(MN := 0.0, IN := ("DB_IoImage".AO_Pmp1_Freq_Sp - 0.0)', outputs)
        image = self.source(data, 'io_image')
        self.assertIn('AI_Tk1_Lvl : Real;', image)
        self.assertIn('DI_Pmp1_Man : Bool;', image)
        texts = [a['text'] for a in io['alarms']]
        self.assertIn('急停按钮', texts)
        self.assertTrue(all('故障' in t or '急停' in t for t in texts), texts)
        self.assertIn('"DB_Alarm".Words[1].%X0 := "DB_IoImage".', alarms)
        self.assertIn('"DB_Alarm".Active := "DB_Alarm".Words[1] <> W#16#0;', alarms)
        self.assertIn('Words : Array[1..1] of Word;', self.source(data, 'io_alarm'))
        self.assertIn('报警清单.csv', [f['name'] for f in data['files']])
        self.assertIn('附、IO 映射与报警', data['guide'])

        made = self.client.post(f'/api/plc/projects/{pid}/frameworks', json={'template': 'standard', 'io_workfiles': [wf], 'alarms': True})
        self.assertEqual(made.status_code, 200, made.text)
        record = made.json()
        self.assertEqual(record['io'], {'workfiles': [wf], 'inputs': 38, 'outputs': 26, 'alarms': len(texts)})
        folder = Path(record['folder'])
        table = (folder / '报警清单.csv').read_text(encoding='utf-8-sig').splitlines()
        self.assertEqual(table[0], '编号,报警文本,类别,触发变量,位,点 ID,地址,点名称,点表')
        self.assertEqual(len(table), len(texts) + 1)
        self.assertTrue((folder / '报警清单.csv').read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.get(f'/api/plc/projects/{pid}/frameworks').json()['frameworks'][0]['io']['alarms'], len(texts))

    def test_codesys_uses_the_exported_gvl(self):
        pid, wf = self.project('codesys')
        data = self.preview(pid, io=wf, alarms='true', full_scale=10000)
        self.assertTrue(data['ok'], data['checks'])
        inputs, alarms = self.source(data, 'inputs'), self.source(data, 'alarms')
        self.assertIn('GVL_IoImage.DI_Pmp1_Man := GVL_IO.DI_Pmp1_Man;', inputs)
        self.assertIn('INT_TO_REAL(GVL_IO.AI_Tk1_Lvl) / 10000.0', inputs)
        self.assertIn('GVL_Alarm.Words[1].0 := GVL_IoImage.', alarms)
        self.assertIn('GVL_Alarm.Active := GVL_Alarm.Words[1] <> 0;', alarms)
        xml = next(f for f in data['files'] if f['name'].endswith('.xml'))
        self.assertGreater(xml['size'], 0)

    def test_alarms_alone_chosen_points_and_missing_blocks(self):
        pid, wf = self.project('tia', SAMPLE_A)
        data = self.preview(pid, alarms='true')
        self.assertFalse(data['io']['mapping'])
        self.assertNotIn('io_image', [b['source_id'] for b in data['blocks']])
        self.assertIn('"DB_Alarm".Words[1].%X0 := "DI_Pmp1_Flt";', self.source(data, 'alarms'))
        self.assertEqual(data['io']['skipped_count'], 1)

        points = json.loads((plc.work_dir(pid) / wf).read_text(encoding='utf-8'))['points']
        chosen = [p['id'] for p in points if p.get('name') == 'DI_Pmp1_Rdy']
        picked = self.preview(pid, alarms='true', alarm_points=','.join(chosen + ['P9999']))
        self.assertEqual([a['point'] for a in picked['io']['alarms']], ['DI_Pmp1_Rdy'])
        self.assertTrue(any('P9999' in c['message'] for c in picked['checks']))

        blank = self.client.get(f'/api/plc/projects/{pid}/frameworks/preview', params={'template': 'blank', 'io': wf, 'alarms': 'true'}).json()
        messages = ' '.join(c['message'] for c in blank['checks'])
        self.assertIn('没有输入映射块', messages)
        self.assertIn('没有报警汇总块', messages)
        self.assertEqual(self.client.get(f'/api/plc/projects/{pid}/frameworks/preview',
                                         params={'template': 'standard', 'io': 'missing.points.json'}).status_code, 404)
        self.assertEqual(self.client.get(f'/api/plc/projects/{pid}/frameworks/preview',
                                         params={'template': 'standard', 'full_scale': 0}).status_code, 400)

    def test_ranges_and_alarm_words(self):
        self.assertEqual(io_program.range_of({'量程 Range': '0~16 bar'}), (0.0, 16.0, 'bar'))
        self.assertEqual(io_program.range_of({'量程': '-20–120', '单位': '℃'}), (-20.0, 120.0, '℃'))
        self.assertIsNone(io_program.range_of({'量程': '4-20mA'}))
        self.assertIsNone(io_program.range_of({'备注': '0-100'}))
        self.assertEqual(io_program.alarm_class({'signal': 'DI', 'description': '1#泵故障'}), '故障')
        self.assertEqual(io_program.alarm_class({'signal': 'DI', 'description': '液位高报警'}), '警告')
        self.assertEqual(io_program.alarm_class({'signal': 'DI', 'name': 'DI_Pmp1_Flt', 'description': ''}), '故障')
        self.assertIsNone(io_program.alarm_class({'signal': 'DI', 'description': '1#泵运行反馈', 'name': 'DI_Pmp1_Run_Fb'}))
        self.assertIsNone(io_program.alarm_class({'signal': 'DO', 'description': '故障指示灯'}))


class IoProgramMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_dry_run_reports_io(self):
        from mcp import Client
        from backend.mcp_server import build_server
        calls = []

        class Fake:
            standalone, server = True, 'http://127.0.0.1:1'

            def request(self, path, method='GET', body=None):
                calls.append((path, method, body))
                if '/frameworks/preview' in path:
                    return {'platform': 'tia', 'ok': True, 'checks': [], 'values': {}, 'library': [], 'files': [],
                            'blocks': [{'name': 'FC_InputMap', 'kind': 'FC', 'title': '', 'folder': '', 'calls': [], 'instances': [],
                                        'hint': '', 'source': 'X', 'source_id': 'inputs'}],
                            'io': {'inputs': 3, 'blocks': ['FC_InputMap']}}
                return {'ok': True}

        async with Client(build_server(Fake())) as client:
            pid = '0123456789ab'
            result = await client.call_tool('plc_generate_framework', {'project': pid, 'template': 'standard',
                                                                       'io_workfiles': ['a.points.json'], 'alarms': True})
            self.assertFalse(result.is_error, result.content)
            self.assertEqual(result.structured_content['io_sources'], {'FC_InputMap': 'X'})
            self.assertIn('io=a.points.json', calls[-1][0])
            self.assertIn('alarms=true', calls[-1][0])
            await client.call_tool('plc_generate_framework', {'project': pid, 'template': 'standard', 'dry_run': False,
                                                              'io_workfiles': ['a.points.json'], 'alarm_points': ['P0001']})
            self.assertEqual(calls[-1][2], {'template': 'standard', 'values': {}, 'io_workfiles': ['a.points.json'], 'alarms': False,
                                            'full_scale': 27648, 'alarm_points': ['P0001']})
            bad = await client.call_tool('plc_generate_framework', {'project': pid, 'template': 'standard', 'io_workfiles': ['../x']})
            self.assertTrue(bad.is_error)


if __name__ == '__main__':
    unittest.main()
