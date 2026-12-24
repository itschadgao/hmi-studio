"""Electronic cam profiles: create, list, save, validate, export and delete."""
import json
import math
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import cams, plc

PROFILE = {
    'name': '推料凸轮', 'cycle': 360, 'unit': 'mm', 'rpm': 60, 'sampleCount': 361, 'vLimit': 400, 'aLimit': 4000,
    'mechType': 'screw', 'screwLead': 10, 'loadMass': 15,
    'points': [
        {'x': 0, 'y': 0, 'curve': 'dwell'}, {'x': 60, 'y': 0, 'curve': 'quintic'},
        {'x': 150, 'y': 120, 'curve': 'dwell'}, {'x': 360, 'y': 120, 'curve': None},
    ],
}


class CamRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = plc.PLC_ROOT
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        app = FastAPI()
        app.include_router(cams.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT = self.root
        self.temp.cleanup()

    def test_create_save_export_delete(self):
        self.assertEqual(self.client.get('/api/plc/cams').json()['cams'], [])
        created = self.client.post('/api/plc/cams', json=PROFILE)
        self.assertEqual(created.status_code, 200, created.text)
        cid = created.json()['id']
        self.assertTrue((plc.PLC_ROOT / 'cams' / f'{cid}.json').is_file())

        listed = self.client.get('/api/plc/cams').json()['cams']
        self.assertEqual([(c['name'], c['segments']) for c in listed], [('推料凸轮', 3)])

        changed = dict(PROFILE, name='推料凸轮 B', rpm=90)
        saved = self.client.post(f'/api/plc/cams/{cid}', json=changed)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.client.get(f'/api/plc/cams/{cid}').json()['rpm'], 90)
        self.assertEqual(saved.json()['created_at'], created.json()['created_at'])

        exported = self.client.post(f'/api/plc/cams/{cid}/exports', json={'filename': 'a/b:c.csv', 'content': 'Master,Slave\r\n0,0'})
        self.assertEqual(exported.status_code, 200, exported.text)
        target = Path(exported.json()['file'])
        self.assertEqual(target.name, 'a_b_c.csv')
        self.assertTrue(target.read_bytes().startswith(b'\xef\xbb\xbf'))
        self.assertTrue(target.is_relative_to(plc.PLC_ROOT / 'exports' / 'cams'))

        self.assertEqual(self.client.delete(f'/api/plc/cams/{cid}').status_code, 200)
        self.assertEqual(self.client.get(f'/api/plc/cams/{cid}').status_code, 404)
        self.assertEqual(len(list((plc.PLC_ROOT / 'cams' / '.trash').glob('*.json'))), 1)

    def test_rejects_bad_profiles_and_ids(self):
        backwards = dict(PROFILE, points=[{'x': 0, 'y': 0, 'curve': 'quintic'}, {'x': 200, 'y': 5, 'curve': 'linear'},
                                          {'x': 100, 'y': 0, 'curve': 'quintic'}, {'x': 360, 'y': 0}])
        self.assertEqual(self.client.post('/api/plc/cams', json=backwards).status_code, 422)
        open_end = dict(PROFILE, points=[{'x': 0, 'y': 0, 'curve': 'quintic'}, {'x': 300, 'y': 0}])
        self.assertEqual(self.client.post('/api/plc/cams', json=open_end).status_code, 422)
        self.assertEqual(self.client.post('/api/plc/cams', json=dict(PROFILE, points=[{'x': 0, 'y': 0, 'curve': 'spline'}, {'x': 360, 'y': 0}])).status_code, 422)
        self.assertEqual(self.client.get('/api/plc/cams/..%2Fsecret').status_code, 404)
        self.assertEqual(self.client.get('/api/plc/cams/zzzzzzzzzzzz').status_code, 404)

    def test_checks_analytic_peaks_and_continuity_on_short_quintic_spans(self):
        points = [{'x': x, 'y': y, 'curve': law} for x, y, law in [
            (0, 0, 'dwell'), (10.1, 0, 'quintic'), (10.2, 100, 'quintic'), (10.3, 0, 'dwell'), (360, 0, None),
        ]]
        profile = dict(PROFILE, points=points, vLimit=5000, aLimit=10000)
        res = self.client.post('/api/plc/cams/check', json=profile)
        self.assertEqual(res.status_code, 200, res.text)
        metrics, issues = res.json()['metrics'], res.json()['diagnosis']['issues']
        # The 100 mm, 0.1-degree span is traversed at 360 degrees/s. Quintic peaks: 15/8, 10/sqrt(3), 60.
        k = 360 / 0.1
        self.assertEqual(metrics['travel'], 100)
        self.assertAlmostEqual(metrics['v_max'], 100 * k * 15 / 8)
        self.assertTrue(math.isclose(metrics['a_max'], 100 * k * k * 10 / math.sqrt(3), rel_tol=1e-10))
        self.assertTrue(math.isclose(metrics['j_max'], 100 * k ** 3 * 60, rel_tol=1e-10))
        self.assertEqual(len([i for i in issues if '超过限值' in i['message']]), 2)
        self.assertTrue(all('node' not in i for i in issues))  # Quintic endpoint velocity and acceleration exactly vanish.
        points[2]['x'], points[3]['x'] = 13.1, 16.1
        wide = self.client.post('/api/plc/cams/check', json=profile).json()
        self.assertEqual(wide['segments'][1]['v_max'], 100 * (360 / 3) * 15 / 8)

    def test_pulse_calibration_is_optional_and_persists(self):
        profile = dict(PROFILE, unit='pulse', loadMass=1, points=[
            {'x': 0, 'y': 0, 'curve': 'quintic'}, {'x': 360, 'y': 6000, 'curve': None},
        ])
        check = self.client.post('/api/plc/cams/check', json=profile).json()
        self.assertIsNone(check['metrics']['thrust_n'])
        self.assertIsNone(check['metrics']['torque_nm'])
        profile['pulsePerUnit'] = 1000
        checked = self.client.post('/api/plc/cams/check', json=profile).json()['metrics']
        # |a| = 6000 × 10/sqrt(3) pulse/s²; at 1000 pulse/mm a 1 kg load needs 0.034641 N.
        a = 6000 * 10 / math.sqrt(3) / 1000
        self.assertAlmostEqual(checked['thrust_n'], a / 1000, places=6)
        self.assertAlmostEqual(checked['torque_nm'], a / 1000 * 0.01 / (2 * math.pi * 0.9), places=6)
        created = self.client.post('/api/plc/cams', json=profile).json()
        self.assertEqual(self.client.get(f"/api/plc/cams/{created['id']}").json()['pulsePerUnit'], 1000)
        direct = self.client.post('/api/plc/cams/check', json=dict(profile, mechType='direct')).json()['metrics']
        self.assertAlmostEqual(direct['torque_nm'], a * math.pi / 180, places=6)
        self.assertEqual(self.client.post('/api/plc/cams/check', json=dict(profile, pulsePerUnit=0)).status_code, 422)


    def test_coupling_and_tappets_match_the_page(self):
        cases = json.loads((Path(__file__).parent / 'cam_coupling_reference.json').read_text(encoding='utf-8'))
        for case in cases:
            res = self.client.post('/api/plc/cams/check', json=case['profile'])
            self.assertEqual(res.status_code, 200, res.text)
            data = res.json()
            self.assertEqual((data['diagnosis']['level'], data['diagnosis']['issues']), (case['level'], case['issues']))
            for key, value in zip(('travel', 'v_max', 'a_max', 'j_max'), case['metrics']):
                self.assertAlmostEqual(data['metrics'][key], value, places=2)
            if case['profile'].get('coupling'):
                start = data['coupling']['start']
                self.assertEqual(start['valid'], case['start'][0])
                for key, value in zip(('phase', 'slave_target', 'slave_velocity'), case['start'][1:]):
                    self.assertAlmostEqual(start[key], value, places=2)
            for tappet, (_on, span, ms) in zip(data.get('coupling', {}).get('tappets', []), case['tappets'], strict=True):
                self.assertAlmostEqual(tappet['span'], span, places=2)
                self.assertAlmostEqual(tappet['duration_ms'], ms, places=2)

    def test_coupling_and_tappets_are_stored_and_checked(self):
        coupling = {'masterMode': 'relative', 'phaseOffset': 30, 'masterScale': 2}
        tappet = {'track': 1, 'name': '喷胶阀', 'on': 90, 'off': 180, 'leadOn': 12}
        cid = self.client.post('/api/plc/cams', json=dict(PROFILE, coupling=coupling, tappets=[tappet])).json()['id']
        stored = self.client.get(f'/api/plc/cams/{cid}').json()
        self.assertEqual((stored['coupling']['masterMode'], stored['coupling']['slaveMode'], stored['coupling']['periodic']), ('relative', 'absolute', True))
        self.assertEqual((stored['tappets'][0]['leadOn'], stored['tappets'][0]['mode']), (12, 'phase'))
        self.assertIn('coupling', self.client.get(f'/api/plc/cams/{cid}/analysis').json())
        for bad in ({'coupling': {'slaveScale': 0}}, {'coupling': {'masterScale': 0}}, {'tappets': [dict(tappet, off=400)]}, {'tappets': [dict(tappet, track=0)]}):
            self.assertEqual(self.client.post('/api/plc/cams/check', json=dict(PROFILE, **bad)).status_code, 422, bad)
        self.assertNotIn('coupling', self.client.post('/api/plc/cams/check', json=PROFILE).json())


if __name__ == '__main__':
    unittest.main()
