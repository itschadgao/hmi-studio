"""Short-lived renderer focus and bounded, read-only commissioning views."""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
import threading
import time
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from . import assemblies, commissioning_review, plc, vsims
from .assembly_placement import resolve as resolve_placement
from .workspaces import DIRECTORY, LOCAL

TTL = 45
Id = Annotated[str, Field(pattern=r"^(?:[0-9a-f]{12})?$")]
Part = Annotated[str, Field(pattern=r"^(?:[a-z][a-z0-9_]{0,39})?$")]
Step = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{0,32}$")]


class Frame(BaseModel):
    model_config = ConfigDict(extra="forbid")
    module: Literal["projects", "editor", "settings", "plc-library", "plc-template", "plc-cam", "plc-timing",
                    "plc-sequence", "plc-vsim", "plc-sizing", "plc-pid", "plc-motion", "tools"]
    workspaceId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    managementOpen: bool = False
    projectPage: str = Field(default="", pattern=r"^[a-zA-Z]{0,24}$")
    customerProjectId: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,64}$")
    tab: str = Field(default="", pattern=r"^[a-z0-9_-]{0,32}$")
    pageId: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,64}$")
    workfile: str = Field(default="", max_length=255)
    vsimId: Id = ""
    sequenceId: Id = ""
    motionId: Id = ""
    registryId: Id = ""
    plcProjectId: Id = ""
    hmiProjectId: str = Field(default="", pattern=r"^(?:[0-9a-f]{32})?$")
    homeKind: Literal["", "hmi", "plc"] = ""
    plcDetailOpen: bool = False
    stepId: Step = ""
    selectedPartId: Part = ""
    selectedDeviceId: str = Field(default="", max_length=64)
    selectedNode: str = Field(default="", max_length=1024)
    dirty: bool = False
    busy: bool = False
    running: bool = False
    # A dialog in the window waits for the engineer.
    dialogOpen: bool = False
    navigationWindow: str = Field(default="", pattern=r"^(?:[0-9a-f]{32})?$")
    navigationRevision: str = Field(default="", pattern=r"^(?:[0-9a-f]{32})?$")
    reportStale: bool | None = None
    layout: assemblies.Assembly | None = None


def create_router(catalog=None):
    router = APIRouter(prefix="/api/workbench-context")
    lock = threading.Lock()
    current: Frame | None = None
    updated = ""
    received = 0.0

    def snapshot():
        nonlocal current
        with lock:
            if time.monotonic() - received > TTL:
                current = None
            return current, updated

    @router.put("/current")
    def publish(body: Frame, request: Request):
        nonlocal current, updated, received
        assemblies.window(request)
        if body.layout and (body.module != "plc-vsim" or body.tab != "assembly"):
            raise HTTPException(422, "装配快照只能来自 3D 场景编辑页")
        with lock:
            current = body
            received = time.monotonic()
            updated = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        return {"ok": True}

    @router.get("/latest")
    def latest():
        frame, stamp = snapshot()
        if not frame:
            return {"bound": False, "stale": bool(stamp), "observedAt": stamp or None,
                    "next": ["plc_list_vsims", "plc_list_assemblies"]}
        context = frame.model_dump(exclude={"layout", "navigationWindow", "navigationRevision"},
                                   exclude_none=True, exclude_defaults=True)
        context.update(bound=True, stale=False, observedAt=stamp, dirty=frame.dirty, running=frame.running)
        if frame.projectPage != "devices" or frame.workspaceId == "unassigned":
            context.pop("registryId", None)
        if frame.managementOpen:
            context["note"] = "当前在工程主页。请使用项目概览的检查提示核对关联对象。"
        if frame.workspaceId == "unassigned":
            return {**context, "note": "此项目尚未连接画面与 PLC 存储。禁止沿用上一项目的工程编号。", "next": []}
        tools = {
            "projects": ["hmi_list_projects", "plc_list_projects"], "editor": ["hmi_get_editor_context"],
            "plc-library": ["plc_list_blocks"], "plc-template": ["plc_list_templates"],
            "plc-cam": ["plc_list_cams"], "plc-timing": ["plc_list_timings"],
            "plc-sizing": ["plc_list_sizings"], "plc-pid": ["plc_list_pid_loops"],
        }.get(frame.module, [])
        if frame.module == "projects" and frame.projectPage == "simulation":
            tools[:0] = ["plc_list_vsims", "plc_list_assemblies"]
            context["note"] = "当前在项目的工站清单。界面的工站对应 vsim，3D 场景对应 assembly。用当前 workspaceId 查询，不能按名称跨项目匹配。"
        if frame.projectPage == "assistant":
            tools[:0] = ["hmi_review_project", "hmi_project_devices", "hmi_trace_connections"]
            context["note"] = "请使用当前项目的 workspaceId 核对已保存工程。复制提示中的 revision 已过期时，先刷新检查。"
        if frame.projectPage == "devices":
            tools[:0] = ["hmi_project_devices", "hmi_trace_connections"]
            context["note"] = "设备台账以保存版为准。使用项目编号和 registryId 查询，确认来源状态后再追溯工程。"
        if frame.projectPage == "connections":
            tools.insert(0, "hmi_trace_connections")
        if doc := frame.layout:
            selected = next((p for p in doc.parts if p.id == frame.selectedPartId), None)
            context["assembly"] = {"id": doc.id, "name": doc.name, "revision": doc.revision,
                                   "count": len(doc.parts), "saved": bool(doc.id) and not frame.dirty}
            if selected:
                context["selectedPart"] = selected.model_dump(include={"id", "name", "kind", "joint", "parent", "source", "device"})
            tools.append("plc_get_assembly")
        if frame.vsimId:
            tools.append("plc_review_vsim")
        if frame.sequenceId:
            tools.append("plc_get_sequence")
        if frame.motionId:
            tools.append("plc_get_motion")
        if frame.module == "plc-vsim" and not frame.vsimId:
            tools.append("plc_list_vsims")
        return {**context, "next": tools}

    @contextmanager
    def focused(frame, explicit, requested):
        # Selecting an id uses the requested project. A live snapshot may only
        # supply objects from its own project, including when copied ids match.
        if explicit or not frame:
            yield frame if frame and frame.workspaceId == (requested or LOCAL) else None
            return
        wid = frame.workspaceId
        if wid == "unassigned" or (requested and requested != wid):
            raise HTTPException(409, "工作台项目已变化，请重新读取上下文")
        if wid == LOCAL:
            yield frame
            return
        row = catalog.registrations().get(wid) if catalog else None
        if not row or not catalog.available(wid, Path(row["path"])):
            raise HTTPException(409, "当前项目不可用，请重新选择")
        with plc.automation_scope(Path(row["path"]) / DIRECTORY):
            yield frame

    @router.get("/assembly")
    def assembly(assembly: Id = "", part: Part = "", vsim: Id = "",
                 offset: int = Query(0, ge=0, le=128), limit: int = Query(24, ge=1, le=64), workspaceId: str = ""):
        frame, stamp = snapshot()
        with focused(frame, assembly, workspaceId) as current_frame:
            return inspect_assembly(current_frame, stamp, assembly, part, vsim, offset, limit)

    def inspect_assembly(frame, stamp, assembly, part, vsim, offset, limit):
        if assembly:
            with plc.lock:
                doc = assemblies.read(assembly)
            basis = {"source": "saved"}
        elif frame and frame.layout:
            doc = frame.layout
            vsim = vsim or frame.vsimId
            basis = {"source": "window", "observedAt": stamp, "dirty": frame.dirty, "selectedPartId": frame.selectedPartId}
        else:
            raise HTTPException(404, "没有有效的场景编辑页快照。请在工站的「搭建」点「编辑场景」，或从 plc_list_assemblies 选择已保存装配。")
        if part and not any(p.id == part for p in doc.parts):
            raise HTTPException(404, "装配中没有该部件，请按部件 id 查询")
        if part and offset:
            raise HTTPException(422, "按部件查询时请将 offset 设为 0")
        config = vsims.get_vsim(vsim) if vsim else None
        seq = vsims._sequence(config["sequenceId"]) if config else None
        data = commissioning_review.assembly_review(doc, config, seq, part, offset, limit)
        _, report = resolve_placement(doc)
        visible = {row["id"] for row in data["parts"]}
        report["parts"] = [row for row in report["parts"] if row["id"] in visible]
        data["placementReport"] = report
        return {**basis, "id": doc.id, "name": doc.name, "revision": doc.revision, "vsimId": vsim,
                "sequenceId": config["sequenceId"] if config else None, **data}

    @router.get("/review")
    def review(vsim: Id = "", step: Step = "", workspaceId: str = ""):
        frame, stamp = snapshot()
        with focused(frame, vsim, workspaceId) as current_frame:
            return inspect_simulation(current_frame, stamp, vsim, step)

    def inspect_simulation(frame, stamp, vsim, step):
        vid = vsim or (frame.vsimId if frame else "")
        if not vid:
            raise HTTPException(404, "没有当前工站，请从 plc_list_vsims 选择工站 id")
        config = vsims.get_vsim(vid)
        sequence = vsims._sequence(config["sequenceId"])
        report = vsims.read_report(vid)
        linked = frame and frame.vsimId == vid
        if step and not any(s["id"] == step for s in (sequence or {}).get("steps", [])):
            raise HTTPException(404, "关联逻辑中没有该步，请核对步 id")
        if (not step and linked and frame.sequenceId == config["sequenceId"]
                and any(s["id"] == frame.stepId for s in (sequence or {}).get("steps", []))):
            step = frame.stepId
        result = commissioning_review.review(config, sequence, report, step, frame.selectedDeviceId if linked else "")
        if linked:
            result["window"] = {"observedAt": stamp, "module": frame.module, "tab": frame.tab,
                                "dirty": frame.dirty, "sequenceId": frame.sequenceId, "running": frame.running}
        return result

    if catalog is not None:
        from .pm_review import create_router as review_router
        router.include_router(review_router(catalog, snapshot))
    from .mcp_navigation import create_router as navigation_router
    navigation = navigation_router(catalog, snapshot)
    router.include_router(navigation)
    router.agent_wrote = navigation.agent_wrote
    from .mcp_linkage import create_router as linkage_router
    router.include_router(linkage_router(snapshot))
    router.agent_focus = snapshot
    return router
