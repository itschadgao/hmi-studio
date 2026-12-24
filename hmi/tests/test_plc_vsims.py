"""Virtual commissioning configuration, report and MCP integration."""
import copy
import json
import struct
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch as mock_patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from backend import cams, plc, sequences, vsim_scene, vsims, vsim_validation
from tests.test_plc_writes import RoutedClient, with_mcp

_HMI = Path(__file__).resolve().parents[1]
_SAMPLE = _HMI / 'plc_defaults' / 'vsim' / 'pick_place'
_FILLING = _SAMPLE.with_name('filling')
_FLYING_SAW = _SAMPLE.with_name('flying_saw')
_LABELING = _SAMPLE.with_name('labeling')
CONFIG = json.loads((_SAMPLE / 'vsim.json').read_text(encoding='utf-8'))
SEQ = json.loads((_SAMPLE / 'sequence.json').read_text(encoding='utf-8'))
CASES = json.loads((Path(__file__).parent / 'fixtures' / 'vsim_cases.json').read_text(encoding='utf-8'))


def patch(body, path, value):
    keys = path.split('.')
    for key in keys[:-1]:
        body = body[int(key)] if isinstance(body, list) else body[key]
    body[int(keys[-1]) if isinstance(body, list) else keys[-1]] = value


def glb_fixture(path, **fields):
    body = json.dumps({"asset": {"version": "2.0"}, **fields}, ensure_ascii=False).encode()
    padded = body + b" " * (-len(body) % 4)
    path.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 20 + len(padded), len(padded), b"JSON") + padded)
    return path


def fake_report(sid):
    normal = {'name': '正常', 'outcome': 'passed', 'passed': True, 't': 10000, 'cycles': 10, 'stepNo': 10, 'step': 's10',
              'cycleMs': 1000, 'stop': 'cycles', 'waiting': [], 'issues': []}
    return {
        'name': '=1+2', 'sequenceName': SEQ['name'], 'sequenceId': sid, 'scanMs': 10, 'seed': 39,
        'baseline': normal,
        'timing': {'cycle': {'count': 10, 'min': 1000, 'max': 1000, 'mean': 1000}, 'hourly': 3600, 'steps': [
            {'id': 's10', 'no': 10, 'name': '等候来料', 'count': 10, 'mean': 200, 'min': 170, 'max': 210,
             'reason': {'variables': ['X_FeedAtPick'], 'devices': ['Feed'], 'condition': 'X_FeedAtPick'}},
        ], 'cycles': [], 'bottlenecks': []},
        'scenarios': [{**normal, 'id': 'clamp_switch', 'name': '夹紧到位开关失效', 'outcome': 'alarm', 'step': 's30', 'stepNo': 30,
                       'cycles': 0, 'cycleMs': 0, 'stop': 'fault', 't': 1500, 'issues': [
                         {'t': 1500, 'level': 'error', 'kind': 'timeout', 'text': '等待超时', 'step': 's30', 'stepNo': 30}]}],
        'coverage': {'steps': ['s10', 's30'], 'transitions': ['t1'], 'missedSteps': ['s900'], 'missedTransitions': ['t2']},
        'stepLabels': {'s10': '10 等候来料', 's30': '30 夹紧工件', 's900': '900 来料超时报警'},
        'transitionLabels': {'t2': '10 → 900'}, 'devices': CONFIG['devices'], 'traceDropped': 0,
    }


class SharedChecks(unittest.TestCase):
    def test_checks_match_desktop_fixtures(self):
        for case in CASES:
            with self.subTest(case['name']):
                body = copy.deepcopy(CONFIG)
                for path, value in case['edits']:
                    patch(body, path, value)
                config = vsim_validation.VSim.model_validate(body)
                checked = vsim_validation.check(config, SEQ)
                self.assertEqual([[i['kind'], i['path']] for i in checked['issues']], case['issues'])

    def test_values_in_seconds_only_warn(self):
        body = copy.deepcopy(CONFIG)
        patch(body, 'devices.1.params.tExtend', 0.25)
        checked = vsim_validation.check(vsim_validation.VSim.model_validate(body), SEQ)
        self.assertEqual((checked['errors'], checked['warnings']), (0, 1))
        self.assertIn('毫秒', checked['issues'][0]['text'])
        patch(body, 'devices.1.params.tExtend', 10)
        self.assertEqual(vsim_validation.check(vsim_validation.VSim.model_validate(body), SEQ)['issues'], [])

    def test_schema_states_units(self):
        fields = vsim_validation.VSim.model_json_schema()['$defs']
        self.assertIn('毫秒', fields['CylinderParams']['properties']['tExtend']['description'])
        self.assertIn('mm/s', fields['BeltParams']['properties']['speed']['description'])
        self.assertIn('不良率', fields['Defect']['properties']['rate']['description'])

    def test_invalid_extended_expressions(self):
        for src in ['Cyl.pos.extra', 'OR TRUE', '(TRUE FALSE)', 'T#1.2', '(TRUE OR FALSE', '2 && 1', 'A NOT B']:
            with self.subTest(src):
                with self.assertRaises(ValueError):
                    vsim_validation.expression_references(src)


class RouteFixture:
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(cams.router)
        app.include_router(sequences.router)
        app.include_router(vsims.router)
        self.client = TestClient(app)
        self.routed = RoutedClient(self.client)
        self.sid = self.client.post('/api/plc/sequences', json=SEQ).json()['id']
        self.config = {**CONFIG, 'sequenceId': self.sid}

    def tearDown(self):
        self.client.close()
        plc.PLC_ROOT = self.old_root
        self.temp.cleanup()

    def _create(self):
        result = self.client.post('/api/plc/vsims', json=self.config)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()['id']

    def filling_config(self):
        return self.process_config(_FILLING)

    def process_config(self, folder):
        sequence = json.loads((folder / 'sequence.json').read_text(encoding='utf-8'))
        created = self.client.post('/api/plc/sequences', json=sequence)
        self.assertEqual(created.status_code, 200, created.text)
        config = json.loads((folder / 'vsim.json').read_text(encoding='utf-8'))
        config['sequenceId'] = created.json()['id']
        return config


class VSimRouteTests(RouteFixture, unittest.TestCase):
    def test_signal_tables_leave_with_their_station_and_logic_stays(self):
        blank = {'name': '信号', 'variables': SEQ['variables'], 'steps': [{'id': 's1', 'no': 10, 'name': '初始'}]}
        listed = lambda: {row['id']: row['signals'] for row in self.client.get('/api/plc/sequences').json()['sequences']}
        old = self.client.post('/api/plc/sequences', json=blank).json()['id']
        table = self.client.post('/api/plc/sequences', json={**blank, 'signals': True}).json()['id']
        logic = self.client.post('/api/plc/sequences', json=SEQ).json()['id']
        config = {**copy.deepcopy(CONFIG), 'faults': []}
        vid = self.client.post('/api/plc/vsims', json={**config, 'sequenceId': old}).json()['id']
        self.assertIsNone(listed()[old])
        # An empty sequence of an earlier version was never a program, so it is marked once the station uses real logic.
        self.client.post('/api/plc/vsims/' + vid, json={**config, 'sequenceId': logic}).raise_for_status()
        self.assertEqual((listed()[old], listed()[logic]), (True, None))
        self.client.delete('/api/plc/vsims/' + vid).raise_for_status()
        self.assertIn(logic, listed())
        vid = self.client.post('/api/plc/vsims', json={**config, 'sequenceId': table}).json()['id']
        self.client.delete('/api/plc/vsims/' + vid).raise_for_status()
        self.assertNotIn(table, listed())

    def test_find_references_with_the_latest_report_verdict(self):
        passed, failed, unrun = (self._create() for _ in range(3))
        other = self.client.post('/api/plc/sequences', json=SEQ).json()['id']
        unrelated = self.client.post('/api/plc/vsims', json={**self.config, 'sequenceId': other}).json()['id']
        report = fake_report(self.sid)
        self.client.post(f'/api/plc/vsims/{passed}/report', json=report).raise_for_status()
        report['scenarios'][0]['passed'] = False
        self.client.post(f'/api/plc/vsims/{failed}/report', json=report).raise_for_status()

        endpoint = '/api/plc/vsims'
        all_rows = self.client.get(endpoint).json()['vsims']
        self.assertEqual({row['id'] for row in all_rows}, {passed, failed, unrun, unrelated})
        self.assertTrue(all('reportVerdict' not in row for row in all_rows))
        rows = self.client.get(endpoint, params={'sequenceId': self.sid}).json()['vsims']
        self.assertEqual({row['id']: row['reportVerdict'] for row in rows}, {passed: 'passed', failed: 'issues', unrun: 'not_run'})
        self.assertEqual([row['updatedAt'] for row in rows], sorted((row['updatedAt'] for row in rows), reverse=True))
        self.assertTrue(all(row['sequenceId'] == self.sid and row['sequenceName'] == SEQ['name'] for row in rows))
        self.assertEqual(self.client.get(endpoint, params={'sequenceId': self.sid + '0'}).status_code, 422)
        self.assertEqual(self.client.get(endpoint, params={'sequenceId': '123456789012'}).json()['vsims'], [])

        self.client.delete(f'/api/plc/sequences/{self.sid}').raise_for_status()
        self.assertEqual(self.client.get(f'/api/plc/sequences/{self.sid}').status_code, 404)
        self.assertEqual(len(list((plc.PLC_ROOT / 'sequences' / '.trash').glob(f'{self.sid}-*.json'))), 1)
        orphaned = self.client.get(endpoint, params={'sequenceId': self.sid}).json()['vsims']
        self.assertEqual({row['id'] for row in orphaned}, {passed, failed, unrun})
        self.assertTrue(all(row['sequenceName'] == '' for row in orphaned))
        self.assertGreater(self.client.get(f'{endpoint}/{passed}?include_check=true').json()['check']['errors'], 0)

    def test_rejects_previous_report_after_saving_sequence_twice_within_one_second(self):
        vid = self._create()
        endpoint = f'/api/plc/sequences/{self.sid}'
        clock = datetime(2026, 12, 11, 10, 0)
        with mock_patch.object(sequences, 'datetime') as date:
            date.now.side_effect = [clock.replace(microsecond=100), clock.replace(microsecond=200)]
            before = self.client.post(endpoint, json=SEQ).json()['updated_at']
            after = self.client.post(endpoint, json={**SEQ, 'description': '已调整条件'}).json()['updated_at']
        self.assertNotEqual(before, after)
        report = fake_report(self.sid)
        report_endpoint = f'/api/plc/vsims/{vid}/report'
        self.assertEqual(self.client.post(report_endpoint, json={**report, 'sequenceUpdatedAt': before}).status_code, 409)
        self.client.post(report_endpoint, json={**report, 'sequenceUpdatedAt': after}).raise_for_status()

    def test_labeling_scene_and_device_validation(self):
        body = self.process_config(_LABELING)
        response = self.client.post('/api/plc/vsims?sample=labeling', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        self.assertIn({'name': 'Bottle_Label', 'role': 'label'}, saved['sceneInfo']['nodes'])
        self.assertFalse(any(row['node'] == 'Bottle_Label' for row in saved['scene']['bindings']))
        reel = next(row for row in saved['scene']['bindings'] if row['node'] == 'Head_LabelReel')
        self.assertEqual((reel['device'], reel['role'], reel['axis'], reel['motion']), ('Head', 'spin', 'Y', 'rotate'))
        self.assertEqual(saved['devices'][1]['params']['speed'], {'follow': 1})
        self.assertEqual(saved['scene']['camera'], body['scene']['camera'])
        self.assertEqual(saved['faults'][0]['kind'], 'no_label')
        self.assertEqual(self.client.get('/api/plc/vsims/' + saved['id'] + '/scene.glb').content,
                         (_LABELING / 'scene.glb').read_bytes())

        bad = copy.deepcopy(body)
        bad['devices'][1]['params'].update(conveyor='Head', speed={'fixed': -1}, stock=-1, speedTol=101)
        bad['faults'][0]['target'] = 'Feed'
        bad['faults'][1]['factor'] = .8
        issues = self.client.post('/api/plc/vsims/check', json=bad).json()['check']['issues']
        self.assertEqual({row['path'] for row in issues}, {
            'devices.Head.params.conveyor', 'devices.Head.params.speed',
            'devices.Head.params.stock', 'devices.Head.params.speedTol',
            'faults.stock_empty.target', 'faults.slow_label.factor',
        })
        bad['devices'][1]['params']['speed'] = {'follow': 1, 'fixed': 100}
        self.assertIsNone(self.client.post('/api/plc/vsims/check', json=bad).json()['config'])

    def test_labeling_workbook_includes_wasted_labels_and_the_builtin_speed_rule(self):
        config = self.process_config(_LABELING)
        vid = self.client.post('/api/plc/vsims', json=config).json()['id']
        report = fake_report(config['sequenceId'])
        report['devices'] = config['devices']
        report['baseline']['issues'] = [
            {'t': 484, 'kind': 'label_miss', 'level': 'error', 'text': '剥标板下没有工件，标签作废',
             'step': 's30', 'stepNo': 30, 'device': 'Head'},
            {'t': 1589, 'kind': 'quality', 'level': 'error', 'text': 'P1 标签起皱或拉伸（滑差 26.45%）',
             'step': 's40', 'stepNo': 40, 'device': 'Head', 'part': 'P1'},
        ]
        report['baseline']['quality'] = {
            'produced': 1, 'qualified': 0, 'rejected': 0, 'falseRejected': 0,
            'rules': [{'id': 'builtin:label_speed', 'name': '标签速度匹配', 'failures': 1}], 'attributes': {},
            'rows': [{'part': 'P1', 't': 2122, 'exit': 'output', 'attrs': {'labeled': True, 'labelOffset': 10, 'labelSlip': 26.45},
                      'failed': ['builtin:label_speed']}],
        }
        response = self.client.post(f'/api/plc/vsims/{vid}/report/export', json=report)
        self.assertEqual(response.status_code, 200, response.text)
        book = load_workbook(response.json()['file'])
        try:
            self.assertEqual(book['问题']['D2'].value, '空出标')
            self.assertIn('标签起皱或拉伸', book['问题']['E3'].value)
            self.assertEqual(book['质量']['E2'].value, 'labeled = 是 · labelOffset = 10 · labelSlip = 26.45')
            self.assertEqual(book['质量']['F2'].value, '不合格：标签速度匹配')
            self.assertIn('剥标板位置 (mm)', [row[3] for row in book['设备参数'].values])
        finally:
            book.close()

    def test_flying_saw_scene_and_cam_snapshot_survive_library_edits(self):
        body = self.process_config(_FLYING_SAW)
        snapshot = body['devices'][1]['params']['coupling']['cam']
        library = self.client.post('/api/plc/cams', json=snapshot['profile'])
        self.assertEqual(library.status_code, 200, library.text)
        snapshot['id'] = library.json()['id']
        response = self.client.post('/api/plc/vsims?sample=flying-saw', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        binding = next(item for item in saved['scene']['bindings'] if item['role'] == 'spin')
        self.assertEqual((binding['device'], binding['axis'], binding['stroke'], binding['motion']), ('Saw', 'X', 360, 'rotate'))
        self.assertEqual(saved['scene']['camera'], body['scene']['camera'])
        self.assertFalse(saved['sceneInfo']['warnings'])
        endpoint = '/api/plc/vsims/' + saved['id'] + '?include_check=true'
        replaced = copy.deepcopy(snapshot['profile'])
        replaced['points'][2]['y'] = 110
        self.client.post('/api/plc/cams/' + snapshot['id'], json=replaced).raise_for_status()
        self.client.delete('/api/plc/cams/' + snapshot['id']).raise_for_status()
        config = self.client.get(endpoint).json()
        self.assertEqual(config['check']['errors'], 0)
        self.assertEqual(config['devices'][1], saved['devices'][1])

        bad = copy.deepcopy(body)
        bad['devices'][0]['params']['spawn']['outfeed'] = 'Material'
        bad['devices'][1]['params']['master'] = {'conveyor': 'Saw'}
        bad['devices'][2]['params']['cut'] = {'strip': 'Outfeed', 'carriage': 'Saw', 'at': 0}
        checked = self.client.post('/api/plc/vsims/check', json=bad).json()['check']
        self.assertEqual({i['path'] for i in checked['issues']}, {
            'devices.Material.params.spawn.outfeed', 'devices.Carriage.params.master.conveyor',
            'devices.Saw.params.cut.strip', 'devices.Saw.params.cut.carriage',
        })

    def test_filling_scene_preserves_validated_process_fields(self):
        body = self.filling_config()
        response = self.client.post('/api/plc/vsims?sample=filling', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result['quality'], body['quality'])
        bindings = {binding['node'] for binding in result['scene']['bindings']}
        self.assertTrue({'Head_Rod', 'Reject_Rod', 'Doser_sensor_full'} <= bindings)
        self.assertNotIn('Bottle_Liquid', bindings)
        self.assertIn({'name': 'Bottle_Liquid', 'role': 'fill_level'}, result['sceneInfo']['nodes'])
        self.assertEqual(self.client.get('/api/plc/vsims/' + result['id'] + '/scene.glb').content,
                         (_FILLING / 'scene.glb').read_bytes())

        bad = copy.deepcopy(body)
        doser = next(device for device in bad['devices'] if device['kind'] == 'doser')
        doser['params'].update(flow=-1, conveyor='Missing')
        bad['quality'][0]['expr'] = 'Part.unknown'
        checked = self.client.post('/api/plc/vsims/check', json=bad).json()['check']
        self.assertTrue({'devices.Doser.params.flow', 'devices.Doser.params.conveyor', 'quality.fill_amount.expr'} <=
                        {issue['path'] for issue in checked['issues']})

    def test_sorting_and_push_button_options_survive_saving(self):
        body = copy.deepcopy(self.process_config(_FILLING))
        pusher = next(d for d in body['devices'] if d['kind'] == 'cylinder' and d['params'].get('reject'))
        pusher['params']['reject']['use'] = 'sort'
        body['devices'].append({'kind': 'signal', 'id': 'StartButton', 'name': '启动按钮', 'input': '', 'params': {'mode': 'manual', 'release': 500}})
        saved = self.client.post('/api/plc/vsims/check', json=body).json()['config']['devices']
        self.assertEqual(next(d for d in saved if d['id'] == pusher['id'])['params']['reject']['use'], 'sort')
        self.assertEqual(saved[-1]['params'], {'mode': 'manual', 'release': 500})
        body['devices'][-1]['params']['release'] = 0
        issues = self.client.post('/api/plc/vsims/check', json=body).json()['check']['issues']
        self.assertIn('devices.StartButton.params.release', {issue['path'] for issue in issues})

    def test_filling_workbook_keeps_each_part_and_numeric_summary(self):
        endpoint = '/api/plc/vsims/' + self._create() + '/report'
        report = fake_report(self.sid)
        report['baseline']['quality'] = {
            'produced': 1, 'qualified': 0, 'rejected': 1, 'falseRejected': 0,
            'rules': [{'id': 'fill', 'name': '灌装量', 'failures': 1}],
            'attributes': {'fill': {'count': 1, 'min': 523.5, 'mean': 523.5, 'max': 523.5}},
            'rows': [{'part': 'P1', 't': 3900, 'exit': 'output', 'attrs': {'ok': True, 'fill': 523.5}, 'failed': ['fill']},
                     {'part': 'P2', 't': 4600, 'exit': 'reject', 'attrs': {'ok': False}, 'failed': []}],
        }
        result = self.client.post(endpoint + '/export', json=report)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.client.get(endpoint).json()['baseline']['quality'], report['baseline']['quality'])
        wb = load_workbook(result.json()['file'])
        try:
            sheet = wb['质量']
            self.assertEqual((sheet['B2'].value, sheet['D2'].value, sheet['F2'].value, sheet['G2'].value),
                             ('P1', '出料口', '不合格：灌装量', '灌装量'))
            self.assertIn('ok = 是', sheet['E2'].value)
            self.assertEqual(sheet['E3'].value, 'ok = 否')
            self.assertEqual((sheet['B3'].value, sheet['D3'].value), ('P2', '剔除'))
            self.assertEqual(sheet['G5'].value, 'fill 523.5 / 523.5 / 523.5')
        finally:
            wb.close()

    def test_sync_and_quality_summary_keeps_totals_after_truncation(self):
        endpoint = '/api/plc/vsims/' + self._create() + '/report'
        report = fake_report(self.sid)
        report['baseline']['issues'] = [
            {'t': 120, 'kind': 'sync', 'level': 'error', 'text': '锯切气缸与材料速度最大偏差 100.00%（0.120 s）',
             'step': 's30', 'stepNo': 30, 'device': 'Saw'},
        ]
        quality = {
            'produced': 10_001, 'qualified': 10_001, 'rejected': 0, 'falseRejected': 0,
            'rules': [], 'attributes': {'length': {'count': 10_001, 'min': 1000, 'mean': 1000, 'max': 1000}},
            'rows': [{'part': f'P{i}', 't': i, 'exit': 'output', 'attrs': {'length': 1000}, 'failed': []}
                     for i in range(1, 10_002)],
            'summary': '料头 1 段',
        }
        report['baseline']['quality'] = quality
        response = self.client.post(endpoint + '/export', json=report)
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get(endpoint).json()['baseline']['quality']
        self.assertEqual(saved['rows'][-1]['part'], 'P10000')
        self.assertEqual(len(saved['rows']), 10_000)
        self.assertEqual(saved['attributes']['length']['count'], 10_001)
        wb = load_workbook(response.json()['file'])
        try:
            self.assertEqual(wb['问题']['D2'].value, '追剪失步')
            self.assertEqual(wb['质量']['B10003'].value, 10_001)
            self.assertEqual(wb['质量']['H10003'].value, '料头 1 段 · 明细已截断')
        finally:
            wb.close()

    def test_routes_validate_save_list_and_move_to_trash(self):
        self.assertEqual(self.client.get('/api/plc/vsims').json()['vsims'], [])
        cid = self._create()
        endpoint = f'/api/plc/vsims/{cid}'
        self.assertRegex(cid, r'^[0-9a-f]{12}$')
        stored = plc.PLC_ROOT / 'vsims' / cid / 'vsim.json'
        self.assertTrue(stored.is_file())
        self.assertEqual(self.client.get(endpoint).json()['scene'], {'file': None, 'bindings': []})
        self.assertEqual(self.client.get(endpoint + '?include_check=true').json()['check']['errors'], 0)
        self.assertEqual(self.client.get('/api/plc/vsims').json()['vsims'][0]['sequenceName'], SEQ['name'])
        self.assertEqual(self.client.post(endpoint, json={**self.config, 'name': '试验台'}).json()['name'], '试验台')
        before = stored.read_bytes()
        self.assertEqual(self.client.post(endpoint, json={**self.config, 'scanMs': 0}).status_code, 422)
        self.assertEqual(stored.read_bytes(), before)
        self.assertEqual(self.client.get('/api/plc/vsims/xx').status_code, 404)
        self.assertEqual(self.client.get(endpoint + '/scene.glb').status_code, 404)
        self.assertEqual(self.client.delete(endpoint).json(), {'deleted': cid})
        self.assertFalse(stored.exists())
        self.assertEqual(len(list((plc.PLC_ROOT / 'vsims' / '.trash').glob(cid + '-*/vsim.json'))), 1)
        self.assertEqual(self.client.get('/api/plc/vsims').json()['vsims'], [])

    def test_check_without_side_effects_and_detect_missing_step_source(self):
        missing = self.client.post('/api/plc/vsims/check', json={**self.config, 'sequenceId': '001122334455'}).json()
        self.assertEqual(missing['check']['issues'][0]['path'], 'sequenceId')
        malformed = self.client.post('/api/plc/vsims/check', json={**self.config, 'devices': [{}]}).json()
        self.assertEqual(malformed['check']['errors'], 1)
        self.assertEqual(self.client.post('/api/plc/vsims/check', json=self.config).json()['check']['errors'], 0)
        self.assertFalse((plc.PLC_ROOT / 'vsims').exists())

    def test_rules_are_checked_with_the_station(self):
        rule = {'id': 'r1', 'output': 'Lamp', 'mode': 'direct', 'on': 'Extra', 'off': ''}
        sequence = {**SEQ, 'rules': [rule], 'variables': SEQ['variables'] + [
            {'name': 'Extra', 'type': 'Bool', 'dir': 'input'}, {'name': 'Lamp', 'type': 'Bool', 'dir': 'output'}]}
        self.assertEqual(self.client.post(f'/api/plc/sequences/{self.sid}', json=sequence).json()['rules'][0]['on'], 'Extra')
        check = lambda: self.client.post('/api/plc/vsims/check', json=self.config).json()['check']['issues']
        self.assertEqual([i['text'] for i in check()], ['常驻逻辑使用的输入“Extra”没有设备或信号来源'])
        rule['on'] = 'Part.Weight > 1'
        self.client.post(f'/api/plc/sequences/{self.sid}', json=sequence)
        self.assertIn('Part 属性只能用于工件光电条件和质量规则', [i['text'] for i in check()])

    def test_sample_is_copied_and_bound_automatically(self):
        response = self.client.post('/api/plc/vsims?sample=pick-place', json=self.config)
        self.assertEqual(response.status_code, 200, response.text)
        created = response.json()
        endpoint = '/api/plc/vsims/' + created['id']
        self.assertEqual(created['scene']['file'], 'scene.glb')
        bindings = {item['node']: item for item in created['scene']['bindings']}
        self.assertEqual(bindings['CylZ_Rod'], {
            'node': 'CylZ_Rod', 'device': 'CylZ', 'role': 'rod', 'axis': '-Y', 'stroke': .18, 'motion': 'translate',
        })
        self.assertEqual(bindings['Grip_Attach']['role'], 'attach')
        self.assertEqual(len(created['scene']['zones']), 8)
        gripper = next(zone for zone in created['scene']['zones'] if zone['node'] == 'Grip_Zone')
        self.assertEqual([link['name'] for link in gripper['chain']], ['CylX_Rod', 'CylZ_Rod', 'Grip_Body', 'Grip_Zone'])
        self.assertTrue(self.client.get('/api/plc/vsims').json()['vsims'][0]['hasScene'])
        self.assertEqual(self.client.get(endpoint).json()['sceneInfo']['revision'], created['sceneInfo']['revision'])
        binary = self.client.get(endpoint + '/scene.glb')
        self.assertEqual(binary.headers['content-type'], 'model/gltf-binary')
        self.assertEqual(binary.content, (_SAMPLE / 'scene.glb').read_bytes())

    def test_import_validates_glb_and_preserves_scene_on_failed_replacement(self):
        endpoint = '/api/plc/vsims/' + self._create()
        root = Path(self.temp.name)
        good = glb_fixture(root / 'ascii 和中文.glb', nodes=[
            {'name': 'Rod', 'extras': {'hmi_device': 'cylx', 'hmi_role': 'rod', 'hmi_axis': 'X', 'hmi_stroke': .35}},
            {'name': 'Unknown', 'extras': {'hmi_device': 'NeverConfigured', 'hmi_role': 'sensor'}},
            {'name': 'BadAxis', 'extras': {'hmi_device': 'CylZ', 'hmi_role': 'rod', 'hmi_axis': 'Q', 'hmi_stroke': .18}},
        ])
        self.assertEqual(self.client.post(endpoint + '/scene', json={'path': str(good)}, headers={'x-hmistudio-window': '0'}).status_code, 403)
        with mock_patch.object(vsim_scene, 'METRIC_SIZE', 1):
            imported = self.client.post(endpoint + '/scene', json={'path': str(good)})
        self.assertEqual(imported.status_code, 200, imported.text)
        stored = imported.json()
        self.assertEqual([row['device'] for row in stored['scene']['bindings']], ['CylX'])
        self.assertTrue(stored['sceneInfo']['warnings'])
        self.assertEqual(stored['sceneInfo']['nodes'][1]['suggested']['device'], 'NeverConfigured')
        self.assertIn('轴向无效', stored['sceneInfo']['nodes'][2]['problems'])
        before = self.client.get(endpoint + '/scene.glb').content
        duplicates = glb_fixture(root / 'duplicates.glb', nodes=[{'name': 'A'}, {'name': 'A'}])
        external = glb_fixture(root / 'external.glb', images=[{'uri': 'texture.png'}])
        bad = root / 'bad.glb'
        bad.write_bytes(b'not a scene')
        for path in ('relative.glb', str(bad), str(duplicates), str(external)):
            response = self.client.post(endpoint + '/scene', json={'path': path})
            self.assertEqual(response.status_code, 422, response.text)
            self.assertEqual(self.client.get(endpoint + '/scene.glb').content, before)
            self.assertEqual(self.client.get(endpoint).json()['scene'], stored['scene'])
        self.assertEqual(good.read_bytes(), before)

    def test_camera_bindings_and_legacy_saves_keep_the_binary(self):
        created = self.client.post('/api/plc/vsims?sample=pick-place', json=self.config).json()
        endpoint = '/api/plc/vsims/' + created['id']
        camera = {'position': [2, 3, 4], 'target': [0, 0, 0]}
        scene = {**created['scene'], 'camera': camera, 'bindings': created['scene']['bindings'][:-1]}
        saved = self.client.post(endpoint, json={**self.config, 'scene': scene})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['scene'], scene)
        self.assertEqual(saved.json()['updatedAt'], created['updatedAt'])
        replaced = self.client.post(endpoint, json={**self.config, 'name': '改名', 'scene': created['scene']},
                                    headers={'x-hmistudio-window': '0'}).json()
        self.assertEqual(replaced['scene'], scene)
        self.assertNotEqual(replaced['updatedAt'], created['updatedAt'])
        legacy = self.client.post(endpoint, json=self.config).json()
        self.assertEqual(legacy['scene'], scene)
        self.assertEqual(self.client.get(endpoint + '/scene.glb').content, (_SAMPLE / 'scene.glb').read_bytes())

    def test_save_from_an_outdated_version_is_refused(self):
        created = self.client.post('/api/plc/vsims', json=self.config).json()
        endpoint = '/api/plc/vsims/' + created['id']
        agent = self.client.post(endpoint, json={**self.config, 'name': 'Agent'}).json()
        old = self.client.post(endpoint, params={'base': created['updatedAt']}, json={**self.config, 'name': '窗口'})
        self.assertEqual(old.status_code, 409, old.text)
        self.assertEqual(self.client.get(endpoint).json()['name'], 'Agent')
        self.client.post(endpoint, params={'base': agent['updatedAt']}, json={**self.config, 'name': '窗口'}).raise_for_status()
        self.assertEqual(self.client.get(endpoint).json()['name'], '窗口')

    def test_new_export_of_the_same_assembly_keeps_manual_changes(self):
        endpoint = '/api/plc/vsims/' + self._create()
        design = 'abcdef012345'

        def export(name, origin, *nodes):
            return glb_fixture(Path(self.temp.name) / name, scene=0, scenes=[{'nodes': list(range(len(nodes))),
                               'extras': {'studioAssembly': origin}}], nodes=[
                {'name': node, 'extras': {'hmi_role': 'rod', 'hmi_device': device, 'hmi_axis': 'Y', 'hmi_stroke': stroke}}
                for node, device, stroke in nodes])

        def load(path):
            # Installs directly, as the assembly file itself is not part of this check.
            folder = plc.PLC_ROOT / 'vsims' / endpoint.rsplit('/', 1)[1]
            return vsims._install_scene(folder, path, self.client.get(endpoint).json() and
                                        json.loads((folder / 'vsim.json').read_text(encoding='utf-8')),
                                        assembly_id=vsim_scene.inspect_scene(path)['assemblyId'])

        first = load(export('one.glb', design, ('A', 'CylX', .1), ('B', 'CylZ', .1), ('C', 'CylX', .1)))
        rows = {row['node']: row for row in first['scene']['bindings']}
        self.assertEqual(set(rows), {'A', 'B', 'C'})
        listed, = self.client.get('/api/plc/vsims').json()['vsims']
        self.assertEqual(listed['assemblyId'], design)
        camera = {'position': [2, 3, 4], 'target': [0, 0, 0]}
        edited = {**first['scene'], 'camera': camera, 'bindings': [{**rows['A'], 'stroke': .33}, rows['B']]}
        self.assertEqual(self.client.post(endpoint, json={**self.config, 'scene': edited}).status_code, 200)

        again = load(export('two.glb', design, ('A', 'CylX', .2), ('B', 'CylZ', .2), ('C', 'CylX', .2), ('D', 'CylZ', .2)))
        self.assertEqual({row['node']: row['stroke'] for row in again['scene']['bindings']}, {'A': .33, 'B': .2, 'D': .2})
        self.assertEqual(again['scene']['camera'], camera)
        # Another assembly starts from its own bindings and view.
        other = load(export('three.glb', '012345abcdef', ('A', 'CylX', .2), ('C', 'CylX', .2)))
        self.assertEqual({row['node']: row['stroke'] for row in other['scene']['bindings']}, {'A': .2, 'C': .2})
        self.assertNotIn('camera', other['scene'])

    def test_zone_bounds_follow_glb_parent_transforms_and_keep_server_geometry(self):
        endpoint = '/api/plc/vsims/' + self._create()
        source = glb_fixture(Path(self.temp.name) / 'zones.glb', scene=0, scenes=[{'nodes': [0]}], nodes=[
            {'name': 'MovingRod', 'children': [1, 2], 'matrix': [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1],
             'extras': {'hmi_role': 'rod', 'hmi_device': 'CylZ', 'hmi_axis': '-Y', 'hmi_stroke': .18}},
            {'name': 'RodBox', 'mesh': 0, 'translation': [.1, 0, 0], 'extras': {'hmi_role': 'zone', 'hmi_ignore': 'Grip,  Feed'}},
            {'name': 'MissingMesh', 'extras': {'hmi_role': 'zone', 'hmi_device': 'CylZ'}},
        ], meshes=[{'primitives': [{'attributes': {'POSITION': 0}}]}],
            accessors=[{'count': 36, 'min': [-.01, -.02, -.03], 'max': [.01, .02, .03]}])
        imported = self.client.post(endpoint + '/scene', json={'path': str(source)})
        self.assertEqual(imported.status_code, 200, imported.text)
        config = imported.json()
        zone, = config['scene']['zones']
        self.assertEqual(zone['node'], 'RodBox')
        self.assertEqual(zone['device'], 'CylZ')
        self.assertEqual(zone['min'], [-.01, -.02, -.03])
        self.assertEqual(zone['max'], [.01, .02, .03])
        self.assertEqual(zone['ignore'], ['Grip', 'Feed'])
        parent, child = zone['chain']
        self.assertEqual(parent['position'], [1, 2, 3])
        self.assertAlmostEqual(parent['rotation'][2], 2 ** -.5)
        self.assertAlmostEqual(parent['rotation'][3], 2 ** -.5)
        self.assertEqual(child['position'], [.1, 0, 0])
        self.assertTrue(any('MissingMesh' in warning for warning in config['sceneInfo']['warnings']))
        persisted = plc.PLC_ROOT / 'vsims' / config['id'] / 'vsim.json'
        self.assertEqual(json.loads(persisted.read_text(encoding='utf-8'))['scene']['zones'], [zone])

        report = {**fake_report(self.sid), 'configUpdatedAt': config['updatedAt']}
        self.assertEqual(self.client.post(endpoint + '/report', json=report).status_code, 200)
        binding, *_ = config['scene']['bindings']
        edited = {**config['scene'], 'zones': [], 'bindings': [{**binding, 'stroke': .22}]}
        saved = self.client.post(endpoint, json={**config, 'scene': edited})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['scene']['zones'], [zone])
        self.assertNotEqual(saved.json()['updatedAt'], config['updatedAt'])
        self.assertEqual(self.client.post(endpoint + '/report', json=report).status_code, 409)

    def test_collision_details_are_saved_and_exported_at_the_center(self):
        endpoint = '/api/plc/vsims/' + self._create() + '/report'
        report = fake_report(self.sid)
        collision = {'nodes': ['Grip_Zone', 'Feed_Crossing_Zone'], 'devices': ['Grip', 'Feed'], 'position': [-.125, .598, .157]}
        report['baseline'].update(outcome='collision', passed=False, issues=[
            {'t': 1400, 'step': 's50', 'stepNo': 50, 'kind': 'collision', 'text': '夹爪与护栏区域重叠',
             'level': 'error', 'collision': collision},
        ])
        result = self.client.post(endpoint + '/export', json=report)
        self.assertEqual(result.status_code, 200, result.text)
        latest = self.client.get(endpoint).json()
        self.assertEqual(latest['baseline']['issues'][0]['collision'], collision)
        book = load_workbook(result.json()['file'])
        try:
            self.assertEqual(book['故障扫描']['B2'].value, '干涉')
            self.assertEqual(book['问题']['G2'].value, 'Grip_Zone × Feed_Crossing_Zone')
            self.assertEqual(book['问题']['H2'].value, '-0.125, 0.598, 0.157')
        finally:
            book.close()

    def test_report_json_xlsx_and_formula_content(self):
        endpoint = '/api/plc/vsims/' + self._create() + '/report'
        self.assertIsNone(self.client.get(endpoint).json())
        payload = fake_report(self.sid)
        written = self.client.post(endpoint, json=payload)
        self.assertEqual(written.status_code, 200, written.text)
        latest = self.client.get(endpoint).json()
        self.assertEqual(latest['scenarios'][0]['stepNo'], 30)
        self.assertEqual(latest['timing']['cycle']['count'], 10)
        self.assertEqual(self.client.post(endpoint, json={**payload, 'sequenceId': 'aabbcc112233'}).status_code, 409)
        self.assertEqual(self.client.get(endpoint).json(), latest)
        output = self.client.post(endpoint + '/export', json=payload)
        self.assertEqual(output.status_code, 200, output.text)
        path = Path(output.json()['file'])
        self.assertEqual(path.parent, plc.PLC_ROOT / 'exports' / 'vsims')
        wb = load_workbook(path)
        try:
            self.assertEqual(wb.sheetnames, ['概要', '问题', '故障扫描', '每步耗时', '覆盖率', '设备参数'])
            self.assertEqual((wb['概要']['B2'].value, wb['概要']['B2'].data_type), ('=1+2', 's'))
            self.assertEqual(wb['故障扫描']['B3'].value, '已报警')
            self.assertEqual(wb['每步耗时']['H2'].value, '进料输送带')
            self.assertEqual(wb['问题']['C2'].value, '30 夹紧工件')
            self.assertIn('未覆盖步', [r[0] for r in wb['覆盖率'].values])
        finally:
            wb.close()


class VSimToolTests(RouteFixture, unittest.IsolatedAsyncioTestCase):
    @with_mcp
    async def test_new_station_creates_its_signals_and_an_empty_sequence(self):
        body = {'name': '外部控制工站', 'devices': [{'id': 'Push', 'name': '推杆', 'kind': 'cylinder', 'extend': 'PushOut', 'extended': 'PushOutLs',
                'params': {'solenoid': 'single', 'stroke': 100, 'tExtend': 300, 'tRetract': 300, 'sensorBand': 0}}]}
        checked = await self.call('plc_save_vsim', {'config': body, 'create_signals': True})
        self.assertEqual(checked['check']['errors'], 0, checked)
        saved = await self.call('plc_save_vsim', {'config': body, 'create_signals': True, 'dry_run': False})
        self.assertEqual(saved['createdSignals'], ['PushOut', 'PushOutLs'])
        rows = self.client.get('/api/plc/sequences/' + saved['sequenceId']).json()['variables']
        self.assertEqual([(r['name'], r['dir'], r['type']) for r in rows], [('PushOut', 'output', 'Bool'), ('PushOutLs', 'input', 'Bool')])

    async def call(self, name, args):
        result = await self.mcp.call_tool(name, args)
        self.assertFalse(result.is_error, (name, result.content))
        return result.structured_content

    @with_mcp
    async def test_list_filters_by_sequence_and_stays_read_only(self):
        vid = self._create()
        other = self.client.post('/api/plc/sequences', json=SEQ).json()['id']
        self.client.post('/api/plc/vsims', json={**self.config, 'sequenceId': other}).raise_for_status()
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools['plc_list_vsims'].annotations.read_only_hint)
        rows = (await self.call('plc_list_vsims', {'sequence': self.sid}))['vsims']
        self.assertEqual([(row['id'], row['reportVerdict']) for row in rows], [(vid, 'not_run')])
        self.assertEqual(len((await self.call('plc_list_vsims', {}))['vsims']), 2)

    @with_mcp
    async def test_labeling_config_passes_mcp_dry_run(self):
        body = self.process_config(_LABELING)
        checked = await self.call('plc_save_vsim', {'config': body})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['check']['errors'], 0)
        self.assertEqual(checked['config']['devices'][1]['kind'], 'labeler')
        self.assertEqual(checked['config']['devices'][0]['params']['sensors'][1]['when'], 'Part.labeled')
        self.assertEqual(checked['config']['faults'][0]['kind'], 'no_label')
        self.assertEqual((await self.call('plc_list_vsims', {}))['vsims'], [])

    @with_mcp
    async def test_flying_saw_validates_through_mcp_dry_run(self):
        study = self.process_config(_FLYING_SAW)
        checked = await self.call('plc_save_vsim', {'config': study})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['check']['errors'], 0)
        self.assertEqual(checked['config']['devices'][0]['params']['spawn'], {'mode': 'strip', 'outfeed': 'Outfeed'})
        self.assertEqual(checked['config']['devices'][1]['params']['coupling']['cam']['profile']['unit'], 'mm')
        self.assertEqual((await self.call('plc_list_vsims', {}))['vsims'], [])

    @with_mcp
    async def test_filling_rules_and_faults_round_trip_through_mcp(self):
        body = self.filling_config()
        body['faults'].append({'id': 'defect', 'name': '全不合格', 'kind': 'defect_rate', 'target': 'Feed',
                               'expect': 'any', 'attr': 'ok', 'rate': 1})
        checked = await self.call('plc_save_vsim', {'config': body})
        self.assertEqual(checked['check']['errors'], 0)
        saved = await self.call('plc_save_vsim', {'config': body, 'dry_run': False})
        read = (await self.call('plc_get_vsim', {'vsim': saved['id']}))['vsim']
        self.assertEqual(read['quality'], body['quality'])
        self.assertEqual(read['devices'][0]['params']['spawn']['defects'], [{'attr': 'ok', 'rate': .22}])
        self.assertEqual(read['faults'][-1]['rate'], 1)
        doser = next(device for device in body['devices'] if device['kind'] == 'doser')
        doser['params']['flow'] = -1
        invalid = await self.call('plc_save_vsim', {'config': body})
        self.assertTrue(any(issue['path'] == 'devices.Doser.params.flow' for issue in invalid['check']['issues']))

    @with_mcp
    async def test_config_write_defaults_to_dry_run_and_report_is_read_only(self):
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertFalse(tools['plc_save_vsim'].annotations.read_only_hint)
        self.assertTrue(tools['plc_get_vsim_report'].annotations.read_only_hint)
        checked = await self.call('plc_save_vsim', {'config': self.config})
        self.assertTrue(checked['dry_run'])
        self.assertEqual(checked['check']['errors'], 0)
        self.assertEqual((await self.call('plc_list_vsims', {}))['vsims'], [])
        created = await self.call('plc_save_vsim', {'config': self.config, 'dry_run': False})
        vid = created['id']
        read = await self.call('plc_get_vsim', {'vsim': vid})
        self.assertEqual(read['vsim']['name'], '取放工站')
        self.assertEqual(read['check']['errors'], 0)
        self.assertIsNone((await self.call('plc_get_vsim_report', {'vsim': vid}))['report'])
        self.client.post(f'/api/plc/vsims/{vid}/report', json=fake_report(self.sid)).raise_for_status()
        report = await self.call('plc_get_vsim_report', {'vsim': vid})
        self.assertEqual(report['report']['baseline']['cycles'], 10)
        self.assertTrue((await self.mcp.call_tool('plc_get_vsim', {'vsim': '../../bad'})).is_error)


if __name__ == '__main__':
    unittest.main()
