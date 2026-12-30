"""Window-authored 3D assemblies. Source meshes are immutable and shared by content hash."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import plc, vsim_scene
from .spatial import PhysicsOptions, RigidSpec, Spec

router = APIRouter(prefix="/api/plc/assemblies")
LIMIT = 64 * 1024 * 1024
Scalar = Annotated[float, Field(ge=-1e6, le=1e6, allow_inf_nan=False)]
Vec = tuple[Scalar, Scalar, Scalar]
Ref = Annotated[str, Field(pattern=r"^(?:[A-Za-z_][A-Za-z_0-9]{0,63})?$")]

# Shared with the desktop shelf. Older layouts can use the photoelectric housing for any detector.
CATALOG = json.loads(Path(__file__).with_name("assembly_catalog.json").read_text(encoding="utf-8"))
PROBE_MODELS = {row["detection"]: kind for kind, row in CATALOG["models"].items() if "detection" in row}
INSTRUMENTS = {kind: (row["title"], tuple(row["size"]))
               for kind, row in CATALOG["models"].items() if "detection" in row}


class Component(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")
    name: str = Field(min_length=1, max_length=64)
    kind: Literal["servo", "inverter", "cylinder", "motor", "slide", "gripper", "turntable",
                  "conveyor", "sensor", "laser", "encoder", "plc",
                  "roller", "lift", "stopper", "rodless", "rotary", "vacuum", "gantry", "hopper", "nozzle", "reel",
                  "proximity", "limit", "vision", "scale", "valvebank", "stacklight", "cabinet", "panel", "fence", "pallet",
                  "labelhead", "pusher", "wrapper", "carton",
                  "robotbase", "robotarm", "robotforearm", "robotwrist", "robothand", "robotflange", "cnc", "spindle",
                  "chuck", "toolmag", "press", "saw", "screwdriver", "dispenser", "spotweld", "torch", "positioner",
                  "ultrasonic", "laserhead", "feederbowl", "gearmotor", "ecylinder", "linearmotor", "camdisc", "airunit",
                  "clamp", "agv", "forklift", "stacker", "rack", "elevator", "chainconv", "diverter", "tote", "crane",
                  "tank", "reactor", "pump", "butterfly", "controlvalve", "fan", "heatex", "flowmeter", "leveltx",
                  "pressuretx", "pipeline", "elbow", "injection", "extruder", "calender", "dancer", "mixer", "oven",
                  "screwconv", "capper", "bagger", "starwheel", "bottle", "waferstage", "pcbrail", "batterycell",
                  "cellwinder", "solarpanel", "lightcurtain", "safetydoor",
                  "box", "round", "profile", "custom"]
    asset: str = Field(pattern=r"^(?:[a-f0-9]{64})?$")
    isolate: str = Field(default="", max_length=1024)
    excluded: list[Annotated[str, Field(min_length=1, max_length=1024)]] = Field(default_factory=list, max_length=128)
    parent: Ref
    position: Vec
    rotation: Vec
    size: Vec
    scale: float = Field(ge=.001, le=1000, allow_inf_nan=False)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    joint: Literal["fixed", "translate", "rotate"]
    axis: vsim_scene.SceneAxis
    pivot: Vec
    moving: str = Field(max_length=1024)
    stroke: Scalar
    source: Ref
    ratio: Scalar
    duration: float = Field(ge=.05, le=600, allow_inf_nan=False)
    delay: float = Field(ge=0, le=600, allow_inf_nan=False)
    curve: Literal["linear", "quintic", "cycloidal"]
    device: Ref
    zone: bool
    probe: Spec | None = None
    rigid: RigidSpec | None = None
    mass: float = Field(default=1, ge=0, le=1e6, allow_inf_nan=False)

    @model_validator(mode="after")
    def valid_part(self):
        if min(self.size) <= 0 or not self.name.strip():
            raise ValueError("部件名称不能为空，尺寸须为正数")
        if (self.kind == "custom") != bool(self.asset):
            raise ValueError("外部模型引用无效")
        if not self.asset and (self.isolate or self.excluded):
            raise ValueError("仅自制模型支持拆分")
        if self.joint == "fixed" and self.source:
            raise ValueError("固定部件不能设置传动源")
        if self.probe and self.kind in INSTRUMENTS:
            model = PROBE_MODELS[self.probe.kind]
            if model != self.kind:
                title = INSTRUMENTS[self.kind][0]
                if re.fullmatch(re.escape(title) + r"(?: [0-9]+)?", self.name):
                    self.name = INSTRUMENTS[model][0] + self.name[len(title):]
                self.kind = model
                self.size = INSTRUMENTS[model][1]
        if self.rigid:
            if self.probe:
                raise ValueError("传感器不能兼作刚体")
            if self.rigid.mode == "dynamic" and (self.joint != "fixed" or self.device or self.parent or self.mass < .001):
                raise ValueError("动态工件须为独立部件，质量至少为 0.001 kg")
            if self.rigid.mode == "grip" and (self.kind != "gripper" or self.joint != "translate" or
                                               self.moving != "Drive" or self.source or not self.stroke):
                raise ValueError("夹持区须使用独立驱动的平行夹爪和非零直线行程")
        return self


def drive_amount(path: list[Component]) -> float:
    """Mirror engine.drive, from the independent joint down to the selected component."""
    travel = 0.0 if path[-1].joint == "fixed" else path[-1].stroke
    for index in range(len(path) - 2, -1, -1):
        driven, driver = path[index], path[index+1]
        travel *= driven.ratio / (360 if driver.joint == "rotate" and driven.joint == "translate" else 1)
        if abs(travel) > 1e6:
            raise ValueError("传动后的行程或转角超出范围")
    return travel


class Assembly(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(default="", pattern=r"^(?:[0-9a-f]{12})?$")
    revision: str = Field(default="", max_length=64)
    name: str = Field(min_length=1, max_length=64)
    parts: list[Component] = Field(max_length=128)
    physics: PhysicsOptions | None = None

    @model_validator(mode="after")
    def validate_graph(self):
        self.name = self.name.strip()
        nodes = {item.id: item for item in self.parts}
        if not self.name or len(nodes) != len(self.parts):
            raise ValueError("场景名称为空或部件编号重复")
        if sum(item.probe is not None for item in self.parts) > 32:
            raise ValueError("空间传感器最多 32 个")
        for mode in ("grip", "dynamic"):
            if sum(1 for p in self.parts if p.rigid and p.rigid.mode == mode) > 32:
                raise ValueError("动态工件和夹持区各最多 32 个")
        for part in self.parts:
            if part.probe:
                target = part.probe.target
                if part.joint != "fixed" or target == part.id or (target not in ("", "*") and target not in nodes):
                    raise ValueError("空间传感器必须固定安装，且不能检测自身或不存在的部件")
            for key in ("parent", "source"):
                seen = {part.id}
                path = [part]
                target = getattr(part, key)
                while target:
                    if target not in nodes or target in seen or len(seen) >= 32:
                        raise ValueError("安装或传动引用缺失、循环或超过 32 层")
                    if key == "source" and nodes[target].joint == "fixed":
                        raise ValueError("传动源须为运动关节")
                    if key == "parent" and part.rigid and nodes[target].rigid and nodes[target].rigid.mode == "dynamic":
                        raise ValueError("动态工件下不能再安装刚体或夹持区")
                    seen.add(target)
                    path.append(nodes[target])
                    target = getattr(nodes[target], key)
                if key == "source" and len(path) > 1:
                    drive_amount(path)
        return self


class DeleteAssembly(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: str = Field(max_length=64)
    # Set after the window has told the user which stations lose their 3D view.
    detach: bool = False


def root():
    return plc.automation_path("assemblies")


def window(request: Request):
    if request.headers.get("x-hmistudio-window") != "1":
        raise HTTPException(403, "请在 HMI Studio 窗口操作")


def asset_file(digest: str) -> Path:
    if not re.fullmatch("[0-9a-f]{64}", digest):
        raise HTTPException(404, "模型编号无效")
    return plc.automation_path("assemblies", "assets", digest + ".glb")


@router.get("/assets/{digest}.glb")
def model(digest: str):
    path = asset_file(digest)
    if not path.is_file():
        raise HTTPException(404, "找不到自定义模型")
    return FileResponse(path, media_type="model/gltf-binary")


@router.post("/glb")
async def upload(request: Request, exportName: Annotated[str, Field(max_length=64)] = ""):
    window(request)
    dest = plc.automation_path("exports", "assemblies") if exportName else plc.automation_path("assemblies", "assets")
    dest.mkdir(exist_ok=True, parents=True)
    token = secrets.token_hex(10)
    staged = dest / (token + ".tmp")
    sha = hashlib.sha256()
    total = 0
    try:
        with staged.open("xb") as out:
            async for chunk in request.stream():
                total += len(chunk)
                if total > LIMIT:
                    raise HTTPException(413, "单个 GLB 不能超过 64 MiB")
                sha.update(chunk)
                out.write(chunk)
        info = vsim_scene.inspect_scene(staged)
        if not info["triangles"]:
            raise ValueError("模型中没有三角网格")
        digest = sha.hexdigest()
        if exportName:
            label = re.sub(r'[^\w.-]+', '_', exportName).strip('_.')[:48] or "scene"
            target = dest / f"{label}-{token[:12]}.glb"
        else:
            target = asset_file(digest)
        with plc.lock:
            if not target.exists():
                staged.replace(target)
        return {"asset": digest, "file": str(target) if exportName else "", "warnings": info["warnings"]}
    except (ValueError, KeyError, IndexError, TypeError, OverflowError, RecursionError) as exc:
        raise HTTPException(422, "无法读取这个 GLB，请检查网格和内嵌资源。" + str(exc)[:180]) from exc
    finally:
        staged.unlink(missing_ok=True)


@router.get("")
def list_assemblies():
    with plc.lock:
        return {"items": rows()}


def rows() -> list[dict]:
    """Saved scenes, newest first. The caller holds plc.lock."""
    items = []
    for path in root().glob("*.json"):
        try:
            doc = Assembly.model_validate_json(plc.automation_file(path).read_bytes())
            items.append({"name": doc.name, "id": doc.id, "revision": doc.revision, "count": len(doc.parts)})
        except (ValueError, OSError):
            continue
    return sorted(items, key=lambda x: x["revision"], reverse=True)


def read(ident: str) -> Assembly:
    if not re.fullmatch("[0-9a-f]{12}", ident):
        raise HTTPException(404, "场景编号无效")
    try:
        return Assembly.model_validate_json(plc.automation_path("assemblies", ident + ".json").read_bytes())
    except (OSError, ValueError) as exc:
        raise HTTPException(404, "场景不存在或数据无法读取") from exc


@router.get("/{ident}")
def get_assembly(ident: str):
    with plc.lock:
        return read(ident).model_dump(exclude_none=True)


def _require_unreferenced(doc: Assembly, detach: bool = False) -> list:
    """Refuse a scene that is still referenced. With detach, return the folders of the stations that show it."""
    from . import device_registry, engineering_links, pm_link

    users = []
    folder = pm_link._plain(plc.automation_path("vsims"))
    for child in folder.iterdir() if folder.is_dir() else ():
        if not re.fullmatch("[0-9a-f]{12}", child.name):
            continue
        config = pm_link._plain(child / "vsim.json")
        if not config.is_file():
            continue
        try:
            stored = json.loads(config.read_bytes())
            scene = stored.get("scene") or {}
            glb = pm_link._plain(child / vsim_scene.FILE_NAME)
            if ((scene.get("spatial") or {}).get("origin") == doc.id
                    or (stored.get("sceneInfo") or {}).get("assemblyId") == doc.id
                    or glb.is_file() and vsim_scene.references_assembly(glb, doc.id)):
                if not detach:
                    name = str(stored.get("name") or child.name)[:120]
                    raise HTTPException(409, f"工站「{name}」仍在使用此 3D 场景。请在该工站中更换场景，或在项目的工程清单中删除此场景。")
                users.append(child)
        except (OSError, ValueError, AttributeError, RecursionError) as exc:
            raise HTTPException(409, f"无法核对仿真 {child.name} 的场景引用，请先检查该仿真。") from exc

    part_ids = {engineering_links.digest("part", doc.id, part.id) for part in doc.parts}
    if part_ids:
        links = engineering_links.read_saved_links(plc.automation_path("engineering-links.json"))
        if any(link.a.id in part_ids or link.b.id in part_ids for link in links.links):
            raise HTTPException(409, "工程关联中心仍引用此场景的部件，请先解除对应关联。")
        _, registry = device_registry.read_registry(plc.automation_path("device-registry.json"))
        for device in registry.devices:
            if any(binding.id in part_ids for binding in device.bindings):
                raise HTTPException(409, f"设备台账「{device.name}」仍引用此场景的部件，请先解除对应映射。")
    return users


@router.delete("/{ident}")
def delete_assembly(ident: str, body: DeleteAssembly, request: Request):
    from . import vsims
    from .pm_link import _plain

    window(request)
    if not re.fullmatch("[0-9a-f]{12}", ident):
        raise HTTPException(404, "场景编号无效")
    with plc.lock:
        source = _plain(plc.automation_path("assemblies", ident + ".json"))
        doc = read(ident)
        if doc.id != ident or doc.revision != body.revision:
            raise HTTPException(409, "场景已在其他窗口更新，请刷新后重新确认。")
        try:
            users = _require_unreferenced(doc, body.detach)
            trash = _plain(plc.automation_path("assemblies", ".trash"))
            trash.mkdir(exist_ok=True)
            archive = _plain(trash / f"{ident}-{datetime.now():%Y%m%d-%H%M%S-%f}-{secrets.token_hex(4)}.json")
            for station in users:
                vsims.clear_scene(station)
            source.rename(archive)
        except OSError as exc:
            raise HTTPException(409, "无法将场景移至回收目录，请检查目录权限和文件占用。") from exc
    return {"deleted": ident}


@router.post("")
def save_assembly(body: Assembly, request: Request):
    window(request)
    with plc.lock:
        return save_document(body)


def save_document(body: Assembly, *, dry_run: bool = False) -> dict:
    """Validate stored assets and save an assembly. The caller holds plc.lock."""
    if body.id and read(body.id).revision != body.revision:
        raise HTTPException(409, "场景已在其他窗口更新，请重新打开或另存副本。")
    for item in body.parts:
        if item.asset and not asset_file(item.asset).is_file():
            raise HTTPException(422, f"{item.name} 的模型文件缺失")
    record = body.model_dump(exclude_none=True)
    if dry_run:
        return record
    folder = root()
    ident = body.id
    if not ident:
        ident = secrets.token_hex(6)
        while any(os.path.lexists(folder / (ident + suffix)) for suffix in (".json", ".tmp")):
            ident = secrets.token_hex(6)
    record.update(id=ident, revision=datetime.now().isoformat(timespec="microseconds"))
    folder.mkdir(exist_ok=True, parents=True)
    path = folder / (ident + ".json")
    staged = plc.automation_file(path.with_suffix(".tmp"))
    out = staged.open("w" if body.id else "x", encoding="utf-8")
    try:
        with out:
            json.dump(record, out, ensure_ascii=False, indent=2, allow_nan=False)
        if body.id:
            staged.replace(path)
        else:
            staged.rename(path)
    finally:
        staged.unlink(missing_ok=True)
    return record
