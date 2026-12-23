import os
import tempfile
import unittest
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import closed_loop, line, plc, project_variables as pv, sequences, station_merge, vsims


class LineTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=os.environ.get('TEMP'))
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.enterContext(plc.automation_scope(self.root))
        self.enterContext(patch.object(plc, 'store_root', return_value=self.root))
        app = FastAPI()
        for module in (line, station_merge, vsims, sequences):
            app.include_router(module.router)
        self.client = self.enterContext(TestClient(app, headers={'x-hmistudio-window': '1'}))
        self.url = '/api/plc/line?workspaceId=local'
        self.reports_url = '/api/plc/line/reports?workspaceId=local'
        self.report = dict(name='检重诊断', detail='送料滑台通过\n两个周期完成', passed=True, cycles=2, elapsedMs=400)
        self.variables = [self.variable('送料', 1), self.variable('回原位', 2), self.variable('到位', 3)]
        self.write_variables(1)
        self.station = self.create_station('a' * 12, 'b' * 12, self.variables)
        self.plan = dict(periodMs=20, stations=[self.station])

    @staticmethod
    def variable(name, index, typ='bool', unit=''):
        return dict(id=f'{index:012x}', name=name, type=typ, unit=unit, source='manual',
                    manual=False if typ == 'bool' else 0, min=0, max=1, periodMs=200, signal=None, targets=[])

    def write_variables(self, nonce):
        doc = pv.VariableFile(version=1, nonce=f'{nonce:024x}', variables=self.variables, routes={}, publishers={})
        pv.write(pv.data_path(pv.VARIABLE_FILE), doc.model_dump())
        self.variables_revision = pv.revision('local', doc)

    def create_station(self, vid, sid, variables):
        entries = [('FeedBox', 'output'), ('Home', 'input'), ('AtEnd', 'input')]
        sequence = sequences.Sequence(name='检重步序', variables=[dict(name=port, dir=direction, type='Bool')
                                      for port, direction in entries], steps=[dict(id='s1', no=10)])
        stored_sequence = sequences._write(sid, sequence)
        config = vsims._record(vid, dict(name='送料工位', sequenceId=sid, scanMs=20, seed=1,
            devices=[dict(id='Transfer', name='检重滑台', kind='cylinder', extend='FeedBox',
                          retracted='Home', extended='AtEnd', params=dict(solenoid='single', stroke=505,
                          tExtend=2500, tRetract=2500, sensorBand=0))]))
        vsims._write(pv.data_path('vsims', vid, 'vsim.json'), config)
        signals = [dict(id=v['id'], name=v['name'], port=port, unit=v['unit'], type=v['type'],
                        direction='command' if direction == 'output' else 'feedback')
                   for (port, direction), v in zip(entries, variables, strict=True)]
        return dict(vsimId=vid, sceneRevision='', configUpdatedAt=config['updatedAt'], sequenceId=sid,
                    sequenceUpdatedAt=stored_sequence['updated_at'], signals=signals)

    def save(self, plan, revision=None, variables_revision=None):
        if revision is None:
            revision = self.client.get(self.url).json()['revision']
        return self.client.post(self.url, json=dict(revision=revision,
            variablesRevision=variables_revision or self.variables_revision, plan=plan))

    def test_station_order_lists_every_station_and_reorders_the_line(self):
        second = self.create_station('c' * 12, 'd' * 12, self.variables)
        self.create_station('e' * 12, 'f' * 12, self.variables)
        listed = lambda: self.client.get('/api/plc/vsims').json()['order']
        order_url = '/api/plc/line/order?workspaceId=local'
        self.assertEqual(listed(), ['a' * 12, 'c' * 12, 'e' * 12])
        # Without an order of its own, the project follows the saved line.
        second['signals'] = second['signals'][:1]
        before = self.save(dict(periodMs=20, stations=[second, self.station])).json()
        self.assertEqual(listed(), ['c' * 12, 'a' * 12, 'e' * 12])
        self.assertFalse(pv.data_path(line.ORDER_FILE).exists())
        # Unknown stations are dropped and forgotten ones follow.
        saved = self.client.post(order_url, json=dict(order=['e' * 12, 'a' * 12, '9' * 12]))
        self.assertEqual((saved.status_code, saved.json()['order']), (200, ['e' * 12, 'a' * 12, 'c' * 12]))
        self.assertEqual(listed(), ['e' * 12, 'a' * 12, 'c' * 12])
        after = self.client.get(self.url).json()
        self.assertEqual([s['vsimId'] for s in after['plan']['stations']], ['a' * 12, 'c' * 12])
        self.assertNotEqual(after['revision'], before['revision'])
        self.assertEqual(after['warnings'], [])
        self.assertEqual(self.client.post(order_url, json=dict(order=['a' * 12] * 2)).status_code, 422)
        self.assertEqual(self.client.post(order_url, json=dict(order=[]), headers={'x-hmistudio-window': ''}).status_code, 403)
        # A damaged order file never hides a station.
        pv.data_path(line.ORDER_FILE).write_text('{', encoding='utf-8')
        self.assertEqual(listed(), ['a' * 12, 'c' * 12, 'e' * 12])

    def test_save_validate_revisions_and_clear_preserves_other_files(self):
        original = self.client.get(self.url).json()
        self.assertEqual(original, dict(workspaceId='local', revision=original['revision'], plan=None, warnings=[], stationWarnings={}))
        self.assertFalse(pv.data_path(line.LINE_FILE).exists())
        old_path = pv.data_path('closed-loop.json')
        old_path.write_bytes(b'{"version":1,"nonce":"000000000000000000000000","setup":null}')
        old_contents = old_path.read_bytes()
        var_path = pv.data_path(pv.VARIABLE_FILE)
        contents = var_path.read_bytes()
        self.assertEqual(self.save(self.plan, variables_revision='0' * 24).status_code, 409)
        self.assertFalse(pv.data_path(line.LINE_FILE).exists())
        response = self.save(self.plan)
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        self.assertEqual(saved['plan'], self.plan)
        self.assertNotEqual(saved['revision'], original['revision'])
        self.assertEqual(self.client.get(self.url).json(), saved)
        self.assertEqual(self.save(None, original['revision']).status_code, 409)
        self.assertIsNone(self.save(None).json()['plan'])
        self.assertEqual(var_path.read_bytes(), contents)
        self.assertEqual(old_path.read_bytes(), old_contents)

    def second(self):
        rows = [self.variable('二号' + v['name'], index + 11) for index, v in enumerate(self.variables[:3])]
        self.variables += rows
        self.write_variables(2)
        return self.create_station('c' * 12, 'd' * 12, rows)

    def test_edits_that_keep_the_ports_keep_the_bindings(self):
        self.assertEqual(self.save(self.plan).status_code, 200)
        url = '/api/plc/vsims/' + self.station['vsimId']
        config = self.client.get(url).json()
        config['devices'][0]['params']['tExtend'] = 900
        config.pop('sceneFile', None)
        self.assertEqual(self.client.post(url, json=config).status_code, 200)
        sequence = self.client.get('/api/plc/sequences/' + self.station['sequenceId']).json()
        sequence['steps'].append(dict(id='s2', no=20))
        self.assertEqual(self.client.post('/api/plc/sequences/' + sequence['id'], json=sequence).status_code, 200)
        doc = self.client.get(self.url).json()
        self.assertEqual(doc['warnings'], [])
        self.assertEqual(doc['plan']['stations'][0]['signals'], self.station['signals'])
        # A new command port needs a decision, so the bindings stay marked as outdated.
        config['devices'].append(dict(id='Lamp', name='挡停', kind='cylinder', extend='LampOn', params=dict(solenoid='single', stroke=50, tExtend=300, tRetract=300, sensorBand=0)))
        saved = self.client.post(url, json={**config, 'createSignals': True})
        self.assertEqual(saved.status_code, 200, saved.text)
        doc = self.client.get(self.url).json()
        self.assertEqual(list(doc['stationWarnings']), [self.station['vsimId']])

    def test_station_outside_the_line_and_optional_feedback(self):
        other = self.second()
        plan = dict(periodMs=20, stations=[self.station, {**other, 'inLine': False, 'signals': other['signals'][:1]}])
        saved = self.save(plan)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['plan'], plan)
        # Both stations may write one variable when they never run together.
        shared = deepcopy(plan)
        shared['stations'][1]['signals'] = other['signals'][:1] + [{**self.station['signals'][1], 'port': 'Home'}]
        self.assertEqual(self.save(shared).status_code, 200)
        shared['stations'][1].pop('inLine')
        self.assertEqual(self.save(shared).status_code, 422)
        # An outdated station does not block another one.
        self.variables[-3]['name'] = '改名'
        self.write_variables(3)
        doc = self.client.get(self.url).json()
        self.assertEqual(list(doc['stationWarnings']), [other['vsimId']])
        edited = deepcopy(doc['plan'])
        edited['stations'][0]['signals'].pop()
        self.assertEqual(self.save(edited).status_code, 200)

    def merge(self, **body):
        return self.client.post(f"/api/plc/vsims/{self.station['vsimId']}/merge", json=dict(source='c' * 12, **body))

    def test_merge_joins_two_stations_of_one_machine(self):
        other = self.second()
        url = '/api/plc/vsims/' + other['vsimId']
        config = self.client.get(url).json()
        config['devices'][0]['params']['tExtend'] = 800
        config['devices'][0]['extended'] = 'Done'
        config['devices'].append(dict(id='Fan', name='风机', kind='cylinder', extend='FanOn', params=dict(solenoid='single', stroke=50, tExtend=300, tRetract=300, sensorBand=0)))
        self.assertEqual(self.client.post(url, json={**config, 'createSignals': True}).status_code, 200)
        self.assertEqual(self.save(dict(periodMs=20, stations=[other])).status_code, 422)
        stamped = {**other, 'configUpdatedAt': self.client.get(url).json()['updatedAt'],
                   'sequenceUpdatedAt': self.client.get('/api/plc/sequences/' + 'd' * 12).json()['updated_at']}
        fan = self.variable('风机', 30)
        self.variables.append(fan)
        self.write_variables(4)
        stamped['signals'] = [*other['signals'][:2], {**other['signals'][2], 'port': 'Done'},
                              dict(id=fan['id'], name='风机', port='FanOn', unit='', type='bool', direction='command')]
        saved = self.save(dict(periodMs=20, stations=[stamped]))
        self.assertEqual(saved.status_code, 200, saved.text)
        before = pv.data_path(line.LINE_FILE).read_bytes()
        preview = self.merge(parameters='source').json()
        self.assertEqual(pv.data_path(line.LINE_FILE).read_bytes(), before)
        self.assertEqual(preview['check']['errors'], 0)
        self.assertEqual(preview['addedDevices'], ['风机'])
        self.assertEqual(preview['addedSignals'], ['FanOn'])
        self.assertEqual(preview['renamed'], [{'from': 'Done', 'to': 'AtEnd'}])
        self.assertEqual(preview['binding'], {'count': 4, 'missing': []})
        self.assertEqual([(d['target'], d['source']) for d in preview['matched'][0]['differences']], [(2500, 800)])
        self.assertEqual(self.merge(parameters='source', dryRun=False, revision='old').status_code, 409)
        done = self.merge(parameters='source', dryRun=False, revision=preview['revision'])
        self.assertEqual(done.status_code, 200, done.text)
        doc = self.client.get(self.url).json()
        self.assertEqual(doc['warnings'], [])
        self.assertEqual([s['port'] for s in doc['plan']['stations'][0]['signals']], ['FeedBox', 'Home', 'AtEnd', 'FanOn'])
        kept = self.client.get('/api/plc/vsims/' + self.station['vsimId']).json()
        self.assertEqual(kept['devices'][0]['params']['tExtend'], 800)
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual([s['id'] for s in self.client.get('/api/plc/sequences').json()['sequences']], ['b' * 12])

    def test_failed_merge_restores_both_stations(self):
        self.second()
        preview = self.merge().json()
        with patch.object(station_merge.shutil, 'move', side_effect=OSError('locked')):
            self.assertEqual(self.merge(dryRun=False, revision=preview['revision']).status_code, 422)
        self.assertEqual(len(self.client.get('/api/plc/vsims').json()['vsims']), 2)
        self.assertEqual(self.merge().json()['revision'], preview['revision'])

    def test_stale_variable_and_sequence_preserve_bindings(self):
        response = self.save(self.plan)
        self.assertEqual(response.status_code, 200, response.text)
        raw = pv.data_path(line.LINE_FILE).read_bytes()
        old_revision = self.variables_revision
        self.variables[0]['name'] = '已改名'
        self.write_variables(2)
        sid = self.station['sequenceId']
        source = pv.data_path('sequences', sid + '.json')
        sequences._write(sid, sequences.Sequence.model_validate_json(source.read_bytes()))
        doc = self.client.get(self.url).json()
        self.assertEqual(doc['plan'], self.plan)
        self.assertTrue(any('项目变量已变化' in text for text in doc['warnings']))
        self.assertTrue(any('逻辑已变化' in text for text in doc['warnings']))
        self.assertEqual(self.save(self.plan, variables_revision=old_revision).status_code, 409)
        self.assertEqual(self.save(self.plan).status_code, 422)
        self.assertEqual(pv.data_path(line.LINE_FILE).read_bytes(), raw)

    def test_port_and_scene_validation(self):
        bad = deepcopy(self.plan)
        bad['stations'][0]['signals'][0]['direction'] = 'feedback'
        response = self.save(bad)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn('方向或类型', response.json()['detail'])
        bad = deepcopy(self.plan)
        bad['stations'][0]['signals'][1]['unit'] = 'mm'
        response = self.save(bad)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn('项目变量已变化', response.json()['detail'])
        folder = pv.data_path('vsims', self.station['vsimId'])
        sample = vsims.RESOURCE_ROOT / 'plc_defaults' / 'vsim' / 'pick_place' / 'scene.glb'
        config = vsims._install_scene(folder, sample, vsims._read(folder / 'vsim.json'))
        self.station.update(configUpdatedAt=config['updatedAt'], sceneRevision=config['sceneInfo']['revision'])
        response = self.save(self.plan)
        self.assertEqual(response.status_code, 200, response.text)
        (folder / 'scene.glb').write_bytes(b'broken')
        doc = self.client.get(self.url).json()
        self.assertEqual(doc['plan'], self.plan)
        self.assertTrue(any('场景不可读取' in text for text in doc['warnings']))
        self.assertEqual(self.save(self.plan).status_code, 422)

    def test_distinct_stations_and_single_feedback_producer(self):
        self.variables.extend([self.variable('另一站回原位', 4), self.variable('另一站到位', 5)])
        self.write_variables(2)
        v = self.variables
        second = self.create_station('c' * 12, 'd' * 12, [v[1], v[3], v[4]])
        plan = dict(periodMs=50, stations=[self.station, second])
        response = self.save(plan)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['plan'], plan)
        bad = deepcopy(plan)
        bad['stations'][1]['signals'][1]['id'] = v[2]['id']
        self.assertIn('只能接收一个', self.save(bad).text)
        self.assertEqual(self.save(dict(periodMs=20, stations=[self.station, self.station])).status_code, 422)
        bad = deepcopy(self.plan)
        bad['stations'][0]['signals'][1]['port'] = 'feedbox'
        self.assertEqual(self.save(bad).status_code, 422)
        bad['stations'][0]['signals'][1]['port'] = 'Home'
        bad['stations'][0]['signals'][1]['id'] = v[0]['id']
        self.assertEqual(self.save(bad).status_code, 422)

    def test_desktop_gate_isolation_and_transient_fields(self):
        self.assertEqual(self.client.get('/api/plc/line').status_code, 422)
        with TestClient(self.client.app) as outside:
            self.assertEqual(outside.get(self.url).status_code, 403)
            original = self.client.get(self.url).json()
            self.assertEqual(outside.post(self.url, json=dict(revision=original['revision'],
                variablesRevision=self.variables_revision, plan=self.plan)).status_code, 403)
        for field in ('value', 'force', 'code'):
            bad = deepcopy(self.plan)
            bad['stations'][0]['signals'][0][field] = 1
            self.assertEqual(self.save(bad).status_code, 422)
        bad = deepcopy(self.plan)
        bad['stations'][0]['signals'][0]['name'] = 'LS4-' + 'a' * 32
        self.assertEqual(self.save(bad).status_code, 422)
        response = self.save(self.plan)
        self.assertEqual(response.status_code, 200, response.text)
        other = self.root / 'other'
        with plc.automation_scope(other), patch.object(plc, 'store_root', return_value=other):
            self.assertIsNone(self.client.get(self.url).json()['plan'])
            other_rev = pv.revision('local', pv.current_file())
            bad = self.save(self.plan, variables_revision=other_rev)
            self.assertEqual(bad.status_code, 422, bad.text)
            self.assertIn('仿真配置不可读取', bad.json()['detail'])
            self.assertFalse(pv.data_path(line.LINE_FILE).exists())
        self.assertEqual(self.client.get(self.url).json(), response.json())

    def test_reports_append_explicitly_and_keep_v3_history_separate(self):
        old = closed_loop.Report(id='1' * 12, createdAt='2026-12-13T23:00:00+08:00', **self.report)
        old_path = pv.data_path('closed-loop-reports', old.id + '.json')
        pv.write(old_path, closed_loop.ReportFile(version=1, report=old).model_dump())
        old_contents = old_path.read_bytes()
        self.assertEqual(self.client.get(self.reports_url).json(), dict(workspaceId='local', reports=[], warnings=[]))
        self.assertFalse(pv.data_path(line.REPORT_FOLDER).exists())
        first = self.client.post(self.reports_url, json=self.report)
        self.assertEqual(first.status_code, 200, first.text)
        report = first.json()
        self.assertIsNotNone(datetime.fromisoformat(report['createdAt']).tzinfo)
        self.assertEqual(report.keys(), {'id', 'createdAt', 'name', 'passed', 'cycles', 'elapsedMs'})
        detail_url = f"/api/plc/line/reports/{report['id']}?workspaceId=local"
        self.assertEqual(self.client.get(detail_url).json(), dict(workspaceId='local', detail=self.report['detail'], **report))
        existing = UUID(hex=report['id'] + '0' * 20)
        available = UUID(hex=('3' if report['id'] == '2' * 12 else '2') * 12 + '0' * 20)
        with patch.object(line, 'uuid4', side_effect=[existing, available]):
            second = self.client.post(self.reports_url, json=dict(self.report, name='复测诊断'))
        self.assertEqual(second.status_code, 200, second.text)
        self.assertNotEqual(second.json()['id'], report['id'])
        self.assertEqual(self.client.get(self.reports_url).json()['reports'], [second.json(), report])
        self.assertEqual(self.client.delete(detail_url).status_code, 405)
        self.assertEqual(self.client.post(detail_url, json=self.report).status_code, 405)
        self.assertEqual(self.client.get(detail_url).json()['name'], self.report['name'])
        self.assertEqual(old_path.read_bytes(), old_contents)

    def test_report_workspace_and_desktop_permissions(self):
        accepted = self.client.post(self.reports_url, json=self.report)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        detail_url = f"/api/plc/line/reports/{accepted.json()['id']}?workspaceId=local"
        with TestClient(self.client.app) as outside:
            self.assertEqual(outside.get(self.reports_url).status_code, 403)
            self.assertEqual(outside.get(detail_url).status_code, 403)
            self.assertEqual(outside.post(self.reports_url, json=self.report).status_code, 403)
        with plc.automation_scope(self.root / 'other'):
            self.assertEqual(self.client.get(self.reports_url).json()['reports'], [])
            self.assertEqual(self.client.get(detail_url).status_code, 404)

    def test_reports_reject_private_material_and_skip_unreadable_records(self):
        values = ['LS4-' + 'a' * 32, 'LS3-' + 'a' * 32, 'LS2-' + 'a' * 32,
                  'LinkScope.HMI.Vars.' + 'a' * 64, r'\\server\pipe\other',
                  'x-hmistudio-proxy: synthetic-value', '-----BEGIN PRIVATE KEY-----',
                  'a' * 48, 'eyJ' + 'A' * 64 + '.' + 'B' * 86]
        for value in values:
            for field in ('name', 'detail'):
                response = self.client.post(self.reports_url, json={**self.report, field: value})
                self.assertEqual(response.status_code, 422)
        self.assertFalse(pv.data_path(line.REPORT_FOLDER).exists())
        accepted = self.client.post(self.reports_url, json=self.report)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        ident = 'e' * 12 if accepted.json()['id'] != 'e' * 12 else 'f' * 12
        raw = pv.data_path(line.REPORT_FOLDER, ident + '.json')
        raw.write_bytes(b'{')
        response = self.client.get(self.reports_url).json()
        self.assertEqual(response['reports'], [accepted.json()])
        self.assertEqual(len(response['warnings']), 1)
        self.assertIn(ident, response['warnings'][0])
        self.assertEqual(self.client.get(f'/api/plc/line/reports/{ident}?workspaceId=local').status_code, 409)


if __name__ == '__main__':
    unittest.main()
