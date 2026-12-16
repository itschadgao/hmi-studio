"""PLC program structure templates: built-ins, checks, TIA sources, CODESYS PLCopen XML and project generation."""
import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import frameworks, plc
from backend.fblib import routes as library_routes


class FrameworkTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.saved = plc.PLC_ROOT, plc.store_root, library_routes._library
        plc.PLC_ROOT = root / 'plc'
        plc.store_root = lambda: root / 'workspace'
        library_routes._library = None
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(frameworks.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT, plc.store_root, library_routes._library = self.saved
        self.temp.cleanup()

    def preview(self, tid, platform='tia', **values):
        response = self.client.get(f'/api/plc/templates/{tid}/preview',
                                   params={'platform': platform, 'values': json.dumps(values)})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_builtin_templates_generate_on_both_platforms(self):
        listed = self.client.get('/api/plc/templates').json()['templates']
        self.assertEqual([t['id'] for t in listed], ['blank', 'multi_unit', 'standard'])
        self.assertTrue(all(t['builtin'] for t in listed))
        for tid in ('blank', 'multi_unit', 'standard'):
            for platform in ('tia', 'codesys'):
                result = self.preview(tid, platform)
                self.assertTrue(result['ok'], (tid, platform, result['checks']))
                self.assertFalse([c for c in result['checks'] if c['level'] == 'error'])

    def test_tia_sources_are_ordered_and_bound(self):
        result = self.preview('standard', prefix='L1_', motors=2, valves=1)
        names = [f['name'] for f in result['files']]
        self.assertEqual(names[:3], ['01_UDT_Motor.udt', '02_FB_MotorDol.scl', '03_FB_Valve2Pos.scl'])
        self.assertEqual(names[-1], '导入说明.txt')
        kinds = [b['kind'] for b in result['blocks']]
        self.assertEqual(kinds, sorted(kinds, key=['UDT', 'DB', 'IDB', 'FC', 'ENTRY'].index))
        blocks = {b['name']: b for b in result['blocks']}
        self.assertIn('IDB_L1_Motor2', blocks)
        self.assertNotIn('IDB_L1_Motor3', blocks)
        device = blocks['FC_L1_DeviceControl']['source']
        self.assertIn('"IDB_L1_Motor1"(Data := "DB_L1_DeviceData".L1_Motor1_Data);', device)
        self.assertIn('"IDB_L1_Valve1"();', device)
        self.assertIn('L1_Motor1_Data : "UDT_Motor";', blocks['DB_L1_DeviceData']['source'])
        self.assertIn('Mode : "UDT_L1_Mode";', blocks['DB_L1_Hmi']['source'])
        self.assertIn('VAR RETAIN', blocks['DB_L1_Param']['source'])
        self.assertIn('"FC_L1_InputMap"();', blocks['FC_L1_Main']['source'])
        self.assertEqual(blocks['FC_L1_Cyclic']['entry'], {'kind': 'cyclic', 'interval': 100})
        self.assertIn('OB30', result['guide'])

    def test_codesys_xml_is_valid_with_qualified_lists(self):
        result = self.preview('multi_unit', 'codesys', units=2, motors=1)
        blocks = {b['name']: b for b in result['blocks']}
        self.assertEqual(sorted(n for n in blocks if n.startswith('PRG_Unit')), ['PRG_Unit1', 'PRG_Unit2'])
        self.assertIn('GVL_Unit2.U2_Motor1(Data := GVL_Unit2.U2_Motor1_Data);', blocks['PRG_Unit2']['source'])
        self.assertIn("{attribute 'qualified_only'}", blocks['GVL_Unit1']['source'])
        self.assertIn('IF bFirstCycle THEN', blocks['PRG_Main']['source'])
        fw = frameworks.expand(frameworks.get_template('multi_unit'), 'codesys', {'units': 2, 'motors': 1})
        xml = frameworks.files_of(fw)[0]['content']
        root = ET.fromstring(xml)
        ns = {'p': 'http://www.plcopen.org/xml/tc6_0200'}
        pous = {p.get('name'): p.get('pouType') for p in root.iterfind('.//p:pou', ns)}
        self.assertEqual(pous['PRG_Unit1'], 'program')
        self.assertEqual(pous['FB_MotorDol'], 'functionBlock')
        self.assertIn('UDT_Motor', [d.get('name') for d in root.iterfind('.//p:dataType', ns)])
        self.assertIn('qualified_only', xml)
        self.assertIn('ProjectStructure', xml)

    def test_parameter_and_structure_checks(self):
        result = self.preview('standard', motors=999, prefix='1x')
        self.assertFalse(result['ok'])
        messages = ' '.join(c['message'] for c in result['checks'])
        self.assertIn('电机数量', messages)
        self.assertIn('块名前缀', messages)
        self.assertEqual(result['files'], [])

        template = frameworks.get_template('standard')
        template['blocks'][0]['calls'] = ['mode']
        template['blocks'][1]['calls'] = ['inputs']
        template['blocks'].append({**template['blocks'][2], 'id': 'copy'})
        template['instances'].append({'id': 'pumps', 'block': 'FB_Missing', 'name': 'Pump${n}', 'count': '1',
                                      'caller': 'devices', 'db': 'device_data', 'comment': ''})
        template['entries'][0]['calls'].append('hmi')
        checks = [c.message for c in frameworks.expand(template, 'tia', {}).checks]
        self.assertTrue(any('循环' in m for m in checks), checks)
        self.assertTrue(any('FC_DeviceControl 重复' in m for m in checks), checks)
        self.assertTrue(any('FB_Missing' in m for m in checks), checks)
        self.assertTrue(any('只能调用 FC' in m for m in checks), checks)

    def test_user_templates_are_copied_edited_and_deleted(self):
        builtin = self.client.get('/api/plc/templates/standard').json()
        body = {k: builtin[k] for k in ('name', 'description', 'parameters', 'blocks', 'instances', 'entries')}
        self.assertEqual(self.client.post('/api/plc/templates/standard', json=body).status_code, 400)
        self.assertEqual(self.client.delete('/api/plc/templates/standard').status_code, 400)

        created = self.client.post('/api/plc/templates', json={**body, 'name': '一号线', 'based_on': 'standard'})
        self.assertEqual(created.status_code, 200, created.text)
        tid = created.json()['id']
        self.assertRegex(tid, r'^u[0-9a-f]{10}$')
        self.assertEqual(created.json()['based_on'], 'standard')
        body['instances'] = []
        body['name'] = '一号线（无设备）'
        saved = self.client.post(f'/api/plc/templates/{tid}', json=body)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['based_on'], 'standard')
        self.assertEqual(self.preview(tid)['library'], [])
        self.assertEqual(self.client.post(f'/api/plc/templates/{tid}', json={**body, 'name': ''}).status_code, 422)
        self.assertEqual(self.client.delete(f'/api/plc/templates/{tid}').status_code, 200)
        self.assertEqual(self.client.get(f'/api/plc/templates/{tid}').status_code, 404)

    def test_generate_into_project(self):
        project = self.client.post('/api/plc/projects', json={'name': '一号线', 'platform': 'tia'}).json()
        pid = project['id']
        made = self.client.post(f'/api/plc/projects/{pid}/frameworks', json={'template': 'standard', 'values': {'motors': 1, 'valves': 0}})
        self.assertEqual(made.status_code, 200, made.text)
        folder = Path(made.json()['folder'])
        self.assertTrue(folder.is_relative_to(plc.store_root() / 'plc-projects' / pid / 'frameworks'))
        self.assertTrue((folder / '01_UDT_Motor.udt').read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertTrue((folder / '导入说明.txt').is_file())
        listed = self.client.get(f'/api/plc/projects/{pid}/frameworks').json()
        self.assertEqual(listed['frameworks'][0]['template_name'], '标准分层')
        self.assertEqual(listed['frameworks'][0]['values']['motors'], '1')

        refused = self.client.post(f'/api/plc/projects/{pid}/frameworks', json={'template': 'standard', 'values': {'motors': 999}})
        self.assertEqual(refused.status_code, 400)
        self.assertIn('电机数量', refused.json()['detail'])
        self.assertEqual(len(self.client.get(f'/api/plc/projects/{pid}/frameworks').json()['frameworks']), 1)

        self.client.post(f'/api/plc/projects/{pid}', json={'platform': 'codesys'})
        made = self.client.post(f'/api/plc/projects/{pid}/frameworks', json={'template': 'blank', 'values': {}})
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual(sorted(p.name for p in Path(made.json()['folder']).iterdir()), ['导入说明.txt', '空白骨架.xml'])


class FrameworkMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_template_tools(self):
        from mcp import Client
        from backend.hmi_client import HmiClient
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient(standalone=True))) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertTrue(tools['plc_list_templates'].annotations.read_only_hint)
            self.assertFalse(tools['plc_generate_framework'].annotations.read_only_hint)
            bad = await client.call_tool('plc_generate_framework', {'project': '0123456789ab', 'template': '../x'})
            self.assertTrue(bad.is_error)


if __name__ == '__main__':
    unittest.main()
