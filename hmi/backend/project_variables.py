"""Saved variable definitions and read-only sample captures for one workspace."""
from __future__ import annotations

from collections import Counter
import math
import os
from pathlib import Path
import re
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, field_validator, model_validator

from . import assemblies, engineering_links as links, plc, pm_link
from .linkscope_store import EMPTY_REVISION, Frame, Ident, Instant, Revision, Strict, Symbol, WorkspaceID, text
from .storage import atomic_json


router = APIRouter(prefix='/api/plc/project-variables')
ValueType = Literal['bool', 'int', 'real']
Source = Literal['manual', 'simulation', 'linkscope', 'replay', 'sequence', 'station']
ROUTE = re.compile(r'(?:scope:[abcd]|pid:(?:sp|pv|out)|motion:(?:position|target|speed)|vsim:[a-f0-9]{12}:[A-Za-z0-9_.:-]+)')
IO_TYPES = {'DI': 'bool', 'DO': 'bool', 'AI': 'real', 'AO': 'real'}
SEQUENCE_TYPES = {'Bool': 'bool', 'Int': 'int', 'DInt': 'int', 'Real': 'real', 'Time': 'int'}
HMI_TYPES = {'switch': 'bool', 'number': 'real'}
MAX_SAFE_INTEGER = 9007199254740991
MAX_FINITE_REAL = 1.7976931348623157e308
MAX_CAPTURE_POINTS = 65536
VARIABLE_FILE = 'project-variables.json'
CAPTURE_FOLDER = 'project-variable-captures'
SHARE_CODE = re.compile(r'LS4-[0-9a-f]{32}', re.IGNORECASE)
CONTROL = re.compile(r'[\x00-\x1f\x7f\ud800-\udfff]')


def checked_text(value: str, limit: int, required: bool = True) -> str:
    # Reject isolated surrogate code points before writing UTF-8.
    value.encode('utf-8')
    return text(value, limit, required)


def value_matches(typ: ValueType, value: object) -> bool:
    if typ == 'bool':
        return type(value) is bool
    if typ == 'int':
        return type(value) is int and abs(value) <= MAX_SAFE_INTEGER
    return (type(value) is int and abs(value) <= MAX_FINITE_REAL) or (type(value) is float and math.isfinite(value))


def receives(destination: ValueType, source: ValueType) -> bool:
    return destination == source or (destination == 'real' and source == 'int')


class Signal(Strict):
    sourceId: Symbol
    revision: Symbol
    mode: Literal['live', 'demo']
    key: Symbol
    type: ValueType
    unit: str = Field(max_length=64)

    @field_validator('unit')
    @classmethod
    def valid_unit(cls, value):
        return checked_text(value, 64, False)


class Target(Strict):
    id: links.KEY
    stamp: links.KEY
    kind: Literal['io', 'seq', 'hmi']
    owner: str
    ref: str
    name: str = Field(max_length=160)
    scope: str = Field(max_length=320)
    detail: str = Field(max_length=360)
    type: ValueType
    address: str = Field(max_length=64)
    direction: str
    disabled: bool
    nativeType: str
    point: str | None = Field(default=None, exclude_if=lambda value: value is None)


class Binding(Strict):
    id: links.KEY
    stamp: links.KEY
    label: str = Field(max_length=320)
    last: Target | None = None

    @field_validator('label')
    @classmethod
    def valid_label(cls, value):
        return checked_text(value, 320, False)


class Variable(Strict):
    id: Ident
    name: str = Field(min_length=1, max_length=64)
    type: ValueType
    unit: str = Field(max_length=64)
    source: Source
    manual: bool | int | float
    min: int | float
    max: int | float
    periodMs: int = Field(ge=200, le=3600000)
    signal: Signal | None
    targets: list[Binding] = Field(max_length=2048)

    @field_validator('name')
    @classmethod
    def valid_name(cls, value):
        return checked_text(value, 64).strip()

    @field_validator('unit')
    @classmethod
    def valid_unit(cls, value):
        return checked_text(value, 64, False)

    @model_validator(mode='after')
    def validate_values(self):
        if self.type == 'bool' and self.unit:
            raise ValueError('开关量单位须留空')
        if not value_matches(self.type, self.manual):
            raise ValueError('手动值与变量类型不符或超出数值范围')
        bound_type = 'int' if self.type == 'int' else 'real'
        if (not value_matches(bound_type, self.min) or not value_matches(bound_type, self.max)
                or self.min > self.max):
            raise ValueError('模拟范围与变量类型不符、超出数值范围或下限大于上限')
        if self.source in ('linkscope', 'replay') and self.signal is None:
            raise ValueError('LinkScope 或回放变量须声明信号')
        if self.signal and (not receives(self.type, self.signal.type) or self.signal.unit != self.unit):
            raise ValueError('来源信号与变量的类型或单位不一致')
        return self


class Definitions(Strict):
    variables: list[Variable] = Field(max_length=2000)
    routes: dict[str, Ident] = Field(max_length=512)

    @model_validator(mode='after')
    def validate_definitions(self):
        ids = {item.id for item in self.variables}
        names = {item.name.casefold() for item in self.variables}
        if len(ids) != len(self.variables) or len(names) != len(self.variables):
            raise ValueError('项目变量编号或名称重复')
        targets = [binding.id for item in self.variables for binding in item.targets]
        if len(targets) > 2048 or len(targets) != len(set(targets)):
            raise ValueError('绑定超过 2048 条或同一工程端被重复绑定')
        for channel, target in self.routes.items():
            if len(channel) > 160 or not ROUTE.fullmatch(channel) or target not in ids:
                raise ValueError('分析通道或其项目变量无效')
        return self


class Change(Definitions):
    revision: Revision


class SequencePublisher(Strict):
    id: links.KEY
    owner: Ident


class VariableFile(Definitions):
    version: Literal[1]
    nonce: Revision
    publishers: dict[Ident, SequencePublisher] = Field(max_length=512)

    @model_validator(mode='after')
    def validate_publishers(self):
        expected = {item.id: {binding.id for binding in item.targets}
                    for item in self.variables if item.source in ('sequence', 'station')}
        if (self.publishers.keys() != expected.keys()
                or any(publisher.id not in expected[var] for var, publisher in self.publishers.items())):
            raise ValueError('逻辑来源与已保存绑定不一致')
        return self


class CaptureChange(Strict):
    revision: Revision
    loopRevision: Revision | None = None
    name: str = Field(min_length=1, max_length=80)
    frames: list[Frame] = Field(min_length=1, max_length=4096)

    @field_validator('name')
    @classmethod
    def valid_name(cls, value):
        return checked_text(value, 80).strip()


class CaptureSummary(Strict):
    id: Ident
    name: str = Field(min_length=1, max_length=80)
    count: int = Field(ge=1, le=4096)
    startMs: Instant
    endMs: Instant

    @model_validator(mode='after')
    def validate_summary(self):
        checked_text(self.name, 80)
        if (self.count == 1 and self.startMs != self.endMs) or (self.count > 1 and self.startMs >= self.endMs):
            raise ValueError('片段摘要的时间无效')
        return self


class SummaryFile(Strict):
    version: Literal[1]
    summary: CaptureSummary
    size: int = Field(ge=1)
    mtimeNs: int = Field(ge=0)


class CaptureLoopSignal(Strict):
    id: Ident
    port: str = Field(pattern=r'^[A-Za-z_][A-Za-z0-9_]{0,95}$')
    direction: Literal['command', 'feedback']


class CaptureLoop(Strict):
    periodMs: Literal[10, 20, 50, 100]
    vsimId: str = Field(pattern=r'^(?:[a-f0-9]{12})?$')
    signals: list[CaptureLoopSignal] = Field(min_length=1, max_length=2000)

    @model_validator(mode='after')
    def unique_signals(self):
        if (len({s.id for s in self.signals}) != len(self.signals)
                or len({s.port.lower() for s in self.signals}) != len(self.signals)):
            raise ValueError('联调片段信号重复')
        if any(sum(s.direction == direction for s in self.signals) > 1000 for direction in ('command', 'feedback')):
            raise ValueError('联调片段单方向信号过多')
        return self


class CaptureFile(Definitions):
    version: Literal[1]
    loop: CaptureLoop | None = None
    summary: CaptureSummary
    frames: list[Frame] = Field(min_length=1, max_length=4096)

    @model_validator(mode='after')
    def validate_capture(self):
        validate_frames(self.variables, self.frames)
        if self.loop:
            variable_ids = {v.id for v in self.variables}
            if any(s.id not in variable_ids for s in self.loop.signals):
                raise ValueError('联调片段引用了不存在的变量')
        if (self.summary.count != len(self.frames) or self.summary.startMs != self.frames[0].timeMs
                or self.summary.endMs != self.frames[-1].timeMs):
            raise ValueError('片段摘要与采样不一致')
        return self


def validate_frames(variables: list[Variable], frames: list[Frame]):
    if not variables or len(variables) * len(frames) > MAX_CAPTURE_POINTS:
        raise ValueError('片段须含已保存变量且最多容纳 65536 个采样值')
    types = {item.id: item.type for item in variables}
    previous = None
    for frame in frames:
        if previous and (frame.seq != previous.seq + 1 or frame.timeMs <= previous.timeMs):
            raise ValueError('片段样本序号须连续，时间须递增')
        if frame.values.keys() != types.keys():
            raise ValueError('样本变量与保存版本不一致')
        for key, sample in frame.values.items():
            if sample.timeMs > frame.timeMs:
                raise ValueError('点位采样时间晚于帧时间')
            if sample.q == 'good':
                valid = value_matches(types[key], sample.value)
            else:
                valid = sample.value is None
            if not valid:
                raise ValueError('采样值和变量类型或质量不一致')
        previous = frame


class TargetScan(links.Graph):
    """Use the association center's source identities without opening its saved graph."""

    def __init__(self):
        self.nodes = {}
        self.issues = []
        self.inputs = []
        self.plcs = {}
        self.seqs = {}
        self.references = {}

    def collect(self, path, kind, owner, load):
        if kind == 'equipment':
            return
        try:
            super().collect(path, kind, owner, load)
        except HTTPException as exc:
            self.warn(f'{path.name} · {exc.detail}', kind, owner)

    def add(self, kind, owner, ref, name, scope, detail, *, signature=None, **fields):
        node = super().add(kind, owner, ref, name, scope, detail, signature=signature, **fields)
        if kind == 'io':
            point = signature[0] if isinstance(signature[0], str) else ''
            identity = (ref[0], fields['signal'], point)
        elif kind == 'seq':
            identity = (ref, signature, '')
        else:
            identity = (ref, fields['family'], '')
        self.references[node['id']] = identity
        return node

    def scan(self):
        base = plc.store_root()
        for folder in self.paths(plc.projects_dir(), '*'):
            if links.SHORT.fullmatch(folder.name):
                self.collect(folder / 'project.json', 'io', folder.name, lambda data: self.controller(folder, data))
        for kind, directory, load in (
            ('hmi', base / 'projects', self.screen),
            ('hmi', base / 'weintek-projects', self.screen),
            ('seq', plc.automation_path() / 'sequences', self.sequence),
        ):
            pattern = r'[a-f0-9]{32}' if kind == 'hmi' else r'[a-f0-9]{12}'
            for path in self.paths(directory, '*.json'):
                if re.fullmatch(pattern, path.stem):
                    def registered(data):
                        if data.get('id') != path.stem:
                            raise ValueError('来源文件与标识不一致')
                        load(data)
                    self.collect(path, kind, path.stem, registered)
        return self

    def paths(self, directory: Path, pattern: str):
        try:
            return sorted(pm_link._plain(directory).glob(pattern))
        except (HTTPException, OSError):
            self.warn(f'{directory.name} 无法读取，请核对来源目录')
            return []

    def targets(self):
        output = {}
        points = Counter((node['owner'], self.references[key][0], self.references[key][2])
                         for key, node in self.nodes.items() if node['kind'] == 'io')
        display = {'name': 160, 'scope': 320, 'detail': 360, 'address': 64}
        for key, node in self.nodes.items():
            kind = node['kind']
            ref, native, point = self.references[key]
            typ = {'io': IO_TYPES, 'seq': SEQUENCE_TYPES, 'hmi': HMI_TYPES}[kind].get(native)
            if typ is None:
                continue
            target = {field: node[field] for field in ('id', 'stamp', 'kind', 'owner')}
            target.update({field: CONTROL.sub(' ', str(node[field]))[:limit] for field, limit in display.items()})
            target.update(ref=ref, type=typ, direction=node.get('direction', ''), nativeType=native,
                          disabled=bool(node.get('disabled', False)))
            if kind == 'io':
                target['point'] = point
                target['disabled'] |= not point or points[node['owner'], ref, point] > 1
            output[key] = target
        return output


def data_path(*parts: str) -> Path:
    return pm_link._plain(plc.automation_path(*parts))


def read(file, model, limit):
    try:
        with pm_link._plain(file).open('rb') as stream:
            raw = stream.read(limit + 1)
        if len(raw) > limit:
            raise ValueError('文件过大')
        return model.model_validate_json(raw)
    except (OSError, ValueError) as exc:
        raise HTTPException(409, '项目变量文件损坏或不可读取，已停止操作') from exc


def current_file():
    file = data_path(VARIABLE_FILE)
    if os.path.lexists(file):
        return read(file, VariableFile, 16 * 1024 * 1024)
    return VariableFile(version=1, nonce=EMPTY_REVISION, variables=[], routes={}, publishers={})


def revision(workspace_id: str, current: VariableFile) -> str:
    return links.digest(workspace_id, str(plc.store_root()), current.nonce)


def write(file, payload):
    try:
        atomic_json(pm_link._plain(file), payload)
    except (OSError, ValueError) as exc:
        raise HTTPException(409, '无法保存项目变量文件') from exc


def publisher(target):
    return target['kind'] == 'seq' and target['direction'] != 'input'


def feeds(source, target):
    # A station run also knows the inputs its devices write.
    return target['kind'] == 'seq' if source == 'station' else publisher(target)


def binding_ok(variable, binding, target):
    if not target or target['disabled'] or target['stamp'] != binding.stamp:
        return False
    if target['nativeType'] == 'Time' and variable.unit != 'ms':
        return False
    if feeds(variable.source, target):
        return variable.source in ('sequence', 'station') and receives(variable.type, target['type'])
    return receives(target['type'], variable.type)


def apply_bindings(change, current, targets):
    previous = {item.id: item for item in current.variables}
    publishers = {}
    for item in change.variables:
        old = previous.get(item.id)
        existing = {endpoint.id: endpoint for endpoint in old.targets} if old else {}
        old_publisher = current.publishers.get(item.id)
        sources = []
        inputs = set()
        for binding in item.targets:
            target = targets.get(binding.id)
            if binding_ok(item, binding, target):
                binding.label = links.identity(target).label
                binding.last = Target.model_validate(target)
                if feeds(item.source, target):
                    sources.append(SequencePublisher(id=binding.id, owner=target['owner']))
                elif target['kind'] == 'seq':
                    inputs.add(target['owner'])
                continue
            old_binding = existing.get(binding.id)
            was_publisher = old_publisher and binding.id == old_publisher.id
            if (not old_binding or old_binding.stamp != binding.stamp or old.type != item.type
                    or (target and not target['disabled'] and target['stamp'] == binding.stamp)
                    or (old_binding.last and old_binding.last.nativeType == 'Time' and item.unit != 'ms')
                    or (was_publisher and item.source != old.source)):
                raise HTTPException(422, f'{item.name} 的工程端已变化或类型、方向不兼容，请核对后重新绑定')
            binding.label = old_binding.label
            binding.last = old_binding.last
            if was_publisher:
                sources.append(old_publisher)
        if item.source == 'sequence':
            if len(sources) != 1:
                raise HTTPException(422, f'{item.name} 须选择一个逻辑输出或内部变量作为来源')
            if sources[0].owner in inputs:
                raise HTTPException(422, f'{item.name} 不能同时来自同一逻辑并绑定该逻辑的输入')
            publishers[item.id] = sources[0]
        elif item.source == 'station':
            if len(sources) != 1:
                raise HTTPException(422, f'{item.name} 须只选择一个逻辑变量，作为工站运行值的来源')
            publishers[item.id] = sources[0]
    return publishers


def capture_file(ident):
    file = data_path(CAPTURE_FOLDER, ident + '.json')
    if not os.path.lexists(file):
        raise HTTPException(404, '找不到项目变量片段')
    doc = read(file, CaptureFile, 32 * 1024 * 1024)
    if doc.summary.id != ident:
        raise HTTPException(409, '项目变量片段编号不符')
    return doc


def capture_summaries():
    try:
        folder = data_path(CAPTURE_FOLDER)
        if os.path.lexists(folder) and not folder.is_dir():
            return [], ['项目变量片段目录不可读取']
        files = list(folder.glob('*.json'))
    except (HTTPException, OSError):
        return [], ['项目变量片段目录不可读取']
    items, warnings = [], []
    for file in files:
        ident = file.stem
        if not links.SHORT.fullmatch(ident):
            continue
        try:
            stat = pm_link._plain(file).stat()
            try:
                info = read(data_path(CAPTURE_FOLDER, ident + '.summary'), SummaryFile, 8192)
                if (info.summary.id != ident or info.size != stat.st_size or info.mtimeNs != stat.st_mtime_ns):
                    raise ValueError('片段文件已变化')
                summary = info.summary
            except (HTTPException, ValueError):
                summary = capture_file(ident).summary
            items.append(summary.model_dump())
        except (HTTPException, OSError):
            warnings.append(f'项目变量片段不可用 · {ident}')
    return sorted(items, key=lambda item: (item['startMs'], item['id']), reverse=True), warnings


def result(workspace_id, current, scan, targets):
    captures, warnings = capture_summaries()
    warnings.extend(issue['text'] for issue in scan.issues)
    for item in current.variables:
        for binding in item.targets:
            if not binding_ok(item, binding, targets.get(binding.id)):
                warnings.append(f'{item.name} · {binding.label} · 工程端失效，请核对来源')
    return dict(workspaceId=workspace_id, revision=revision(workspace_id, current),
                variables=[item.model_dump() for item in current.variables], routes=current.routes,
                targets=list(targets.values()), warnings=warnings, captures=captures)


@router.get('')
def get_variables(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        current = current_file()
        scan = TargetScan().scan()
        return result(workspaceId, current, scan, scan.targets())


@router.post('')
def save_variables(request: Request, change: Change, workspaceId: WorkspaceID):
    assemblies.window(request)
    if any(SHARE_CODE.search(v.name) or SHARE_CODE.search(v.unit) for v in change.variables):
        raise HTTPException(422, '变量名和单位不能包含临时连接码。')
    with plc.lock:
        current = current_file()
        if change.revision != revision(workspaceId, current):
            raise HTTPException(409, '项目变量已变化，请刷新后重试')
        scan = TargetScan().scan()
        targets = scan.targets()
        publishers = apply_bindings(change, current, targets)
        updated = VariableFile(version=1, nonce=uuid4().hex[:24], variables=change.variables,
                               routes=change.routes, publishers=publishers)
        write(data_path(VARIABLE_FILE), updated.model_dump())
        return result(workspaceId, updated, scan, targets)


@router.post('/captures')
def save_capture(request: Request, change: CaptureChange, workspaceId: WorkspaceID):
    assemblies.window(request)
    if SHARE_CODE.search(change.name):
        raise HTTPException(422, '片段名称不能包含临时连接码。')
    with plc.lock:
        current = current_file()
        if change.revision != revision(workspaceId, current):
            raise HTTPException(409, '项目变量已变化，请刷新后重试')
        loop = None
        if change.loopRevision is not None:
            from . import closed_loop
            setup_doc = closed_loop.current()
            if change.loopRevision != closed_loop.revision(workspaceId, setup_doc):
                raise HTTPException(409, '闭环配置已变化，请刷新后重试')
            if setup_doc.setup is None:
                raise HTTPException(422, '当前没有已保存的闭环配置')
            warnings = closed_loop.source_warnings(setup_doc.setup)
            if warnings:
                raise HTTPException(422, '闭环来源已失效，请重新核对')
            setup = setup_doc.setup
            loop = CaptureLoop(periodMs=setup.periodMs, vsimId=setup.vsimId,
                               signals=[CaptureLoopSignal(id=s.id, port=s.port, direction=s.direction)
                                        for s in setup.signals])
        ident = uuid4().hex[:12]
        file = data_path(CAPTURE_FOLDER, ident + '.json')
        summary_file = data_path(CAPTURE_FOLDER, ident + '.summary')
        while os.path.lexists(file) or os.path.lexists(summary_file):
            ident = uuid4().hex[:12]
            file = data_path(CAPTURE_FOLDER, ident + '.json')
            summary_file = data_path(CAPTURE_FOLDER, ident + '.summary')
        try:
            summary = CaptureSummary(id=ident, name=change.name, count=len(change.frames),
                                     startMs=change.frames[0].timeMs, endMs=change.frames[-1].timeMs)
            capture = CaptureFile(version=1, summary=summary, variables=current.variables,
                                  routes=current.routes, frames=change.frames, loop=loop)
        except ValueError as exc:
            raise HTTPException(422, '采样范围、变量类型、上限、时间或连续性无效') from exc
        write(file, capture.model_dump(exclude={'loop'} if capture.loop is None else set()))
        try:
            stat = file.stat()
            info = SummaryFile(version=1, summary=summary, size=stat.st_size, mtimeNs=stat.st_mtime_ns)
            write(summary_file, info.model_dump())
        except (OSError, HTTPException):
            # The capture remains authoritative if its index could not be written.
            pass
        return summary.model_dump()


@router.get('/captures/{ident}')
def get_capture(request: Request, ident: Ident, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = capture_file(ident)
        excluded = {'version'} | ({'loop'} if doc.loop is None else set())
        return dict(workspaceId=workspaceId, **doc.model_dump(exclude=excluded))
