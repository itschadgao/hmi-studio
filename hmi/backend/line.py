"""Project-scoped simulation station bindings and saved diagnostic reports."""
from __future__ import annotations

import os
import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, Field, field_validator, model_validator

from . import assemblies, closed_loop, engineering_links, plc, pm_link, project_variables as pv, sequences, vsims
from .linkscope_store import EMPTY_REVISION, Ident, Revision, Strict, WorkspaceID

router = APIRouter(prefix='/api/plc/line')
LINE_FILE = 'line.json'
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
    stations: list[Station] = Field(min_length=1, max_length=8)

    @model_validator(mode='after')
    def validate_stations(self):
        if len({s.vsimId for s in self.stations}) != len(self.stations):
            raise ValueError('每个仿真只能加入产线一次')
        variables, feedback = set(), set()
        for station in self.stations:
            for signal in station.signals:
                variables.add(signal.id)
                if signal.direction == 'feedback':
                    if signal.id in feedback:
                        raise ValueError('一个项目变量只能接收一个机构端口的反馈')
                    feedback.add(signal.id)
        if len(variables) > 2000:
            raise ValueError('产线最多绑定 2000 个项目变量')
        return self


class Change(Strict):
    revision: Revision
    variablesRevision: Revision
    plan: Plan | None


class Stored(Strict):
    version: Literal[1]
    nonce: Revision
    plan: Plan | None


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
        raise HTTPException(409, '产线配置损坏或不可读取，已停止操作') from exc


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
        return ['步序不可读取或不存在，请重新核对']
    if (sequence.id, sequence.updated_at) != (station.sequenceId, station.sequenceUpdatedAt):
        return ['步序已变化，请重新核对']
    ports = defaultdict(list)
    for item in sequence.variables:
        ports[item.name.lower()].append(item)
    warnings = []
    for signal in station.signals:
        matches = ports[signal.port.lower()]
        direction = 'output' if signal.direction == 'command' else 'input'
        if len(matches) != 1 or matches[0].dir != direction or pv.SEQUENCE_TYPES.get(matches[0].type) != signal.type:
            warnings.append(f'{signal.port} · 步序端口、方向或类型不匹配')
        elif matches[0].type == 'Time' and signal.unit != 'ms':
            warnings.append(f'{signal.port} · 步序 Time 端口的单位应为 ms')
    return warnings


def source_warnings(plan: Plan, variables_doc: pv.VariableFile | None) -> list[str]:
    variables = {v.id: (v.name, v.type, v.unit) for v in variables_doc.variables} if variables_doc else None
    warnings = ['项目变量表不可读取'] if variables is None else []
    for index, station in enumerate(plan.stations, 1):
        issues = config_warnings(station) + port_warnings(station)
        if variables is not None:
            for s in station.signals:
                if variables.get(s.id) != (s.name, s.type, s.unit):
                    issues.append(f'{s.name} · 项目变量已变化或不存在')
        warnings.extend(f'工位 {index}（{station.vsimId}）· {issue}' for issue in issues)
    return warnings


def result(workspace_id: str, doc: Stored, warnings: list[str]):
    return dict(workspaceId=workspace_id, revision=revision(workspace_id, doc),
                plan=doc.plan.model_dump() if doc.plan else None, warnings=warnings)


@router.get('')
def get_plan(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = current()
        warnings = []
        if doc.plan is not None:
            try:
                variables = pv.current_file()
            except HTTPException:
                variables = None
            warnings = source_warnings(doc.plan, variables)
        return result(workspaceId, doc, warnings)


@router.post('')
def save_plan(request: Request, change: Change, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = current()
        if change.revision != revision(workspaceId, doc):
            raise HTTPException(409, '产线配置已变化，请刷新后重试')
        variables = pv.current_file()
        if change.variablesRevision != pv.revision(workspaceId, variables):
            raise HTTPException(409, '项目变量表已变化，请刷新后重试')
        if change.plan is not None:
            issues = source_warnings(change.plan, variables)
            if issues:
                raise HTTPException(422, '；'.join(issues[:10]))
        doc = Stored(version=1, nonce=uuid4().hex[:24], plan=change.plan)
        try:
            pv.write(pv.data_path(LINE_FILE), doc.model_dump())
        except HTTPException as exc:
            raise HTTPException(409, '无法保存产线配置') from exc
        return result(workspaceId, doc, [])


def report_file(ident: str) -> Report:
    path = pv.data_path(REPORT_FOLDER, ident + '.json')
    if not os.path.lexists(path):
        raise HTTPException(404, '产线诊断报告不存在')
    try:
        report = pv.read(path, ReportFile, 256 * 1024).report
    except HTTPException as exc:
        raise HTTPException(409, '产线诊断报告不可读取') from exc
    if report.id != ident:
        raise HTTPException(409, '产线诊断报告编号不符')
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
                    warnings.append(f'产线诊断报告不可读取 · {ident}')
    except (HTTPException, OSError):
        warnings.append('产线诊断报告目录不可读取')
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
            raise HTTPException(409, '无法保存产线诊断报告') from exc
        return report.model_dump(mode='json', exclude={'detail'})


@router.get('/reports/{ident}')
def get_report(request: Request, ident: Ident, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        return dict(workspaceId=workspaceId, **report_file(ident).model_dump(mode='json'))
