"""Local storage, validation and Excel reports for virtual commissioning."""
from __future__ import annotations

import json
import re
import secrets
import shutil
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, Field, field_validator

from . import plc, sequences, vsim_scene as scene, vsim_validation as validation
from .runtime import RESOURCE_ROOT

router = APIRouter(prefix="/api/plc/vsims")
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
_Text = Annotated[str, Field(max_length=5000)]
_Number = Annotated[float, Field(ge=0, allow_inf_nan=False)]
_QUALITY_ROW_LIMIT = 10_000
_QUALITY_RULE_LIMIT = validation.ROWS + 1  # Configured rules and the built-in label speed rule.


class WaitingRow(BaseModel):
    transition: _Text
    condition: _Text
    variables: list[_Text] = Field(max_length=301)


class CollisionRow(BaseModel):
    nodes: tuple[validation.SceneNodeName, validation.SceneNodeName]
    devices: tuple[validation.SceneNodeName, validation.SceneNodeName]
    position: validation.SceneVector


class IssueRow(BaseModel):
    level: Literal["warn", "error"]
    kind: _Text
    text: _Text
    t: _Number
    step: _Text
    stepNo: int
    waiting: list[WaitingRow] | None = None
    device: _Text | None = None
    path: _Text | None = None
    collision: CollisionRow | None = None
    part: _Text | None = None


class QualityRow(BaseModel):
    part: _Text
    t: _Number
    exit: Literal["output", "reject", "sort"]
    attrs: dict[validation.Reference, bool | validation.Scalar]
    failed: list[validation.Reference] = Field(max_length=_QUALITY_RULE_LIMIT)
    falseReject: bool | None = None


class QualityRuleCount(BaseModel):
    id: validation.Reference
    name: validation.Reference
    failures: Annotated[int, Field(ge=0)]


class AttributeStatistics(BaseModel):
    count: Annotated[int, Field(ge=0)]
    min: validation.Scalar
    max: validation.Scalar
    mean: validation.Scalar


class QualityReport(BaseModel):
    produced: Annotated[int, Field(ge=0)]
    qualified: Annotated[int, Field(ge=0)]
    rejected: Annotated[int, Field(ge=0)]
    falseRejected: Annotated[int, Field(ge=0)]
    rules: list[QualityRuleCount] = Field(max_length=_QUALITY_RULE_LIMIT)
    attributes: dict[validation.Reference, AttributeStatistics]
    rows: list[QualityRow]
    summary: _Text | None = None

    @field_validator("rows", mode="before")
    @classmethod
    def limit_rows(cls, rows):
        return rows[:_QUALITY_ROW_LIMIT] if isinstance(rows, list) else rows


class ScenarioRow(BaseModel):
    id: _Text | None = None
    injected: bool | None = None
    name: _Text
    outcome: Literal["passed", "alarm", "deadlock", "unaffected", "collision", "interlock", "issues", "incomplete"]
    passed: bool
    t: _Number
    cycles: int
    stepNo: int
    step: _Text
    cycleMs: _Number
    stop: str | None
    waiting: list[WaitingRow] = Field(max_length=400)
    issues: list[IssueRow] = Field(max_length=5000)
    quality: QualityReport | None = None


class Statistics(BaseModel):
    count: int
    min: _Number
    max: _Number
    mean: _Number


class Reason(BaseModel):
    devices: list[_Text]
    variables: list[_Text]
    condition: _Text


class StepTiming(Statistics):
    id: _Text
    no: int
    name: _Text
    reason: Reason | None = None


class Timing(BaseModel):
    cycle: Statistics
    hourly: _Number
    steps: list[StepTiming] = Field(max_length=200)
    cycles: list[dict] = Field(max_length=200)
    bottlenecks: list[dict] = Field(max_length=3)


class Coverage(BaseModel):
    steps: list[_Text] = Field(max_length=200)
    transitions: list[_Text] = Field(max_length=400)
    missedSteps: list[_Text] = Field(max_length=200)
    missedTransitions: list[_Text] = Field(max_length=400)


class Report(BaseModel):
    name: _Text
    sequenceName: _Text
    sequenceId: validation.Reference
    configUpdatedAt: _Text | None = None
    sequenceUpdatedAt: _Text | None = None
    scanMs: int
    seed: int
    baseline: ScenarioRow | None
    timing: Timing | None
    scenarios: list[ScenarioRow] = Field(max_length=128)
    coverage: Coverage
    stepLabels: dict[str, _Text]
    transitionLabels: dict[str, _Text]
    devices: list[validation.Device] = Field(max_length=128)
    traceDropped: int = Field(ge=0)


class ScenePath(BaseModel):
    path: Annotated[str, Field(min_length=1, max_length=32767)]
    assemblyId: Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")] | None = None


def vsims_dir() -> Path:
    return plc.automation_path("vsims")


def _folder(vid: str) -> Path:
    if not validation.ID.fullmatch(vid):
        raise HTTPException(404, "仿真不存在")
    folder = plc.automation_path("vsims", vid)
    if not (folder / "vsim.json").is_file():
        raise HTTPException(404, "仿真不存在")
    return folder


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(path.with_name("." + path.name + ".tmp"))
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _sequence(sid: str) -> dict | None:
    if not validation.ID.fullmatch(sid):
        return None
    path = sequences.sequences_dir() / (sid + ".json")
    try:
        data = _read(path)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _checked(body: dict, sequence: dict | None = None) -> tuple[dict | None, dict]:
    config, shape = validation.structure(body)
    if config is None:
        return None, shape
    data = config.dump()
    return data, validation.check(config, sequence or _sequence(config.sequenceId))


def _with_signals(body: dict) -> tuple[dict | None, list[str]]:
    """The step sequence with the device signals it still lacks, for a request that asks for them.

    `createSignals` is true for every missing signal, or a list of names.
    """
    wanted = body.get("createSignals")
    if not wanted:
        return None, []
    config, _ = validation.structure(body)
    if config is None:
        return None, []
    sequence = _sequence(config.sequenceId)
    if sequence is None:
        if config.sequenceId:
            return None, []
        sequence = sequences.Sequence(name=config.name.strip() or "新工站", signals=True,
                                      steps=[{"id": "s1", "no": 10, "name": "初始"}]).dump()
    names = None if wanted is True else {str(name).strip().lower() for name in wanted} if isinstance(wanted, list) else set()
    added = validation.missing_signals(config, sequence, names)
    return {**sequence, "variables": [*sequence.get("variables", []), *added]}, [row["name"] for row in added]


def _save_signals(record: dict, sequence: dict | None, added: list[str]) -> None:
    """Write the extended sequence before the station that refers to it."""
    if sequence is None or not (added or not record["sequenceId"]):
        return
    if len(sequence["variables"]) > sequences.MAX_VARIABLES:
        raise HTTPException(422, f"逻辑变量将超过 {sequences.MAX_VARIABLES} 个")
    sid = record["sequenceId"] = record["sequenceId"] or secrets.token_hex(6)
    sequences._write(sid, sequences.Sequence.model_validate(sequence), sequence.get("created_at"))


def _record(vid: str, body: dict, sequence: dict | None = None) -> dict:
    # A new sequence has no id until it is saved.
    data, check = _checked({**body, "sequenceId": "0" * 12} if sequence and not body.get("sequenceId") else body, sequence)
    if data is None or check["errors"]:
        raise HTTPException(422, check["issues"][0]["text"])
    names = [binding["node"] for binding in data["scene"]["bindings"]]
    if len(names) != len(set(names)):
        raise HTTPException(422, "同一节点只能绑定一次")
    if sequence and not body.get("sequenceId"):
        data["sequenceId"] = ""
    return {"id": vid, **data, "updatedAt": datetime.now().isoformat(timespec="microseconds")}


def _collision_inputs(value: dict):
    zones = value.get("zones") or []
    names = {node["name"] for zone in zones for node in zone["chain"] if "name" in node}
    spatial = value.get("spatial") or {}
    names.update(link["node"] for link in spatial.get("links", []))
    bindings = {row["node"]: row for row in value.get("bindings", []) if row["node"] in names}
    return zones, bindings, {key: value for key, value in spatial.items() if key != "origin"}


def _scene_response(record: dict, info: dict) -> dict:
    return {**record, "sceneInfo": {key: value for key, value in info.items() if key not in ("zones", "spatial")}}


def _with_scene(record: dict, path: Path) -> dict:
    if record.get("scene", {}).get("file") != scene.FILE_NAME:
        return record
    try:
        info = scene.inspect_scene(plc.automation_file(path))
        if info["zones"] and "zones" not in record["scene"]:
            record = {**record, "scene": {**record["scene"], "zones": info["zones"]}}
    except (OSError, ValueError) as exc:
        info = {"nodes": [], "size": 0, "triangles": 0, "warnings": [f"无法读取场景：{exc}"], "revision": ""}
    return _scene_response(record, info)


def _install_scene(folder: Path, source: Path, record: dict, *, camera: dict | None = None,
                   assembly_id: str | None = None) -> dict:
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / scene.FILE_NAME
    staged = plc.automation_file(folder / ".scene.import")
    previous = folder / ".scene.previous"
    had_scene = target.is_file()
    replaced = False
    saved = False
    try:
        shutil.copyfile(source, staged)
        info = scene.inspect_scene(staged)
        if assembly_id and info.get("assemblyId") != assembly_id:
            raise ValueError("GLB 的来源场景与当前应用操作不符")
        same = bool(assembly_id) and had_scene and _assembly_of(folder, record) == assembly_id
        scene_data = {"file": scene.FILE_NAME, "bindings": _kept_bindings(target, info, record) if same
                      else scene.bindings_for(info, record["devices"])}
        if same:
            camera = camera or record["scene"].get("camera")
        if camera:
            scene_data["camera"] = camera
        if info["zones"]:
            scene_data["zones"] = info["zones"]
        if info.get("spatial"):
            scene_data["spatial"] = info["spatial"]
            _, checks = _checked({**record, "scene": scene_data})
            if checks["errors"]:
                raise ValueError(next(issue["text"] for issue in checks["issues"] if issue["level"] == "error"))
        if _collision_inputs(record.get("scene", {})) != _collision_inputs(scene_data):
            record["updatedAt"] = datetime.now().isoformat(timespec="microseconds")
        record["scene"] = scene_data
        if had_scene:
            shutil.copyfile(target, previous)
        staged.replace(target)
        replaced = True
        _write(folder / "vsim.json", record)
        saved = True
    except (OSError, ValueError) as exc:
        if replaced:
            if had_scene:
                previous.replace(target)
            else:
                target.unlink(missing_ok=True)
        detail = str(exc) if isinstance(exc, ValueError) else "无法复制或保存 GLB，请检查本机文件和数据目录"
        raise HTTPException(422, detail) from exc
    finally:
        staged.unlink(missing_ok=True)
        # A failed rollback must leave the only copy of the previous scene recoverable.
        if not replaced or saved:
            previous.unlink(missing_ok=True)
    return _scene_response(record, info)


def _kept_bindings(target: Path, info: dict, record: dict) -> list[dict]:
    """Bindings for a newer export of the same assembly. Rows the user edited or removed stay that way."""
    fresh = scene.bindings_for(info, record["devices"])
    try:
        old_info = scene.inspect_scene(target)
    except (OSError, ValueError):
        return fresh
    if old_info.get("assemblyId") != info.get("assemblyId"):
        return fresh
    defaults = {row["node"]: row for row in scene.bindings_for(old_info, record["devices"])}
    stored = {row["node"]: row for row in record["scene"].get("bindings", [])}
    nodes = {node["name"] for node in info["nodes"]}
    edited = {node: row for node, row in stored.items() if node in nodes and row != defaults.get(node)}
    removed = defaults.keys() - stored.keys()
    rows = [edited.pop(row["node"], row) for row in fresh if row["node"] not in removed]
    return rows + list(edited.values())


@lru_cache(maxsize=256)
def _glb_assembly(path: str, modified: int, size: int) -> str:
    try:
        return scene.inspect_scene(Path(path)).get("assemblyId") or ""
    except (OSError, ValueError):
        return ""


def _assembly_of(folder: Path, data: dict) -> str:
    """The saved assembly this simulation shows, or an empty string for a plain GLB."""
    path = folder / scene.FILE_NAME
    if (data.get("scene") or {}).get("file") != scene.FILE_NAME or not path.is_file():
        return ""
    origin = ((data["scene"].get("spatial") or {}).get("origin")) or ""
    if validation.ID.fullmatch(origin):
        return origin
    stat = path.stat()
    return _glb_assembly(str(path), stat.st_mtime_ns, stat.st_size)


def _report_verdict(path: Path) -> str:
    try:
        report = _read(path)
        baseline = report.get("baseline")
        rows = ([baseline] if baseline else []) + report.get("scenarios", [])
        if rows:
            return "passed" if all(row["passed"] for row in rows) else "issues"
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return "not_run"


@router.get("")
def list_vsims(sequenceId: Annotated[str | None, Query(pattern=f"^{validation.ID.pattern}$")] = None):
    from . import line  # The line module reads stations through this one.

    items = []
    sequence_names: dict[str, str] = {}
    for path in vsims_dir().glob("*/vsim.json"):
        if not validation.ID.fullmatch(path.parent.name):
            continue
        try:
            data = _read(path)
            sid = data["sequenceId"]
            if sequenceId is not None and sid != sequenceId:
                continue
            if sid not in sequence_names:
                sequence_names[sid] = (_sequence(sid) or {}).get("name", "")
            item = {"id": path.parent.name, "name": data["name"], "sequenceId": sid, "sequenceName": sequence_names[sid],
                    "updatedAt": data["updatedAt"], "hasScene": (path.parent / "scene.glb").is_file(),
                    "assemblyId": _assembly_of(path.parent, data)}
            if sequenceId is not None:
                item["reportVerdict"] = _report_verdict(path.parent / "report.json")
            items.append(item)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    items.sort(key=lambda item: item["updatedAt"], reverse=True)
    return {"vsims": items, "order": line.station_order({item["id"]: item["name"] for item in items})}


@router.post("/check")
def check_vsim(body: dict):
    sequence, added = _with_signals(body)
    config, check = _checked({**body, "sequenceId": body.get("sequenceId") or "0" * 12} if sequence else body, sequence)
    if config and sequence and not body.get("sequenceId"):
        config["sequenceId"] = ""
    return {"config": config, "check": check, **({"createdSignals": added} if sequence else {})}


@router.post("")
def create_vsim(body: dict, sample: Literal["pick-place", "filling", "flying-saw", "labeling"] | None = None):
    with plc.lock:
        vid = secrets.token_hex(6)
        while (vsims_dir() / vid).exists():
            vid = secrets.token_hex(6)
        sample_folder = RESOURCE_ROOT / "plc_defaults" / "vsim" / sample.replace("-", "_") if sample else None
        sample_scene = _read(sample_folder / "vsim.json").get("scene", {}) if sample in {"flying-saw", "labeling"} else {}
        sequence, added = _with_signals(body)
        record = _record(vid, {**body, "scene": {"camera": sample_scene.get("camera")}}, sequence)
        _save_signals(record, sequence, added)
        folder = vsims_dir() / vid
        if sample_folder:
            try:
                return _install_scene(folder, sample_folder / scene.FILE_NAME, record, camera=record["scene"].get("camera"))
            except HTTPException:
                if folder.is_dir() and not any(folder.iterdir()):
                    folder.rmdir()
                raise
        _write(folder / "vsim.json", record)
        return record


@router.get("/{vid}")
def get_vsim(vid: str, include_check: bool = False):
    with plc.lock:
        folder = _folder(vid)
        data = _with_scene(_read(folder / "vsim.json"), folder / scene.FILE_NAME)
    if include_check:
        _, check = _checked(data)
        return {**data, "check": check}
    return data


def _retire_signals(old: str, new: str) -> None:
    """An empty sequence from an earlier version is marked as a signal table once its station uses real logic. It never was a program."""
    data = _sequence(old) if old and old != new else None
    if data and data.get("signals") is None and not data.get("plcId") and sequences.is_empty(data) and not list_vsims(sequenceId=old)["vsims"]:
        sequences.mark_signals(old)


@router.post("/{vid}")
def save_vsim(vid: str, body: dict, request: Request, base: str = ""):
    from . import line
    with plc.lock:
        folder = _folder(vid)
        stored = _read(folder / "vsim.json")
        # The window saves by itself, so it must not replace what an agent wrote in the meantime.
        if base and stored["updatedAt"] != base:
            raise HTTPException(409, "工站已被其他程序更新")
        path = folder / scene.FILE_NAME
        previous = _with_scene(stored, path)
        original_scene = previous.get("scene", {})
        requested = body.get("scene")
        # Keep the imported asset when a legacy or MCP client saves a 2D configuration.
        if (request.headers.get("x-hmistudio-window") != "0" and isinstance(requested, dict)
                and requested.get("file") == scene.FILE_NAME and (folder / scene.FILE_NAME).is_file()):
            body_scene = {**requested, "zones": original_scene.get("zones"), "spatial": original_scene.get("spatial")}
        else:
            body_scene = original_scene
        sequence, added = _with_signals(body)
        record = _record(vid, {**body, "scene": body_scene}, sequence)
        same_config = all(record[key] == previous.get(key) for key in record if key not in {"scene", "updatedAt"})
        if same_config and _collision_inputs(record["scene"]) == _collision_inputs(stored.get("scene", {})):
            record["updatedAt"] = previous["updatedAt"]
        with line.follow(vsim=vid, sequence=record["sequenceId"] if added else ""):
            _save_signals(record, sequence, added)
            _write(folder / "vsim.json", record)
        _retire_signals(stored["sequenceId"], record["sequenceId"])
        return {**record, "sceneInfo": previous["sceneInfo"]} if "sceneInfo" in previous else record


@router.post("/{vid}/scene")
def import_scene(vid: str, body: ScenePath, request: Request):
    if request.headers.get("x-hmistudio-window") == "0":
        raise HTTPException(403, "请在 HMI Studio 窗口操作")
    try:
        source = Path(body.path)
        if not source.is_absolute() or source.anchor.startswith("\\\\") or source.suffix.lower() != ".glb":
            raise ValueError("请选择本机磁盘上的 .glb 文件")
        source = source.resolve(strict=True)
        if source.anchor.startswith("\\\\") or not source.is_file():
            raise ValueError("请选择本机磁盘上的 .glb 文件")
    except (OSError, ValueError) as exc:
        raise HTTPException(422, "请选择可读取的本机 .glb 文件") from exc
    with plc.lock:
        folder = _folder(vid)
        record = _read(folder / "vsim.json")
        if body.assemblyId:
            from . import assemblies
            try:
                if assemblies.read(body.assemblyId).id != body.assemblyId:
                    raise HTTPException(404)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                raise HTTPException(409, "来源 3D 场景已删除或无法读取，请保存副本后再应用。") from exc
        from . import line
        with line.follow(vsim=vid):
            return _install_scene(folder, source, record, assembly_id=body.assemblyId)


@router.get("/{vid}/scene.glb")
def get_scene(vid: str):
    path = plc.automation_file(_folder(vid) / scene.FILE_NAME)
    if not path.is_file():
        raise HTTPException(404, "当前仿真没有 3D 场景")
    return FileResponse(path, media_type="model/gltf-binary", headers={"Cache-Control": "no-store"})


def clear_scene(folder: Path) -> None:
    """Take the 3D scene out of a station. Its devices and logic stay. The caller holds plc.lock."""
    record = _read(folder / "vsim.json")
    target = plc.automation_file(folder / scene.FILE_NAME)
    if target.is_file():
        trash = plc.automation_path("vsims", ".trash")
        trash.mkdir(exist_ok=True)
        shutil.copyfile(target, trash / f"{folder.name}-{datetime.now():%Y%m%d-%H%M%S-%f}.glb")
    # The record goes first, so a failure never leaves it naming a missing file.
    _write(folder / "vsim.json", {**record, "scene": {"bindings": []},
                                  "updatedAt": datetime.now().isoformat(timespec="microseconds")})
    target.unlink(missing_ok=True)


@router.delete("/{vid}")
def delete_vsim(vid: str):
    with plc.lock:
        folder = _folder(vid)
        trash = plc.automation_path("vsims", ".trash")
        trash.mkdir(exist_ok=True)
        sid = _read(folder / "vsim.json").get("sequenceId", "")
        shutil.move(str(folder), trash / f"{vid}-{datetime.now():%Y%m%d-%H%M%S-%f}")
        # The signal table only described the devices of this station.
        if (_sequence(sid) or {}).get("signals") and not list_vsims(sequenceId=sid)["vsims"]:
            sequences.discard(sid)
    return {"deleted": vid}


@router.get("/{vid}/report")
def read_report(vid: str):
    path = _folder(vid) / "report.json"
    if not path.is_file():
        return None
    data = _read(path)
    for row in [data.get("baseline"), *data.get("scenarios", [])]:
        if row and (quality := row.get("quality")) and len(quality["rows"]) > _QUALITY_ROW_LIMIT:
            quality["rows"] = quality["rows"][:_QUALITY_ROW_LIMIT]
    return data


def _report_record(folder: Path, report: Report) -> dict:
    current = _read(folder / "vsim.json")
    if report.sequenceId != current["sequenceId"]:
        raise HTTPException(409, "报告对应另一份逻辑，请重新运行仿真")
    if report.configUpdatedAt and report.configUpdatedAt != current["updatedAt"]:
        raise HTTPException(409, "仿真配置已更新，请重新运行")
    if report.sequenceUpdatedAt and report.sequenceUpdatedAt != (_sequence(report.sequenceId) or {}).get("updated_at"):
        raise HTTPException(409, "关联逻辑已更新，请重新运行")
    return {**report.model_dump(exclude_none=True), "baseline": report.baseline.model_dump(exclude_none=True) if report.baseline else None,
            "timing": report.timing.model_dump(exclude_none=True) if report.timing else None, "savedAt": plc.now()}


@router.post("/{vid}/report")
def write_report(vid: str, report: Report):
    with plc.lock:
        folder = _folder(vid)
        record = _report_record(folder, report)
        _write(folder / "report.json", record)
    return {"savedAt": record["savedAt"]}


_OUTCOME = {"passed": "通过", "alarm": "已报警", "deadlock": "卡死无报警", "unaffected": "未受影响",
            "collision": "干涉", "interlock": "互锁违反", "issues": "发现问题", "incomplete": "未完成"}
_ISSUE = {"parameter": "参数", "reference": "引用", "expression": "表达式", "sequence": "逻辑检查",
          "input_missing": "输入无来源", "deadlock": "死锁", "timeout": "步超时", "output_conflict": "输出冲突",
          "interlock": "互锁违反", "axis_limit": "轴目标超限", "collision": "干涉",
          "quality": "质量超差", "false_reject": "误剔除", "spill": "灌装溢料", "sync": "追剪失步", "label_miss": "空出标"}
_DEVICE = {"cylinder": "气缸", "gripper": "夹爪 / 吸盘", "conveyor": "输送带", "axis": "定位轴", "signal": "外部信号",
           "sensor": "虚拟传感器", "doser": "计量 / 灌装阀", "follower": "跟随轴", "labeler": "贴标头"}
_PARAMETER = {
    "labelLength": "标签长度 (mm)", "stock": "标签张数", "lowAt": "将尽阈值", "speedTol": "速度匹配容差 (%)",
    "cut": "切断位置", "master": "主轴", "coupling": "耦合方式", "syncTol": "同步容差 (%)",
    "solenoid": "电控方式", "tExtend": "伸出时间 (ms)", "tRetract": "缩回时间 (ms)", "stroke": "行程 (mm)", "sensorBand": "到位端区",
    "tClose": "闭合时间 (ms)", "tOpen": "张开时间 (ms)", "releaseAt": "放料张开比例", "speed": "输送速度 (mm/s)", "length": "带长 (mm)", "partLength": "工件长度 (mm)",
    "min": "下限 (mm)", "max": "上限 (mm)", "j": "跃度 (mm/s³)", "v": "速度 (mm/s)", "a": "加速度 (mm/s²)", "d": "减速度 (mm/s²)",
    "pickFrom": "拾取位置", "dropTo": "放料位置", "sensors": "光电", "spawn": "来料", "exit": "末端规则",
    "mode": "模式", "at": "开始时间 (ms)", "width": "脉宽 (ms)", "every": "周期 (ms)", "delay": "延时 (ms)", "expr": "表达式",
    "reject": "推出位置", "use": "推出用途", "release": "松开时间 (ms)", "conveyor": "所在输送带", "tolerance": "工位公差 (mm)", "flow": "主阀流量 (单位/s)",
    "fineFlow": "慢加流量 (单位/s)", "fullAt": "到量设定", "afterflow": "关阀余量", "jitter": "流量波动 (%)", "attr": "工件属性",
}


def _row(sheet, values) -> None:
    sheet.append(tuple(ILLEGAL_CHARACTERS_RE.sub("", v)[:32767] if isinstance(v, str) else v for v in values))
    for cell in sheet[sheet.max_row]:
        if isinstance(cell.value, str):
            cell.data_type = "s"


def _sheet(book: Workbook, name: str, headers: tuple, widths: tuple, *, first=False):
    sheet = book.active if first else book.create_sheet(name)
    sheet.title = name
    _row(sheet, headers)
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
        sheet.cell(1, index).font = Font(bold=True)
    sheet.freeze_panes = "A2"
    return sheet


def _waiting(rows: list[WaitingRow]) -> str:
    return "；".join(t.condition + (" [" + "、".join(t.variables) + "]" if t.variables else "") for t in rows)


def _quality_sheet(book: Workbook, scenarios: list[ScenarioRow]) -> None:
    measured = [(scenario.name, scenario.quality) for scenario in scenarios if scenario.quality is not None]
    if not measured:
        return
    sheet = _sheet(book, "质量", ("场景", "工件", "时间 (ms)", "出口", "属性", "判定", "不合格规则"),
                   (30, 14, 17, 16, 46, 36, 40, 30))
    for name, quality in measured:
        names = {rule.id: rule.name for rule in quality.rules}
        for result in quality.rows:
            failed = "、".join(names.get(id_, id_) for id_ in result.failed)
            if result.exit == "reject":
                verdict = "误剔除" if result.falseReject else "剔除"
            else:
                verdict = "不合格：" + failed if failed else "合格"
            attrs = " · ".join(f"{attr} = {('是' if value else '否') if isinstance(value, bool) else format(value, '.12g')}"
                               for attr, value in result.attrs.items())
            _row(sheet, (name, result.part, result.t, {"reject": "剔除", "sort": "分拣口"}.get(result.exit, "出料口"), attrs, verdict, failed))
    _row(sheet, ("质量汇总", "产出", "合格", "剔除", "误剔除", "规则不合格数", "数值属性（最小 / 平均 / 最大）", "说明"))
    for name, quality in measured:
        notes = [quality.summary] if quality.summary else []
        if quality.produced + quality.rejected > len(quality.rows):
            notes.append("明细已截断")
        _row(sheet, (name, quality.produced, quality.qualified, quality.rejected, quality.falseRejected,
                     "；".join(f"{rule.name} {rule.failures}" for rule in quality.rules),
                     "；".join(f"{attr} {stats.min:g} / {stats.mean:g} / {stats.max:g}" for attr, stats in quality.attributes.items()),
                     " · ".join(notes)))


def _workbook(report: Report, saved_at: str) -> Workbook:
    book = Workbook()
    about = _sheet(book, "概要", ("项目", "结果"), (24, 76), first=True)
    ss = ([report.baseline] if report.baseline else []) + report.scenarios
    verdict = "未完成" if not ss else "通过" if all(s.passed for s in ss) else "有问题"
    for values in (("仿真", report.name), ("逻辑", report.sequenceName), ("生成时间", saved_at),
                   ("扫描周期 (ms)", report.scanMs), ("随机种子", report.seed), ("结论", verdict),
                   ("平均节拍 (ms)", report.timing.cycle.mean if report.timing else None),
                   ("最大节拍 (ms)", report.timing.cycle.max if report.timing else None),
                   ("每小时产能", report.timing.hourly if report.timing else None), ("裁剪的时间轴事件", report.traceDropped)):
        _row(about, values)
    problems = _sheet(book, "问题", ("场景", "时间 (ms)", "步", "类型", "说明", "未满足的条件", "干涉区域", "交叠中心 XYZ (m)"),
                      (26, 16, 22, 17, 55, 62, 40, 30))
    faults = _sheet(book, "故障扫描", ("场景", "结果", "通过", "停步", "结束时间 (ms)", "循环", "平均节拍 (ms)", "未满足的条件"),
                    (30, 18, 10, 24, 19, 12, 20, 60))
    for scenario in ss:
        label = report.stepLabels.get(scenario.step, str(scenario.stepNo))
        _row(faults, (scenario.name, _OUTCOME[scenario.outcome], "是" if scenario.passed else "否", label, scenario.t,
                      scenario.cycles, scenario.cycleMs or None, "结束前尚未到达注入时刻" if scenario.injected is False
                      else _waiting(scenario.waiting) if scenario.outcome != "passed" else ""))
        for issue in scenario.issues:
            collision = issue.collision
            _row(problems, (scenario.name, issue.t, report.stepLabels.get(issue.step, str(issue.stepNo)),
                            _ISSUE.get(issue.kind, issue.kind), issue.text, _waiting(issue.waiting or []),
                            " × ".join(collision.nodes) if collision else "",
                            ", ".join(f"{n:.3f}" for n in collision.position) if collision else ""))
    dwell = _sheet(book, "每步耗时", ("步号", "名称", "样本", "最短 (ms)", "平均 (ms)", "最长 (ms)", "等待变量", "来源设备", "转移条件"),
                   (10, 24, 10, 16, 16, 16, 30, 27, 44))
    device_names = {d.id: d.name for d in report.devices}
    for step in report.timing.steps if report.timing else []:
        reason = step.reason
        _row(dwell, (step.no, step.name, step.count, step.min, step.mean, step.max, "、".join(reason.variables) if reason else "",
                     "、".join(device_names.get(d, d) for d in reason.devices) if reason else "", reason.condition if reason else ""))
    coverage = _sheet(book, "覆盖率", ("类型", "ID", "名称或条件"), (21, 18, 67))
    for sid in report.coverage.missedSteps:
        _row(coverage, ("未覆盖步", sid, report.stepLabels.get(sid, sid)))
    for tid in report.coverage.missedTransitions:
        _row(coverage, ("未触发转移", tid, report.transitionLabels.get(tid, tid)))
    if coverage.max_row == 1:
        _row(coverage, ("全部覆盖", "", ""))
    devices = _sheet(book, "设备参数", ("ID", "设备", "类型", "参数 / 端口", "数值 / 变量"), (16, 24, 20, 25, 68))
    for entry in report.devices:
        device = entry.model_dump(exclude_none=True)
        params = device.get("params", {})
        ports = {k: v for k, v in device.items() if k not in {"id", "name", "kind", "params"}}
        for key, value in {**ports, **params}.items():
            label = _PARAMETER.get(key, key)
            if isinstance(entry, validation.Doser) and key == "at":
                label = "工位位置 (mm)"
            elif isinstance(entry, validation.Labeler):
                label = {"at": "剥标板位置 (mm)", "speed": "出标速度", "a": "出标加速度 (mm/s²)"}.get(key, label)
            _row(devices, (device.get("id"), device.get("name"), _DEVICE.get(device.get("kind"), device.get("kind")),
                           label, json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value))
    _quality_sheet(book, ss)
    return book


@router.post("/{vid}/report/export")
def export_report(vid: str, report: Report):
    with plc.lock:
        folder = _folder(vid)
        record = _report_record(folder, report)
        name = _UNSAFE.sub("_", report.name).strip(" .")[:40] or "虚拟调试"
        exports = plc.automation_path("exports", "vsims")
        exports.mkdir(parents=True, exist_ok=True)
        target = exports / f"{datetime.now():%Y%m%d-%H%M%S-%f}-{name}.xlsx"
        temporary = plc.automation_file(target.with_name("." + target.name + ".tmp"))
        try:
            _workbook(report, record["savedAt"]).save(temporary)
            _write(folder / "report.json", record)
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
    return {"file": str(target), "folder": str(exports)}
