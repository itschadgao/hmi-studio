"""Project-scoped isolated simulation exchange setup and human-readable reports."""
from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, field_validator, model_validator

from . import assemblies, engineering_links, plc, project_variables as pv, sequences, vsims
from .linkscope_store import EMPTY_REVISION, Ident, Revision, Strict, WorkspaceID

router = APIRouter(prefix='/api/plc/closed-loop')
ShortOrEmpty = Annotated[str, Field(pattern=r'^(?:[a-f0-9]{12})?$')]
SECRET = re.compile(r'(?i)LS[23]-|LinkScope\.HMI\.(?:Sim|Live)\.|\\\\[^\\\s]+\\pipe\\|\\device\\namedpipe\\')
CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]')


def safe(value: str, *, multiline: bool = False) -> str:
    if SECRET.search(value) or CONTROL.search(value) or (not multiline and ('\r' in value or '\n' in value)):
        raise ValueError('文本含有不允许的内容')
    value.encode('utf-8')
    return value


class Signal(Strict):
    id: Ident
    name: str = Field(min_length=1, max_length=96)
    port: str = Field(pattern=r'^[A-Za-z_][A-Za-z0-9_]{0,95}$')
    unit: str = Field(max_length=64)
    type: Literal['bool', 'int', 'real']
    direction: Literal['command', 'feedback']

    @field_validator('name', 'unit', 'port')
    @classmethod
    def validate_text(cls, value):
        safe(value)
        if value and not value.strip():
            raise ValueError('文本不能为空白')
        return value


class Setup(Strict):
    vsimId: ShortOrEmpty
    sceneRevision: str = Field(max_length=256)
    configUpdatedAt: str = Field(max_length=256)
    sequenceId: ShortOrEmpty
    sequenceUpdatedAt: str = Field(max_length=256)
    periodMs: Literal[10, 20, 50, 100]
    signals: list[Signal] = Field(min_length=1, max_length=2000)

    @field_validator('sceneRevision', 'configUpdatedAt', 'sequenceUpdatedAt')
    @classmethod
    def validate_stamp(cls, value):
        return safe(value)

    @model_validator(mode='after')
    def validate_setup(self):
        if len({s.id for s in self.signals}) != len(self.signals) or len({s.port.lower() for s in self.signals}) != len(self.signals):
            raise ValueError('变量或端口重复')
        if any(sum(s.direction == d for s in self.signals) > 1000 for d in ('command', 'feedback')):
            raise ValueError('单方向最多 1000 个信号')
        if not self.vsimId and (self.sceneRevision or self.configUpdatedAt or self.sequenceId or self.sequenceUpdatedAt):
            raise ValueError('通用模式不能携带仿真来源')
        if self.vsimId and (not self.sequenceId or not self.configUpdatedAt or not self.sequenceUpdatedAt):
            raise ValueError('仿真模式需要完整来源和版本')
        return self


class Change(Strict):
    revision: Revision
    setup: Setup | None


class Stored(Strict):
    version: Literal[1]
    nonce: Revision
    setup: Setup | None


class ReportChange(Strict):
    name: str = Field(min_length=1, max_length=100)
    passed: bool
    cycles: int = Field(ge=0, le=9007199254740991)
    elapsedMs: int = Field(ge=0, le=9007199254740991)
    detail: str = Field(min_length=1, max_length=32000)

    @field_validator('name', 'detail')
    @classmethod
    def validate_text(cls, value, info):
        safe(value, multiline=info.field_name == 'detail')
        if not value.strip():
            raise ValueError('文本不能为空白')
        return value


class Report(ReportChange):
    id: Ident
    createdAt: str = Field(min_length=1, max_length=64)

    @field_validator('createdAt')
    @classmethod
    def validate_time(cls, value):
        safe(value)
        datetime.fromisoformat(value)
        return value


class ReportFile(Strict):
    version: Literal[1]
    report: Report


def current():
    path = pv.data_path('closed-loop.json')
    if os.path.lexists(path):
        return pv.read(path, Stored, 2 * 1024 * 1024)
    return Stored(version=1, nonce=EMPTY_REVISION, setup=None)


def revision(workspace_id, doc):
    return engineering_links.digest(workspace_id, str(plc.store_root()), doc.nonce)


def source_warnings(setup):
    if setup is None:
        return []
    warnings = []
    try:
        variables = {v.id: v for v in pv.current_file().variables}
        for signal in setup.signals:
            item = variables.get(signal.id)
            if not item or (item.name, item.type, item.unit) != (signal.name, signal.type, signal.unit):
                warnings.append(f'{signal.name} · 项目变量已变化或不存在')
    except HTTPException:
        warnings.append('项目变量表不可读取')
    if not setup.vsimId:
        return warnings
    try:
        folder = vsims._folder(setup.vsimId)
        config = vsims._with_scene(vsims._read(folder / 'vsim.json'), folder / 'scene.glb')
        if config.get('scene', {}).get('file') and not (config.get('sceneInfo') or {}).get('revision'):
            warnings.append('场景不可读取，请重新核对')
        if (config.get('id') != setup.vsimId or config.get('updatedAt') != setup.configUpdatedAt
                or config.get('sequenceId') != setup.sequenceId
                or (config.get('sceneInfo') or {}).get('revision', '') != setup.sceneRevision):
            warnings.append('仿真配置或场景已变化，请重新核对')
        sequence = vsims._sequence(setup.sequenceId)
        if not sequence or sequence.get('id') != setup.sequenceId or sequence.get('updated_at') != setup.sequenceUpdatedAt:
            warnings.append('步序已变化或不存在，请重新核对')
            return warnings
        doc = sequences.Sequence.model_validate(sequence)
        ports = {}
        for item in doc.variables:
            ports.setdefault(item.name.lower(), []).append(item)
        for signal in setup.signals:
            matches = ports.get(signal.port.lower(), [])
            direction = 'output' if signal.direction == 'command' else 'input'
            if len(matches) != 1 or matches[0].dir != direction or pv.SEQUENCE_TYPES.get(matches[0].type) != signal.type:
                warnings.append(f'{signal.port} · 步序端口、方向或类型不匹配')
    except (HTTPException, OSError, ValueError, TypeError, KeyError):
        warnings.append('仿真或步序不可读取，请重新核对')
    return warnings


def report_file(ident):
    path = pv.data_path('closed-loop-reports', ident + '.json')
    if not os.path.lexists(path):
        raise HTTPException(404, '报告不存在')
    report = pv.read(path, ReportFile, 256 * 1024).report
    if report.id != ident:
        raise HTTPException(409, '报告编号不符')
    return report


def summaries():
    items, warnings = [], []
    try:
        folder = pv.data_path('closed-loop-reports')
        if os.path.lexists(folder) and not folder.is_dir():
            return [], ['报告目录不可读取']
        for path in folder.glob('*.json'):
            if not re.fullmatch(r'[a-f0-9]{12}', path.stem):
                continue
            try:
                items.append(report_file(path.stem).model_dump(exclude={'detail'}))
            except HTTPException:
                warnings.append(f'报告不可读取 · {path.stem}')
    except (HTTPException, OSError):
        warnings.append('报告目录不可读取')
    return sorted(items, key=lambda x: (x['createdAt'], x['id']), reverse=True), warnings


def result(workspace_id, doc):
    reports, warnings = summaries()
    warnings.extend(source_warnings(doc.setup))
    return dict(workspaceId=workspace_id, revision=revision(workspace_id, doc),
                setup=doc.setup.model_dump() if doc.setup else None, warnings=warnings, reports=reports)


@router.get('')
def get_setup(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        return result(workspaceId, current())


@router.post('')
def save_setup(request: Request, change: Change, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = current()
        if change.revision != revision(workspaceId, doc):
            raise HTTPException(409, '闭环配置已变化，请刷新后重试')
        issues = source_warnings(change.setup)
        if issues:
            raise HTTPException(422, '；'.join(issues[:10]))
        doc = Stored(version=1, nonce=uuid4().hex[:24], setup=change.setup)
        pv.write(pv.data_path('closed-loop.json'), doc.model_dump())
        return result(workspaceId, doc)


@router.post('/reports')
def save_report(request: Request, change: ReportChange, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        ident = uuid4().hex[:12]
        path = pv.data_path('closed-loop-reports', ident + '.json')
        while os.path.lexists(path):
            ident = uuid4().hex[:12]
            path = pv.data_path('closed-loop-reports', ident + '.json')
        report = Report(id=ident, createdAt=datetime.now(timezone.utc).isoformat(), **change.model_dump())
        pv.write(path, ReportFile(version=1, report=report).model_dump())
        return report.model_dump(exclude={'detail'})


@router.get('/reports/{ident}')
def get_report(request: Request, ident: Ident, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        return dict(workspaceId=workspaceId, **report_file(ident).model_dump())
