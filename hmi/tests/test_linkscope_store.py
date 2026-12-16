import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import app as api, linkscope_store, plc
from backend.storage import Store
from backend.workspaces import WorkspaceCatalog

WINDOW = {'x-hmistudio-window': '1'}
PROFILE = {'info': {'sourceId': 'demo-weigh', 'revision': 'r1', 'periodMs': 20, 'name': '称重', 'mode': 'demo'},
           'signals': [{'key': 'FeedBox', 'type': 'bool', 'unit': '', 'name': '推料'}, {'key': 'WeightKg', 'type': 'real', 'unit': 'kg', 'name': '重量'}],
           'bindings': {'仿真.FeedBox': 'FeedBox'}}
FRAMES = [{'seq': 10, 'timeMs': 1000, 'values': {'FeedBox': {'timeMs': 999, 'q': 'good', 'value': True}, 'WeightKg': {'timeMs': 1000, 'q': 'bad', 'value': None}}},
          {'seq': 11, 'timeMs': 1021, 'values': {'FeedBox': {'timeMs': 1020, 'q': 'stale', 'value': None}, 'WeightKg': {'timeMs': 1018, 'q': 'good', 'value': 2.5}}}]

class LinkScopeStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = self.enterContext(tempfile.TemporaryDirectory())
        home = Path(self.tmp)
        catalog = WorkspaceCatalog(home / 'local')
        self.enterContext(patch.object(api, 'workspaces', catalog))
        self.enterContext(patch.object(api, 'store', Store(catalog.data)))
        self.enterContext(patch.object(api, 'PROXY_TOKEN', None))
        self.enterContext(patch.object(plc, 'PLC_ROOT', catalog.data / 'plc'))
        self.a, self.b = [catalog.create(name, home)['id'] for name in ('产线一', '产线二')]
        self.root = catalog.get_store(self.a).root / 'plc' / 'linkscope'
        server = FastAPI(); server.middleware('http')(api.local_mutations); server.include_router(linkscope_store.router)
        self.client = self.enterContext(TestClient(server))
        self.url = '/api/plc/linkscope/profile'
    def get(self, wid=None):
        return self.client.get(self.url, params={'workspaceId': wid or self.a}, headers=WINDOW)
    def post(self, body, wid=None):
        return self.client.post(self.url, params={'workspaceId': wid or self.a}, headers=WINDOW, json=body)
    def capture(self, body, wid=None):
        return self.client.post('/api/plc/linkscope/captures', params={'workspaceId': wid or self.a}, headers=WINDOW, json=body)
    def saved(self):
        response = self.post({'revision': self.get().json()['revision'], 'profile': PROFILE})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['revision']
    def test_scope_conflict_and_capture(self):
        initial = self.get().json(); self.assertIsNone(initial['profile']); self.assertFalse(self.root.exists())
        revision = self.saved()
        self.assertEqual(self.post({'revision': initial['revision'], 'profile': PROFILE}).status_code, 409)
        response = self.capture({'revision': revision, 'name': '首次', 'frames': FRAMES})
        self.assertEqual(response.status_code, 200, response.text)
        summary = response.json(); self.assertEqual((summary['count'], summary['startMs'], summary['endMs']), (2, 1000, 1021))
        endpoint = '/api/plc/linkscope/captures/' + summary['id']
        loaded = self.client.get(endpoint, params={'workspaceId': self.a}, headers=WINDOW).json()
        self.assertEqual(loaded['frames'], FRAMES); self.assertEqual(loaded['profile'], {**PROFILE, 'units': {}})
        self.assertEqual(self.get().json()['revision'], revision); self.assertEqual(len(self.get().json()['captures']), 1)
        self.assertIsNone(self.get(self.b).json()['profile'])
        self.assertEqual(self.client.get(endpoint, params={'workspaceId': self.b}, headers=WINDOW).status_code, 404)
        self.assertEqual(self.capture({'revision': initial['revision'], 'name': '旧版', 'frames': FRAMES}).status_code, 409)
    def test_window_and_workspace_required(self):
        self.assertEqual(self.client.get(self.url, params={'workspaceId': self.a}).status_code, 403)
        self.assertEqual(self.client.get(self.url, headers=WINDOW).status_code, 422)
        self.assertIn(self.client.get(self.url, params={'workspaceId': '../x'}, headers=WINDOW).status_code, (404, 422))
        self.assertFalse(self.root.exists())
    def test_invalid_frames_never_write(self):
        revision = self.saved(); cases = []
        for field, value in [('seq', 12), ('timeMs', 999)]:
            bad = copy.deepcopy(FRAMES); bad[1][field] = value; cases.append(bad)
        for field, value in [('value', 0), ('timeMs', 1001), ('q', 'unknown')]:
            bad = copy.deepcopy(FRAMES); bad[0]['values']['FeedBox'][field] = value; cases.append(bad)
        bad = copy.deepcopy(FRAMES); bad[0]['values']['WeightKg']['value'] = 0; cases.append(bad)
        bad = copy.deepcopy(FRAMES); del bad[0]['values']['WeightKg']; cases.append(bad)
        bad = copy.deepcopy(FRAMES); bad[0]['unexpected'] = True; cases.append(bad); cases.append([])
        for frames in cases:
            with self.subTest(frames=frames):
                self.assertEqual(self.capture({'revision': revision, 'name': '无效', 'frames': frames}).status_code, 422)
        self.assertFalse((self.root / 'captures').exists())
    def test_invalid_profile_and_corruption(self):
        initial = self.get().json()['revision']
        for edit in ('extra', 'duplicate', 'binding', 'proto'):
            profile = copy.deepcopy(PROFILE)
            if edit == 'extra': profile['token'] = 'secret'
            if edit == 'duplicate': profile['signals'].append(profile['signals'][0])
            if edit == 'binding': profile['bindings']['x'] = 'missing'
            if edit == 'proto': profile['bindings']['__proto__'] = 'FeedBox'
            self.assertEqual(self.post({'revision': initial, 'profile': profile}).status_code, 422)
        self.assertFalse(self.root.exists()); revision = self.saved()
        file = self.root / 'profile.json'; file.write_text('{bad', encoding='utf8')
        self.assertEqual(self.post({'revision': revision, 'profile': PROFILE}).status_code, 409)
        self.assertEqual(file.read_text(encoding='utf8'), '{bad')
    def test_simulated_windows_reparse_point_rejected(self):
        import stat
        from types import SimpleNamespace
        self.root.mkdir(parents=True, exist_ok=True)
        original = Path.lstat
        def simulated(item, *args, **kwargs):
            if item == self.root:
                return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=0x400)
            return original(item, *args, **kwargs)
        with patch.object(Path, 'lstat', autospec=True, side_effect=simulated):
            self.assertEqual(self.get().status_code, 409)
        self.assertEqual(list(self.root.iterdir()), [])
    def test_corrupt_capture_is_isolated_and_new_data_can_be_saved(self):
        revision = self.saved()
        response = self.capture({'revision': revision, 'name': '首次', 'frames': FRAMES})
        self.assertEqual(response.status_code, 200)
        saved = self.root / 'captures' / (response.json()['id'] + '.json')
        saved.write_text('{bad', encoding='utf8')
        listing = self.get()
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.json()['captures'], [])
        self.assertEqual(len(listing.json()['warnings']), 1)
        self.assertEqual(self.capture({'revision': revision, 'name': '二次', 'frames': FRAMES}).status_code, 200)
        self.assertEqual(self.post({'revision': revision, 'profile': None}).status_code, 200)
        self.assertEqual(saved.read_text(encoding='utf8'), '{bad')
    def test_profile_snapshot_survives_profile_edit(self):
        revision = self.saved()
        summary = self.capture({'revision': revision, 'name': '首次', 'frames': FRAMES}).json()
        updated = copy.deepcopy(PROFILE); updated['info']['revision'] = 'r2'
        change = self.post({'revision': revision, 'profile': updated})
        self.assertEqual(change.status_code, 200)
        endpoint = '/api/plc/linkscope/captures/' + summary['id']
        loaded = self.client.get(endpoint, params={'workspaceId': self.a}, headers=WINDOW)
        self.assertEqual(loaded.json()['profile']['info']['revision'], 'r1')
        self.assertEqual(self.capture({'revision': revision, 'name': '旧版本', 'frames': FRAMES}).status_code, 409)
    def test_listing_uses_summary_and_does_not_parse_capture(self):
        revision = self.saved()
        self.assertEqual(self.capture({'revision': revision, 'name': '首次', 'frames': FRAMES}).status_code, 200)
        original = linkscope_store.load_file
        def guarded(file, model, limit):
            if model is linkscope_store.CaptureFile:
                raise AssertionError('listing parsed a full capture')
            return original(file, model, limit)
        with patch.object(linkscope_store, 'load_file', side_effect=guarded):
            response = self.get()
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(response.json()['captures']), 1)
    def test_changed_mtime_or_missing_summary_revalidates_only_that_capture(self):
        import os
        revision = self.saved()
        response = self.capture({'revision': revision, 'name': '同步测试', 'frames': FRAMES})
        ident = response.json()['id']; file = self.root / 'captures' / (ident + '.json')
        before = file.stat(); os.utime(file, ns=(before.st_atime_ns, before.st_mtime_ns + 1000000000))
        response = self.get()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['captures'][0]['id'], ident)
        self.assertEqual(response.json()['warnings'], [])
        (self.root / 'captures' / (ident + '.summary')).unlink()
        response = self.get()
        self.assertEqual(response.json()['captures'][0]['id'], ident)
        self.assertEqual(response.json()['warnings'], [])

    def test_optional_units_and_zero_point_timestamp(self):
        revision = self.get().json()['revision']
        original = copy.deepcopy(PROFILE)
        original['signals'][1]['unit'] = ''
        original['units'] = {'WeightKg': 'kg'}
        updated = self.post({'revision': revision, 'profile': original})
        self.assertEqual(updated.status_code, 200, updated.text)
        revision = updated.json()['revision']
        frames = copy.deepcopy(FRAMES)
        frames[0]['values']['WeightKg']['timeMs'] = 0
        saved = self.capture({'revision': revision, 'name': '单位', 'frames': frames})
        self.assertEqual(saved.status_code, 200, saved.text)
        loaded = self.client.get('/api/plc/linkscope/captures/' + saved.json()['id'], params={'workspaceId': self.a}, headers=WINDOW)
        self.assertEqual(loaded.json()['profile']['units'], {'WeightKg': 'kg'})
        self.assertEqual(loaded.json()['frames'][0]['values']['WeightKg']['timeMs'], 0)
        for units in ({'FeedBox': 'mm'}, {'unknown': 'kg'}, {'WeightKg': '  '}, {'WeightKg': 'x'*25}):
            with self.subTest(units=units):
                bad = {**original, 'units': units}
                self.assertEqual(self.post({'revision': revision, 'profile': bad}).status_code, 422)
        bad = copy.deepcopy(original); bad['signals'][1]['unit'] = 'kg'
        self.assertEqual(self.post({'revision': revision, 'profile': bad}).status_code, 422)
    def test_old_profiles_and_captures_without_units_remain_readable(self):
        import json
        revision = self.saved()
        summary = self.capture({'revision': revision, 'name': '旧记录', 'frames': FRAMES}).json()
        pf = self.root / 'profile.json'
        data = json.loads(pf.read_text(encoding='utf8')); data['profile'].pop('units')
        pf.write_text(json.dumps(data, ensure_ascii=False), encoding='utf8')
        cf = self.root / 'captures' / (summary['id'] + '.json')
        data = json.loads(cf.read_text(encoding='utf8')); data['profile'].pop('units')
        cf.write_text(json.dumps(data, ensure_ascii=False), encoding='utf8')
        self.assertEqual(self.get().json()['profile']['units'], {})
        response = self.client.get('/api/plc/linkscope/captures/' + summary['id'], params={'workspaceId': self.a}, headers=WINDOW)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['profile']['units'], {})
        self.assertEqual(len(self.get().json()['captures']), 1)
