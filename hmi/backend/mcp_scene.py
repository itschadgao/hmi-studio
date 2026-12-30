"""Project-scoped Agent authoring for saved assembly and commissioning copies."""
from __future__ import annotations

import os
import re
import secrets
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Any, Literal
from unicodedata import normalize
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError

from . import agent_history, assemblies, plc, vsim_scene, vsim_validation as validation, vsims
from .assembly_placement import Placement, local_anchors, resolve
from .pm_link import _plain
from .spatial import PhysicsOptions

BASE = "/api/plc/agent-scene"
router = APIRouter(prefix=BASE)
_WORKSPACE = r"^(?:local|[0-9a-f]{32})$"
WorkspaceId = Annotated[str, Query(pattern=_WORKSPACE)]
SceneId = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]
Name = Annotated[str, Field(min_length=1, max_length=64)]
Revision = Annotated[str, Field(min_length=1, max_length=64)]
ModelQuery = Annotated[str, Field(max_length=120)]
ModelCategory = Annotated[str, Field(max_length=40)]
_PRIMITIVES = {"box": "长方体", "round": "圆柱体", "profile": "铝型材"}
_MODELS = assemblies.CATALOG["models"]
_CATEGORIES = assemblies.CATALOG["categories"]
_INDUSTRIES = assemblies.CATALOG["industries"]
_CATALOG_GUIDE = (
    "搭建前按所需设备逐项调用 plc_list_assembly_models。优先在 plc_create_assembly.parts 中使用匹配模型的 partTemplate，"
    "部件 id 要唯一。Y 向上，mm，欧拉角 XYZ 度。sizeMm 仅为参考，优先用 anchorsMm 和 placements 配对锚点，"
    "不要把原点当几何中心。anchorsMm 用于机械安装，管道、阀门、泵、罐之间的连接用 ports，anchor 写 port:接口id 并设 face=true。安装到 parent 会跟随父件关节，纯传动只设 source。先预检并核对 placementReport 再保存。"
    "输送机绑定输送带设备后才显示带上的工件。长输送线用多段首尾相接，各段 device 填同一设备，工件会走完全程。"
    "基本形体适合机架、支架等简单结构，未匹配或明确要求自制的设备可使用同项目的 GLB。"
)
_CONFIG_FIELDS = set(validation.VSim.model_fields) - {"name", "scene"}
_INSTANCE_NUMBER = re.compile(r"(?: +|(?<=[\u3400-\u9fff]))[0-9]+$")
_SUBPART = re.compile(
    r"(?: ?(?:外壳|壳体|缸体|活塞杆|本体|机架|底座|固定件|运动件|安装板)|"
    r" (?:housing|frame|base|body|mount|bracket|rod|platform))$"
)


class AssemblyCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    parts: list[assemblies.Component] | None = Field(default=None, max_length=128)
    placements: list[Placement] | None = Field(default=None, max_length=128)
    physics: PhysicsOptions | None = None
    sourceId: SceneId | None = None
    sourceRevision: Revision | None = None
    anotherScene: StrictBool = False
    dry_run: StrictBool = True


class AssemblyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: Revision
    name: Name | None = None
    parts: list[assemblies.Component] | None = Field(default=None, max_length=128)
    placements: list[Placement] | None = Field(default=None, max_length=128)
    physics: PhysicsOptions | None = None
    historyId: Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")] | None = None
    dry_run: StrictBool = True


class VSimCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    sourceId: SceneId
    sourceUpdatedAt: Revision | None = None
    sourceSceneRevision: Revision | None = None
    config: dict[str, Any] = Field(default_factory=dict)
    bindings: list[validation.Binding] | None = None
    camera: validation.CameraPose | None = None
    dry_run: StrictBool = True


def _search_text(text: str) -> str:
    return re.sub(r"[\W_]+", " ", normalize("NFKC", text).casefold()).strip()


def _part_template(kind: str) -> dict:
    model = _MODELS[kind]
    part = dict(assemblies.CATALOG["partDefaults"], id=kind, name=model["title"], kind=kind, size=model["size"])
    part.update({key: model[key] for key in ("axis", "joint", "pivot", "stroke", "color") if key in model})
    if part["joint"] != "fixed":
        part["moving"] = "Drive"
    if detection := model.get("detection"):
        part["probe"] = {**assemblies.CATALOG["probeDefaults"],
                         **assemblies.CATALOG["probeOverrides"].get(detection, {}), "kind": detection}
    return part


_MODEL_NAMES = {
    kind: tuple(map(_search_text, (kind, row["title"], row["englishName"], *row["aliases"])))
    for kind, row in _MODELS.items()
}


def _search_matches(query: str, fields: tuple[str, ...]) -> bool:
    return all(any(term in field for field in fields) for term in query.split())


@router.get("/models")
def list_models(workspaceId: WorkspaceId, query: ModelQuery = "", category: ModelCategory = ""):
    search = _search_text(query)
    selected = _search_text(category)
    matches = []
    for kind, model in _MODELS.items():
        group = model["category"]
        category_name = _CATEGORIES[group]
        tags = [_INDUSTRIES[key] for key in model.get("industries", [])]
        if selected and selected not in (group, _search_text(category_name), *map(_search_text, tags)):
            continue
        names = _MODEL_NAMES[kind]
        fields = (*names, _search_text(model["use"]), group, _search_text(category_name))
        if not _search_matches(search, fields):
            continue
        row = {"kind": kind, "source": "builtin", "model": kind + ".glb", "name": model["title"],
               "englishName": model["englishName"], "category": group, "categoryName": category_name, "industries": tags,
               "aliases": model["aliases"], "use": model["use"], "sizeMm": model["size"],
               "boundsMm": model["boundsMm"], "partTemplate": _part_template(kind)}
        row["anchorsMm"] = local_anchors(assemblies.Component.model_validate(row["partTemplate"]))
        if "ports" in model:
            row["ports"] = model["ports"]
        if "movingBoundsMm" in model:
            row["movingBoundsMm"] = model["movingBoundsMm"]
        if detection := model.get("detection"):
            row["probeKind"] = detection
        rank = 0 if search in names[:3] else 1 if search in names else 2
        matches.append((rank, row))
    models = [row for _, row in sorted(matches, key=lambda entry: entry[0])]
    if not selected:
        fallback = [{"kind": kind, "source": "primitive", "name": name} for kind, name in _PRIMITIVES.items()]
        fallback.append({"kind": "custom", "source": "workspace", "name": "项目已导入的自定义模型", "assetRequired": True})
        models.extend(row for row in fallback if _search_matches(search, (row["kind"], _search_text(row["name"]))))
    return {"workspaceId": workspaceId, "models": models, "builtinCount": len(matches),
            "categories": [{"id": key, "name": title} for key, title in _CATEGORIES.items()],
            "industries": list(_INDUSTRIES.values()), "guidance": _CATALOG_GUIDE}


def _named_model(name: str, *, allow_subpart: bool = False) -> str | None:
    label = _INSTANCE_NUMBER.sub("", _search_text(name))
    matches = [kind for kind, names in _MODEL_NAMES.items() if label in names]
    if not matches and allow_subpart:
        shorter = _SUBPART.sub("", label)
        if shorter != label:
            matches = [kind for kind, names in _MODEL_NAMES.items() if shorter in names]
    return matches[0] if len(matches) == 1 else None


def _model_suggestions(document: assemblies.Assembly) -> list[dict]:
    primitives = [part for part in document.parts if part.kind in _PRIMITIVES]
    recognized = {}
    for part in primitives:
        if kind := _named_model(part.name, allow_subpart=True):
            recognized.setdefault(kind, []).append(part.id)
    # A named one-device assembly can use generic frame and shaft labels.
    if len(primitives) >= 2 and len(primitives) == len(document.parts) and not recognized:
        if kind := _named_model(document.name):
            recognized[kind] = [part.id for part in primitives]
    return [
        {"kind": kind, "name": _MODELS[kind]["title"], "partIds": ids, "partTemplate": _part_template(kind),
         "message": "设备库已有对应模型。可将 partTemplate 用于 plc_create_assembly.parts，按实际核对位置、父件和运动参数后重新预检。"}
        for kind, ids in recognized.items()
    ]


@router.get("/schema")
def get_schema(workspaceId: WorkspaceId, kind: Literal["assembly", "vsim"] = "assembly"):
    if kind == "assembly":
        return {
            "workspaceId": workspaceId,
            "kind": kind,
            "schema": AssemblyCopy.model_json_schema(),
            "units": {"position": "mm", "rotation": "deg", "stroke": "mm 或 deg", "duration": "s", "delay": "s"},
            "guidance": _CATALOG_GUIDE,
            "coordinates": [
                "零位时 position 是相对于父件关节的坐标。父件固定时参考其原点。根部件用世界坐标。",
                "anchorsMm 是未缩放模型的局部点。top/bottom 等是外形面的中心，随安装角度旋转。",
                "placements 将 partId.anchor 对准 targetId.targetAnchor。省略 targetId 时对准世界原点。",
                "offsetMm 沿参考件安装后的局部轴，单位 mm，不随模型比例放大。定位只求 position，不改安装角、parent、source。",
                "管道连接用 ports：posMm 是接口密封面中心，normal 是向外的方向，diameterMm 是接口外径。placements 中 anchor 和 targetAnchor 都写 port:接口id，face=true 时自动转动部件使两个接口面对面。",
                "直线模组用 movingTop 承载随动件，输送机用 surface。伺服和丝杠可用 shaftEnd 对轴，先设相对朝向。",
                "先 dry_run=true，检查 placementReport 的零位世界位置、重叠和入地提示。修正后再提交同样参数并回读。"
            ],
            "example": {"name": "直线定位工位", "parts": [_part_template("slide")]},
            "placementExample": {
                "name": "伺服与直线模组对轴",
                "parts": [{**_part_template("slide"), "source": "servo", "ratio": 20},
                          {**_part_template("servo"), "rotation": [0, 180, 0]}],
                "placements": [{"partId": "slide", "anchor": "origin", "offsetMm": [0, 100, 0]},
                               {"partId": "servo", "anchor": "shaftEnd", "targetId": "slide",
                                "targetAnchor": "shaftEnd", "offsetMm": [20, 0, 0]}],
                "dry_run": True,
            },
        }
    return {
        "workspaceId": workspaceId, "kind": kind, "schema": VSimCopy.model_json_schema(),
        "configSchema": validation.VSim.model_json_schema(), "editableConfigFields": sorted(_CONFIG_FIELDS),
        "units": {"camera": "m", "bindings.stroke": "m 或 deg", "时间": "ms，1 秒填 1000", "位置与长度": "mm",
                  "速度": "mm/s", "加速度": "mm/s²"},
    }


def _assembly_source(ident: str) -> assemblies.Assembly:
    _plain(plc.automation_path("assemblies", ident + ".json"))
    return assemblies.read(ident)


@router.get("/assemblies/{ident}")
def read_assembly(workspaceId: WorkspaceId, ident: SceneId):
    with plc.lock:
        document = _assembly_source(ident)
    _, report = resolve(document)
    return {"workspaceId": workspaceId, "assembly": document.model_dump(mode="json", exclude_none=True),
            "placementReport": report}


def _scene_list(rows: list[dict]) -> str:
    text = "、".join(f"「{row['name']}」（{row['id']}，" + ("工站 " + "、".join(row["stations"]) + " 使用" if row["stations"] else "没有工站使用") + "）"
                    for row in rows[:8])
    return text + (f"等 {len(rows)} 个" if len(rows) > 8 else "")


@router.post("/assemblies")
def create_assembly(workspaceId: WorkspaceId, body: AssemblyCopy):
    with plc.lock:
        _plain(assemblies.root())
        existing = [{"id": row["id"], "name": row["name"], "revision": row["revision"],
                     "stations": [station["name"] for station in _stations_using(row["id"])]}
                    for row in assemblies.rows()]
        source = _assembly_source(body.sourceId) if body.sourceId else None
        if body.sourceRevision is not None and (source is None or source.revision != body.sourceRevision):
            raise HTTPException(409, "源装配版本已变化，请重新读取。")
        parts = body.parts if body.parts is not None else (source.parts if source else [])
        physics = body.physics if "physics" in body.model_fields_set else (source.physics if source else None)
        try:
            document = assemblies.Assembly(name=body.name, parts=parts, physics=physics)
            document, report = resolve(document, body.placements)
        except ValidationError as exc:
            raise HTTPException(422, exc.errors(include_context=False, include_input=False, include_url=False)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        for digest in {part.asset for part in document.parts if part.asset}:
            _plain(assemblies.asset_file(digest))
        suggestions = _model_suggestions(document) if body.parts is not None else []
        record = assemblies.save_document(document, dry_run=True)
        if existing and not body.anotherScene and not body.dry_run:
            raise HTTPException(409, f"没有新建。项目里已有 3D 场景：{_scene_list(existing)}。请用 plc_read_assembly 读取，"
                                     "再用 plc_update_assembly 在原场景上修改。只有另一个工站需要自己的场景，"
                                     "且没有闲置场景可用时，才传 another_scene=true 新建。")
        if not body.dry_run:
            record = assemblies.save_document(document)
    return {"workspaceId": workspaceId, "dry_run": body.dry_run, "assembly": record,
            "modelSuggestions": suggestions, "placementReport": report,
            "source": {"id": source.id, "revision": source.revision} if source else None,
            **({"existingScenes": existing} if existing else {}),
            **({"next": "项目里已有 3D 场景，保存会被拒绝。请改用 plc_update_assembly 修改 existingScenes 中的场景。"}
               if existing and not body.anotherScene else {})}


def _stations_using(ident: str) -> list[dict]:
    return [{"id": row["id"], "name": row["name"]} for row in vsims.list_vsims(None)["vsims"] if row["assemblyId"] == ident]


@router.post("/assemblies/{ident}")
def update_assembly(workspaceId: WorkspaceId, ident: SceneId, body: AssemblyUpdate):
    with plc.lock:
        _plain(assemblies.root())
        current = _assembly_source(ident)
        if current.revision != body.revision:
            raise HTTPException(409, "装配版本已变化，请重新读取。")
        stored = current.model_dump(mode="json", exclude_none=True)
        base = current
        try:
            if body.historyId:
                if body.model_fields_set & {"name", "parts", "placements", "physics"}:
                    raise HTTPException(422, "恢复历史版本时不能同时修改内容")
                base = assemblies.Assembly.model_validate(
                    agent_history.read(workspaceId, "assembly", ident, body.historyId)["payload"])
            document = assemblies.Assembly(
                id=ident, revision=current.revision, name=base.name if body.name is None else body.name,
                parts=base.parts if body.parts is None else body.parts,
                physics=body.physics if "physics" in body.model_fields_set else base.physics)
            document, report = resolve(document, body.placements)
        except ValidationError as exc:
            raise HTTPException(422, exc.errors(include_context=False, include_input=False, include_url=False)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        for digest in {part.asset for part in document.parts if part.asset}:
            _plain(assemblies.asset_file(digest))
        suggestions = _model_suggestions(document) if body.parts is not None else []
        record = assemblies.save_document(document, dry_run=True)
        before = {part["id"]: part for part in stored["parts"]}
        after = {part["id"]: part for part in document.model_dump(mode="json", exclude_none=True)["parts"]}
        changes = {"added": [key for key in after if key not in before],
                   "removed": [key for key in before if key not in after],
                   "changed": [key for key in after if key in before and after[key] != before[key]]}
        changed = document != current
        saved = changed and not body.dry_run
        history = ""
        if saved:
            history = agent_history.archive(workspaceId, "assembly", ident, stored)
            record = assemblies.save_document(document)
        stations = _stations_using(ident)
    return {"workspaceId": workspaceId, "dry_run": body.dry_run, "saved": saved, "assembly": record, "changes": changes,
            "modelSuggestions": suggestions, "placementReport": report, "stations": stations,
            **({"historyId": history} if history else {}),
            **({"next": "这些工站仍显示旧场景。请对每个工站调用 hmi_apply_assembly 更新。"} if saved and stations else {})}


def _scene_info(path: Path) -> dict:
    try:
        return vsim_scene.inspect_scene(path)
    except FileNotFoundError as exc:
        raise HTTPException(404, "源仿真没有已保存的 3D 场景。") from exc
    except (OSError, ValueError, KeyError, IndexError, TypeError, OverflowError, RecursionError) as exc:
        raise HTTPException(422, "源仿真的 3D 场景无法读取，请在窗口重新核对。") from exc


def _check_scene_references(record: dict, info: dict) -> None:
    nodes = {row["name"]: row.get("role") for row in info["nodes"]}
    devices = {row["id"].strip().lower() for row in record["devices"]}
    for row in record["scene"]["bindings"]:
        node = row["node"]
        if node not in nodes:
            raise HTTPException(422, f"场景中找不到绑定节点 {node}")
        if nodes[node] in {"part_template", "label", "fill_level"}:
            raise HTTPException(422, f"场景节点 {node} 由工件或工艺驱动，不能添加设备绑定。")
        if row["device"].strip().lower() not in devices:
            raise HTTPException(422, f"节点 {node} 所绑定的设备不存在。")


def _publish_vsim(root: Path, record: dict, source: Path, scene_revision: str) -> tuple[str, dict]:
    root.mkdir(parents=True, exist_ok=True)
    ident = secrets.token_hex(6)
    while os.path.lexists(root / ident):
        ident = secrets.token_hex(6)
    with TemporaryDirectory(prefix=".agent-", dir=root) as temporary:
        staged = Path(temporary) / ident
        staged.mkdir()
        target = staged / vsim_scene.FILE_NAME
        shutil.copyfile(source, target)
        info = _scene_info(target)
        if str(source.stat().st_mtime_ns) != scene_revision:
            raise HTTPException(409, "源场景在复制期间发生变化，请重新核对。")
        vsims._write(staged / "vsim.json", {**record, "id": ident})
        staged.rename(root / ident)
    return ident, info


@router.post("/vsims")
def create_vsim(workspaceId: WorkspaceId, body: VSimCopy):
    if body.config.keys() - _CONFIG_FIELDS:
        raise HTTPException(422, "仿真配置含只读或未知字段，请使用 schema 中列出的 editableConfigFields。")
    with plc.lock:
        root = _plain(vsims.vsims_dir())
        stored_path = _plain(root / body.sourceId / "vsim.json")
        source = _plain(stored_path.with_name(vsim_scene.FILE_NAME))
        try:
            stored = vsims._read(stored_path)
        except FileNotFoundError as exc:
            raise HTTPException(404, "找不到本项目中的源仿真。") from exc
        except (OSError, ValueError, RecursionError) as exc:
            raise HTTPException(422, "源仿真配置无法读取。") from exc
        if not isinstance(stored, dict) or not isinstance(stored.get("scene"), dict):
            raise HTTPException(422, "源仿真配置无效。")
        saved_scene = stored["scene"]
        if saved_scene.get("file") != vsim_scene.FILE_NAME:
            raise HTTPException(404, "源仿真没有已保存的 3D 场景。")
        info = _scene_info(source)
        updated_at = stored.get("updatedAt", "")
        if ((body.sourceUpdatedAt is not None and body.sourceUpdatedAt != updated_at)
                or (body.sourceSceneRevision is not None and body.sourceSceneRevision != info["revision"])):
            raise HTTPException(409, "源仿真配置或场景版本已变化，请重新读取。")
        source_info = {"id": body.sourceId, "updatedAt": updated_at, "sceneRevision": info["revision"]}
        scene = {"file": vsim_scene.FILE_NAME, "bindings": saved_scene.get("bindings", []), "camera": saved_scene.get("camera")}
        scene.update(body.model_dump(mode="json", include={"bindings", "camera"}, exclude_unset=True, exclude_none=True))
        if "camera" in body.model_fields_set and body.camera is None:
            scene.pop("camera", None)
        for key in ("zones", "spatial"):
            if info.get(key):
                scene[key] = info[key]
        candidate = {**stored, **body.config, "name": body.name, "scene": scene}
        sequence_id = candidate.get("sequenceId")
        if isinstance(sequence_id, str) and validation.ID.fullmatch(sequence_id):
            _plain(plc.automation_path("sequences", sequence_id + ".json"))
        record = vsims._record("", candidate)
        _check_scene_references(record, info)
        _, check = vsims._checked(record)
        summary = {"name": record["name"], "sequenceId": record["sequenceId"], "hasScene": True,
                   "bindings": len(record["scene"]["bindings"])}
        if not body.dry_run:
            try:
                ident, info = _publish_vsim(root, record, source, info["revision"])
            except OSError as exc:
                raise HTTPException(422, "无法保存仿真副本，请检查项目数据目录。") from exc
            summary.update(id=ident, updatedAt=record["updatedAt"])
    scene_summary = {key: info[key] for key in ("revision", "triangles", "size", "warnings", "assemblyId") if key in info}
    return {"workspaceId": workspaceId, "dry_run": body.dry_run, "source": source_info,
            "vsim": summary, "scene": {**scene_summary, "nodeCount": len(info["nodes"])}, "check": check}


def register(tool, client):
    def request(workspace_id, path, method="GET", body=None, **query):
        if not re.fullmatch(_WORKSPACE, workspace_id):
            raise ValueError("workspace_id 须为 local 或已登记的 32 位项目标识")
        return client.request("/plc/agent-scene" + path + "?" + urlencode({"workspaceId": workspace_id, **query}), method, body)

    @tool()
    def plc_list_assembly_models(workspace_id: str, query: ModelQuery = "", category: ModelCategory = "") -> dict[str, Any]:
        """搭建 3D 装配前先按设备名称、中英文别名或用途搜索内置设备库。category 可填分类名、分类编号或行业名。

        复用 partTemplate。boundsMm 和 anchorsMm 是相对模型原点的未缩放零位包围盒和局部锚点。
        管道、弯头、阀门、泵、罐等另有 ports（接口位置、朝向和外径），连接管路时用它对齐，不要用包围盒面。
        按 plc_get_scene_schema 的 placementExample 对齐，不要用 sizeMm 猜模型中心。
        留空列出全部 101 款内置设备、基本形体和同项目自定义 GLB 的引用方式。"""
        filters = {key: value for key, value in (("query", query), ("category", category)) if value}
        return request(workspace_id, "/models", **filters)

    @tool()
    def plc_get_scene_schema(workspace_id: str, kind: Literal["assembly", "vsim"] = "assembly") -> dict[str, Any]:
        """读取 3D 装配或仿真副本的字段、单位和内置设备示例。搭建先用 plc_list_assembly_models 搜索设备。"""
        return request(workspace_id, "/schema", kind=kind)

    @tool()
    def plc_read_assembly(workspace_id: str, assembly: SceneId) -> dict[str, Any]:
        """读取指定项目中已保存的完整装配和 revision，可作为新装配的编辑底稿。"""
        if not validation.ID.fullmatch(assembly):
            raise ValueError("assembly 须为 plc_list_assemblies 返回的装配 ID")
        return request(workspace_id, "/assemblies/" + assembly)

    @tool(read_only=False)
    def plc_create_assembly(workspace_id: str, name: Name, parts: list[dict[str, Any]] | None = None,
                            physics: dict[str, Any] | None = None, source_id: SceneId | None = None,
                            source_revision: Revision | None = None, dry_run: StrictBool = True,
                            placements: list[Placement] | None = None,
                            another_scene: StrictBool = False) -> dict[str, Any]:
        """预检或新建项目的第一个装配（界面称 3D 场景）。保存后用 hmi_apply_assembly 交给工站使用。先用 plc_list_assembly_models 查库，优先复用命中项的 partTemplate。

        一个工站只用一个场景。先用 plc_list_assemblies 查看，已有场景时用 plc_update_assembly 在原场景上增删和调整，不要为每次修改、试验或版本新建。
        项目已有场景时本工具拒绝保存。只有另一个工站需要自己的场景，且没有闲置场景（stations 为空）可用时，才传 another_scene=true。

        为每个部件指定唯一 id 和安装角。用 placements 使 partId.anchor 对准 targetId.targetAnchor，
        offsetMm 沿参考件的局部轴偏移。省略 targetId 时以世界原点为基准。只定位零位，不自动建立随动关系。
        滑台面用 movingTop，输送面用 surface，轴端用 shaftEnd，管道接口用 port:接口id 并设 face=true。随动设置 parent，纯传动只设置 source。
        检查 placementReport 的世界坐标、入地和可能重叠。按需调整再预检。基本形体用于支架等简单结构。
        预检若返回 modelSuggestions，核对对应库件后再决定是否改稿。dry_run=false 创建新记录。
        用 source_id 另存已有装配，省略 parts、physics 时沿用原配置。可传 plc_read_assembly 的 revision 核对源版本。"""
        values = {"parts": parts, "physics": physics, "sourceId": source_id, "sourceRevision": source_revision,
                  "placements": [rule.model_dump(mode="json") for rule in placements] if placements else None,
                  "anotherScene": another_scene or None}
        return request(workspace_id, "/assemblies", "POST", {
            "name": name, "dry_run": dry_run, **{key: value for key, value in values.items() if value is not None},
        })

    @tool(read_only=False)
    def plc_update_assembly(workspace_id: str, assembly: SceneId, revision: Revision, name: Name | None = None,
                            parts: list[dict[str, Any]] | None = None, physics: dict[str, Any] | None = None,
                            placements: list[Placement] | None = None, history_id: str | None = None,
                            dry_run: StrictBool = True) -> dict[str, Any]:
        """预检或修改已保存的装配，编号不变。先用 plc_read_assembly 读取内容和 revision。

        省略的 name、parts、physics 保持原样。parts 会整体替换，须包含要保留的全部部件。只调整位置时可省略 parts，仅传 placements。
        核对 changes 的增删改部件和 placementReport 后，用 dry_run=false 保存，并返回保存前版本的 historyId。
        stations 列出使用它的工站，保存后仍显示旧场景，须再调用 hmi_apply_assembly。
        恢复旧版时只传 history_id，编号由 hmi_agent_history 按 kind=assembly 列出。"""
        values = {"name": name, "parts": parts, "physics": physics, "historyId": history_id,
                  "placements": [rule.model_dump(mode="json") for rule in placements] if placements else None}
        return request(workspace_id, "/assemblies/" + assembly, "POST", {
            "revision": revision, "dry_run": dry_run, **{key: value for key, value in values.items() if value is not None},
        })

    @tool(read_only=False)
    def plc_create_vsim_with_scene(workspace_id: str, source_id: SceneId, name: Name,
                                   config: dict[str, Any] | None = None, bindings: list[dict[str, Any]] | None = None,
                                   camera: dict[str, Any] | None = None, source_updated_at: Revision | None = None,
                                   source_scene_revision: Revision | None = None, dry_run: StrictBool = True) -> dict[str, Any]:
        """把已有工站连同 3D 场景另存为新工站，供对比方案。source_id 填源工站（vsim）的 id，不是装配（assembly）的 id，源工站须已有 3D 场景。同一台设备换控制方式不要另存，直接绑定原工站。省略离线配置、绑定和视角时沿用源方案。

        可从 plc_get_vsim 读取 updatedAt 和 sceneInfo.revision，写入前核对源版本。dry_run=false 创建新记录。"""
        values = {"config": config, "bindings": bindings, "camera": camera, "sourceUpdatedAt": source_updated_at,
                  "sourceSceneRevision": source_scene_revision}
        return request(workspace_id, "/vsims", "POST", {
            "sourceId": source_id, "name": name, "dry_run": dry_run,
            **{key: value for key, value in values.items() if value is not None},
        })
