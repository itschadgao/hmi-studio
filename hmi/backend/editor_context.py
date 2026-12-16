"""Current canvas selection and saved project intent."""
import json
import threading
import time
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .storage import atomic_json, valid_id


class EditorContext(BaseModel):
    workspaceId: str = Field(default="local", pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    projectId: str = Field(pattern=r"^[a-f0-9]{32}$")
    pageId: str = Field(default="", max_length=64)
    selection: list[str] = Field(default_factory=list, max_length=300)
    revision: int = Field(default=0, ge=0)
    dirty: bool = False


class SavedIntent(BaseModel):
    intent: dict
    platform: Literal["mcgs", "weintek", "flexem", "siemens"]
    style: Literal["light", "dark", "contrast"] = "light"
    pages: list[Literal["overview", "parameters", "details"]] = Field(default_factory=list, max_length=3)


def create_router(active_store, load_project, workspace_store=None):
    router = APIRouter()
    lock = threading.Lock()
    current: dict | None = None

    if workspace_store is not None:
        @router.put("/api/editor-context/current")
        def set_current(body: EditorContext | None = None):
            nonlocal current
            if body is not None:
                try:
                    workspace_store(body.workspaceId).load(body.projectId)
                except (OSError, ValueError, KeyError) as error:
                    raise HTTPException(404, "画布引用的工作区或工程已不可用") from error
            with lock:
                current = body.model_dump() if body else None
            return None

    @router.get("/api/editor-context/latest")
    def latest():
        with lock:
            return current

    @router.get("/api/projects/{ident}/intent")
    def get_intent(ident: str):
        load_project(ident)
        path = active_store().root / "intents" / (valid_id(ident) + ".json")
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    @router.put("/api/projects/{ident}/intent")
    def put_intent(ident: str, body: SavedIntent):
        load_project(ident)
        path = active_store().root / "intents" / (valid_id(ident) + ".json")
        row = {**body.model_dump(), "updated": time.time()}
        atomic_json(path, row)
        return row

    router.agent_editor = latest
    return router
