"""User-confirmed PM Studio handoff for previously registered customer workspaces."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import threading
import time
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import assemblies, commissioning_review, io_checks, plc, vsims
from .assemblies import window
from .workspaces import DIRECTORY

LINK = "HMIStudio.link.json"
SUMMARY = "HMIStudio.summary.json"
Id = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Short = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]
ProjectId = Annotated[str, Field(pattern=r"^(?:[0-9a-f]{32}|legacy-[0-9a-f]{20})$")]


class Identity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    projectId: ProjectId
    workspaceId: Id
    linkId: Id


class Link(Identity):
    version: Literal[1]
    workspacePath: Literal["hmi"]
    plcIds: list[Short] = Field(max_length=128)
    screenIds: list[Id] = Field(max_length=128)


class OpenRequest(Identity):
    path: str = Field(min_length=1, max_length=2048)


class EnterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=1, max_length=4096)
    projectId: ProjectId
    workspaceId: Id | None
    linkId: Id | None
    create: bool


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    linkId: Id
    vsimIds: list[Short] = Field(max_length=128)
    confirmed: bool


def _plain(path: Path) -> Path:
    # Refuse links, junctions and other reparse points before reading or writing.
    for item in (*reversed(path.parents), path):
        if os.path.lexists(item):
            info = item.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise HTTPException(409, "工程路径含链接或重解析点，已停止操作")
    return path


def _read(path: Path) -> dict:
    if _plain(path).stat().st_size > 2 << 20:
        raise ValueError("metadata too large")
    result = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(result, dict):
        raise ValueError("invalid metadata")
    return result


def _customer(folder):
    root = folder.parent
    management = "pm" if os.path.lexists(root / "pm") else "_pm"
    cfg = _read(root / management / "project.json")
    if cfg.get("schema") != 1 or "hmi" not in cfg.get("components", []):
        raise ValueError("invalid PM configuration")
    project = cfg.get("project_id") or "legacy-" + hashlib.sha256(str(root).lower().encode()).hexdigest()[:20]
    return project, str(cfg["name"])


def _resolve(catalog, wid: str):
    """Look up a registered workspace only. Never register, infer a path from a client, or fall back to local."""
    try:
        row = catalog.registrations().get(wid)
        if not row:
            raise HTTPException(404, "请先在画面工坊用「打开已有文件夹」登记该项目的 hmi 目录")
        folder = _plain(Path(row["path"]))
        _plain(folder / DIRECTORY / "workspace.json")
        if folder.name.lower() != "hmi" or not folder.is_absolute() or not catalog.available(wid, folder):
            raise HTTPException(409, "项目离线或标记不匹配，请核对项目位置")
        project, name = _customer(folder)
        link = Link.model_validate(_read(folder / LINK))
        if (link.projectId != project or
                link.workspaceId != wid or not (link.plcIds or link.screenIds) or
                len(set(link.plcIds)) != len(link.plcIds) or len(set(link.screenIds)) != len(link.screenIds)):
            raise HTTPException(409, "PM 项目、HMI 项目或关联对象不匹配，请返回 PM 核对")
        return folder, link, name
    except (OSError, KeyError, ValueError, TypeError) as exc:
        raise HTTPException(409, "未找到有效的 PM 关联。请在 PM 工程概览关联 HMI 项目后重试。") from exc


def _sources(folder: Path, link: Link) -> dict[str, str]:
    base = folder / DIRECTORY
    files = []
    for pid in link.plcIds:
        project = base / "plc-projects" / pid
        files.append(project / "project.json")
        if _plain(project / "checks.json").is_file():
            files.append(project / "checks.json")
        files.extend(_plain(project / "work").glob("*.points.json"))
    for sid in link.screenIds:
        paths = [_plain(base / sub / (sid + ".json")) for sub in ("projects", "weintek-projects")]
        present = [path for path in paths if path.is_file()]
        if len(present) != 1:
            raise HTTPException(409, "画面缺失或编号重复，请在 PM 核对关联")
        files.extend(present)
    result = {}
    for path in files:
        with _plain(path).open("rb") as source:
            result[path.relative_to(base).as_posix()] = hashlib.file_digest(source, "sha256").hexdigest()
    return result


def _selected(folder, link):
    plcs, screens = [], []
    for pid in link.plcIds:
        meta = _read(folder / DIRECTORY / "plc-projects" / pid / "project.json")
        if meta["id"] != pid:
            raise ValueError("PLC id mismatch")
        plcs.append({"id": pid, "name": meta["name"], "updatedAt": meta["updated_at"]})
    for sid in link.screenIds:
        name = sid + ".json"
        path = _plain(folder / DIRECTORY / "projects" / name)
        doc = _read(path if path.is_file() else folder / DIRECTORY / "weintek-projects" / name)
        if doc["id"] != sid:
            raise ValueError("screen id mismatch")
        screens.append({k: doc[k] for k in ("id", "name", "revision")})
    return plcs, screens


def assembly_id(config):
    origin = (config.get("scene", {}).get("spatial") or {}).get("origin")
    model = (config.get("sceneInfo") or {}).get("assemblyId")
    ids = {s for s in (origin, model) if s and re.fullmatch("[a-f0-9]{12}", s)}
    return next(iter(ids)) if len(ids) == 1 else None


def _simulation(vid):
    config = vsims.get_vsim(vid)
    sequence = vsims._sequence(config["sequenceId"])
    report = commissioning_review.report_review(vsims.read_report(vid), config, sequence)
    aid, revision = assembly_id(config), None
    if aid:
        try:
            _plain(assemblies.root() / (aid + ".json"))
            doc = assemblies.read(aid)
            if doc.id == aid:
                revision = doc.revision
        except HTTPException:
            pass  # A scene may still be usable without its source design.
    return {"id": vid, "name": config["name"], "state": report["state"], "updatedAt": config["updatedAt"],
            "assemblyId": aid, "assemblyRevision": revision,
            "sequenceId": config["sequenceId"], "sequenceUpdatedAt": (sequence or {}).get("updated_at"),
            "reportAt": report.get("savedAt"), "failed": report.get("failedCount", 0),
            "retest": report["state"] != "current" or bool(report.get("failedCount")) or not report.get("scenarioCount")}


def _save(folder: Path, data: dict):
    target = _plain(folder / SUMMARY)
    content = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
    if len(content) > 2 << 20:
        raise HTTPException(422, "摘要超过 2 MiB，请缩小关联范围")
    if target.exists():
        previous = _read(target)
        if previous.get("version") != 1 or previous.get("workspaceId") != data["workspaceId"] or previous.get("projectId") != data["projectId"]:
            raise HTTPException(409, "原摘要属于其他工程或格式异常，已保留原件")
        parent = folder.parent
        legacy = os.path.lexists(parent / "_pm") and not os.path.lexists(parent / "pm")
        use_old = not os.path.lexists(parent / "backup") and (legacy or os.path.lexists(parent / "_backup"))
        directory = "_backup" if use_old else "backup"
        dest = _plain(parent / directory / datetime.now().strftime("%Y%m%d-%H%M%S") / "hmi")
        dest.mkdir(exist_ok=True, parents=True)
        with (dest / SUMMARY).open("xb") as out:
            out.write(target.read_bytes())
    temporary = folder / (".summary-" + secrets.token_hex(10) + ".tmp")
    with temporary.open("xb") as out:
        out.write(content)
    temporary.replace(target)


def create_router(catalog):
    router = APIRouter(prefix="/api/pm")
    guard = threading.Lock()
    pending = None

    def validate(body):
        folder, link, name = _resolve(catalog, body.workspaceId)
        if (link.linkId != body.linkId or link.projectId != body.projectId or
                os.path.normcase(str(folder)) != os.path.normcase(body.path)):
            raise HTTPException(409, "项目关联或目录已变化，请重新读取 PM 工程")
        return name

    @router.post("/enter")
    def enter(body: EnterRequest, request: Request):
        """The integrated desktop may attach an existing customer workspace or explicitly create one."""
        window(request)
        try:
            folder = Path(body.path)
            if not folder.is_absolute() or folder.name.lower() != "hmi" or ".." in folder.parts:
                raise ValueError
            _plain(folder)
            project_id, project_name = _customer(folder)
            if (os.path.lexists(folder.parent / "scripts" / "start-hmi-tauri.ps1")
                    or project_id != body.projectId or body.create != (body.workspaceId is None)):
                raise ValueError
            with guard, catalog.lock:
                marker = _plain(folder / DIRECTORY / "workspace.json")
                link_file = _plain(folder / LINK)
                if os.path.lexists(link_file):
                    link = Link.model_validate(_read(link_file))
                    if (link.projectId, link.workspaceId, link.linkId) != (body.projectId, body.workspaceId, body.linkId):
                        raise ValueError
                elif body.linkId is not None:
                    raise ValueError
                if body.create:
                    if os.path.lexists(marker.parent) or os.path.lexists(folder / SUMMARY):
                        raise ValueError
                    folder.mkdir(exist_ok=True)
                else:
                    previous = catalog.registrations().get(body.workspaceId)
                    if previous and Path(previous["path"]) != folder:
                        raise HTTPException(409, "该编号已登记在另一目录，请先核对工程副本。")
                    if catalog.manifest(folder)[0] != body.workspaceId:
                        raise ValueError
                    if previous:
                        return {"id": body.workspaceId, **previous, "available": True}
                return catalog.register(folder, create=body.create, expected_id=body.workspaceId, project_name=project_name)
        except (OSError, KeyError, TypeError, ValueError) as exc:
            raise HTTPException(409, "客户工程、关联或项目已变化，请刷新项目概览后重试。") from exc

    @router.post("/open")
    def propose(body: OpenRequest, request: Request):
        nonlocal pending
        instance = os.environ.get("HMI_STUDIO_INSTANCE")
        if not instance or request.headers.get("x-hmistudio-instance") != instance:
            raise HTTPException(403, "请核对应用实例")
        with guard:
            validate(body)
            if pending and pending[0] > time.monotonic():
                if pending[2] == body:
                    return {"queued": True}
                raise HTTPException(409, "画面工坊有一个待处理的切换请求")
            pending = (time.monotonic() + 90, secrets.token_hex(16), body)
        return {"queued": True}

    @router.get("/pending")
    def poll(request: Request):
        nonlocal pending
        window(request)
        with guard:
            if not pending or pending[0] <= time.monotonic():
                pending = None
                return None
            _, token, body = pending
            return {"token": token, "name": validate(body), "workspaceId": body.workspaceId, "path": body.path,
                    "remainingMs": max(1, int((pending[0] - time.monotonic()) * 1000))}

    @router.post("/decision/{token}")
    def decide(token: Id, accept: bool, request: Request):
        nonlocal pending
        window(request)
        with guard:
            if not pending or pending[1] != token or pending[0] <= time.monotonic():
                raise HTTPException(409, "请求已失效，请从 PM 重新打开")
            _, _, body = pending
            pending = None
            if accept:
                validate(body)
                return {"workspaceId": body.workspaceId}
            return None

    @router.get("/summary")
    def preview(workspaceId: Id, request: Request):
        window(request)
        folder, link, name = _resolve(catalog, workspaceId)
        try:
            plcs, screens = _selected(folder, link)
            return {"linkId": link.linkId, "name": name, "plcs": plcs, "screens": screens,
                    "simulations": [{"id": row["id"], "name": row["name"]} for row in vsims.list_vsims()["vsims"]]}
        except (ValueError, TypeError, KeyError, OSError) as exc:
            raise HTTPException(409, "关联对象缺失或已变化，请返回 PM 核对") from exc

    @router.post("/summary")
    def publish(workspaceId: Id, body: ExportRequest, request: Request):
        window(request)
        if not body.confirmed or len(set(body.vsimIds)) != len(body.vsimIds):
            raise HTTPException(422, "请确认所选仿真与摘要范围")
        with guard:
            folder, link, name = _resolve(catalog, workspaceId)
            if body.linkId != link.linkId or plc.store_root() != folder / DIRECTORY:
                raise HTTPException(409, "关联已变更，请重新预览")
            try:
                sources = _sources(folder, link)
                plcs, screens = _selected(folder, link)
                plc.ready()
                for row in plcs:
                    pid = row["id"]
                    check = plc.project_dir(pid) / "checks.json"
                    records = _read(check) if check.exists() else {"workfiles": {}}
                    counts = [io_checks.progress(io_checks.rows(pid, path.name, records))
                              for path in plc.work_dir(pid).glob("*.points.json")]
                    row.update({key: sum(item[key] for item in counts) for key in ("total", "open", "fail")})
                sims = [_simulation(vid) for vid in body.vsimIds]
                if _resolve(catalog, workspaceId)[1] != link or _sources(folder, link) != sources:
                    raise HTTPException(409, "工程在核对期间发生变化，请重新生成")
                data = {"version": 1, "linkId": link.linkId, "projectId": link.projectId, "workspaceId": workspaceId,
                        "observedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
                        "plcs": plcs, "screens": screens, "simulations": sims, "sources": sources}
                _save(folder, data)
                return {"observedAt": data["observedAt"], "retest": sum(s["retest"] for s in sims)}
            except (ValueError, KeyError, TypeError, OSError) as exc:
                raise HTTPException(409, "对象缺失、格式异常或摘要无法写入。请核对关联与备份目录后重试。") from exc
    return router
