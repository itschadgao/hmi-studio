import json
import os
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend import agent_history, app as api, device_registry, line, mcp_data, plc, sequences, vsims
from backend.storage import Store
from backend.workspaces import WorkspaceCatalog


class AgentDataTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory(dir=os.environ.get('TEMP'))))
        catalog = WorkspaceCatalog(self.home / 'local')
        self.enterContext(patch.object(api, 'workspaces', catalog))
        self.enterContext(patch.object(api, 'store', Store(catalog.data)))
        self.enterContext(patch.object(api, 'PROXY_TOKEN', 'isolated-proxy'))
        self.enterContext(patch.dict(os.environ, {'HMI_STUDIO_INSTANCE': 'isolated-instance'}))
        self.enterContext(patch.object(plc, 'PLC_ROOT', catalog.data / 'plc'))
        self.first, self.other = [catalog.create(name, self.home)['id'] for name in ('第一线', '第二线')]
        self.root = catalog.get_store(self.first).root
        frontend = FastAPI()
        frontend.middleware('http')(api.local_mutations)
        for router in (mcp_data.router, line.router, device_registry.router, api.workbench_router):
            frontend.include_router(router)
        self.client = self.enterContext(TestClient(frontend))
        self.proxy = {'x-hmistudio-proxy': 'isolated-proxy', 'x-hmistudio-instance': 'isolated-instance'}
        self.agent = dict(self.proxy, **{'x-hmistudio-mcp': '1', 'x-hmistudio-window': '0'})
        self.window = dict(self.proxy, **{'x-hmistudio-window': '1'})
        self.ok(self.client.put('/api/workbench-context/current', headers=self.window,
                                json=dict(module='projects', workspaceId=self.first)))

    def request(self, route, body=None, *, wid=None, **params):
        kwargs = {'params': {'workspaceId': wid or self.first, **params}, 'headers': self.agent}
        url = mcp_data.BASE + '/' + route
        return self.client.get(url, **kwargs) if body is None else self.client.post(url, json=body, **kwargs)

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:500])
        return response.json()

    @staticmethod
    def variable(number, name, typ='bool'):
        return dict(id=f'{number:012x}', name=name, type=typ, unit='', source='manual',
                    manual=False if typ == 'bool' else 0, min=0, max=20, periodMs=500, signal=None, targets=[])

    def project(self, resource, revision, **data):
        return self.request(resource, dict(revision=revision, **data))

    def snapshot(self, kind, identity, history_id):
        with plc.automation_scope(self.root):
            return agent_history.read(self.first, kind, identity, history_id)['payload']

    def station(self, ident, sequence_id):
        sequence = sequences.Sequence(name='送料步序', steps=[dict(id='s1', no=10)],
            variables=[dict(name='Extend', dir='output', type='Bool'), dict(name='Home', dir='input', type='Bool')])
        with plc.automation_scope(self.root):
            sequences._write(sequence_id, sequence)
            config = vsims._record(ident, dict(name='送料工位', sequenceId=sequence_id,
                devices=[dict(id='Cylinder', name='送料缸', kind='cylinder', extend='Extend', retracted='Home',
                    params=dict(solenoid='single', stroke=5, tExtend=100, tRetract=100, sensorBand=0))]))
            vsims._write(vsims.vsims_dir() / ident / 'vsim.json', config)
        return ident

    def test_only_a_saved_agent_change_refreshes_the_window(self):
        def writes():
            return self.ok(self.client.post('/api/workbench-context/navigation/claim', headers=self.window,
                                            json=dict(window='a' * 32, seen=99)))['writes']
        start = writes()
        revision = self.ok(self.request('variables'))['revision']
        body = dict(variables=[self.variable(1, 'Extend')])
        self.ok(self.project('variables', revision, **body))
        self.assertEqual(writes(), start)
        self.assertEqual(self.project('variables', 'x' * 64, **body, dry_run=False).status_code // 100, 4)
        self.assertEqual(writes(), start)
        self.ok(self.project('variables', revision, **body, dry_run=False))
        self.assertEqual(writes(), start + 1)

    def test_workspace_required_browser_denied_and_desktop_gates_preserved(self):
        endpoint = mcp_data.BASE + '/schema'
        self.assertEqual(self.client.get(endpoint, headers=self.agent).status_code, 400)
        self.assertEqual(self.client.get(endpoint + f'?workspaceId={self.first}&workspaceId=local',
                                         headers=self.agent).status_code, 400)
        self.assertEqual(self.client.get(endpoint, params={'workspaceId': self.first},
                                         headers=dict(self.agent, origin='http://127.0.0.1:8767')).status_code, 403)
        schema = self.ok(self.request('schema'))['schemas']
        self.assertEqual(schema.keys(), {'variables', 'devices', 'line', 'restoreVariablesOrDevices', 'restoreLine'})
        self.assertTrue(schema['line']['properties']['dry_run']['default'])
        for route in ('line', 'device-registry'):
            self.assertEqual(self.client.get('/api/plc/' + route, params={'workspaceId': self.first},
                                             headers=self.agent).status_code, 403)

    def test_variable_binding_preview_and_archive_before_replace(self):
        ident = self.station('a' * 12, 'b' * 12)
        self.assertEqual(self.ok(self.request('line-stations'))['items'][0]['vsimId'], ident)
        target = self.ok(self.request('variable-targets', query='Home'))['items'][0]
        rule = self.variable(1, '到位')
        rule['targets'] = [{key: target[key] for key in ('id', 'stamp')}]
        path = self.root / 'plc' / 'project-variables.json'
        initial = self.ok(self.request('variables'))['revision']
        preview = self.ok(self.project('variables', initial, variables=[rule], routes={'scope:a': rule['id']}))
        self.assertTrue(preview['dry_run'])
        self.assertFalse(path.exists())
        created = self.ok(self.project('variables', initial, variables=[rule], routes={'scope:a': rule['id']}, dry_run=False))
        self.assertEqual(self.ok(self.request('variables', wid=self.other))['items'], [])
        stored_binding = self.ok(self.request('variable-targets', variableId=rule['id'], id=target['id']))['binding']
        self.assertTrue(stored_binding['valid'])
        self.assertEqual(stored_binding['last']['name'], 'Home')
        original_bytes = path.read_bytes()
        original = json.loads(original_bytes)
        change = dict(rule, name='缸原位', manual=True)
        self.assertEqual(self.project('variables', initial, variables=[change], dry_run=False).status_code, 409)
        self.assertEqual(self.project('variables', created['revision'], variables=[dict(change, targets=[])]).status_code, 422)
        for key, value in (('runtime', True), ('name', 'LS4-' + 'd' * 32)):
            self.assertEqual(self.project('variables', created['revision'], variables=[dict(change, **{key: value})]).status_code, 422)
        with patch.object(agent_history, 'archive', side_effect=HTTPException(409, '无法归档')):
            self.assertEqual(self.project('variables', created['revision'], variables=[change], dry_run=False).status_code, 409)
            self.assertEqual(path.read_bytes(), original_bytes)
        edited = self.ok(self.project('variables', created['revision'], variables=[change], dry_run=False))
        self.assertEqual(self.snapshot('project-variables', 'definitions', edited['historyId']), original)
        row = self.ok(self.request('variables', id=rule['id']))
        self.assertEqual(row['variable']['name'], '缸原位')
        self.assertEqual(row['routes'], {'scope:a': rule['id']})
        same = self.ok(self.project('variables', edited['revision'], variables=[change], dry_run=False))
        self.assertIsNone(same['historyId'])
        self.assertEqual(same['revision'], edited['revision'])
        history = edited['historyId']
        edited_bytes = path.read_bytes()
        self.assertEqual(self.project('variables', created['revision'], historyId=history).status_code, 409)
        self.assertTrue(self.ok(self.project('variables', edited['revision'], historyId=history))['dry_run'])
        self.assertEqual(path.read_bytes(), edited_bytes)
        restored = self.ok(self.project('variables', edited['revision'], historyId=history, dry_run=False))
        self.assertEqual(self.ok(self.request('variables', id=rule['id']))['variable']['name'], '到位')
        self.assertEqual(self.snapshot('project-variables', 'definitions', restored['historyId']), json.loads(edited_bytes))
        second = self.variable(2, '新增变量')
        added = self.ok(self.project('variables', restored['revision'], variables=[second], dry_run=False))
        self.assertEqual(self.project('variables', added['revision'], historyId=history).status_code, 422)
        foreign_revision = self.ok(self.request('variables', wid=self.other))['revision']
        self.assertEqual(self.request('variables', dict(revision=foreign_revision, historyId=history), wid=self.other).status_code, 404)

    def test_device_source_revision_and_complete_device_history(self):
        self.station('a' * 12, 'b' * 12)
        result = self.ok(self.request('device-sources', query='送料缸'))
        source = result['items'][0]
        self.assertEqual(self.ok(self.request('device-sources', id=source['id']))['source']['kind'], 'sim')
        draft = dict(code='C1', name='推杆', category='气缸', parameters=[dict(name='行程', value='5', unit='mm')],
                     bindings=[{key: source[key] for key in ('id', 'stamp')}])
        path = self.root / 'plc' / 'device-registry.json'
        preview = self.ok(self.project('devices', result['revision'], device=draft))
        self.assertTrue(preview['dry_run'])
        self.assertFalse(path.exists())
        created = self.ok(self.project('devices', result['revision'], device=draft, dry_run=False))
        original = json.loads(path.read_bytes())
        row = self.ok(self.request('devices', id=created['id']))
        self.assertEqual(row['device']['parameters'][0]['unit'], 'mm')
        self.assertEqual(self.request('devices', id=created['id'], wid=self.other).status_code, 404)
        omitted = dict(draft, parameters=[])
        self.assertEqual(self.project('devices', row['revision'], id=created['id'], device=omitted).status_code, 422)
        changed = dict(draft, name='送料推杆', notes='可恢复的新备注')
        saved = self.ok(self.project('devices', row['revision'], id=created['id'], device=changed, dry_run=False))
        self.assertEqual(self.snapshot('device-registry', 'registry', saved['historyId']), original)
        edited = self.ok(self.request('devices', id=created['id']))
        self.assertEqual(edited['device']['name'], '送料推杆')
        edited_payload = json.loads(path.read_bytes())
        preview = self.ok(self.project('devices', edited['revision'], historyId=saved['historyId']))
        self.assertEqual(preview['devices'], [created['id']])
        self.assertEqual(json.loads(path.read_bytes()), edited_payload)
        restored = self.ok(self.project('devices', edited['revision'], historyId=saved['historyId'], dry_run=False))
        self.assertEqual(self.snapshot('device-registry', 'registry', restored['historyId']), edited_payload)
        self.assertEqual(self.ok(self.request('devices', id=created['id']))['device']['name'], '推杆')
        current = self.ok(self.request('devices'))['revision']
        self.ok(self.project('devices', current, device=dict(draft, code='C2', name='新设备', bindings=[]), dry_run=False))
        self.assertEqual(self.project('devices', self.ok(self.request('devices'))['revision'],
                                      historyId=saved['historyId']).status_code, 422)

    def test_line_complete_model_port_validation_and_read_only_reports(self):
        entries = [self.variable(1, '送料'), self.variable(2, '原位')]
        before = self.ok(self.request('variables'))['revision']
        var_rev = self.ok(self.project('variables', before, variables=entries, dry_run=False))['revision']
        station_id = self.station('a' * 12, 'b' * 12)
        station = self.ok(self.request('line-stations', id=station_id))['station']
        ports = station.pop('ports')
        self.assertEqual([port['port'] for port in ports], ['Extend', 'Home'])
        station.pop('name')
        station['signals'] = [dict(port, id=entry['id'], name=entry['name']) for port, entry in zip(ports, entries, strict=True)]
        data = dict(periodMs=20, stations=[station])
        incomplete = deepcopy(data)
        incomplete['stations'][0]['signals'].pop(0)
        initial = self.ok(self.request('line'))['revision']
        self.assertEqual(self.project('line', initial, variablesRevision=var_rev, plan=incomplete).status_code, 422)
        self.assertTrue(self.ok(self.project('line', initial, variablesRevision=var_rev, plan=data))['dry_run'])
        path = self.root / 'plc' / 'line.json'
        self.assertFalse(path.exists())
        created = self.ok(self.project('line', initial, variablesRevision=var_rev, plan=data, dry_run=False))
        original = json.loads(path.read_bytes())
        self.assertEqual(self.ok(self.request('line'))['plan'], data)
        self.assertIsNone(self.ok(self.request('line', wid=self.other))['plan'])
        edited = self.ok(self.project('line', created['revision'], variablesRevision=var_rev,
                                      plan=dict(data, periodMs=50), dry_run=False))
        self.assertEqual(self.snapshot('line', 'plan', edited['historyId']), original)
        self.assertEqual(self.ok(self.request('line'))['plan']['periodMs'], 50)
        edited_payload = json.loads(path.read_bytes())
        recovery = dict(variablesRevision=var_rev, historyId=edited['historyId'])
        self.assertTrue(self.ok(self.project('line', edited['revision'], **recovery))['dry_run'])
        self.assertEqual(json.loads(path.read_bytes()), edited_payload)
        restored = self.ok(self.project('line', edited['revision'], **recovery, dry_run=False))
        self.assertEqual(self.snapshot('line', 'plan', restored['historyId']), edited_payload)
        self.assertEqual(self.ok(self.request('line'))['plan']['periodMs'], 20)
        report = self.ok(self.client.post('/api/plc/line/reports', params={'workspaceId': self.first},
            headers=self.window, json=dict(name='隔离诊断', passed=True, elapsedMs=100, cycles=1, detail='运行记录')))
        self.assertEqual(self.ok(self.request('line-reports'))['items'][0]['id'], report['id'])
        self.assertEqual(self.ok(self.request('line-reports', id=report['id']))['report']['detail'], '运行记录')
        self.assertEqual(self.request('line-reports', {}).status_code, 405)
