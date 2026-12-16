"""Project-scoped LinkScope profiles and immutable read-only captures."""
from __future__ import annotations

import json
import math
import os
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from . import assemblies, plc, pm_link
from .storage import atomic_json

router = APIRouter(prefix='/api/plc/linkscope')
WorkspaceID = Literal['local'] | Annotated[str, Field(pattern=r'^[a-f0-9]{32}$')]
Revision = Annotated[str, Field(pattern=r'^[a-f0-9]{24}$')]
Ident = Annotated[str, Field(pattern=r'^[a-f0-9]{12}$')]
Symbol = Annotated[str, Field(pattern=r'^[A-Za-z0-9_.-]{1,96}$')]
SafeInt = Annotated[int, Field(ge=1, le=9007199254740991)]
Instant = Annotated[int, Field(ge=1, le=8640000000000000)]
EMPTY_REVISION = '0' * 24
MAX_CAPTURE_BYTES = 64 * 1024 * 1024


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


def text(value: str, length: int, required: bool = True) -> str:
    if len(value) > length or (required and not value.strip()) or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError('文本长度或内容无效')
    return value


class Info(Strict):
    sourceId: Symbol
    revision: Symbol
    periodMs: Annotated[int, Field(ge=1, le=60000)]
    name: Annotated[str, Field(min_length=1, max_length=120)]
    mode: Literal['demo', 'live']

    @field_validator('name')
    @classmethod
    def valid_name(cls, value): return text(value, 120)


class Signal(Strict):
    key: Symbol
    type: Literal['bool', 'int', 'real']
    unit: Annotated[str, Field(max_length=64)]
    name: Annotated[str, Field(min_length=1, max_length=120)]

    @field_validator('name')
    @classmethod
    def valid_name(cls, value): return text(value, 120)

    @field_validator('unit')
    @classmethod
    def valid_unit(cls, value): return text(value, 64, False)


class Profile(Strict):
    info: Info
    signals: Annotated[list[Signal], Field(min_length=1, max_length=64)]
    bindings: dict[str, str]
    units: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode='after')
    def validate_bindings(self):
        import re
        keys = {row.key for row in self.signals}
        if len(keys) != len(self.signals) or len(self.bindings) > 512:
            raise ValueError('信号重复或绑定过多')
        for name, target in self.bindings.items():
            if (not re.fullmatch(r'[A-Za-z0-9_.:\-\u4e00-\u9fff]{1,160}', name)
                    or name in ('__proto__', 'prototype', 'constructor') or target not in keys):
                raise ValueError('绑定通道或目标无效')
        definitions = {signal.key: signal for signal in self.signals}
        if len(self.units) > len(definitions):
            raise ValueError('单位数量无效')
        for key, unit in self.units.items():
            signal = definitions.get(key)
            if not signal or signal.type not in ('int', 'real') or signal.unit.strip():
                raise ValueError('只能为没有原单位的数值信号补录单位')
            text(unit, 24)
        return self


class ProfileFile(Strict):
    version: Literal[1]
    revision: Revision
    profile: Profile | None


class ProfileChange(Strict):
    revision: Revision
    profile: Profile | None


class Value(Strict):
    timeMs: Annotated[int, Field(ge=0, le=8640000000000000)]
    q: Literal['good', 'bad', 'stale']
    value: bool | int | float | None


class Frame(Strict):
    seq: SafeInt
    timeMs: Instant
    values: dict[str, Value]


class CaptureChange(Strict):
    revision: Revision
    name: Annotated[str, Field(min_length=1, max_length=80)]
    frames: Annotated[list[Frame], Field(min_length=1, max_length=4096)]

    @field_validator('name')
    @classmethod
    def valid_name(cls, value): return text(value, 80)


class Summary(Strict):
    id: Ident
    name: Annotated[str, Field(min_length=1, max_length=80)]
    count: Annotated[int, Field(ge=1, le=4096)]
    startMs: Instant
    endMs: Instant
    sourceId: Symbol
    revision: Symbol
    mode: Literal['demo', 'live']


class SummaryFile(Strict):
    version: Literal[1]
    summary: Summary
    size: Annotated[int, Field(ge=1, le=MAX_CAPTURE_BYTES)]
    mtimeNs: Annotated[int, Field(ge=1)]


class CaptureFile(Strict):
    version: Literal[1]
    summary: Summary
    profile: Profile
    frames: Annotated[list[Frame], Field(min_length=1, max_length=4096)]

    @model_validator(mode='after')
    def validate_capture(self):
        validate_frames(self.profile, self.frames)
        info, summary = self.profile.info, self.summary
        if (summary.count != len(self.frames) or summary.startMs != self.frames[0].timeMs
                or summary.endMs != self.frames[-1].timeMs or summary.sourceId != info.sourceId
                or summary.revision != info.revision or summary.mode != info.mode):
            raise ValueError('记录摘要与数据不一致')
        text(summary.name, 80)
        return self


def validate_frames(profile: Profile, frames: list[Frame]):
    types = {signal.key: signal.type for signal in profile.signals}
    previous = None
    for frame in frames:
        if previous and (frame.seq != previous.seq + 1 or frame.timeMs <= previous.timeMs):
            raise ValueError('样本序号不连续或时间未递增')
        if set(frame.values) != set(types):
            raise ValueError('样本信号与档案不一致')
        for key, sample in frame.values.items():
            if sample.timeMs > frame.timeMs:
                raise ValueError('信号时间晚于样本时间')
            val = sample.value
            if sample.q != 'good':
                valid = val is None
            elif types[key] == 'bool':
                valid = type(val) is bool
            elif types[key] == 'int':
                valid = type(val) is int and abs(val) <= 9007199254740991
            else:
                valid = type(val) in (int, float) and (type(val) is int or math.isfinite(val)) and abs(val) <= 1.7976931348623157e308
            if not valid:
                raise ValueError('信号值类型或质量无效')
        previous = frame


def path(*parts):
    return pm_link._plain(plc.automation_path('linkscope', *parts))


def load_file(file, model, limit):
    try:
        pm_link._plain(file)
        if file.stat().st_size > limit:
            raise ValueError('文件过大')
        return model.model_validate_json(file.read_bytes())
    except HTTPException:
        raise
    except (OSError, ValueError, ValidationError) as exc:
        raise HTTPException(409, 'LinkScope 项目数据损坏或无法读取，已停止操作') from exc


def profile_file():
    file = path('profile.json')
    if not os.path.lexists(file):
        return ProfileFile(version=1, revision=EMPTY_REVISION, profile=None)
    return load_file(file, ProfileFile, 1024 * 1024)


def capture_file(ident):
    file = path('captures', ident + '.json')
    if not os.path.lexists(file):
        raise HTTPException(404, '找不到项目记录')
    doc = load_file(file, CaptureFile, MAX_CAPTURE_BYTES)
    if doc.summary.id != ident:
        raise HTTPException(409, '记录编号不一致')
    return doc


def summaries():
    folder = path('captures')
    if not os.path.lexists(folder): return [], []
    if not folder.is_dir(): raise HTTPException(409, '记录目录无效')
    items, warnings = [], []
    for file in folder.glob('*.json'):
        try:
            ident = IdentAdapter.validate_python(file.stem)
            pm_link._plain(file)
            if not file.is_file(): raise ValueError('记录不是普通文件')
            try:
                meta = load_file(path('captures', ident + '.summary'), SummaryFile, 8192)
                stat = file.stat()
                if meta.summary.id != ident or stat.st_size != meta.size or stat.st_mtime_ns != meta.mtimeNs:
                    raise ValueError('记录或摘要已变化')
                summary = meta.summary
            except (HTTPException, OSError, ValidationError, ValueError):
                # A copied or synchronized file can have a different timestamp. Validate just this capture.
                summary = capture_file(ident).summary
            items.append(summary.model_dump())
        except (HTTPException, OSError, ValidationError, ValueError):
            warnings.append('记录不可用：' + file.name[:80])
    return sorted(items, key=lambda row: (row['startMs'], row['id']), reverse=True), warnings


from pydantic import TypeAdapter
IdentAdapter = TypeAdapter(Ident)


def result(workspaceId, current=None):
    current = current or profile_file()
    captures, warnings = summaries()
    return dict(workspaceId=workspaceId, revision=current.revision,
                profile=current.profile.model_dump() if current.profile else None, captures=captures, warnings=warnings)


def write(file, payload):
    try:
        pm_link._plain(file)
        atomic_json(file, payload)
    except HTTPException: raise
    except OSError as exc: raise HTTPException(409, '无法保存项目数据') from exc


@router.get('/profile')
def get_profile(request: Request, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        return result(workspaceId)


@router.post('/profile')
def put_profile(request: Request, change: ProfileChange, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        current = profile_file()
        existing, warnings = summaries()
        if change.revision != current.revision:
            raise HTTPException(409, '档案已变化，请重新读取')
        updated = ProfileFile(version=1, revision=uuid4().hex[:24], profile=change.profile)
        write(path('profile.json'), updated.model_dump())
        return dict(workspaceId=workspaceId, revision=updated.revision,
                    profile=updated.profile.model_dump() if updated.profile else None, captures=existing, warnings=warnings)


@router.post('/captures')
def save_capture(request: Request, change: CaptureChange, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        current = profile_file()
        if change.revision != current.revision:
            raise HTTPException(409, '档案已变化，请重新读取')
        if current.profile is None:
            raise HTTPException(409, '请先保存数据源档案')
        try: validate_frames(current.profile, change.frames)
        except ValueError as exc: raise HTTPException(422, str(exc)) from exc
        ident = uuid4().hex[:12]
        target = path('captures', ident + '.json')
        while os.path.lexists(target) or os.path.lexists(path('captures', ident + '.summary')):
            ident = uuid4().hex[:12]
            target = path('captures', ident + '.json')
        info = current.profile.info
        summary = Summary(id=ident, name=change.name, count=len(change.frames), startMs=change.frames[0].timeMs,
                          endMs=change.frames[-1].timeMs, sourceId=info.sourceId, revision=info.revision, mode=info.mode)
        doc = CaptureFile(version=1, summary=summary, profile=current.profile, frames=change.frames).model_dump()
        encoded = json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False).encode('utf-8')
        if len(encoded) * 2 > MAX_CAPTURE_BYTES:
            raise HTTPException(422, '记录过大')
        write(target, doc)
        stat = target.stat()
        metadata = SummaryFile(version=1, summary=summary, size=stat.st_size, mtimeNs=stat.st_mtime_ns)
        write(path('captures', ident + '.summary'), metadata.model_dump())
        return summary.model_dump()


@router.get('/captures/{ident}')
def get_capture(request: Request, ident: Ident, workspaceId: WorkspaceID):
    assemblies.window(request)
    with plc.lock:
        doc = capture_file(ident)
        return dict(workspaceId=workspaceId, summary=doc.summary.model_dump(),
                    profile=doc.profile.model_dump(), frames=[row.model_dump() for row in doc.frames])

