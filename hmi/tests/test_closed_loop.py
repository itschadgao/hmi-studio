import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import closed_loop as cl, plc, project_variables as pv, sequences, vsims


class ClosedLoopTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ['TEMP'])
        self.root = Path(self.tmp.name)
        self.scope = plc.automation_scope(self.root)
        self.scope.__enter__()
        self.store = patch.object(plc, 'store_root', return_value=self.root)
        self.store.start()
        app = FastAPI()
        app.include_router(cl.router)
        app.include_router(pv.router)
        self.client = TestClient(app, headers={'x-hmistudio-window': '1'})
        self.url = '/api/plc/closed-loop?workspaceId=local'
        self.var = dict(id='123456abcdef', name='送料', type='bool', unit='', source='manual', manual=False,
                        min=0, max=1, periodMs=200, signal=None, targets=[])
        doc = pv.VariableFile(version=1, nonce='1'*24, variables=[self.var], routes={}, publishers={})
        pv.write(pv.data_path(pv.VARIABLE_FILE), doc.model_dump())
        self.signal = dict(id=self.var['id'], name='送料', port='FeedBox', unit='', type='bool', direction='command')
        self.setup = dict(vsimId='', sceneRevision='', configUpdatedAt='', sequenceId='', sequenceUpdatedAt='',
                          periodMs=20, signals=[self.signal])

    def tearDown(self):
        self.client.close()
        self.store.stop()
        self.scope.__exit__(None, None, None)
        self.tmp.cleanup()

    def save(self, setup, revision=None):
        revision = revision or self.client.get(self.url).json()['revision']
        return self.client.post(self.url, json={'revision': revision, 'setup': setup})

    def test_revision_stale_sources_and_isolation(self):
        initial = self.client.get(self.url).json()
        self.assertIsNone(initial['setup'])
        saved = self.save(self.setup, initial['revision'])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.save(self.setup, initial['revision']).status_code, 409)
        self.var['name'] = '改名'
        pv.write(pv.data_path(pv.VARIABLE_FILE), pv.VariableFile(version=1, nonce='2'*24,
                 variables=[self.var], routes={}, publishers={}).model_dump())
        self.assertTrue(self.client.get(self.url).json()['warnings'])
        self.assertEqual(self.save(self.setup).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/closed-loop').status_code, 422)
        self.assertEqual(TestClient(self.client.app).get(self.url).status_code, 403)
        with plc.automation_scope(self.root / 'other'):
            self.assertIsNone(self.client.get(self.url).json()['setup'])

    def test_validation_reports_and_bad_file(self):
        bad = {**self.setup, 'signals': [self.signal, {**self.signal, 'id': '111111111111', 'port': 'feedbox'}]}
        self.assertEqual(self.save(bad).status_code, 422)
        for value in ['LS3-' + 'a'*32, r'\\.\pipe\LinkScope.HMI.Sim.' + 'a'*32]:
            self.assertEqual(self.client.post('/api/plc/closed-loop/reports?workspaceId=local', json={
                'name': '测试', 'passed': True, 'cycles': 2, 'elapsedMs': 40, 'detail': value}).status_code, 422)
        response = self.client.post('/api/plc/closed-loop/reports?workspaceId=local', json={
            'name': '测试', 'passed': True, 'cycles': 2, 'elapsedMs': 40, 'detail': '通过\n两拍'})
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json()
        self.assertEqual(self.client.get('/api/plc/closed-loop/reports/' + report['id'] + '?workspaceId=local').json()['detail'], '通过\n两拍')
        (pv.data_path('closed-loop-reports', report['id'] + '.json')).write_text('{', encoding='utf-8')
        listing = self.client.get(self.url).json()
        self.assertEqual(listing['reports'], [])
        self.assertTrue(listing['warnings'])

    def test_simulation_stamps_and_port_direction(self):
        seqid, vid = 'aaaaaaaaaaaa', 'bbbbbbbbbbbb'
        seq = dict(id=seqid, name='步序', updated_at='2026-12-13T10:00:00+08:00',
                   variables=[dict(name='FeedBox', type='Bool', dir='output')],
                   steps=[dict(id='s1', no=1)], transitions=[])
        config = dict(id=vid, sequenceId=seqid, updatedAt='2026-12-13T10:00:00', scene={})
        for path, data in [(pv.data_path('sequences', seqid + '.json'), seq),
                           (pv.data_path('vsims', vid, 'vsim.json'), config)]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data), encoding='utf-8')
        setup = {**self.setup, 'vsimId': vid, 'sequenceId': seqid, 'configUpdatedAt': config['updatedAt'],
                 'sequenceUpdatedAt': seq['updated_at']}
        self.assertEqual(self.save(setup).status_code, 200)
        bad = {**setup, 'signals': [{**self.signal, 'direction': 'feedback'}]}
        self.assertEqual(self.save(bad).status_code, 422)
        seq['updated_at'] += '1'
        pv.data_path('sequences', seqid + '.json').write_text(json.dumps(seq), encoding='utf-8')
        self.assertTrue(self.client.get(self.url).json()['warnings'])


    def test_real_saved_checking_config_and_scene(self):
        seq = sequences.Sequence.model_validate(dict(name='称重与视觉检测', initial='feed', variables=[
            dict(name='FeedBox', type='Bool', dir='output'), dict(name='Home', type='Bool', dir='input'),
            dict(name='AtEnd', type='Bool', dir='input'), dict(name='Seen', type='Bool', dir='input'),
            dict(name='WeightKg', type='Real', dir='input'), dict(name='OffsetMM', type='Real', dir='input')],
            steps=[dict(id='feed', no=10)]))
        seqid, vid = 'aaaaaaaaaaaa', 'bbbbbbbbbbbb'
        seq_record = sequences._write(seqid, seq)
        body = dict(name='称重与视觉检测', description='', sequenceId=seqid, scanMs=20, seed=1,
                    devices=[dict(id='Transfer', name='检重滑台', kind='cylinder', extend='FeedBox',
                                  extended='AtEnd', retracted='Home', params=dict(solenoid='single', stroke=505,
                                  tExtend=2500, tRetract=2500, sensorBand=0))],
                    interlocks=[], faults=[], scene=dict(file=None, bindings=[]))
        record = vsims._record(vid, body)
        vsims._write(vsims.vsims_dir() / vid / 'vsim.json', record)
        setup = {**self.setup, 'vsimId': vid, 'sequenceId': seqid, 'configUpdatedAt': record['updatedAt'],
                 'sequenceUpdatedAt': seq_record['updated_at']}
        self.assertEqual(self.save(setup).status_code, 200)
        folder = vsims.vsims_dir() / vid
        sample = vsims.RESOURCE_ROOT / 'plc_defaults' / 'vsim' / 'pick_place' / 'scene.glb'
        loaded = vsims._install_scene(folder, sample, record)
        setup.update(configUpdatedAt=loaded['updatedAt'], sceneRevision=loaded['sceneInfo']['revision'])
        self.assertIsInstance(setup['sceneRevision'], str)
        response = self.save(setup)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['warnings'], [])
        (folder / 'scene.glb').write_bytes(b'broken')
        self.assertTrue(self.client.get(self.url).json()['warnings'])
        self.assertEqual(self.save(setup).status_code, 422)

    def test_project_report_isolation_and_limits(self):
        url = '/api/plc/closed-loop/reports?workspaceId=local'
        report = self.client.post(url, json=dict(name='报告', passed=True, cycles=1, elapsedMs=20, detail='正常')).json()
        with plc.automation_scope(self.root / 'other'):
            self.assertEqual(self.client.get(self.url).json()['reports'], [])
            self.assertEqual(self.client.get('/api/plc/closed-loop/reports/' + report['id'] + '?workspaceId=local').status_code, 404)
        self.assertEqual(len(self.client.get(self.url).json()['reports']), 1)
        data = [dict(self.var, id=f'{i:012x}', name=f'变量{i}') for i in range(2000)]
        self.assertEqual(len(pv.Definitions(variables=data, routes={}).variables), 2000)
        with self.assertRaises(ValueError):
            pv.Definitions(variables=data + [dict(self.var, id='ffffffffffff', name='超限')], routes={})
        self.assertEqual(len(pv.Definitions(variables=data[:512], routes={}).variables), 512)
        signals = [dict(self.signal, id=f'{i:012x}', port=f'P{i}', direction='command' if i < 1000 else 'feedback') for i in range(2000)]
        self.assertEqual(len(cl.Setup(**{**self.setup, 'signals': signals}).signals), 2000)
        signals[1000]['direction'] = 'command'
        with self.assertRaises(ValueError):
            cl.Setup(**{**self.setup, 'signals': signals})
        for secret in ['LS2-' + '1'*32, 'LS3-' + '1'*32, r'\\server\pipe\other']:
            self.assertEqual(self.client.post(url, json=dict(name='报告', passed=True, cycles=1, elapsedMs=20, detail=secret)).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/closed-loop?workspaceId=BAD').status_code, 422)


    def test_capture_loop_snapshot_and_legacy_compatibility(self):
        saved = self.save(self.setup).json()
        var_rev = self.client.get('/api/plc/project-variables?workspaceId=local').json()['revision']
        url = '/api/plc/project-variables/captures?workspaceId=local'
        body = dict(revision=var_rev, name='记录', frames=[dict(seq=1, timeMs=1000,
                    values={self.var['id']: dict(timeMs=1000, q='good', value=True)})])
        legacy = self.client.post(url, json=body)
        self.assertEqual(legacy.status_code, 200, legacy.text)
        legacy_id = legacy.json()['id']
        old = self.client.get('/api/plc/project-variables/captures/' + legacy_id + '?workspaceId=local').json()
        self.assertNotIn('loop', old)
        old_raw = json.loads(pv.data_path(pv.CAPTURE_FOLDER, legacy_id + '.json').read_text(encoding='utf-8'))
        self.assertNotIn('loop', old_raw)
        response = self.client.post(url, json={**body, 'loopRevision': saved['revision']})
        self.assertEqual(response.status_code, 200, response.text)
        ident = response.json()['id']
        capture = self.client.get('/api/plc/project-variables/captures/' + ident + '?workspaceId=local').json()
        self.assertEqual(capture['loop'], dict(periodMs=20, vsimId='', signals=[dict(
            id=self.var['id'], port='FeedBox', direction='command')]))
        self.assertNotIn('LS3-', json.dumps(capture))
        self.assertEqual(self.client.post(url, json={**body, 'loopRevision': '0'*24}).status_code, 409)
        self.var['name'] = '已变化'
        pv.write(pv.data_path(pv.VARIABLE_FILE), pv.VariableFile(version=1, nonce='1'*24,
                 variables=[self.var], routes={}, publishers={}).model_dump())
        self.assertEqual(self.client.post(url, json={**body, 'loopRevision': saved['revision']}).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/project-variables/captures/' + ident + '?workspaceId=local').json()['loop'], capture['loop'])


if __name__ == '__main__':
    unittest.main()
