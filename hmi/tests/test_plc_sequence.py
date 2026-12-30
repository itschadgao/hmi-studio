"""Step sequences: shared structural cases, routes and the MCP tools."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend import plc, sequence_engine, sequences, station_merge
from tests.test_plc_writes import RoutedClient, with_mcp

CASES = json.loads((Path(__file__).resolve().parent / 'fixtures' / 'sequence_cases.json').read_text(encoding='utf-8'))['cases']
SEQ = CASES[0]['sequence']


class SequenceEngineTests(unittest.TestCase):
    def test_matches_the_shared_cases(self):
        """The same fixture runs through app/desktop/src/plc/sequence/engine.ts in sequenceEngine.spec.ts."""
        for case in CASES:
            with self.subTest(case['name']):
                data = sequences.Sequence.model_validate(case['sequence']).dump()
                self.assertEqual([i['kind'] for i in sequence_engine.check(data)['issues']], case['kinds'])

    def test_identifiers_skip_literals(self):
        self.assertEqual(sequence_engine.identifiers('StepTime >= T#1M30S AND NOT Ok1 OR P > 2.5E3'), ['StepTime', 'Ok1', 'P'])
        result = sequence_engine.check(CASES[1]['sequence'])
        self.assertEqual(result['errors'], 6)
        self.assertIn('“Ghost”未定义', next(i['text'] for i in result['issues'] if i['kind'] == 'unknown'))
        self.assertEqual(sorted(result['reachable']), ['s1', 's2', 's3'])

    def test_rule_problems_say_what_to_change(self):
        seq = next(c['sequence'] for c in CASES if c['name'] == 'rules-broken')
        texts = [i['text'] for i in sequence_engine.check(seq)['issues'] if i['kind'] == 'conflict']
        self.assertEqual(texts[0], '重复写输出：「运行」同时由常驻逻辑第 5 条和第 6 条写入，后执行的会覆盖前面的。请只留一处')
        self.assertIn('常驻逻辑第 7 条和步 10 初始 写入', texts[1])

    def test_rules_make_a_station_program(self):
        self.assertTrue(station_merge._plain({'steps': SEQ['steps'][:1]}))
        self.assertFalse(station_merge._plain({'steps': SEQ['steps'][:1], 'rules': [{'id': 'r1'}]}))


class SequenceRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(sequences.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/sequences').json()['sequences'], [])
        created = self.client.post('/api/plc/sequences', json=SEQ)
        self.assertEqual(created.status_code, 200, created.text)
        sid = created.json()['id']
        self.assertEqual(created.json()['transitions'][0]['from'], 's1')
        listed = self.client.get('/api/plc/sequences').json()['sequences']
        self.assertEqual((listed[0]['steps'], listed[0]['transitions'], listed[0]['errors']), (2, 2, 0))
        saved = self.client.post(f'/api/plc/sequences/{sid}', json={**SEQ, 'initial': ''}).json()
        self.assertEqual((saved['created_at'], saved['initial']), (created.json()['created_at'], 's1'))
        self.assertEqual(self.client.get(f'/api/plc/sequences/{sid}/check').json()['issues'], [])
        exported = self.client.post(f'/api/plc/sequences/{sid}/exports', json={'filename': 'FB_Q.csv', 'content': '步号\r\n'}).json()
        self.assertTrue(Path(exported['file']).read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertEqual(self.client.delete(f'/api/plc/sequences/{sid}').json(), {'deleted': sid})
        self.assertEqual(self.client.get(f'/api/plc/sequences/{sid}').status_code, 404)
        self.assertEqual(len(list((plc.PLC_ROOT / 'sequences' / '.trash').glob('*.json'))), 1)

    def test_logic_belongs_to_a_plc_project(self):
        owner, other = 'a' * 12, 'b' * 12
        with mock.patch.object(plc, 'project_dir', side_effect=self.known(owner, other)):
            created = self.client.post('/api/plc/sequences', json={**SEQ, 'plcId': owner}).json()
            path = f'/api/plc/sequences/{created["id"]}'
            # An editor that does not send the owner keeps it.
            self.assertEqual(self.client.post(path, json=SEQ).json()['plcId'], owner)
            before = self.client.get(path).json()
            moved = self.client.post(path + '/project', json={'plcId': other})
            self.assertEqual((moved.status_code, moved.json()['plcId']), (200, other))
            self.assertEqual(self.client.get(path).json(), {**before, 'plcId': other})
            self.assertEqual(self.client.post(path + '/project', json={'plcId': 'c' * 12}).status_code, 404)
            self.assertEqual(self.client.post('/api/plc/sequences', json={**SEQ, 'plcId': 'c' * 12}).status_code, 404)
        # The project was deleted meanwhile. The logic stays usable.
        self.assertEqual(self.client.post(path, json={**SEQ, 'plcId': other}).status_code, 200)
        self.assertEqual(self.client.get('/api/plc/sequences').json()['sequences'][0]['plcId'], other)

    def test_smart_logic_exports_tables_only(self):
        owner = 'd' * 12
        store = Path(self.temp.name) / 'project'
        patched = mock.patch.object(plc, 'store_root', lambda: store)
        patched.start()
        self.addCleanup(patched.stop)
        plc.write_project(plc.projects_dir() / owner, {'id': owner, 'name': '泵站', 'platform': 's7_200_smart'})
        sid = self.client.post('/api/plc/sequences', json={**SEQ, 'plcId': owner}).json()['id']
        export = lambda name: self.client.post(f'/api/plc/sequences/{sid}/exports', json={'filename': name, 'content': 'x'})
        self.assertEqual(export('FB_Pump.scl').status_code, 409)
        self.assertEqual(export('FB_Pump.st').status_code, 409)
        self.assertEqual(export('steps.csv').status_code, 200)

    @staticmethod
    def known(*ids):
        def find(pid):
            if pid not in ids:
                raise HTTPException(404, 'PLC 工程不存在或已删除')
        return find

    def test_signal_table_becomes_logic_when_it_is_programmed(self):
        table = {**SEQ, 'steps': SEQ['steps'][:1], 'transitions': [], 'signals': True}
        table['steps'] = [{**table['steps'][0], 'actions': []}]
        sid = self.client.post('/api/plc/sequences', json=table).json()['id']
        row = self.client.get('/api/plc/sequences').json()['sequences'][0]
        self.assertEqual((row['signals'], row['empty']), (True, True))
        self.client.post(f'/api/plc/sequences/{sid}', json=SEQ).raise_for_status()
        row = self.client.get('/api/plc/sequences').json()['sequences'][0]
        self.assertEqual((row['signals'], row['empty']), (False, False))

    def test_validation(self):
        dup = {**SEQ, 'steps': SEQ['steps'] + [SEQ['steps'][0]]}
        self.assertEqual(self.client.post('/api/plc/sequences/check', json=dup).status_code, 422)
        self.assertEqual(self.client.post('/api/plc/sequences/check', json={**SEQ, 'steps': []}).status_code, 422)
        bad = {**SEQ, 'steps': [{**SEQ['steps'][0], 'no': 0}]}
        self.assertEqual(self.client.post('/api/plc/sequences/check', json=bad).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/sequences/../../x').status_code, 404)
        checked = self.client.post('/api/plc/sequences/check', json=CASES[1]['sequence']).json()
        self.assertEqual(checked['check']['errors'], 6)


class SequenceToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(sequences.router)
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
        self.assertFalse(tools['plc_save_sequence'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_sequence'].annotations.read_only_hint)
        checked = await self.call('plc_save_sequence', {'sequence_data': CASES[1]['sequence']})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['check']['errors'], 6)
        self.assertEqual((await self.call('plc_list_sequences', {}))['sequences'], [])
        saved = await self.call('plc_save_sequence', {'sequence_data': SEQ, 'dry_run': False})
        read = await self.call('plc_get_sequence', {'sequence': saved['id']})
        self.assertEqual((read['sequence']['name'], read['check']['errors']), ('q', 0))
        self.assertTrue((await self.mcp.call_tool('plc_get_sequence', {'sequence': 'x'})).is_error)
        self.assertEqual(read['sequence']['rules'], [])
        rules = next(c['sequence'] for c in CASES if c['name'] == 'rules-only')
        saved = await self.call('plc_save_sequence', {'sequence_data': rules, 'dry_run': False})
        self.assertEqual(saved['check']['errors'], 0)
        self.assertEqual((await self.call('plc_get_sequence', {'sequence': saved['id']}))['sequence']['rules'], rules['rules'])
        listed = next(row for row in (await self.call('plc_list_sequences', {}))['sequences'] if row['id'] == saved['id'])
        self.assertEqual((listed['rules'], listed['steps']), (2, 1))


if __name__ == '__main__':
    unittest.main()
