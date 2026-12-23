"""Function block library: SCL / ST / PLCopen XML parsing, versions, dependencies, export and routes."""
import json
import os
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc
from backend.fblib import routes
from backend.fblib.parse import parse_text
from backend.fblib.plcopen import parse_plcopen, render_plcopen
from backend.fblib.store import Library

DEFAULTS = Path(__file__).resolve().parents[1] / 'plc_defaults' / 'library'

MIXED_SCL = '''// Exported from TIA Portal; comments may mention END_VAR or FUNCTION_BLOCK without harm
TYPE "UDT_Recipe"
VERSION : 0.1
   STRUCT
      Name : String[20] := 'A;B';   // 配方名，含分号
      Steps : Array[0..9] of Struct   // 步骤
         Sp : Real;
         Time : Time;
      END_STRUCT;
   END_STRUCT;

END_TYPE

FUNCTION_BLOCK "FB_Mixer"
TITLE = 搅拌机
{ S7_Optimized_Access := 'TRUE' }
AUTHOR : Plant
VERSION : 2.3
   VAR_INPUT
      Start { S7_SetPoint := 'True'} : Bool;   // 启动
      Recipe : "UDT_Recipe";
   END_VAR
   VAR_OUTPUT
      Busy : Bool;
   END_VAR
   VAR
      motor : "FB_MotorDol";
      speeds : Array[1..3] of Real := [3(0.0)];
   END_VAR
   VAR CONSTANT
      MAX_STEPS : Int := 10;
   END_VAR

BEGIN
	// VAR inside a comment is ignored
	#motor(AutoCmd := #Start);
	#Busy := "FC_Helper"(x := 1);
END_FUNCTION_BLOCK

DATA_BLOCK "IDB_Mixer1"
{ S7_Optimized_Access := 'TRUE' }
VERSION : 0.1
NON_RETAIN
"FB_Mixer"

BEGIN

END_DATA_BLOCK

DATA_BLOCK "DB_Global"
{ S7_Optimized_Access := 'TRUE' }
VERSION : 0.1
NON_RETAIN
   VAR
      Counter : DInt;   // 计数
   END_VAR

BEGIN

END_DATA_BLOCK

ORGANIZATION_BLOCK "Main"
BEGIN
END_ORGANIZATION_BLOCK
'''

CODESYS_XML = '''<?xml version="1.0" encoding="utf-8"?>
<project xmlns="http://www.plcopen.org/xml/tc6_0200">
  <fileHeader companyName="x" productName="CODESYS" productVersion="3.5.18" creationDateTime="2026-01-01T00:00:00" />
  <contentHeader name="lib"><coordinateInfo><fbd><scaling x="1" y="1" /></fbd><ld><scaling x="1" y="1" /></ld><sfc><scaling x="1" y="1" /></sfc></coordinateInfo></contentHeader>
  <types>
    <dataTypes />
    <pous>
      <pou name="FB_Heater" pouType="functionBlock">
        <interface>
          <inputVars>
            <variable name="Enable"><type><BOOL /></type><documentation><xhtml xmlns="http://www.w3.org/1999/xhtml">允许</xhtml></documentation></variable>
            <variable name="Sp"><type><REAL /></type><initialValue><simpleValue value="60.0" /></initialValue></variable>
          </inputVars>
          <outputVars>
            <variable name="Out"><type><array><dimension lower="0" upper="1" /><baseType><BOOL /></baseType></array></type></variable>
          </outputVars>
          <localVars>
            <variable name="t"><type><derived name="TON" /></type></variable>
          </localVars>
        </interface>
        <body><ST><xhtml xmlns="http://www.w3.org/1999/xhtml">t(IN := Enable, PT := T#1S);
Out[0] := t.Q;</xhtml></ST></body>
        <addData><data name="http://www.3s-software.com/plcopenxml/method" handleUnknown="implementation"><Method name="M1" /></data></addData>
      </pou>
      <pou name="FB_Ladder" pouType="functionBlock">
        <interface />
        <body><LD /></body>
      </pou>
      <pou name="PLC_PRG" pouType="program"><interface /><body><ST><xhtml xmlns="http://www.w3.org/1999/xhtml" /></ST></body></pou>
    </pous>
  </types>
  <instances><configurations /></instances>
  <addData>
    <data name="http://www.3s-software.com/plcopenxml/globalvars" handleUnknown="implementation">
      <globalVars name="GVL_Io">
        <variable name="gStart"><type><BOOL /></type></variable>
      </globalVars>
    </data>
  </addData>
</project>
'''


class ParseTests(unittest.TestCase):
    def test_starter_blocks_parse_on_both_platforms_with_matching_interfaces(self):
        for scl in sorted((DEFAULTS / 'tia').iterdir()):
            tia, failures = parse_text(scl.read_text(encoding='utf-8'), 'tia')
            self.assertEqual(failures, [], scl.name)
            st = DEFAULTS / 'codesys' / (scl.stem + '.st')
            codesys, failures = parse_text(st.read_text(encoding='utf-8'), 'codesys')
            self.assertEqual(failures, [], st.name)
            a, b = tia[0], codesys[0]
            self.assertEqual((a.name, a.kind), (b.name, b.kind))
            self.assertEqual([(m.section, m.name) for m in a.interface], [(m.section, m.name) for m in b.interface], scl.name)
            self.assertEqual((a.version, b.title), ('1.1' if a.name == 'FB_Valve2Pos' else '1.0', a.title), scl.name)

    def test_scl_file_with_several_blocks(self):
        blocks, failures = parse_text(MIXED_SCL, 'tia')
        by = {b.name: b for b in blocks}
        self.assertEqual(list(by), ['UDT_Recipe', 'FB_Mixer', 'IDB_Mixer1', 'DB_Global'])
        self.assertEqual([(f.name, f.message[:3]) for f in failures], [('Main', '组织块')])
        udt = by['UDT_Recipe']
        self.assertEqual([(m.name, m.type, m.default, m.comment) for m in udt.interface],
                         [('Name', 'String[20]', "'A;B'", '配方名，含分号'), ('Steps', 'Array[0..9] of Struct', '', '步骤')])
        fb = by['FB_Mixer']
        self.assertEqual((fb.title, fb.version), ('搅拌机', '2.3'))
        self.assertEqual([(m.section, m.name) for m in fb.interface],
                         [('Input', 'Start'), ('Input', 'Recipe'), ('Output', 'Busy'), ('Static', 'motor'), ('Static', 'speeds'), ('Static', 'MAX_STEPS')])
        self.assertTrue(fb.interface[-1].constant)
        self.assertEqual(fb.interface[4].default, '[3(0.0)]')
        self.assertIn('FB_MotorDol', fb.refs)
        self.assertEqual(fb.quoted_refs, {'UDT_Recipe', 'FB_MotorDol', 'FC_Helper'})
        self.assertIn('#Busy := "FC_Helper"(x := 1);', fb.body)
        self.assertEqual(by['IDB_Mixer1'].instance_of, 'FB_Mixer')
        self.assertEqual([(m.section, m.name, m.comment) for m in by['DB_Global'].interface], [('Static', 'Counter', '计数')])

    def test_hash_ignores_version_line_and_whitespace(self):
        text = (DEFAULTS / 'tia' / 'FB_AlarmLatch.scl').read_text(encoding='utf-8')
        a = parse_text(text, 'tia')[0][0]
        b = parse_text(text.replace('VERSION : 1.0', 'VERSION : 9.9').replace('\n', '\r\n') + '\n\n', 'tia')[0][0]
        c = parse_text(text.replace('FB_AlarmLatch', 'FB_Other'), 'tia')[0][0]
        self.assertEqual(a.hash(), b.hash())
        self.assertNotEqual(a.hash(), c.hash())
        self.assertEqual(a.body_hash(), c.body_hash())

    def test_bad_names_and_empty_files_are_reported(self):
        _, failures = parse_text('FUNCTION_BLOCK "Motor Block"\nEND_FUNCTION_BLOCK\n', 'tia')
        self.assertIn('字母、数字和下划线', failures[0].message)
        _, failures = parse_text('just text', 'codesys')
        self.assertTrue(failures)

    def test_plcopen_import_and_round_trip(self):
        blocks, failures = parse_plcopen(CODESYS_XML)
        self.assertEqual(sorted((f.name, f.message[:2]) for f in failures), [('FB_Ladder', 'LD'), ('PLC_PRG', '程序')])
        by = {b.name: b for b in blocks}
        heater = by['FB_Heater']
        self.assertEqual([(m.section, m.name, m.type, m.default, m.comment) for m in heater.interface], [
            ('Input', 'Enable', 'BOOL', '', '允许'), ('Input', 'Sp', 'REAL', '60.0', ''),
            ('Output', 'Out', 'ARRAY[0..1] OF BOOL', '', ''), ('Static', 't', 'TON', '', '')])
        self.assertIn('Out[0] := t.Q;', heater.body)
        self.assertTrue(any('方法' in w for w in heater.warnings))
        self.assertEqual(by['GVL_Io'].kind, 'GVL')
        again, failures = parse_plcopen(render_plcopen(blocks, 'x'))
        self.assertEqual(failures, [])
        self.assertEqual([[m.as_dict() for m in b.interface] for b in again], [[m.as_dict() for m in b.interface] for b in blocks])

    def test_broken_xml(self):
        self.assertIn('XML', parse_plcopen('<project><pou')[1][0].message)


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.lib = Library(Path(self.temp.name) / 'library')
        self.lib.seed(DEFAULTS)

    def tearDown(self):
        self.temp.cleanup()

    def stage(self, *files):
        return self.lib.stage([{'name': n, 'text': t} for n, t in files])

    def test_seed_imports_starter_blocks_once(self):
        names = {b['name']: b for b in self.lib.list()}
        self.assertLessEqual({'UDT_Motor', 'FB_MotorDol', 'FB_Valve2Pos', 'FC_AnalogScale', 'FB_AlarmLatch', 'FB_Totalizer'}, set(names))
        self.assertEqual(len(names), 45)
        self.assertTrue(all(b['platforms'] == ['codesys', 'tia'] and b['builtin'] for b in names.values()))
        self.assertEqual(names['FB_MotorDol']['dependencies'], ['UDT_Motor'])
        self.assertEqual(names['FB_MotorDol']['category'], 'motor')
        self.assertIn('手自动', names['FB_MotorDol']['description'])
        self.lib.delete('FB_Totalizer')
        self.lib.seed(DEFAULTS)
        self.assertNotIn('FB_Totalizer', {b['name'] for b in self.lib.list()})

    def test_builtin_declarations_differ_in_more_than_case(self):
        for file in sorted(p for sub in ('tia', 'codesys') for p in (DEFAULTS / sub).iterdir()):
            for block in parse_text(file.read_text(encoding='utf-8-sig'), file.parent.name)[0]:
                names = [m.name.lower() for m in block.interface]
                self.assertEqual(len(names), len(set(names)), file)

    def test_update_corrects_the_shipped_valve_once(self):
        def faulty(platform, file):
            text = (DEFAULTS / platform / file).read_text(encoding='utf-8').replace('manHold', 'manOpen')
            return file, text.replace('VERSION : 1.1', 'VERSION : 1.0')
        library = Library(Path(self.temp.name) / 'old')
        files = [faulty('tia', 'FB_Valve2Pos.scl'), faulty('codesys', 'FB_Valve2Pos.st')]
        library.commit(library.stage([{'name': n, 'text': t} for n, t in files])['import_id'], [], builtin=True)
        library.update_meta('FB_Valve2Pos', None, '自己的说明', None, None)
        library.seed(DEFAULTS)
        block = library.get('FB_Valve2Pos')
        self.assertEqual((block['versions'], block['current'], block['description']), (['1.0', '1.1'], '1.1', '自己的说明'))
        self.assertTrue(all('manHold' in s and 'manOpen' not in s for s in block['sources'].values()))
        self.assertTrue(all('manOpen' in s for s in library.get('FB_Valve2Pos', '1.0')['sources'].values()))
        # Going back to 1.0 is the user's choice and stays.
        library.update_meta('FB_Valve2Pos', None, None, None, '1.0')
        library.seed(DEFAULTS)
        self.assertEqual((library.get('FB_Valve2Pos')['versions'], library.get('FB_Valve2Pos')['current']), (['1.0', '1.1'], '1.0'))

        # An edited block is the user's own and is left alone.
        edited = Library(Path(self.temp.name) / 'edited')
        edited.commit(edited.stage([{'name': n, 'text': t.replace('T#10S', 'T#20S')} for n, t in files])['import_id'], [], builtin=True)
        edited.seed(DEFAULTS)
        self.assertEqual(edited.get('FB_Valve2Pos')['versions'], ['1.0'])

    def test_duplicates_versions_platforms_and_conflicts(self):
        tia = (DEFAULTS / 'tia' / 'FB_AlarmLatch.scl').read_text(encoding='utf-8')
        changed = tia.replace('#Present := #delayTimer.Q;', '#Present := #delayTimer.Q AND #Cond;')
        st = 'FUNCTION_BLOCK FB_New\nVAR_INPUT\n\tA : BOOL;\nEND_VAR\nEND_FUNCTION_BLOCK\n'
        scl = 'FUNCTION_BLOCK "FB_New"\nVERSION : 0.1\n   VAR_INPUT\n      A : Bool;\n      B : Bool;\n   END_VAR\nBEGIN\nEND_FUNCTION_BLOCK\n'
        clash = 'FUNCTION "UDT_Motor" : Void\nBEGIN\nEND_FUNCTION\n'
        preview = self.stage(('a.scl', tia), ('b.scl', changed.replace('FB_AlarmLatch', 'fb_alarmlatch')), ('new.st', st), ('new.scl', scl), ('c.scl', clash))
        status = [(i['name'], i['status'], i['version']) for i in preview['items']]
        self.assertEqual(status, [('FB_AlarmLatch', 'duplicate', '1.0'), ('fb_alarmlatch', 'error', ''), ('FB_New', 'new', '1.0'),
                                  ('FB_New', 'new_platform', '1.0'), ('UDT_Motor', 'error', '')])
        self.assertTrue(any('接口' in w for w in preview['items'][3]['warnings']))
        self.assertIn('是 UDT', preview['items'][4]['message'])
        result = self.lib.commit(preview['import_id'], [])
        self.assertEqual((result['added'], result['platforms']), (1, 1))
        self.assertEqual(self.lib.get('FB_New')['platforms'].keys(), {'tia', 'codesys'})

        preview = self.stage(('b.scl', changed))
        self.assertEqual([(i['status'], i['version'], i['previous']) for i in preview['items']], [('new_version', '1.1', '1.0')])
        self.lib.commit(preview['import_id'], [])
        block = self.lib.get('FB_AlarmLatch')
        self.assertEqual((block['versions'], block['current']), (['1.0', '1.1'], '1.1'))
        self.assertIn('AND #Cond', block['sources']['tia'])
        self.assertEqual(block['sources']['codesys'], self.lib.get('FB_AlarmLatch', '1.0')['sources']['codesys'])
        self.lib.update_meta('FB_AlarmLatch', 'utils', '回退', ['报警'], '1.0')
        block = self.lib.get('FB_AlarmLatch')
        self.assertEqual((block['current'], block['category'], block['tags']), ('1.0', 'utils', ['报警']))
        with self.assertRaises(Exception):
            self.lib.commit(preview['import_id'], [])

    def test_skip_and_renamed_copy_warning(self):
        tia = (DEFAULTS / 'tia' / 'FB_AlarmLatch.scl').read_text(encoding='utf-8').replace('FB_AlarmLatch', 'FB_Alarm2')
        preview = self.stage(('x.scl', tia))
        self.assertTrue(any('FB_AlarmLatch' in w for w in preview['items'][0]['warnings']))
        result = self.lib.commit(preview['import_id'], [preview['items'][0]['id']])
        self.assertEqual(result['added'], 0)

    def test_export_orders_dependencies_and_reports_gaps(self):
        scl = 'FUNCTION_BLOCK "FB_Line"\nVERSION : 0.1\n   VAR\n      m : "FB_MotorDol";\n      v : "UDT_Missing";\n   END_VAR\nBEGIN\nEND_FUNCTION_BLOCK\n'
        self.lib.commit(self.stage(('line.scl', scl))['import_id'], [])
        folder = Path(self.temp.name) / 'out'
        result = self.lib.export(['FB_Line'], 'tia', True, folder / 'tia')
        self.assertEqual(result['order'], ['UDT_Motor', 'FB_MotorDol', 'FB_Line'])
        self.assertEqual(result['unresolved'], ['UDT_Missing'])
        self.assertEqual([Path(f).name for f in result['files']], ['UDT_Motor.udt', 'FB_MotorDol.scl', 'FB_Line.scl', '导入顺序.txt'])
        self.assertTrue(Path(result['files'][0]).read_bytes().startswith(b'\xef\xbb\xbf'))
        result = self.lib.export(['FB_Line'], 'codesys', True, folder / 'codesys')
        self.assertEqual((result['order'], result['missing']), (['UDT_Motor', 'FB_MotorDol'], ['FB_Line']))
        blocks, failures = parse_plcopen(Path(result['files'][0]).read_text(encoding='utf-8'))
        self.assertEqual((failures, [b.name for b in blocks]), ([], ['UDT_Motor', 'FB_MotorDol']))
        deleted = self.lib.delete('UDT_Motor')
        self.assertEqual(deleted['used_by'], ['FB_MotorDol'])
        self.assertEqual(self.lib.get('FB_MotorDol')['missing'], ['UDT_Motor'])


class LibraryRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = {k: os.environ.get(k) for k in ('PLC_STUDIO_DATA', 'PLC_STUDIO_WORK')}
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(routes.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        routes._library = None
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.temp.cleanup()

    def test_update_adds_new_builtin_blocks_once(self):
        blocks = {b['name']: b for b in self.client.get('/api/plc/library/blocks').json()['blocks']}
        self.assertEqual(sorted(blocks['FB_PID']['platforms']), ['codesys', 'tia'])
        self.assertIn('未编译', blocks['FB_PID']['tags'])
        self.assertTrue(all(b['builtin'] and b['description'] and b['title'] or b['kind'] == 'UDT' for b in blocks.values()))
        library = routes.library()
        # A library from before: six starters, one of them deleted, and an own block named like a new one.
        index = library.load_index()
        own = {**index['blocks']['FB_PID'], 'builtin': False, 'description': '自己的 PID'}
        old = {n: index['blocks'][n] for n in ('UDT_Motor', 'FB_MotorDol', 'FB_Valve2Pos', 'FC_AnalogScale', 'FB_AlarmLatch')}
        library.save_index({'blocks': {**old, 'FB_PID': own}})
        library.seed(routes.DEFAULTS)
        after = library.load_index()
        self.assertEqual(after['blocks']['FB_PID'], own)
        self.assertNotIn('FB_Totalizer', after['blocks'])
        self.assertEqual(len(after['blocks']), 44)
        library.delete('FB_PWM')
        library.seed(routes.DEFAULTS)
        self.assertNotIn('FB_PWM', library.load_index()['blocks'])

    def test_builtin_codesys_export_keeps_every_declaration(self):
        names = [b['name'] for b in self.client.get('/api/plc/library/blocks').json()['blocks']]
        exported = self.client.post('/api/plc/library/exports', json={'names': names, 'platform': 'codesys'}).json()
        from backend.fblib.plcopen import parse_plcopen
        back = {}
        for path in exported['files']:
            if path.endswith('.xml'):
                found, failures = parse_plcopen(Path(path).read_text(encoding='utf-8'))
                self.assertEqual(failures, [])
                back.update({b.name: b for b in found})
        for name in names:
            before = parse_text(routes.library().get(name)['sources']['codesys'], 'codesys')[0][0]
            self.assertEqual([(m.section, m.name, m.type.upper().replace(' ', ''), m.default) for m in back[name].interface],
                             [(m.section, m.name, m.type.upper().replace(' ', ''), m.default) for m in before.interface], name)

    def test_routes(self):
        listing = self.client.get('/api/plc/library/blocks').json()
        self.assertEqual(len(listing['blocks']), 45)
        self.assertEqual(listing['categories']['motor'], '电机控制')
        self.assertEqual(self.client.get('/api/plc/library/blocks/nope').status_code, 404)
        preview = self.client.post('/api/plc/library/imports', json={'files': [{'name': 'lib.xml', 'text': CODESYS_XML}]}).json()
        self.assertEqual([i['status'] for i in preview['items']], ['new', 'new', 'error', 'error'])
        result = self.client.post(f"/api/plc/library/imports/{preview['import_id']}/commit", json={}).json()
        self.assertEqual(result['added'], 2)
        self.assertEqual(self.client.post('/api/plc/library/imports/zzz/commit', json={}).status_code, 409)
        meta = self.client.post('/api/plc/library/blocks/FB_Heater/meta', json={'category': 'pid', 'description': '加热'}).json()
        self.assertEqual((meta['category'], meta['description']), ('pid', '加热'))
        self.assertEqual(self.client.post('/api/plc/library/blocks/FB_Heater/meta', json={'category': 'x'}).status_code, 400)
        exported = self.client.post('/api/plc/library/exports', json={'names': ['FB_Heater'], 'platform': 'codesys'}).json()
        self.assertTrue(exported['files'][0].endswith('FB_Heater.xml'))
        self.assertEqual(self.client.post('/api/plc/library/exports', json={'names': ['FB_Heater'], 'platform': 'tia'}).status_code, 400)
        self.assertEqual(self.client.delete('/api/plc/library/blocks/FB_Heater').status_code, 200)
        index = json.loads((plc.PLC_ROOT / 'library' / 'index.json').read_text(encoding='utf-8'))
        self.assertNotIn('FB_Heater', index['blocks'])


class LibraryMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_block_tools_are_read_only(self):
        from mcp import Client
        from backend.hmi_client import HmiClient
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient(standalone=True))) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertTrue(tools['plc_list_blocks'].annotations.read_only_hint)
            self.assertTrue(tools['plc_get_block'].annotations.read_only_hint)
            bad = await client.call_tool('plc_get_block', {'name': '../x'})
            self.assertTrue(bad.is_error)


if __name__ == '__main__':
    unittest.main()
