"""Project-scoped simulation station bindings and saved diagnostic reports."""
from __future__ import annotations

import logging
import os
import re
from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, Field, field_validator, model_serializer, model_validator

from . import assemblies, closed_loop, engineering_links, plc, pm_link, project_variables as pv, sequences, vsim_validation as sim, vsims
from .linkscope_store import EMPTY_REVISION, Ident, Revision, Strict, WorkspaceID

router = APIRouter(prefix='/api/plc/line')
LINE_FILE = 'line.json'
ORDER_FILE = 'line-order.json'
LINE_LIMIT = 8
log = logging.getLogger(__name__)
REPORT_FOLDER = 'line-reports'
V4_PIPE = re.compile(r'LinkScope\.HMI\.Vars\.', re.IGNORECASE)
REPORT_PRIVATE = re.compile(
    r'LS4-|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----'
    r'|(?:x-hmistudio-(?:proxy|renderer)|HMI_STUDIO_PROXY_TOKEN|authorization)["\']?\s*[:=]'
    r'|(?<![a-f0-9])[a-f0-9]{48}(?![a-f0-9])'
    r'|eyJ[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{86}(?![A-Za-z0-9_-])',
    re.IGNORECASE,
)


def safe_binding_text(value: str) -> str:
    if pv.SHARE_CODE.search(value) or V4_PIPE.search(value):
        raise ValueError('绑定信息不能包含临时连接信息')
    return closed_loop.safe(value)


class Signal(closed_loop.Signal):
    @field_validator('name', 'unit', 'port')
    @classmethod
    def validate_binding_text(cls, value):
        return safe_binding_text(value)


class Station(Strict):
    vsimId: Ident
    sceneRevision: str = Field(max_length=256)
    configUpdatedAt: str = Field(min_length=1, max_length=256)
    sequenceId: Ident
    sequenceUpdatedAt: str = Field(min_length=1, max_length=256)
    signals: list[Signal] = Field(min_length=1, max_length=2000)
    # False keeps the bindings of a station that runs on its own, outside the joint line.
    inLine: bool = True

    @model_serializer(mode='wrap')
    def omit_default(self, handler):
        data = handler(self)
        if data.get('inLine') is True:
            del data['inLine']
        return data

    @field_validator('sceneRevision', 'configUpdatedAt', 'sequenceUpdatedAt')
    @classmethod
    def validate_stamp(cls, value):
        return safe_binding_text(value)

    @model_validator(mode='after')
    def unique_bindings(self):
        if len({s.id for s in self.signals}) != len(self.signals):
            raise ValueError('同一工位的项目变量只能绑定一次')
        if len({s.port.lower() for s in self.signals}) != len(self.signals):
            raise ValueError('同一工位的端口只能绑定一次')
        return self


class Plan(Strict):
    periodMs: Literal[10, 20, 50, 100]
    stations: list[Station] = Field(min_length=1, max_length=64)

    @model_validator(mode='after')
    def validate_stations(self):
        if len({s.vsimId for s in self.stations}) != len(self.stations):
            raise ValueError('每个工站只能加入联合运行一次')
        joint = [s for s in self.stations if s.inLine]
        if len(joint) > LINE_LIMIT:
            raise ValueError(f'最多同时运行 {LINE_LIMIT} 个工位')
        variables, feedback = set(), set()
        # Stations outside the line never run together, so they may share feedback variables.
        for station in joint:
            for signal in station.signals:
                variables.add(signal.id)
                if signal.direction == 'feedback':
                    if signal.id in feedback:
                        raise ValueError('一个项目变量只能接收一个机构端口的反馈')
                    feedback.add(signal.id)
        if len(variables) > 2000:
            raise ValueError('仿真最多绑定 2000 个项目变量')
        return self


class Change(Strict):
    revision: Revision
    variablesRevision: Revision
    plan: Plan | None


class Stored(Strict):
    version: Literal[1]
    nonce: Revision
    plan: Plan | None


class StationOrder(Strict):
    order: list[Ident] = Field(max_length=2000)

    @field_validator('order')
    @classmethod
    def validate_order(cls, value):
        if len(set(value)) != len(value):
            raise ValueError('每个工站只能排列一次')
        return value


class StoredOrder(StationOrder):
    version: Literal[1]


class StoredSequence(sequences.Sequence):
    id: Ident
    updated_at: str


class ReportChange(closed_loop.ReportChange):
    @field_validator('name', 'detail')
    @classmethod
    def validate_report_content(cls, value):
        if REPORT_PRIVATE.search(value) or V4_PIPE.search(value):
            raise ValueError('报告文字含有临时连接或授权信息')
        return value


class Report(ReportChange):
    id: Ident
    createdAt: AwareDatetime


class ReportFile(Strict):
    version: Literal[1]
    report: Report


def current() -> Stored:
    path = pv.data_path(LINE_FILE)
    if not os.path.lexists(path):
        return Stored(version=1, nonce=EMPTY_REVISION, plan=None)
    try:
        return pv.read(path, Stored, 2 * 1024 * 1024)
    except HTTPException as exc:
        raise HTTPException(409, '仿真配置损坏或不可读取，已停止操作') from exc


def saved_order() -> list[str]:
    path = pv.data_path(ORDER_FILE)
    if not os.path.lexists(path):
        return []
    try:
        return pv.read(path, StoredOrder, 256 * 1024).order
    except HTTPException:
        # The order only affects how stations are listed. The next change writes a new file.
        log.warning('The station order cannot be read')
        return []


def station_order(names: dict[str, str]) -> list[str]:
    """All stations in the order parts pass them: as arranged, then as bound to the line, then by name."""
    try:
        plan = current().plan
    except HTTPException:
        plan = None
    first = dict.fromkeys(saved_order() + [s.vsimId for s in plan.stations] if plan else saved_order())
    return [vid for vid in first if vid in names] + sorted(names.keys() - first.keys(), key=lambda vid: (names[vid], vid))


def arranged(plan: Plan, order: list[str]) -> Plan:
    rank = {vid: index for index, vid in enumerate(order)}
    return plan.model_copy(update={'stations': sorted(plan.stations, key=lambda s: rank.get(s.vsimId, len(rank)))})


def revision(workspace_id: str, doc: Stored) -> str:
    return engineering_links.digest(workspace_id, str(plc.store_root()), LINE_FILE, doc.nonce)


def config_warnings(station: Station) -> list[str]:
    try:
        config = pm_link._read(pv.data_path('vsims', station.vsimId, 'vsim.json'))
        scene = config.get('scene', {}).get('file')
    except (HTTPException, OSError, ValueError, AttributeError):
        return ['仿真配置不可读取或不存在，请重新核对']
    if (config.get('id'), config.get('sequenceId'), config.get('updatedAt')) != (
        station.vsimId, station.sequenceId, station.configUpdatedAt
    ):
        return ['仿真配置已变化，请重新核对']
    try:
        stamp = ''
        if scene is not None:
            if scene != vsims.scene.FILE_NAME:
                raise ValueError('场景文件名无效')
            stamp = vsims.scene.inspect_scene(pv.data_path('vsims', station.vsimId, scene))['revision']
    except (HTTPException, OSError, ValueError):
        return ['场景不可读取或不存在，请重新核对']
    return ['仿真场景已变化，请重新核对'] if stamp != station.sceneRevision else []


def port_warnings(station: Station) -> list[str]:
    try:
        sequence = pv.read(pv.data_path('sequences', station.sequenceId + '.json'), StoredSequence, 16 * 1024 * 1024)
    except HTTPException:
        return ['逻辑不可读取或不存在，请重新核对']
    if (sequence.id, sequence.updated_at) != (station.sequenceId, station.sequenceUpdatedAt):
        return ['逻辑已变化，请重新核对']
    ports = defaultdict(list)
    for item in sequence.variables:
        ports[item.name.lower()].append(item)
    warnings = []
    for signal in station.signals:
        matches = ports[signal.port.lower()]
        direction = 'output' if signal.direction == 'command' else 'input'
        if len(matches) != 1 or matches[0].dir != direction or pv.SEQUENCE_TYPES.get(matches[0].type) != signal.type:
            warnings.append(f'{signal.port} · 逻辑端口、方向或类型不匹配')
        elif matches[0].type == 'Time' and signal.unit != 'ms':
            warnings.append(f'{signal.port} · 逻辑 Time 端口的单位应为 ms')
    return warnings


def source_warnings(plan: Plan, variables_doc: pv.VariableFile | None, only: set[str] | None = None) -> list[str]:
    general, stations = station_warnings(plan, variables_doc)
    return general + [text for ident, rows in stations.items() if only is None or ident in only for text in rows]


def changed_stations(plan: Plan, stored: Plan | None) -> set[str]:
    """The stations to check before saving. A stale station does not block edits to another one."""
    old = {s.vsimId: s.model_dump(exclude={'inLine'}) for s in stored.stations} if stored else {}
    changed = {s.vsimId for s in plan.stations if old.get(s.vsimId) != s.model_dump(exclude={'inLine'})}
    return changed or {s.vsimId for s in plan.stations}


def station_warnings(plan: Plan, variables_doc: pv.VariableFile | None) -> tuple[list[str], dict[str, list[str]]]:
    variables = {v.id: (v.name, v.type, v.unit) for v in variables_doc.variables} if variables_doc else None
    warnings = {}
    for index, station in enumerate(plan.stations, 1):
        issues = config_warnings(station) + port_warnings(station)
        if variables is not None:
            for s in station.signals:
                if variables.get(s.id) != (s.name, s.type, s.unit):
                    issues.append(f'{s.name} · 项目变量已变化或不存在')
        if issues:
            warnings[station.vsimId] = [f'工位 {index}（{station.vsimId}）· {issue}' for issue in issues]
    return ['项目变量表不可读取'] if variables is None else [], warnings


def result(workspace_id: str, doc: Stored, warnings: list[str]):
    return dict(workspaceId=workspace_id, revision=revision(workspace_id, doc),
                plan=doc.plan.model_dump() if doc.plan else None, warnings=warnings)


def station_catalog(ident):
    """Use the same saved device ports, expressions and engineering units as the line binding view."""
    path = pv.data_path('vsims', ident, 'vsim.json')
    if not os.path.lexists(path):
        raise HTTPException(404, '当前项目找不到已保存仿真')
    try:
        raw = pm_link._read(path)
        config = sim.VSim.model_validate(raw)
        stamp = raw['updatedAt']
        if raw.get('id') != ident or not isinstance(stamp, str) or not re.fullmatch(r'[a-f0-9]{12}', config.sequenceId):
            raise ValueError('仿真或逻辑标识无效')
        sequence = pv.read(pv.data_path('sequences', config.sequenceId + '.json'), StoredSequence, 16 << 20)
        if sequence.id != config.sequenceId:
            raise ValueError('逻辑标识不一致')
        errors = [issue['text'] for issue in sim.check(config, sequence.dump())['issues'] if issue['level'] == 'error']
        if errors:
            raise HTTPException(422, errors[0])
        scene_revision = ''
        if config.scene.file is not None:
            scene_path = pv.data_path('vsims', ident, config.scene.file)
            scene_revision = vsims.scene.inspect_scene(scene_path)['revision']
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as exc:
        raise HTTPException(409, '仿真、场景或逻辑不可读取，请重新核对') from exc

    seq_ports = {item.name.strip().lower(): item for item in sequence.variables}
    model_ports = {}

    def add(name, direction, unit=''):
        key = name.strip().lower()
        item = seq_ports.get(key)
        if item is None or item.dir != ('output' if direction == 'command' else 'input'):
            raise HTTPException(422, f'端口 {name} 的逻辑方向不匹配')
        prior_unit = model_ports.get(key, {}).get('unit', '')
        if unit and prior_unit and prior_unit != unit:
            raise HTTPException(422, f'端口 {name} 同时绑定了不同的工程单位')
        model_ports[key] = dict(port=item.name, type=pv.SEQUENCE_TYPES[item.type], unit=unit or prior_unit,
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


def restamp(station: Station, catalog: dict) -> Station | None:
    """The station with current source versions, or None when its ports need the user's attention."""
    ports = {row['port']: row for row in catalog['ports']}
    for signal in station.signals:
        port = ports.get(signal.port)
        if not port or any(port[key] != getattr(signal, key) for key in ('direction', 'type', 'unit')):
            return None
    bound = {signal.port for signal in station.signals}
    if any(row['direction'] == 'command' and row['port'] not in bound for row in catalog['ports']):
        return None
    return station.model_copy(update={key: catalog[key] for key in
                                      ('sceneRevision', 'configUpdatedAt', 'sequenceId', 'sequenceUpdatedAt')})


@contextmanager
def follow(*, vsim: str = '', sequence: str = ''):
    """Keep bindings valid across a save inside this block, when the bound ports stay the same."""
    try:
        doc = current()
        sound = [s.vsimId for s in doc.plan.stations if (s.vsimId == vsim or s.sequenceId == sequence)
                 and not config_warnings(s) + port_warnings(s)] if doc.plan else []
    except (HTTPException, OSError, ValueError):
        sound = []
    yield
    if not sound:
        return
    try:
        stations, changed = [], False
        for station in doc.plan.stations:
            if station.vsimId in sound:
                try:
                    updated = restamp(station, station_catalog(station.vsimId))
                except HTTPException:
                    updated = None
                if updated and updated != station:
                    station, changed = updated, True
            stations.append(station)
        if changed:
            plan = doc.plan.model_copy(update={'stations': stations})
            pv.write(pv.data_path(LINE_FILE), Stored(version=1, nonce=uuid4().hex[:24], plan=plan).model_dump())
    except (HTTPException, OSError, ValueError):
        # The save itself succeeded. The binding page asks for a check instead.
        log.warning('Line bindings were not updated after a save', exc_info=True)


@router.get('')
def get_plan(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = current()
        warnings, by_station = [], {}
        if doc.plan is not None:
            try:
                variables = pv.current_file()
            except HTTPException:
                variables = None
            general, by_station = station_warnings(doc.plan, variables)
            warnings = general + [text for rows in by_station.values() for text in rows]
        return dict(result(workspaceId, doc, warnings), stationWarnings=by_station)


@router.post('')
def save_plan(request: Request, change: Change, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = current()
        if change.revision != revision(workspaceId, doc):
            raise HTTPException(409, '仿真配置已变化，请刷新后重试')
        variables = pv.current_file()
        if change.variablesRevision != pv.revision(workspaceId, variables):
            raise HTTPException(409, '项目变量表已变化，请刷新后重试')
        if change.plan is not None:
            issues = source_warnings(change.plan, variables, changed_stations(change.plan, doc.plan))
            if issues:
                raise HTTPException(422, '；'.join(issues[:10]))
        plan = change.plan and arranged(change.plan, saved_order())
        doc = Stored(version=1, nonce=uuid4().hex[:24], plan=plan)
        try:
            pv.write(pv.data_path(LINE_FILE), doc.model_dump())
        except HTTPException as exc:
            raise HTTPException(409, '无法保存仿真配置') from exc
    return get_plan(request, workspaceId)


@router.post('/order')
def save_order(request: Request, change: StationOrder, workspaceId: WorkspaceID):
    """Arrange the stations. Stations of a line run in the same order."""
    assemblies.window(request)
    with plc.lock:
        doc = current()
        names = {row['id']: row['name'] for row in vsims.list_vsims()['vsims']}
        order = [vid for vid in change.order if vid in names]
        order += [vid for vid in station_order(names) if vid not in order]
        try:
            pv.write(pv.data_path(ORDER_FILE), StoredOrder(version=1, order=order).model_dump())
            plan = doc.plan and arranged(doc.plan, order)
            if plan != doc.plan:
                pv.write(pv.data_path(LINE_FILE), Stored(version=1, nonce=uuid4().hex[:24], plan=plan).model_dump())
        except HTTPException as exc:
            raise HTTPException(409, '无法保存工站顺序') from exc
    return dict(workspaceId=workspaceId, order=order)


def report_file(ident: str) -> Report:
    path = pv.data_path(REPORT_FOLDER, ident + '.json')
    if not os.path.lexists(path):
        raise HTTPException(404, '仿真诊断报告不存在')
    try:
        report = pv.read(path, ReportFile, 256 * 1024).report
    except HTTPException as exc:
        raise HTTPException(409, '仿真诊断报告不可读取') from exc
    if report.id != ident:
        raise HTTPException(409, '仿真诊断报告编号不符')
    return report


@router.get('/reports')
def list_reports(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        reports, warnings = report_summaries()
    return dict(workspaceId=workspaceId, reports=reports, warnings=warnings)


def report_summaries():
    reports, warnings = [], []
    try:
        folder = pv.data_path(REPORT_FOLDER)
        if os.path.lexists(folder) and not folder.is_dir():
            raise OSError('报告目录无效')
        for file in folder.glob('*.json'):
            ident = file.stem
            if re.fullmatch(r'[a-f0-9]{12}', ident):
                try:
                    reports.append(report_file(ident))
                except (HTTPException, OSError):
                    warnings.append(f'仿真诊断报告不可读取 · {ident}')
    except (HTTPException, OSError):
        warnings.append('仿真诊断报告目录不可读取')
    reports.sort(key=lambda report: (report.createdAt, report.id), reverse=True)
    return [r.model_dump(mode='json', exclude={'detail'}) for r in reports], sorted(warnings)


@router.post('/reports')
def save_report(request: Request, change: ReportChange, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        while True:
            ident = uuid4().hex[:12]
            path = pv.data_path(REPORT_FOLDER, ident + '.json')
            if not os.path.lexists(path):
                break
        report = Report(id=ident, createdAt=datetime.now(timezone.utc), **change.model_dump())
        doc = ReportFile(version=1, report=report)
        try:
            pv.write(path, doc.model_dump(mode='json'))
        except HTTPException as exc:
            raise HTTPException(409, '无法保存仿真诊断报告') from exc
        return report.model_dump(mode='json', exclude={'detail'})


@router.get('/reports/{ident}')
def get_report(request: Request, ident: Ident, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        return dict(workspaceId=workspaceId, **report_file(ident).model_dump(mode='json'))
