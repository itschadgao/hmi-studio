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

from backend import closed_loop, line, plc, project_variables as pv, sequences, vsims


class LineTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=os.environ.get('TEMP'))
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.enterContext(plc.automation_scope(self.root))
        self.enterContext(patch.object(plc, 'store_root', return_value=self.root))
        app = FastAPI()
        app.include_router(line.router)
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

    def test_save_validate_revisions_and_clear_preserves_other_files(self):
        original = self.client.get(self.url).json()
        self.assertEqual(original, dict(workspaceId='local', revision=original['revision'], plan=None, warnings=[]))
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
        self.assertTrue(any('步序已变化' in text for text in doc['warnings']))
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
