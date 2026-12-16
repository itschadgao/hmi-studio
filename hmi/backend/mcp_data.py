"""MCP access to saved project variables, equipment and line configuration."""
from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Annotated, Any, Literal
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import Field, ValidationError, model_validator

from . import closed_loop, device_registry as devices, engineering_links as links, line, plc
from . import pm_link, project_variables as variables, vsim_validation as sim
from .linkscope_store import Ident, Revision, Strict, WorkspaceID


BASE = '/api/plc/agent-data'
WORKSPACE = re.compile(r'(?:local|[a-f0-9]{32})')
PRIVATE = re.compile(r'\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S', re.IGNORECASE)
Offset = Annotated[int, Query(ge=0)]
Limit = Annotated[int, Query(ge=1, le=64)]
Search = Annotated[str, Query(max_length=100)]
HistoryID = Annotated[str, Field(pattern=r'^[a-f0-9]{32}$')]


def explicit_workspace(request: Request):
    ids = request.query_params.getlist('workspaceId')
    if len(ids) != 1 or not WORKSPACE.fullmatch(ids[0]):
        raise HTTPException(400, '请明确指定唯一有效的 workspaceId')
    if 'origin' in request.headers or 'sec-fetch-site' in request.headers:
        raise HTTPException(403, '项目自动化接口仅接受本机 Agent 请求')


router = APIRouter(prefix=BASE, dependencies=[Depends(explicit_workspace)])


class TargetReference(Strict):
    id: links.KEY
    stamp: links.KEY


class VariableDraft(variables.Variable):
    targets: list[TargetReference] = Field(default_factory=list, max_length=2048)


class VariableChange(Strict):
    revision: Revision
    variables: list[VariableDraft] = Field(default_factory=list, max_length=256)
    routes: dict[str, Ident] = Field(default_factory=dict, max_length=512)
    dry_run: bool = True

    @model_validator(mode='after')
    def validate_batch(self):
        if not self.variables and not self.routes:
            raise ValueError('请至少提供一条定义或分析通道')
        if len({row.id for row in self.variables}) != len(self.variables):
            raise ValueError('一次提交中的变量 ID 不得重复')
        return self


class DeviceChange(Strict):
    revision: Revision
    id: devices.DEVICE_ID | None = None
    device: devices.Draft
    dry_run: bool = True


class LineChange(Strict):
    revision: Revision
    variablesRevision: Revision
    plan: line.Plan
    dry_run: bool = True


class RestoreChange(Strict):
    revision: Revision
    historyId: HistoryID
    dry_run: bool = True


class LineRestore(RestoreChange):
    variablesRevision: Revision


def page(rows, offset, limit):
    end = offset + limit
    return dict(items=rows[offset:end], total=len(rows), nextOffset=end if end < len(rows) else None)


def find(rows, ident, label):
    row = rows.get(ident)
    if row is None:
        raise HTTPException(404, f'当前项目找不到{label}')
    return row


def match(rows, query, fields):
    needle = query.strip().casefold()
    return [row for row in rows if any(needle in str(row[key]).casefold() for key in fields)] if needle else list(rows)


def same_revision(supplied, current):
    if supplied is not None and supplied != current:
        raise HTTPException(409, '项目数据或来源已变化，请刷新后重试')


def checked(model, value):
    try:
        return model.model_validate(value)
    except ValidationError as exc:
        error = exc.errors(include_input=False, include_context=False)[0]
        raise HTTPException(422, error['msg'].removeprefix('Value error, ')) from exc


def static_content(value):
    if isinstance(value, str):
        try:
            closed_loop.safe(value, multiline=True)
        except ValueError as exc:
            raise HTTPException(422, '工程字段含不可保存的控制字符或连接信息') from exc
        if line.REPORT_PRIVATE.search(value) or line.V4_PIPE.search(value) or PRIVATE.search(value):
            raise HTTPException(422, '工程字段不能包含临时连接或凭据信息')
    elif isinstance(value, Mapping):
        for key, item in value.items():
            static_content(key)
            static_content(item)
    elif isinstance(value, list):
        for item in value:
            static_content(item)


def bounded_write(path, payload, limit, *, existing, kind, identity, workspace_id, dry_run):
    encoded = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False)
    if len(encoded.replace('\n', os.linesep).encode('utf-8')) > limit:
        raise HTTPException(422, '工程文件超过存储上限')
    if dry_run:
        return None
    from .app import current_agent_workspace

    current_agent_workspace(workspace_id)
    history_id = None
    if os.path.lexists(path):
        from .agent_history import archive

        if existing is None:
            raise HTTPException(409, '工程文件已被更新，请重新载入')
        history_id = archive(workspace_id, kind, identity, existing)
    variables.write(path, payload)
    return history_id


def history_snapshot(workspace_id, kind, identity, history_id, model):
    from .agent_history import read

    return checked(model, read(workspace_id, kind, identity, history_id)['payload'])


def retain(previous, proposed, description):
    if not set(previous).issubset(proposed):
        raise HTTPException(422, f'提交须保留当前{description}，请人工合并后重试')


@router.get('/schema')
def get_schema(workspaceId: WorkspaceID):
    return dict(workspaceId=workspaceId, schemas={
        'variables': VariableChange.model_json_schema(),
        'devices': DeviceChange.model_json_schema(),
        'line': LineChange.model_json_schema(),
        'restoreVariablesOrDevices': RestoreChange.model_json_schema(),
        'restoreLine': LineRestore.model_json_schema(),
    }, notes=[
        '先读取指定项目的 revision。默认 dry_run=true，只预检。正式提交前保留已有文件的工程历史。',
        '新变量的 id 使用未占用的 12 位小写十六进制。manual 是静态初始值。按 id 修改时需保留已有目标。',
        '工程目标和设备来源通过同一 workspaceId 下的 agent-data 查询获得 id 与 stamp。',
        '设备更新请先读取完整记录。请求中的设备字段使用 Draft 结构，已有参数名称和来源 ID 须保留。',
        '整线写入需带变量表 revision，按保存的模型目录完整绑定端口，并保留已有仿真工位。',
        '按 historyId 恢复只能使用同项目同类历史，须提供当前 revision 且保留当前条目和绑定。',
        '诊断报告是已在桌面保存的仿真报告，可按报告 id 读取。',
    ])


def variable_view(item):
    return dict(item.model_dump(exclude={'targets'}), targetCount=len(item.targets))


@router.get('/variables')
def get_variables(workspaceId: WorkspaceID, id: Ident | None = None, query: Search = '',
                  revision: Revision | None = None, offset: Offset = 0, limit: Limit = 24):
    with plc.lock:
        doc = variables.current_file()
        current = variables.revision(workspaceId, doc)
        same_revision(revision, current)
        result = dict(workspaceId=workspaceId, revision=current, routes=doc.routes)
        if id is not None:
            item = find({row.id: row for row in doc.variables}, id, '变量')
            return dict(result, variable=variable_view(item), publisher=doc.publishers.get(id))
        rows = match((variable_view(item) for item in doc.variables), query, ('id', 'name', 'type', 'unit', 'source'))
        return dict(result, **page(rows, offset, limit))


@router.get('/variable-targets')
def get_variable_targets(workspaceId: WorkspaceID, id: links.KEY | None = None, variableId: Ident | None = None,
                         query: Search = '', revision: Revision | None = None, offset: Offset = 0, limit: Limit = 24):
    with plc.lock:
        doc = variables.current_file()
        current = variables.revision(workspaceId, doc)
        same_revision(revision, current)
        scan = variables.TargetScan().scan()
        targets = scan.targets()
        result = dict(workspaceId=workspaceId, revision=current, warnings=[issue['text'] for issue in scan.issues[:64]],
                      warningCount=len(scan.issues))
        if variableId is not None:
            item = find({row.id: row for row in doc.variables}, variableId, '变量')
            bindings = {binding.id: dict(binding.model_dump(), current=targets.get(binding.id),
                           valid=variables.binding_ok(item, binding, targets.get(binding.id))) for binding in item.targets}
            if id is not None:
                return dict(result, binding=find(bindings, id, '变量绑定'))
            rows = match(bindings.values(), query, ('id', 'label'))
        else:
            if id is not None:
                return dict(result, target=find(targets, id, '工程目标'))
            rows = match(targets.values(), query, ('id', 'kind', 'name', 'scope', 'address'))
        return dict(result, **page(rows, offset, limit))


@router.post('/variables')
def save_variables(workspaceId: WorkspaceID, change: VariableChange | RestoreChange):
    from .app import active_store

    static_content(change.model_dump())
    with active_store().lock, plc.lock:
        doc = variables.current_file()
        current = variables.revision(workspaceId, doc)
        same_revision(change.revision, current)
        records = {row.id: row for row in doc.variables}
        restore_order = None
        if isinstance(change, RestoreChange):
            snapshot = history_snapshot(workspaceId, 'project-variables', 'definitions', change.historyId, variables.VariableFile)
            restore_order = [row.id for row in snapshot.variables]
            retain(records, restore_order, '项目变量')
            retain(doc.routes, snapshot.routes, '分析通道')
            drafts = [variable_draft(row) for row in snapshot.variables if records.get(row.id) != row]
            route_patch = {key: ident for key, ident in snapshot.routes.items() if doc.routes.get(key) != ident}
            static_content([row.model_dump() for row in drafts])
            static_content(route_patch)
        else:
            drafts, route_patch = change.variables, change.routes
        proposed = []
        for row in drafts:
            old = records.get(row.id)
            source = (row.source, row.signal)
            previous = (old.source, old.signal) if old is not None else None
            if source != previous and any(pair[0] in ('linkscope', 'replay') or pair[1] is not None
                                          for pair in (source, previous) if pair is not None):
                raise HTTPException(422, 'LinkScope 信号和回放来源须在桌面窗口配置')
            if old is not None:
                retain((binding.id for binding in old.targets), (binding.id for binding in row.targets), '工程目标')
            item = checked(variables.Variable, {**row.model_dump(), 'targets': [
                dict(binding.model_dump(), label='') for binding in row.targets]})
            records[row.id] = item
            proposed.append(item)
        routes = {**doc.routes, **route_patch}
        ordered = list(records.values()) if restore_order is None else [records[key] for key in restore_order]
        checked(variables.Definitions, dict(variables=ordered, routes=routes))
        changed_ids = {row.id for row in proposed}
        for channel, ident in routes.items():
            if channel not in route_patch and ident not in changed_ids:
                continue
            if channel.startswith(('pid:', 'motion:')) and records[ident].type == 'bool':
                raise HTTPException(422, 'PID 和运动分析通道须绑定数值变量')
            if channel in route_patch and channel.startswith('vsim:'):
                vsim_id = channel.split(':', 2)[1]
                config = variables.data_path('vsims', vsim_id, 'vsim.json')
                try:
                    if pm_link._read(config).get('id') != vsim_id:
                        raise ValueError
                except (OSError, ValueError) as exc:
                    raise HTTPException(422, '3D 映射须引用当前项目的已保存仿真') from exc
        publishers = {key: value for key, value in doc.publishers.items() if key not in changed_ids}
        if proposed:
            scan = variables.TargetScan().scan()
            changed = variables.Definitions(variables=proposed, routes={})
            publishers.update(variables.apply_bindings(changed, doc, scan.targets()))
        new = checked(variables.VariableFile, dict(version=1, nonce=doc.nonce, variables=ordered,
                                                   routes=routes, publishers=publishers))
        history_id = None
        if new != doc:
            new.nonce = uuid4().hex[:24]
            history_id = bounded_write(variables.data_path(variables.VARIABLE_FILE), new.model_dump(), 16 << 20,
                existing=doc.model_dump(), kind='project-variables', identity='definitions',
                workspace_id=workspaceId, dry_run=change.dry_run)
        return dict(workspaceId=workspaceId, revision=current if change.dry_run else variables.revision(workspaceId, new),
                    dry_run=change.dry_run, variables=[variable_view(item) for item in proposed[:256]],
                    changedCount=len(proposed), routeChanges=route_patch, historyId=history_id)


def variable_draft(row):
    return VariableDraft(**row.model_dump(exclude={'targets'}),
                         targets=[TargetReference(id=endpoint.id, stamp=endpoint.stamp) for endpoint in row.targets])


@router.get('/devices')
def get_devices(workspaceId: WorkspaceID, id: Ident | None = None, query: Search = '',
                revision: Revision | None = None, offset: Offset = 0, limit: Limit = 24):
    with links._lock, plc.lock:
        registry = devices.Registry(workspaceId)
        same_revision(revision, registry.revision)
        return registry.query(query, id, offset, limit)


@router.get('/device-sources')
def get_device_sources(workspaceId: WorkspaceID, id: links.KEY | None = None, query: Search = '',
                       revision: Revision | None = None, offset: Offset = 0, limit: Limit = 24):
    with links._lock, plc.lock:
        registry = devices.Registry(workspaceId)
        same_revision(revision, registry.revision)
        result = dict(workspaceId=workspaceId, revision=registry.revision, kinds=links.KINDS,
                      warnings=registry.warnings[:64], warningCount=len(registry.warnings))
        if id is not None:
            return dict(result, source=find(registry.objects, id, '设备来源'))
        rows = page(match(registry.objects.values(), query, ('id', 'kind', 'scope', 'name', 'detail')), offset, limit)
        rows['items'] = [{key: value for key, value in row.items() if key not in ('links', 'suggestion', 'issues')}
                         for row in rows['items']]
        return dict(result, **rows)


@router.post('/devices')
def save_device(workspaceId: WorkspaceID, change: DeviceChange | RestoreChange):
    from .agent_history import archive
    from .app import active_store, current_agent_workspace

    with links._lock, active_store().lock, plc.lock:
        registry = devices.Registry(workspaceId)
        same_revision(change.revision, registry.revision)
        if isinstance(change, RestoreChange):
            return restore_devices(workspaceId, change, registry)
        static_content(change.device.model_dump())
        if change.id is not None:
            previous = find(registry.records, change.id, '设备')
            retain_device(previous, change.device)
        history_id = None

        def remember(snapshot):
            nonlocal history_id
            current_agent_workspace(workspaceId)
            history_id = archive(workspaceId, 'device-registry', 'registry', snapshot)

        if not change.dry_run:
            current_agent_workspace(workspaceId)
        saved = registry.change(devices.Save(action='save', revision=change.revision, id=change.id or '',
                                             device=change.device), dry_run=change.dry_run, before_save=remember)
        ident = saved['id']
        if change.dry_run:
            row = registry.query('', ident, 0, 1)['device']
            if change.id is None:
                row = {key: value for key, value in row.items() if key not in ('id', 'updatedAt')}
            return dict(workspaceId=workspaceId, revision=registry.revision, dry_run=True, device=row, historyId=None)
        return dict(workspaceId=workspaceId, id=ident, dry_run=False, historyId=history_id)


def retain_device(previous, proposed):
    retain((item.id for item in previous.bindings), (item.id for item in proposed.bindings), '设备来源')
    retain((item.name.casefold() for item in previous.parameters),
           (item.name.casefold() for item in proposed.parameters), '设备参数')


def restore_devices(workspace_id, change, registry):
    snapshot = history_snapshot(workspace_id, 'device-registry', 'registry', change.historyId, devices.RegistryFile)
    restore_order = [record.id for record in snapshot.devices]
    retain(registry.records, restore_order, '设备')
    order_changed = list(registry.records) != restore_order
    changed = []
    for record in snapshot.devices:
        previous = registry.records.get(record.id)
        fields = record.model_dump(exclude={'updatedAt', 'bindings'})
        fields['bindings'] = [item.model_dump(include={'id', 'stamp', 'role'}) for item in record.bindings]
        if previous is not None:
            previous_fields = previous.model_dump(exclude={'updatedAt', 'bindings'})
            previous_fields['bindings'] = [item.model_dump(include={'id', 'stamp', 'role'}) for item in previous.bindings]
            if fields == previous_fields:
                continue
            retain_device(previous, record)
        static_content(fields)
        old_bindings = {item.id: item for item in previous.bindings} if previous is not None else {}
        bindings = [registry.bind(devices.Binding(**value), old_bindings.get(value['id'])) for value in fields['bindings']]
        registry.records[record.id] = checked(devices.Record, dict(fields, bindings=bindings,
                                                                   updatedAt=datetime.now(timezone.utc).isoformat()))
        changed.append(record.id)
    history_id = None
    if changed or order_changed:
        ordered = [registry.records[key] for key in restore_order]
        payload = checked(devices.RegistryFile, dict(version=1, devices=ordered)).model_dump()
        if not change.dry_run and registry.read()[0] != registry.raw:
            raise HTTPException(409, '设备台账已被更新，请重新载入')
        history_id = bounded_write(pm_link._plain(registry.path), payload, devices.MAX_FILE_BYTES,
            existing=json.loads(registry.raw) if registry.raw is not None else None,
            kind='device-registry', identity='registry', workspace_id=workspace_id, dry_run=change.dry_run)
    return dict(workspaceId=workspace_id, dry_run=change.dry_run, devices=changed, orderChanged=order_changed,
                historyId=history_id)


def station_catalog(ident):
    """Use the same saved device ports, expressions and engineering units as the line binding view."""
    path = variables.data_path('vsims', ident, 'vsim.json')
    if not os.path.lexists(path):
        raise HTTPException(404, '当前项目找不到已保存仿真')
    try:
        raw = pm_link._read(path)
        config = sim.VSim.model_validate(raw)
        stamp = raw['updatedAt']
        if raw.get('id') != ident or not isinstance(stamp, str) or not re.fullmatch(r'[a-f0-9]{12}', config.sequenceId):
            raise ValueError('仿真或步序标识无效')
        sequence = variables.read(variables.data_path('sequences', config.sequenceId + '.json'),
                                  line.StoredSequence, 16 << 20)
        if sequence.id != config.sequenceId:
            raise ValueError('步序标识不一致')
        errors = [issue['text'] for issue in sim.check(config, sequence.dump())['issues'] if issue['level'] == 'error']
        if errors:
            raise HTTPException(422, errors[0])
        scene_revision = ''
        if config.scene.file is not None:
            scene_path = variables.data_path('vsims', ident, config.scene.file)
            scene_revision = line.vsims.scene.inspect_scene(scene_path)['revision']
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as exc:
        raise HTTPException(409, '仿真、场景或步序不可读取，请重新核对') from exc

    seq_ports = {item.name.strip().lower(): item for item in sequence.variables}
    model_ports = {}

    def add(name, direction, unit=''):
        key = name.strip().lower()
        item = seq_ports.get(key)
        if item is None or item.dir != ('output' if direction == 'command' else 'input'):
            raise HTTPException(422, f'端口 {name} 的步序方向不匹配')
        prior_unit = model_ports.get(key, {}).get('unit', '')
        if unit and prior_unit and prior_unit != unit:
            raise HTTPException(422, f'端口 {name} 同时绑定了不同的工程单位')
        model_ports[key] = dict(port=item.name, type=variables.SEQUENCE_TYPES[item.type], unit=unit or prior_unit,
                                direction=direction)

    for device in config.devices:
        for field, name, direction, _ in sim.device_ports(device):
            if not name or not name.strip():
                continue
            if isinstance(device, sim.Cylinder) and field == 'retract' and device.params.solenoid == 'single':
                continue
            millimeters = device.kind in ('axis', 'follower') and field in ('actual', 'target')
            add(name, 'command' if direction == 'read' else 'feedback', 'mm' if millimeters else '')

    spatial = config.scene.spatial
    if spatial is not None:
        for probe in spatial.probes:
            if probe.input and probe.input.strip():
                add(probe.input, 'feedback')
            if probe.analog and probe.analog.strip():
                if probe.replace:
                    model_ports.pop(probe.analog.strip().lower(), None)
                unit = 'kg' if probe.kind == 'weight' else 'mm'
                if probe.kind == 'encoder':
                    rotary = any(target.id == probe.target and target.motion == 'rotate' for target in spatial.targets)
                    unit = '°' if rotary else 'mm'
                    if probe.measure == 'pulses':
                        unit = '脉冲'
                    elif probe.measure == 'speed':
                        unit += '/s'
                add(probe.analog, 'feedback', unit)

    def add_expression(label, expression, feedback):
        reads_command, reads_plant = False, False
        for ref in sim.expression_references(expression):
            key = ref.strip().lower()
            item = seq_ports.get(key)
            if '.' in key or model_ports.get(key, {}).get('direction') == 'feedback':
                reads_plant = True
            elif item is not None and item.dir == 'output':
                add(ref, 'command', 'ms' if item.type == 'Time' else '')
                reads_command = True
            else:
                raise HTTPException(422, f'{label} 引用了模型无法供值的变量 {ref}')
        if feedback and reads_command and not reads_plant:
            raise HTTPException(422, f'{label} 须从机构状态或传感器取反馈')

    for device in config.devices:
        if isinstance(device, sim.Sensor) or isinstance(device, sim.Signal) and isinstance(device.params, sim.Follow):
            add_expression(device.name, device.params.expr, True)
    for interlock in config.interlocks:
        add_expression(interlock.name, interlock.never, False)
    if not model_ports:
        raise HTTPException(422, '场景没有可交换的模型端口')
    ports = [model_ports[key] for key in seq_ports if key in model_ports]
    return dict(name=config.name, vsimId=ident, configUpdatedAt=stamp, sceneRevision=scene_revision,
                sequenceId=config.sequenceId, sequenceUpdatedAt=sequence.updated_at, ports=ports)


@router.get('/line-stations')
def get_line_stations(workspaceId: WorkspaceID, id: Ident | None = None, query: Search = '',
                      offset: Offset = 0, limit: Limit = 24):
    with plc.lock:
        if id is not None:
            return dict(workspaceId=workspaceId, station=station_catalog(id))
        rows, warnings = [], []
        for folder in sorted(variables.data_path('vsims').glob('*')):
            if not re.fullmatch(r'[a-f0-9]{12}', folder.name):
                continue
            try:
                raw = pm_link._read(folder / 'vsim.json')
                name = variables.checked_text(raw['name'], 64)
                if raw.get('id') != folder.name:
                    raise ValueError('仿真文件标识无效')
                rows.append(dict(vsimId=folder.name, name=name))
            except (HTTPException, OSError, ValueError, TypeError, KeyError):
                warnings.append(f'仿真配置不可读取 · {folder.name}')
        rows = match(rows, query, ('vsimId', 'name'))
        return dict(workspaceId=workspaceId, warnings=warnings[:64], warningCount=len(warnings), **page(rows, offset, limit))


@router.get('/line')
def get_line(workspaceId: WorkspaceID):
    with plc.lock:
        doc = line.current()
        try:
            variable_doc = variables.current_file()
        except HTTPException:
            variable_doc = None
        issues = line.source_warnings(doc.plan, variable_doc) if doc.plan is not None else []
        return dict(line.result(workspaceId, doc, issues[:64]), warningCount=len(issues),
                    variablesRevision=variables.revision(workspaceId, variable_doc) if variable_doc is not None else None)


@router.post('/line')
def save_line(workspaceId: WorkspaceID, change: LineChange | LineRestore):
    with plc.lock:
        doc = line.current()
        current = line.revision(workspaceId, doc)
        same_revision(change.revision, current)
        variable_doc = variables.current_file()
        same_revision(change.variablesRevision, variables.revision(workspaceId, variable_doc))
        if isinstance(change, LineRestore):
            snapshot = history_snapshot(workspaceId, 'line', 'plan', change.historyId, line.Stored)
            plan = snapshot.plan
            if plan is None:
                raise HTTPException(422, '此历史没有产线配置，恢复会清除当前配置，请人工合并')
        else:
            plan = change.plan
        static_content(plan.model_dump())
        if doc.plan is not None:
            stations = {item.vsimId: item for item in plan.stations}
            retain((item.vsimId for item in doc.plan.stations), stations, '工位')
            if isinstance(change, LineRestore):
                for item in doc.plan.stations:
                    retain((signal.port for signal in item.signals),
                           (signal.port for signal in stations[item.vsimId].signals), '工位端口绑定')
        issues = line.source_warnings(plan, variable_doc)
        if issues:
            raise HTTPException(422, '；'.join(issues[:10]))
        for station in plan.stations:
            catalog = station_catalog(station.vsimId)
            ports = {(item['port'], item['direction'], item['type'], item['unit']) for item in catalog['ports']}
            bound = {(item.port, item.direction, item.type, item.unit) for item in station.signals}
            if bound != ports:
                raise HTTPException(422, f"{catalog['name']} · 请完整绑定保存模型的端口、方向、类型和单位")
        updated = line.Stored(version=1, nonce=doc.nonce, plan=plan)
        history_id = None
        if updated != doc:
            updated.nonce = uuid4().hex[:24]
            history_id = bounded_write(variables.data_path(line.LINE_FILE), updated.model_dump(), 2 << 20,
                existing=doc.model_dump(), kind='line', identity='plan', workspace_id=workspaceId, dry_run=change.dry_run)
        return dict(workspaceId=workspaceId, revision=current if change.dry_run else line.revision(workspaceId, updated),
                    dry_run=change.dry_run, stationCount=len(plan.stations), historyId=history_id)


@router.get('/line-reports')
def get_line_reports(workspaceId: WorkspaceID, id: Ident | None = None, query: Search = '',
                     offset: Offset = 0, limit: Limit = 24):
    with plc.lock:
        if id is not None:
            return dict(workspaceId=workspaceId, report=line.report_file(id).model_dump(mode='json'))
        reports, warnings = line.report_summaries()
        return dict(workspaceId=workspaceId, warnings=warnings[:64], warningCount=len(warnings),
                    **page(match(reports, query, ('id', 'name')), offset, limit))


def register(tool, client):
    def request(workspace_id, resource, *, body=None, **query):
        if not WORKSPACE.fullmatch(workspace_id):
            raise ValueError('请明确指定有效的 workspace_id')
        params = {'workspaceId': workspace_id, **{key: value for key, value in query.items() if value is not None}}
        path = BASE.removeprefix('/api') + '/' + resource + '?' + urlencode(params)
        return client.request(path) if body is None else client.request(path, 'POST', body)

    @tool()
    def hmi_project_data_schema(workspace_id: str) -> dict[str, Any]:
        """获取项目变量、设备台账和整线配置的写入 JSON Schema。workspace_id 是已登记的具体项目。"""
        return request(workspace_id, 'schema')

    @tool()
    def hmi_project_variables(workspace_id: str, variable_id: str | None = None, query: str = '',
                              revision: str | None = None, offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """读取项目变量定义、初始值、分析通道和修订。按 variable_id 可查具体变量及步序发布者。沿 nextOffset 和 revision 分页。"""
        return request(workspace_id, 'variables', id=variable_id, query=query, revision=revision, offset=offset, limit=limit)

    @tool()
    def hmi_project_variable_targets(workspace_id: str, target_id: str | None = None, variable_id: str | None = None,
                                     query: str = '', revision: str | None = None,
                                     offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """查询可绑定的 PLC 点、步序变量和 HMI 变量。提供 variable_id 可读取该变量已保存的绑定、签名及有效性。"""
        return request(workspace_id, 'variable-targets', id=target_id, variableId=variable_id, query=query,
                       revision=revision, offset=offset, limit=limit)

    @tool(read_only=False)
    def hmi_save_project_variables(workspace_id: str, revision: str, definitions: list[dict[str, Any]] | None = None,
                                    routes: dict[str, str] | None = None, dry_run: bool = True) -> dict[str, Any]:
        """按项目变量表修订预检或保存静态定义及分析映射。新建或修改使用变量 ID，已有端点必须保留。字段可查项目数据 Schema。"""
        return request(workspace_id, 'variables', body=dict(revision=revision, variables=definitions or [],
                                                            routes=routes or {}, dry_run=dry_run))

    @tool()
    def hmi_get_project_devices(workspace_id: str, device_id: str | None = None, query: str = '',
                                revision: str | None = None, offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """分页查询项目设备。传 device_id 获取完整设备、参数、人工填写的通讯信息和工程来源。"""
        return request(workspace_id, 'devices', id=device_id, query=query, revision=revision, offset=offset, limit=limit)

    @tool()
    def hmi_project_device_sources(workspace_id: str, source_id: str | None = None, query: str = '',
                                   revision: str | None = None, offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """查询项目设备台账可绑定的工程来源及签名。按 source_id 读取已保存关联和建议参数。"""
        return request(workspace_id, 'device-sources', id=source_id, query=query, revision=revision, offset=offset, limit=limit)

    @tool(read_only=False)
    def hmi_save_project_device(workspace_id: str, revision: str, device: dict[str, Any], device_id: str | None = None,
                                dry_run: bool = True) -> dict[str, Any]:
        """预检或保存一条项目设备，省略 device_id 即为新建。修改时按 Schema 提供完整设备草稿，保留原有参数名称和绑定来源。"""
        return request(workspace_id, 'devices', body=dict(revision=revision, id=device_id, device=device, dry_run=dry_run))

    @tool()
    def hmi_get_line_plan(workspace_id: str) -> dict[str, Any]:
        """读取整线配置、工位绑定及整线和变量的修订，报告任何已保存引用的失效。"""
        return request(workspace_id, 'line')

    @tool()
    def hmi_line_stations(workspace_id: str, simulation_id: str | None = None, query: str = '',
                          offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """列出可用于整线绑定的已保存仿真。按 simulation_id 获取模型端口、工程单位和写入整线所需的来源版本。"""
        return request(workspace_id, 'line-stations', id=simulation_id, query=query, offset=offset, limit=limit)

    @tool(read_only=False)
    def hmi_save_line_plan(workspace_id: str, revision: str, variables_revision: str, plan: dict[str, Any],
                           dry_run: bool = True) -> dict[str, Any]:
        """预检或保存整线定义。需要当前整线与变量表修订、完整端口绑定和原有工位。默认只预检工程配置。"""
        return request(workspace_id, 'line', body=dict(revision=revision, variablesRevision=variables_revision,
                                                       plan=plan, dry_run=dry_run))

    @tool()
    def hmi_line_reports(workspace_id: str, report_id: str | None = None, query: str = '',
                         offset: int = 0, limit: int = 24) -> dict[str, Any]:
        """分页查询桌面保存的整线仿真报告。通过 report_id 获取含完整正文的诊断报告。"""
        return request(workspace_id, 'line-reports', id=report_id, query=query, offset=offset, limit=limit)

    @tool(read_only=False)
    def hmi_restore_project_data(workspace_id: str, resource: Literal['variables', 'devices', 'line'],
                                 revision: str, history_id: str, variables_revision: str | None = None,
                                 dry_run: bool = True) -> dict[str, Any]:
        """预检或恢复当前项目的变量表、设备台账或整线历史。使用当前修订及同类历史 ID，恢复整线还须核对变量表修订。"""
        if resource not in ('variables', 'devices', 'line'):
            raise ValueError('恢复资源必须为 variables、devices 或 line')
        if (resource == 'line') != (variables_revision is not None):
            raise ValueError('仅恢复整线时需要提供变量表修订 variables_revision')
        body = dict(revision=revision, historyId=history_id, dry_run=dry_run)
        if variables_revision is not None:
            body['variablesRevision'] = variables_revision
        return request(workspace_id, resource, body=body)
