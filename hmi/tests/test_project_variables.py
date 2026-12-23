"""Exercise project variable definitions and immutable captures in isolated workspaces."""
import copy
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import app as api, models, plc, project_variables as store
from backend.storage import Store, atomic_json
from backend.workspaces import WorkspaceCatalog


WINDOW = {'x-hmistudio-window': '1'}
BASE = '/api/plc/project-variables'
INT = '0' * 12
BOOL = '1' * 12
REAL = '2' * 12


def variable(ident=INT, name='数量', typ='int', **changes):
    return dict(id=ident, name=name, type=typ, unit='', source='manual', manual=False if typ == 'bool' else 0,
                min=0, max=100, periodMs=500, signal=None, targets=[]) | changes


def binding(target):
    return dict(id=target['id'], stamp=target['stamp'], label=target['name'])


def sample(time, value, quality='good'):
    return dict(timeMs=time, value=value, q=quality)


class ProjectVariableTests(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        catalog = WorkspaceCatalog(home / 'local')
        self.enterContext(patch.object(api, 'workspaces', catalog))
        self.enterContext(patch.object(api, 'store', Store(catalog.data)))
        self.enterContext(patch.object(api, 'PROXY_TOKEN', None))
        self.enterContext(patch.object(plc, 'PLC_ROOT', catalog.data / 'plc'))
        self.a, self.b = (catalog.create(name, home)['id'] for name in ('灌装线', '包装线'))
        self.workspace = catalog.get_store(self.a)
        self.root = self.workspace.root
        self.plc = self.root / 'plc'
        self.file = self.plc / store.VARIABLE_FILE
        self.other = catalog.get_store(self.b).root / 'plc' / store.VARIABLE_FILE
        app = FastAPI()
        app.middleware('http')(api.local_mutations)
        app.include_router(store.router)
        self.client = self.enterContext(TestClient(app))

    def get(self, path=BASE, workspace=None, headers=WINDOW, status=200):
        response = self.client.get(path, params={'workspaceId': workspace or self.a}, headers=headers)
        self.assertEqual(status, response.status_code, response.text[:400])
        return response.json()

    def post(self, revision, variables, routes=None, workspace=None, status=200, headers=WINDOW):
        response = self.client.post(BASE, params={'workspaceId': workspace or self.a}, headers=headers,
                                    json=dict(revision=revision, variables=variables, routes=routes or {}))
        self.assertEqual(status, response.status_code, response.text[:400])
        return response.json()

    def test_transient_share_code_cannot_be_saved_in_names_or_units(self):
        code = 'LS4-' + 'a' * 32
        revision = self.get()['revision']
        for item in (variable(name=code), variable(unit=code)):
            result = self.post(revision, [item], status=422)
            self.assertNotIn(code, str(result))
        self.assertFalse(self.file.exists())
        revision = self.post(revision, [variable()])['revision']
        before = self.file.read_bytes()
        response = self.client.post(BASE + '/captures', params={'workspaceId': self.a}, headers=WINDOW,
                                    json=dict(revision=revision, name='临时 ' + code, frames=[
                                        dict(seq=1, timeMs=100, values={INT: sample(100, 42)})]))
        self.assertEqual(422, response.status_code)
        self.assertNotIn(code, response.text)
        self.assertEqual([], self.get()['captures'])
        self.assertEqual(before, self.file.read_bytes())

    def source_files(self):
        controller = self.root / 'plc-projects' / ('f' * 12)
        self.point = dict(id='point1', name='传感器', signal='DI', data_type='Bool', description='到位',
                          address=dict(area='I', byte=0, bit=0, width='X', raw='I0.0'))
        atomic_json(controller / 'project.json', dict(id=controller.name, name='主控'))
        atomic_json(controller / 'work/现场.points.json', dict(points=[self.point]))
        screen = models.Project(name='检重画面', pages=[models.Page(id='home', name='主页')], variables=[
            models.Variable(id='drive-value', name='DriveValue', type='number', initial=0.0),
            models.Variable(id='note-value', name='TextValue', type='string', initial=''),
        ])
        self.workspace.save(screen, create=True)
        self.sequence = self.plc / 'sequences' / ('a' * 12 + '.json')
        self.input_sequence = self.plc / 'sequences' / ('b' * 12 + '.json')
        self.sequence_data = dict(id=self.sequence.stem, name='主步序', steps=[dict(id='s0', no=1)], variables=[
            dict(name='Counter', type='DInt', dir='output'),
            dict(name='Setpoint', type='Int', dir='input'),
            dict(name='Seconds', type='Time', dir='static'),
            dict(name='Status', type='Bool', dir='output'),
        ])
        atomic_json(self.sequence, self.sequence_data)
        atomic_json(self.input_sequence, dict(id=self.input_sequence.stem, name='分拣步序', steps=[dict(id='s0', no=1)],
                                             variables=[dict(name='InputLimit', type='Int', dir='input')]))

    def test_explicit_window_scope_and_optimistic_save(self):
        initial = self.get()
        self.assertEqual(initial['variables'], [])
        self.assertEqual(initial['captures'], [])
        self.assertNotEqual(initial['revision'], self.get(workspace=self.b)['revision'])
        self.assertFalse(self.plc.exists())
        self.get(headers={}, status=403)
        self.post(initial['revision'], [variable()], status=403, headers={})
        self.assertEqual(422, self.client.get(BASE, headers=WINDOW).status_code)
        self.assertEqual(404, self.client.get(BASE, params={'workspaceId': '../outside'}, headers=WINDOW).status_code)
        self.assertEqual(400, self.client.get(BASE, params=[('workspaceId', self.a), ('workspaceId', self.b)],
                                              headers=WINDOW).status_code)
        self.post(initial['revision'], [variable()], workspace=self.b, status=409)
        saved = self.post(initial['revision'], [variable()], {'scope:a': INT, 'vsim:' + 'f'*12 + ':12x-y0:f1': INT})
        self.assertEqual(saved, self.get())
        self.assertEqual(list(self.plc.iterdir()), [self.file])
        self.assertFalse(self.other.exists())
        self.post(initial['revision'], [variable(name='冲突')], status=409)

    def test_application_mounts_all_routes_without_starting_a_desktop(self):
        app_client = TestClient(api.app)
        self.addCleanup(app_client.close)
        initial = app_client.get(BASE, params={'workspaceId': self.a}, headers=WINDOW)
        self.assertEqual(initial.status_code, 200, initial.text)
        request = dict(revision=initial.json()['revision'], variables=[variable()], routes={})
        updated = app_client.post(BASE, params={'workspaceId': self.a}, headers=WINDOW, json=request)
        self.assertEqual(updated.status_code, 200, updated.text)
        capture = dict(revision=updated.json()['revision'], name='接口挂载',
                       frames=[dict(seq=20, timeMs=2000, values={INT: sample(2000, 7)})])
        archived = app_client.post(BASE + '/captures', params={'workspaceId': self.a}, headers=WINDOW, json=capture)
        self.assertEqual(archived.status_code, 200, archived.text)
        detail = app_client.get(BASE + '/captures/' + archived.json()['id'], params={'workspaceId': self.a}, headers=WINDOW)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()['frames'], capture['frames'])

    def test_two_windows_cannot_save_the_same_revision(self):
        revision = self.get()['revision']

        def change(name):
            return self.client.post(BASE, params={'workspaceId': self.a}, headers=WINDOW,
                                    json=dict(revision=revision, variables=[variable(name=name)], routes={}))

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(change, ('先保存', '后保存')))
        self.assertEqual(sorted(response.status_code for response in responses), [200, 409])
        saved = next(response.json() for response in responses if response.status_code == 200)
        self.assertEqual(self.get(), saved)

    def test_validate_required_fields_types_signals_and_routes(self):
        revision = self.get()['revision']
        signal = dict(sourceId='source', revision='r1', mode='demo', key='raw.weight-1', type='int', unit='kg')
        invalid = [
            variable(manual=True), variable(manual=2.5), variable(manual=2**53), variable(min=True),
            variable(min=1.5), variable(min=101), variable(max=2**53), variable(periodMs='300'),
            variable(periodMs=199), variable(periodMs=3600001), variable(name=' '), variable(name='A\nB'),
            variable(id='A'*12), variable(typ='bool', unit='kg'), variable(typ='bool', manual=0),
            variable(source='replay'), variable(source='linkscope', signal=signal),
            variable(source='linkscope', unit='kg', signal=signal | {'type':'real'}),
            variable(source='linkscope', unit='kg', signal=signal | {'key':'bad key'}),
            variable(source='linkscope', unit='kg', signal=signal | {'mode':'unknown'}),
            variable(source='linkscope', unit='kg', signal=signal | {'session':'secret'}),
            {key: value for key, value in variable().items() if key != 'signal'},
        ]
        for item in invalid:
            with self.subTest(item=item):
                self.post(revision, [item], status=422)
        self.post(revision, [variable(name='Scale'), variable(REAL, ' sCALE ', 'real')], status=422)
        for routes in ({'scope:f': INT}, {'pid:state': INT}, {'motion:speed': REAL},
                       {'vsim:bad:channel': INT}, {'vsim:' + 'f'*12 + ':信号': INT}, {'constructor': INT}):
            with self.subTest(routes=routes):
                self.post(revision, [variable()], routes, status=422)
        self.assertFalse(self.file.exists())
        long_unit = 'x' * 64
        valid = variable(REAL, '称重', 'real', source='linkscope', unit=long_unit,
                         signal=signal | {'unit':long_unit}, manual=0.25, min=-5.5)
        self.assertEqual(self.post(revision, [valid])['variables'], [valid])

    def test_targets_types_directions_and_source_files_stay_unmodified(self):
        self.source_files()
        atomic_json(self.plc / 'engineering-links.json', {'unexpected': 'ignored'})
        before = {file: file.read_bytes() for file in self.root.rglob('*.json')}
        state = self.get()
        targets = {item['name']: item for item in state['targets']}
        self.assertNotIn('TextValue', targets)
        io = targets['传感器']
        self.assertEqual((io['ref'], io['point'], io['type'], io['nativeType']), ('现场.points.json', 'point1', 'bool', 'DI'))
        self.assertEqual((targets['DriveValue']['ref'], targets['DriveValue']['nativeType']), ('drive-value', 'number'))
        self.assertEqual((targets['Counter']['ref'], targets['Counter']['nativeType']), ('counter', 'DInt'))
        bind = lambda *names: [binding(targets[name]) for name in names]
        for item in (
            variable(targets=bind('Counter')),
            variable(source='sequence', targets=bind('Setpoint')),
            variable(source='sequence', targets=bind('Counter', 'Setpoint')),
            variable(source='sequence', targets=bind('Counter', 'Seconds')),
            variable(source='sequence', targets=bind('Seconds')),
            variable(REAL, '浮点', 'real', targets=bind('InputLimit')),
            variable(targets=bind('传感器')),
            variable(source='station', targets=bind('Counter', 'Seconds')),
            variable(source='station', targets=bind('传感器')),
        ):
            self.post(state['revision'], [item], status=422)
        self.post(state['revision'], [variable(targets=bind('DriveValue')),
                                      variable(REAL, '另一项', 'real', targets=bind('DriveValue'))], status=422)
        output = self.post(state['revision'], [
            variable(source='sequence', targets=bind('Counter', 'InputLimit', 'DriveValue')),
            variable(REAL, '毫秒', 'real', source='sequence', unit='ms', targets=bind('Seconds')),
            variable(BOOL, '到位', 'bool', source='sequence', targets=bind('Status', '传感器')),
        ])
        self.assertFalse(output['warnings'])
        self.assertEqual(len(output['variables'][0]['targets']), 3)
        station = self.post(output['revision'], [variable(source='station', targets=bind('Setpoint'))])
        self.assertEqual(station['variables'][0]['source'], 'station')
        self.assertEqual(self.get()['variables'], station['variables'])
        self.assertEqual({file: file.read_bytes() for file in before}, before)

    def test_stale_bindings_can_be_retained_reconfirmed_or_removed(self):
        self.source_files()
        state = self.get()
        target = next(item for item in state['targets'] if item['name'] == 'Counter')
        forged = target | {'name':'伪造名称', 'owner':'f'*12, 'ref':'fake'}
        variable_with_binding = variable(source='sequence', targets=[binding(target) | {'last':forged}])
        saved = self.post(state['revision'], [variable_with_binding])
        self.assertEqual(saved['variables'][0]['targets'][0]['last'], target)
        self.sequence_data['variables'][0]['address'] = '%MD0'
        atomic_json(self.sequence, self.sequence_data)
        changed = self.get()
        self.assertEqual(changed['revision'], saved['revision'])
        self.assertTrue(changed['warnings'])
        self.assertEqual(changed['variables'], saved['variables'])
        self.post(changed['revision'], [variable(REAL, '替换', source='sequence', targets=[binding(target)])], status=422)
        retained = self.post(changed['revision'], [variable_with_binding | {'manual': 10}])
        self.assertTrue(retained['warnings'])
        self.assertEqual(retained['variables'][0]['targets'][0]['last'], target)
        updated = next(item for item in changed['targets'] if item['id'] == target['id'])
        self.assertNotEqual(updated['stamp'], target['stamp'])
        reconfirmed = self.post(retained['revision'], [variable(source='sequence', targets=[binding(updated)])])
        self.assertFalse(reconfirmed['warnings'])
        self.assertEqual(reconfirmed['variables'][0]['targets'][0]['last'], updated)
        self.sequence.unlink()
        missing = self.get()
        self.assertTrue(missing['warnings'])
        self.post(missing['revision'], [variable(source='sequence')], status=422)
        self.assertFalse(self.post(missing['revision'], [variable()])['warnings'])

    def test_path_and_file_corruption_are_rejected(self):
        initial = self.get()
        self.plc.mkdir()
        original = Path.lstat

        def reparse(path, *args, **kwargs):
            if path == self.plc:
                return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=0x400)
            return original(path, *args, **kwargs)

        with patch.object(Path, 'lstat', autospec=True, side_effect=reparse):
            self.get(status=409)
            self.post(initial['revision'], [variable()], status=409)
        self.assertEqual(list(self.plc.iterdir()), [])
        self.file.write_bytes(b'{damaged')
        self.get(status=409)
        self.post(initial['revision'], [variable()], status=409)
        self.assertEqual(self.file.read_bytes(), b'{damaged')

    def test_capture_is_project_scoped_and_snapshots_variables(self):
        self.source_files()
        initial = self.get()
        target = next(item for item in initial['targets'] if item['name'] == '传感器')
        saved = self.post(initial['revision'], [variable(), variable(BOOL, '检测', 'bool', source='simulation',
                                                                    targets=[binding(target)])], {'pid:pv': INT})
        frames = [dict(seq=10, timeMs=1001, values={INT: sample(1000, 24), BOOL: sample(1000, False)}),
                  dict(seq=11, timeMs=1002, values={INT: sample(1002, None, 'stale'), BOOL: sample(0, None, 'bad')})]

        def save(data, revision=saved['revision'], status=200):
            request = dict(revision=revision, name='检重片段', frames=data)
            response = self.client.post(BASE + '/captures', params={'workspaceId': self.a}, headers=WINDOW, json=request)
            self.assertEqual(status, response.status_code, response.text[:400])
            return response.json()

        save(frames, initial['revision'], 409)
        for edit in (
            lambda rows: rows[1].update(seq=12), lambda rows: rows[1].update(timeMs=1001),
            lambda rows: rows[0]['values'].pop(INT), lambda rows: rows[0]['values'][INT].update(value=2.5),
            lambda rows: rows[0]['values'][INT].update(value=2**53), lambda rows: rows[0]['values'][INT].update(timeMs=1003),
            lambda rows: rows[1]['values'][INT].update(value=10), lambda rows: rows[0]['values'][BOOL].update(value=0),
        ):
            broken = copy.deepcopy(frames)
            edit(broken)
            save(broken, status=422)
        save([], status=422)
        self.assertFalse((self.plc / store.CAPTURE_FOLDER).exists())
        summary = save(frames)
        detail_path = BASE + '/captures/' + summary['id']
        self.assertEqual((summary['count'], summary['startMs'], summary['endMs']), (2, 1001, 1002))
        self.assertEqual(self.get(workspace=self.b)['captures'], [])
        self.get(detail_path, workspace=self.b, status=404)
        self.post(saved['revision'], [variable(name='新计数', manual=30)], {'scope:b': INT})
        self.assertEqual(self.get(detail_path), dict(workspaceId=self.a, summary=summary, variables=saved['variables'],
                                                     routes=saved['routes'], frames=frames))
        self.assertEqual(self.get()['captures'], [summary])
        self.assertEqual(self.get(detail_path)['variables'][1]['targets'][0]['last'], target)

    def test_capture_sample_limit_counts_every_variable_per_frame(self):
        variables = [store.Variable.model_validate(variable(f'{i:012x}', str(i))) for i in range(17)]
        frame = store.Frame(seq=1, timeMs=1000, values={})
        with self.assertRaisesRegex(ValueError, '65536'):
            store.validate_frames(variables, [frame] * 4096)

    def test_capture_listing_uses_summary_and_isolates_corrupt_files(self):
        revision = self.post(self.get()['revision'], [variable()])['revision']
        frame = dict(seq=1, timeMs=1000, values={INT: sample(1000, 3)})
        response = self.client.post(BASE + '/captures', params={'workspaceId': self.a}, headers=WINDOW,
                                    json=dict(revision=revision, name='首条', frames=[frame]))
        self.assertEqual(200, response.status_code, response.text)
        summary = response.json()
        original = store.read

        def guarded(file, model, limit):
            if model is store.CaptureFile:
                raise AssertionError('listing should read only the valid summary')
            return original(file, model, limit)

        with patch.object(store, 'read', side_effect=guarded):
            self.assertEqual(self.get()['captures'], [summary])
        file = self.plc / store.CAPTURE_FOLDER / (summary['id'] + '.json')
        file.write_bytes(b'broken')
        result = self.get()
        self.assertEqual(result['captures'], [])
        self.assertTrue(result['warnings'])
        self.get(BASE + '/captures/' + summary['id'], status=409)
        self.assertEqual(result['revision'], revision)
