"""Project device records and their references to saved engineering objects."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import json
import os
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Body, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from . import assemblies, engineering_links, plc, plc_plan, pm_link
from .engineering_links import KEY, KINDS, MODELS, digest
from .storage import atomic_json
from .workspaces import LOCAL

router = APIRouter(prefix="/api/plc/device-registry")
DEVICE_KINDS = frozenset(("equipment", "sim", "part", "probe", "servo", "axis"))
MAX_DEVICES = 1000
MAX_FILE_BYTES = 32 * 1024 * 1024
DEVICE_ID = Annotated[str, Field(pattern=r"^[a-f0-9]{12}$")]
WorkspaceID = Literal["local"] | Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Text = Annotated[str, Field(max_length=80)]
RequiredText = Annotated[str, Field(min_length=1, max_length=80)]
SOURCE_FIELDS = ("id", "kind", "owner", "scope", "name", "detail", "issues", "links")
SUMMARY_FIELDS = ("id", "code", "name", "category", "brand", "model", "location", "protocol", "network", "address")

MOTOR_FIELDS = (
    ("ratedPower", "额定功率", "W"), ("ratedTorque", "额定转矩", "N·m"),
    ("peakTorque", "最大转矩", "N·m"), ("ratedSpeed", "额定转速", "rpm"),
    ("maxSpeed", "最高转速", "rpm"), ("inertia", "转子惯量", "kg·cm²"),
)
AXIS_FIELDS = (
    ("start", "起点", ""), ("end", "终点", ""), ("vmax", "最大速度", "/s"),
    ("amax", "最大加速度", "/s²"), ("dmax", "最大减速度", "/s²"), ("jerk", "跃度", "/s³"),
)
SIM_FIELDS = {
    "cylinder": (("stroke", "行程", "mm"), ("tExtend", "伸出时间", "ms"), ("tRetract", "缩回时间", "ms")),
    "gripper": (("tClose", "闭合时间", "ms"), ("tOpen", "张开时间", "ms")),
    "conveyor": (("length", "带长", "mm"), ("speed", "带速", "mm/s"), ("partLength", "工件长度", "mm")),
    "axis": (("min", "下限", "mm"), ("max", "上限", "mm"), ("v", "速度", "mm/s"),
             ("a", "加速度", "mm/s²"), ("d", "减速度", "mm/s²"), ("j", "跃度", "mm/s³")),
    "follower": (("min", "下限", "mm"), ("max", "上限", "mm"), ("v", "回零速度", "mm/s"),
                 ("a", "加速度", "mm/s²"), ("syncTol", "同步速度容差", "%")),
    "doser": (("at", "灌装位置", "mm"), ("tolerance", "灌装公差", "mm"),
              ("flow", "主阀流量", "单位/s"), ("fineFlow", "慢加流量", "单位/s"), ("fullAt", "到量设定", "")),
    "labeler": (("at", "剥标板位置", "mm"), ("labelLength", "标签长度", "mm"),
                ("a", "出标加速度", "mm/s²"), ("stock", "标签张数", "张")),
    "signal": (("at", "开始时间", "ms"), ("width", "脉宽", "ms"),
               ("every", "周期", "ms"), ("delay", "延时", "ms")),
}


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Parameter(Strict):
    name: RequiredText
    value: str = Field(default="", max_length=160)
    unit: str = Field(default="", max_length=32)


class Binding(Strict):
    id: KEY
    stamp: KEY
    role: Text = ""


class Draft(Strict):
    code: RequiredText
    name: str = Field(min_length=1, max_length=120)
    category: RequiredText
    brand: Text = ""
    model: Text = ""
    location: Text = ""
    protocol: Text = ""
    network: Text = ""
    address: Text = ""
    notes: str = Field(default="", max_length=1000)
    parameters: list[Parameter] = Field(default_factory=list, max_length=32)
    bindings: list[Binding] = Field(default_factory=list, max_length=48)

    @model_validator(mode="after")
    def unique_rows(self):
        if len({p.name.casefold() for p in self.parameters}) != len(self.parameters):
            raise ValueError("参数名称重复")
        if len({b.id for b in self.bindings}) != len(self.bindings):
            raise ValueError("同一设备不能重复绑定此来源")
        return self


class SavedBinding(Binding):
    label: str = Field(min_length=1, max_length=320)
    kind: Literal["io", "hmi", "seq", "equipment", "sim", "part", "probe", "servo", "axis"]


class Record(Draft):
    id: DEVICE_ID
    updatedAt: str = Field(min_length=1, max_length=64)
    bindings: list[SavedBinding] = Field(default_factory=list, max_length=48)


class RegistryFile(Strict):
    version: Literal[1]
    devices: list[Record] = Field(max_length=MAX_DEVICES)

    @model_validator(mode="after")
    def unique_records(self):
        if len({d.id for d in self.devices}) != len(self.devices):
            raise ValueError("设备标识重复")
        if len({d.code.casefold() for d in self.devices}) != len(self.devices):
            raise ValueError("设备编号重复")
        exclusive = [b.id for d in self.devices for b in d.bindings if b.kind in DEVICE_KINDS]
        if len(set(exclusive)) != len(exclusive):
            raise ValueError("设备来源已经绑定到其他设备")
        return self


def read_registry(path):
    try:
        with pm_link._plain(path).open("rb") as stream:
            raw = stream.read(MAX_FILE_BYTES + 1)
        if len(raw) > MAX_FILE_BYTES:
            raise ValueError("文件过大")
        return raw, RegistryFile.model_validate_json(raw)
    except FileNotFoundError:
        return None, RegistryFile(version=1, devices=[])
    except (OSError, ValueError) as exc:
        raise HTTPException(409, "设备台账文件无法读取，请检查文件格式和目录权限") from exc


class Save(Strict):
    action: Literal["save"]
    revision: KEY
    id: DEVICE_ID | Literal[""]
    device: Draft


class Remove(Strict):
    action: Literal["remove"]
    revision: KEY
    id: DEVICE_ID


def parameters(data, fields, unit_prefix=""):
    return [dict(name=name, value=str(data[key]).removesuffix(".0"), unit=unit_prefix + unit)
            for key, name, unit in fields if key in data and data[key] is not None]


class Sources(engineering_links.Graph):
    """Enrich the graph from the same disk reads used to compute its revision."""

    def __init__(self, wid):
        super().__init__(wid)
        self.source_rows = {}
        self.suggestions = {}

    def read(self, path):
        data = super().read(path)
        if path.name == plc_plan.DEVICES:
            self.remember(data, "equipment", path.parent.parent.name, "name")
        elif path.name == "vsim.json":
            self.remember(data, "sim", path.parent.name, "id")
        return data

    def remember(self, data, kind, owner, field):
        rows = data.get("devices")
        if isinstance(rows, list):
            self.source_rows.update({(kind, owner, row[field]): row for row in rows
                                     if isinstance(row, dict) and isinstance(row.get(field), str)})

    def add(self, kind, owner, ref, name, scope, detail, *, signature=None, **fields):
        node = super().add(kind, owner, ref, name, scope, detail, signature=signature, **fields)
        if kind in DEVICE_KINDS:
            row = self.source_rows.get((kind, owner, ref), {})
            self.suggestions[node["id"]] = self.suggestion(node, row, signature)
        return node

    @staticmethod
    def suggestion(node, row, signature):
        kind = node["kind"]
        category = KINDS[kind]
        suggestion = {"name": (node["name"].strip() or category)[:120], "category": category}
        if kind == "equipment":
            suggestion.update(category=(plc_plan.TYPES.get(signature[0], MODELS.get(signature[0], signature[0])) or category)[:80],
                              location=row.get("cabinet", ""),
                              notes="\n".join(filter(None, (row.get("description"), row.get("comment")))))
        elif kind == "servo":
            suggestion["category"] = "伺服电机"
            motor = next((m for m in signature["motors"] if m["id"] == signature["selected"]), None)
            if motor:
                rated = {key: motor[key] for key, _, _ in MOTOR_FIELDS if motor[key] > 0}
                suggestion.update(model=motor["name"], parameters=parameters(rated, MOTOR_FIELDS))
        elif kind == "axis":
            suggestion["parameters"] = parameters(signature, AXIS_FIELDS, signature["unit"])
        else:
            model = node.get("model", "")
            suggestion["category"] = MODELS.get(model, category)
            if kind == "sim":
                suggestion["parameters"] = parameters(row.get("params", {}), SIM_FIELDS.get(model, ()))
        return suggestion

    def objects(self):
        rows = {}
        for ident, node in self.nodes.items():
            result = {key: node[key] for key in SOURCE_FIELDS}
            result.update({key: node[key] for key in ("model", "disabled") if key in node})
            suggestion = self.suggestions.get(ident)
            if suggestion is not None:
                result["suggestion"] = suggestion
            result["stamp"] = digest(node["stamp"], node["scope"], suggestion)
            rows[ident] = result
        return rows


class Registry:
    def __init__(self, wid, *, graph=None):
        self.wid = wid
        self.path = plc.automation_path("device-registry.json")
        self.raw, self.saved = self.read()
        if graph is None:
            graph = Sources(wid).scan()
        elif graph.wid != wid:
            raise ValueError("设备台账与检查项目不一致")
        self.objects = graph.objects()
        self.warnings = list(dict.fromkeys(issue["text"] for issue in graph.issues))
        self.revision = digest(str(self.path), graph.revision, hashlib.sha256(self.raw).hexdigest() if self.raw else None)
        self.records = {record.id: record for record in self.saved.devices}

    def read(self):
        return read_registry(self.path)

    def address_conflicts(self):
        by_address = defaultdict(list)
        for record in self.records.values():
            key = tuple("".join(text.split()).casefold() for text in (record.protocol, record.network, record.address))
            if all(key):
                by_address[key].append(record)

        conflicts = {}
        for peers in by_address.values():
            if len(peers) > 1:
                for record in peers:
                    codes = [other.code for other in peers[:4] if other.id != record.id][:3]
                    more = f"等 {len(peers) - 1} 条设备" if len(peers) > 4 else ""
                    conflicts[record.id] = "通讯地址冲突 · " + "、".join(codes) + more

        return conflicts

    def device_views(self, *, conflicts=None):
        if conflicts is None:
            conflicts = self.address_conflicts()
        devices = []
        for record in self.records.values():
            data = record.model_dump()
            issues = []
            for binding in data["bindings"]:
                current = self.objects.get(binding["id"])
                state = "ok"
                if current is None:
                    state = "missing"
                    issues.append("来源缺失 · " + binding["label"])
                elif (current.get("disabled") or current["kind"] != binding["kind"]
                      or current["stamp"] != binding["stamp"]):
                    state = "changed"
                    issues.append("来源已变化，请重新核对 · " + binding["label"])
                binding["state"] = state
            if record.id in conflicts:
                issues.append(conflicts[record.id])
            devices.append(dict(data, issues=issues))
        return devices

    def result(self):
        return dict(workspaceId=self.wid, revision=self.revision, kinds=KINDS, objects=list(self.objects.values()),
                    devices=self.device_views(), issues=self.warnings)

    def bind(self, binding, old):
        current = self.objects.get(binding.id)
        if current and not current.get("disabled") and current["stamp"] == binding.stamp:
            return SavedBinding(**binding.model_dump(), kind=current["kind"],
                                label=f"{current['scope']} · {current['name']}"[:320])
        if old and old.stamp == binding.stamp:
            return old.model_copy(update={"role": binding.role})
        raise HTTPException(422, "工程来源缺失、已变化或不属于当前项目，请重新选择")

    def save(self, change):
        previous = self.records.get(change.id)
        if previous is None:
            if len(self.records) >= MAX_DEVICES:
                raise HTTPException(422, f"单个项目最多保存 {MAX_DEVICES} 条设备")
            ident = uuid4().hex[:12]
            while ident in self.records:
                ident = uuid4().hex[:12]
        else:
            ident = previous.id
        old = {binding.id: binding for binding in previous.bindings} if previous else {}
        checked = [self.bind(binding, old.get(binding.id)) for binding in change.device.bindings]
        self.records[ident] = Record(**change.device.model_dump(exclude={"bindings"}), id=ident,
                                     updatedAt=datetime.now(timezone.utc).isoformat(), bindings=checked)
        return ident

    def change(self, change, *, dry_run=False, before_save=None):
        if change.revision != self.revision:
            raise HTTPException(409, "项目台账或来源已变化，请刷新后重新核对")
        if change.id and change.id not in self.records:
            raise HTTPException(404, "找不到当前项目的设备")
        if isinstance(change, Remove):
            ident = change.id
            del self.records[ident]
        else:
            previous = self.records.get(change.id)
            ident = self.save(change)
            if (before_save is not None and previous is not None
                    and previous.model_dump(exclude={"updatedAt"}) == self.records[ident].model_dump(exclude={"updatedAt"})):
                self.records[ident] = previous
                return {"id": ident}
        try:
            payload = RegistryFile(version=1, devices=list(self.records.values())).model_dump()
        except ValidationError as exc:
            detail = exc.errors(include_input=False, include_context=False)[0]["msg"].removeprefix("Value error, ")
            raise HTTPException(422, detail) from exc
        try:
            encoded = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False)
            if len(encoded.replace("\n", os.linesep).encode("utf-8")) > MAX_FILE_BYTES:
                raise HTTPException(422, "设备台账文件过大，请缩短备注或拆分项目")
            if not dry_run:
                if self.read()[0] != self.raw:
                    raise HTTPException(409, "设备台账已被更新，请重新载入")
                if before_save is not None and self.raw is not None:
                    before_save(json.loads(self.raw))
                atomic_json(pm_link._plain(self.path), payload)
        except OSError as exc:
            raise HTTPException(409, "无法保存设备台账，请检查目录权限和可用空间") from exc
        return {"id": ident}

    def matching(self, row, query):
        parts = [row[key] for key in SUMMARY_FIELDS] + [row["notes"]]
        for p in row["parameters"]:
            parts.extend((p["name"], p["value"], p["unit"]))
        for binding in row["bindings"]:
            parts.extend((binding["label"], binding["role"], KINDS[binding["kind"]]))
            source = self.objects.get(binding["id"])
            if source:
                parts.extend(source[key] for key in ("name", "scope", "owner", "detail"))
        return query in " ".join(parts).casefold()

    def query(self, query, device, offset, limit):
        rows = self.device_views()
        answer = dict(workspaceId=self.wid, revision=self.revision)
        if device:
            row = next((v for v in rows if v["id"] == device), None)
            if row is None:
                raise HTTPException(404, "找不到当前项目的设备")
            answer["device"] = row
            rows = [row]
        elif query.strip():
            rows = [row for row in rows if self.matching(row, query.strip().casefold())]

        end = offset + limit
        items = [dict({key: row[key] for key in SUMMARY_FIELDS}, bindingCount=len(row["bindings"]),
                      issueCount=len(row["issues"]), issues=[s[:160] for s in row["issues"][:4]])
                 for row in rows[offset:end]]
        return dict(answer, total=len(rows), items=items, nextOffset=end if end < len(rows) else None)


@router.get("")
def get_registry(request: Request, workspaceId: WorkspaceID = LOCAL):
    assemblies.window(request)
    with engineering_links._lock:
        return Registry(workspaceId).result()


@router.post("")
def update_registry(request: Request, change: Annotated[Save | Remove, Body(discriminator="action")],
                    workspaceId: WorkspaceID = LOCAL):
    from .app import active_store

    assemblies.window(request)
    with engineering_links._lock, active_store().lock, plc.lock:
        return Registry(workspaceId).change(change)


@router.get("/query")
def query_registry(workspaceId: WorkspaceID = LOCAL, query: str = Query("", max_length=100),
                   device: DEVICE_ID | None = None, offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=64)):
    with engineering_links._lock:
        return Registry(workspaceId).query(query, device, offset, limit)
