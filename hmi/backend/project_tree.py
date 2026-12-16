"""Workspace folders group existing project registrations without moving their files."""
import os
import re
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import folder_removal, pm_link, support_projects, vsims
from .storage import atomic_json, valid_id
from .workspaces import LOCAL, SUPPORT_MARKER


class Folder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern="^[0-9a-f]{32}$")
    name: str
    path: str


class Index(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(default=1, ge=1, le=1)
    groups: list[Folder] = Field(default_factory=list)
    assignments: dict[str, str] = Field(default_factory=dict)
    simulations: dict[str, list[str]] = Field(default_factory=dict)


class CreateFolder(BaseModel):
    name: str = Field(default="", max_length=64)
    parent: str = Field(default="", max_length=1024)
    existing: bool = False


class Assign(BaseModel):
    project: str = Field(min_length=1, max_length=2048)
    group: str = Field(max_length=32)


class Selection(BaseModel):
    ids: list[str] = Field(max_length=512)
    append: bool = False


def _group_root(catalog, body):
    name = body.name.strip()
    parent = Path(body.parent) if body.parent else catalog.data / "workspace-folders"
    if body.existing and not body.parent:
        raise ValueError("请选择已有工作区目录")
    if not parent.is_absolute() or str(parent).startswith("\\\\") or (body.parent and not parent.is_dir()):
        raise ValueError("请选择可用的本机目录")
    if not body.existing and (not name or name.endswith(".") or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
                              or re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", name, re.I)):
        raise ValueError("请填写有效的工作区文件夹名称")
    parent = pm_link._plain(parent).resolve()
    root = parent if body.existing else parent / name
    data = catalog.data.resolve()
    if root == Path(root.anchor) or root == data or root in data.parents or (
            root.is_relative_to(data) and root.parent != data / "workspace-folders"):
        raise ValueError("请使用独立的客户或工厂目录")
    if body.existing and any(os.path.lexists(root / sub) for sub in
                             (SUPPORT_MARKER, ".hmi-studio", "pm/project.json", "_pm/project.json")):
        raise ValueError("这是项目目录，请登记该项目，或选择它的上级目录作为工作区")
    return root


def _summary_ids(catalog, identity):
    if identity == LOCAL:
        return []
    try:
        folder, link, _ = pm_link._resolve(catalog, identity)
        data = pm_link._read(folder / pm_link.SUMMARY)
        if (data.get("version"), data.get("workspaceId"), data.get("projectId"), data.get("linkId")) != (
                1, identity, link.projectId, link.linkId):
            return []
        return [row["id"] for row in data["simulations"] if re.fullmatch("[a-f0-9]{12}", row["id"])]
    except (OSError, HTTPException, KeyError, ValueError, TypeError):
        return []


def create_router(catalog):
    router = APIRouter(prefix="/api/project-tree")
    path = catalog.data / "project-tree.json"

    @contextmanager
    def access(request, *, write=False):
        if request.headers.get("x-hmistudio-window") != "1":
            raise HTTPException(403, "请在画面工坊窗口管理项目")
        with catalog.lock:
            try:
                pm_link._plain(path)
                before = path.read_bytes() if path.exists() else None
                state = Index.model_validate_json(before) if before is not None else Index()
                yield state
                if write:
                    if before is not None:
                        backup = pm_link._plain(catalog.data / "backup" / datetime.now().strftime("%Y%m%d-%H%M%S"))
                        backup.mkdir(parents=True, exist_ok=True)
                        with (backup / ("project-tree-" + uuid4().hex[:8] + ".json")).open("xb") as stream:
                            stream.write(before)
                    atomic_json(path, state.model_dump())
            except FileExistsError as exc:
                raise HTTPException(409, "目录已存在，请使用「打开工作区文件夹」") from exc
            except (ValueError, OSError) as exc:
                raise HTTPException(409, str(exc)) from exc

    def view(state):
        return state.model_dump(exclude={"simulations"})

    def selected(state, identity):
        if identity != LOCAL:
            catalog.get_store(valid_id(identity))
        if identity in state.simulations:
            return state.simulations[identity]
        return _summary_ids(catalog, identity)

    @router.get("")
    def load(request: Request):
        with access(request) as state:
            return view(state)

    @router.post("/folders")
    def add(body: CreateFolder, request: Request):
        with access(request, write=True) as state:
            root = _group_root(catalog, body)
            if any(Path(g.path) == root for g in state.groups):
                raise ValueError("该工作区已经在列表里")
            if not body.existing:
                if not body.parent:
                    root.parent.mkdir(parents=True, exist_ok=True)
                root.mkdir()
            group = Folder(id=uuid4().hex, name=root.name, path=str(root))
            state.groups.append(group)
            return group

    @router.delete("/folders/{identity}")
    def detach(identity: str, request: Request):
        with access(request, write=True) as state:
            if not any(g.id == identity for g in state.groups):
                raise ValueError("工作区未登记")
            state.groups = [g for g in state.groups if g.id != identity]
            state.assignments = {key: group for key, group in state.assignments.items() if group != identity}
            return view(state)

    @router.post("/removal/inspect")
    def inspect_removal(body: folder_removal.Removal, request: Request):
        with access(request) as state:
            return folder_removal.inspect(catalog, state.groups, body)

    @router.post("/removal")
    def recycle_folder(body: folder_removal.Removal, request: Request):
        # Registrations stay until the folder is really gone. The window removes them next.
        with access(request) as state:
            try:
                folder_removal.recycle(catalog, state.groups, body)
            except (KeyError, TypeError) as exc:
                raise ValueError("项目记录格式异常，未删除任何内容") from exc
            return {"ok": True}

    @router.post("/assign")
    def assign(body: Assign, request: Request):
        with access(request, write=True) as state:
            if body.group not in ("", LOCAL) and not any(g.id == body.group for g in state.groups):
                raise ValueError("工作区未登记")
            if body.group:
                state.assignments[body.project] = body.group
            else:
                state.assignments.pop(body.project, None)
            return view(state)

    @router.get("/simulations")
    def read_simulations(request: Request, workspaceId: str = LOCAL):
        with access(request) as state:
            return {"ids": selected(state, workspaceId)}

    @router.post("/simulations")
    def set_simulations(body: Selection, request: Request, workspaceId: str = LOCAL):
        with access(request, write=True) as state:
            previous = selected(state, workspaceId)
            if any(not re.fullmatch("[0-9a-f]{12}", key) for key in body.ids):
                raise ValueError("仿真编号无效")
            known = {v["id"] for v in vsims.list_vsims()["vsims"]}
            if not known.issuperset(body.ids):
                raise ValueError("仿真不存在，请刷新后重选")
            state.simulations[workspaceId] = list(dict.fromkeys((previous if body.append else []) + body.ids))
            return {"ids": state.simulations[workspaceId]}

    router.include_router(support_projects.create_router(catalog, access))
    return router
