"""Workspace-scoped, immutable snapshots written before an agent modifies a record."""
from datetime import datetime, timezone
import json
import re
from uuid import uuid4

from fastapi import HTTPException

from . import plc
from .pm_link import _plain
from .storage import atomic_json, valid_id

SINGLETONS = {"project-variables": "definitions", "device-registry": "registry", "line": "plan"}


def scope(workspace_id, kind, identity):
    if workspace_id != "local":
        valid_id(workspace_id)
    if kind == "hmi":
        valid_id(identity)
    elif kind == "assembly":
        if not re.fullmatch("[0-9a-f]{12}", identity):
            raise HTTPException(422, "没有此历史分类或对象")
    elif kind not in SINGLETONS or identity != SINGLETONS[kind]:
        raise HTTPException(422, "没有此历史分类或对象")
    return _plain(plc.automation_path("agent-history", workspace_id, kind, identity))


def archive(workspace_id: str, kind: str, identity: str, payload: dict) -> str:
    folder = scope(workspace_id, kind, identity)
    entry = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f") + uuid4().hex[:12]
    snapshot = {"id": entry, "workspaceId": workspace_id, "kind": kind, "identity": identity,
                "createdAt": datetime.now(timezone.utc).isoformat(), "payload": payload}
    try:
        path = _plain(folder / (entry + ".json"))
        if path.exists():
            raise FileExistsError
        atomic_json(path, snapshot)
        if json.loads(path.read_text(encoding="utf-8")) != snapshot:
            raise ValueError
    except (OSError, ValueError, TypeError) as exc:
        raise HTTPException(409, "无法保存并核验历史副本，原数据未改动") from exc
    return entry


def entries(workspace_id, kind, identity, offset, limit):
    folder = scope(workspace_id, kind, identity)
    ids = sorted((p.stem for p in folder.glob("*.json") if re.fullmatch("[0-9a-f]{32}", p.stem)
                  and _plain(p).is_file()), reverse=True)
    items = []
    for ident in ids[offset:offset+limit]:
        try:
            stamp = datetime.strptime(ident[:20], "%Y%m%d%H%M%S%f").replace(tzinfo=timezone.utc).isoformat()
        except ValueError:
            continue
        items.append({"id": ident, "createdAt": stamp})
    return {"workspaceId": workspace_id, "kind": kind, "identity": identity, "total": len(ids), "items": items}


def read(workspace_id, kind, identity, entry):
    folder = scope(workspace_id, kind, identity)
    try:
        path = _plain(folder / (valid_id(entry) + ".json"))
        if path.stat().st_size > 48 * 1024 * 1024:
            raise ValueError
        row = json.loads(path.read_text(encoding="utf-8"))
        if (row["workspaceId"], row["kind"], row["identity"], row["id"]) != (workspace_id, kind, identity, entry):
            raise ValueError
        if not isinstance(row["payload"], dict):
            raise ValueError
        return row
    except (ValueError, KeyError, TypeError, OSError) as exc:
        raise HTTPException(404, "历史副本不存在或与所选对象不符") from exc
