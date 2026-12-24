"""Project folders: what a chosen folder is, removing one, and the simulations linked by older versions."""
import os
import re
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import folder_identity, folder_removal, pm_link, project_index, support_projects, vsims
from .storage import atomic_json, valid_id
from .workspaces import LOCAL


class Folder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern="^[0-9a-f]{32}$")
    name: str
    path: str


class Index(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(default=1, ge=1, le=1)
    # Versions up to 0.4.21 grouped projects. The records stay so that those versions still find them.
    groups: list[Folder] = Field(default_factory=list)
    assignments: dict[str, str] = Field(default_factory=dict)
    simulations: dict[str, list[str]] = Field(default_factory=dict)


class ChosenFolder(BaseModel):
    path: str = Field(min_length=1, max_length=4096)


class IndexFolder(ChosenFolder):
    create: bool = False


class Selection(BaseModel):
    ids: list[str] = Field(max_length=512)
    append: bool = False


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
    guard = threading.Lock()
    asked = None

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
                raise HTTPException(409, "文件夹已存在，请换一个名称") from exc
            except (ValueError, OSError) as exc:
                raise HTTPException(409, str(exc)) from exc

    def selected(state, identity):
        if identity != LOCAL:
            catalog.get_store(valid_id(identity))
        if identity in state.simulations:
            return state.simulations[identity]
        return _summary_ids(catalog, identity)

    @router.post("/identify")
    def identify(body: ChosenFolder, request: Request):
        with access(request):
            if body.path.lower().endswith(project_index.SUFFIX) and not os.path.isdir(body.path):
                return project_index.identify(catalog, body.path)
            found = folder_identity.identify(catalog, body.path)
            return {**found, **project_index.describe(catalog, Path(found["path"]))} if found["kind"] == "several" else found

    @router.post("/index")
    def update_index(body: IndexFolder, request: Request):
        with access(request):
            return {"written": project_index.update(catalog, body.path, body.create)}

    @router.post("/open")
    def ask_to_open(body: ChosenFolder, request: Request):
        # A double click in Explorer ends here. The window shows what it found before anything is added.
        nonlocal asked
        instance = os.environ.get("HMI_STUDIO_INSTANCE")
        if not instance or request.headers.get("x-hmistudio-instance") != instance:
            raise HTTPException(403, "请核对应用实例")
        try:
            file = str(project_index.chosen(body.path))
        except (OSError, ValueError) as exc:
            raise HTTPException(409, str(exc)) from exc
        with guard:
            asked = (time.monotonic() + 90, file)
        return {"queued": True}

    @router.get("/open")
    def asked_to_open(request: Request):
        nonlocal asked
        if request.headers.get("x-hmistudio-window") != "1":
            raise HTTPException(403, "请在画面工坊窗口打开项目")
        with guard:
            path = asked[1] if asked and asked[0] > time.monotonic() else ""
            asked = None
        return {"path": path}

    @router.post("/removal/inspect")
    def inspect_removal(body: folder_removal.Removal, request: Request):
        with access(request):
            return folder_removal.inspect(catalog, body)

    @router.post("/removal")
    def recycle_folder(body: folder_removal.Removal, request: Request):
        # Registrations stay until the folder is really gone. The window removes them next.
        with access(request):
            try:
                folder_removal.recycle(catalog, body)
            except (KeyError, TypeError) as exc:
                raise ValueError("项目记录格式异常，未删除任何内容") from exc
            return {"ok": True}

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
