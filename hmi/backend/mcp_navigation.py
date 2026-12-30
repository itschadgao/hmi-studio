"""One-shot navigation requests for the authenticated local desktop window."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
import re
import time
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import assemblies

PATH = "/workbench-context/navigation"
COMMAND_TTL = 12
CLAIM_WAIT = 20
RESULT_LIMIT = 32
HexId = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Workspace = Annotated[str, Field(pattern=r"^(?:local|[0-9a-f]{32})$")]
Target = Literal["overview", "hmi", "plc", "variables", "devices", "connections", "simulation", "plans", "sequence"]
Tab = Literal["info", "plan", "devices", "documents", "checks", "monitor", "framework",
              "build", "run", "report", "timing", "source"]
# Agent names of the tabs, and the names the window publishes for the same place.
PLC_TABS = {key: "#" + key for key in ("info", "plan", "devices", "documents", "checks", "monitor", "framework")}
STATION_TABS = {"build": "config", **{key: key for key in ("run", "report", "timing", "source")}}
# What may be opened inside an object: a page, a tab or a point table, a tab, a step.
PLACES = {"hmi": r"[a-zA-Z0-9_-]{1,64}",
          "plc": "|".join(PLC_TABS.values()) + r"|[^\\/:*?\"<>|#]{1,200}\.points\.json",
          "simulation": "|".join(STATION_TABS.values()), "sequence": r"[A-Za-z0-9_-]{1,32}"}
Outcome = Literal["opened", "busy", "dialog", "editing", "dirty", "running", "context_changed",
                  "unsafe_view", "unavailable_workspace", "hidden_workspace", "unavailable_object",
                  "unavailable_place", "open_failed"]
MESSAGES = {
    "opened": "目标已在桌面窗口打开。",
    "no_window": "没有可用的桌面窗口，请打开工作台并重新读取上下文。",
    "busy": "工作台正在读取或保存，请稍后重新读取上下文再试。",
    "dialog": "窗口中有对话框没有关闭，或 3D 场景处于全屏。请用户处理后再试，重复发送不会成功。",
    "editing": "画面正在拖动控件或保存，窗口没有离开画面。请稍后重新读取上下文再试。",
    "dirty": "当前页面还有未保存的内容，请先保存或放弃草稿。",
    "running": "当前项目正在仿真或回放，请先停止。",
    "context_changed": "窗口所在页面或项目已变化，请重新读取上下文。",
    "unsafe_view": "当前页面正在使用独立编辑器，请先返回工程主页。",
    "unavailable_workspace": "目标没有可用的已登记画面与 PLC 存储。",
    "hidden_workspace": "本机项目在窗口的项目列表中已隐藏，窗口不会打开它。请用户在左侧项目菜单选择「恢复本机项目」，或改用其他项目的 workspace_id。",
    "unavailable_place": "对象存在，但其中没有指定的画面页、点表或逻辑步。请重新读取该对象后核对。",
    "unavailable_object": "指定项目中的目标对象不可用，请核对对象编号。",
    "open_failed": "桌面窗口未能确认目标打开，请读取工作台上下文。",
    "expired": "导航命令已过期。接口不会重放命令，请读取工作台上下文确认当前位置。",
}


class Navigation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: Target
    workspaceId: Workspace | None = None
    objectId: str | None = Field(default=None, max_length=32)
    place: str | None = Field(default=None, max_length=220)

    @model_validator(mode="after")
    def object_matches_target(self):
        if self.objectId is None:
            if self.target == "sequence":
                raise ValueError("打开逻辑需要 object_id，用 plc_list_sequences 查询")
            if self.place is not None:
                raise ValueError("指定画面页、点表、标签页或步时，还需要对应工程的 object_id")
            return self
        length = {"hmi": 32, "plc": 12, "simulation": 12, "sequence": 12}.get(self.target)
        if length is None or not re.fullmatch(r"[0-9a-f]{" + str(length) + "}", self.objectId):
            raise ValueError("对象编号必须匹配已保存的画面工程、PLC 工程、工站或逻辑")
        if self.place is not None and not re.fullmatch(PLACES[self.target], self.place):
            raise ValueError("该对象中没有这种位置，请核对画面页、点表文件名、标签页或步编号")
        return self


class Claim(BaseModel):
    model_config = ConfigDict(extra="forbid")
    window: HexId


class WindowClaim(Claim):
    # The number of agent writes this window already shows.
    seen: int | None = Field(default=None, ge=0)


class Completion(Claim):
    code: Outcome


@dataclass
class Command:
    id: str
    workspace: str
    target: Target
    object_id: str | None
    place: str | None
    window: str
    revision: str
    deadline: float
    expires_at: int
    status: str = "queued"
    code: str = ""

    def result(self):
        return {"id": self.id, "status": self.status, "target": self.target, "workspaceId": self.workspace,
                "objectId": self.object_id, "place": self.place, "expiresAt": self.expires_at,
                **({"code": self.code, "message": MESSAGES[self.code]} if self.code else {})}

    def finish(self, code):
        self.status = "opened" if code == "opened" else "expired" if code == "expired" else "rejected"
        self.code = code


def mcp(request: Request):
    # The loopback gateway replaces this private marker after verifying the MCP request.
    if request.headers.get("x-hmistudio-mcp") != "1" or request.headers.get("x-hmistudio-window") == "1":
        raise HTTPException(403, "请通过本机 MCP 连接操作")


def guard(frame):
    if not frame or not frame.navigationWindow or not frame.navigationRevision:
        return "no_window"
    if frame.dirty:
        return "dirty"
    if frame.running:
        return "running"
    if frame.busy:
        return "dialog" if frame.dialogOpen else "busy"
    if frame.module not in {"projects", "editor", "settings", "plc-vsim", "plc-sequence"}:
        return "unsafe_view"
    return ""


def create_router(catalog, snapshot):
    router = APIRouter(prefix="/navigation")
    commands: OrderedDict[str, Command] = OrderedDict()
    active: Command | None = None
    wake = asyncio.Event()
    waiting: set[str] = set()
    writes = 0

    def agent_wrote():
        """Release the waiting window so that it rereads what an agent just saved."""
        nonlocal wake, writes
        writes += 1
        wake.set()
        wake = asyncio.Event()

    router.agent_wrote = agent_wrote

    def answer(command):
        """The result, plus where the window is once it has moved."""
        frame, _ = snapshot() if command.code == "opened" else (None, "")
        if not frame:
            return command.result()
        shown = ("module", "workspaceId", "projectPage", "hmiProjectId", "pageId", "plcProjectId", "workfile",
                 "tab", "vsimId", "sequenceId", "stepId")
        return {**command.result(), "position": {key: value for key in shown if (value := getattr(frame, key))}}

    def current():
        nonlocal active
        if active and time.monotonic() >= active.deadline:
            active.finish("expired")
            active = None
        return active

    def available(workspace):
        if workspace == "local":
            return True
        row = catalog.registrations().get(workspace) if catalog else None
        return bool(row and catalog.available(workspace, Path(row["path"])))

    @router.post("")
    async def submit(body: Navigation, request: Request):
        nonlocal active, wake
        mcp(request)
        frame, _ = snapshot()
        workspace = body.workspaceId or (frame.workspaceId if frame else "")
        command = Command(uuid4().hex, workspace, body.target, body.objectId, body.place,
                          frame.navigationWindow if frame else "", frame.navigationRevision if frame else "",
                          time.monotonic() + COMMAND_TTL, int((time.time() + COMMAND_TTL) * 1000))
        reason = guard(frame)
        pending = current()
        if not reason and pending:
            raise HTTPException(409, "已有导航命令待处理，请先查询该命令状态")
        if not reason and not available(workspace):
            reason = "unavailable_workspace"
        if reason:
            command.finish(reason)
        else:
            active = command
            wake.set()
            wake = asyncio.Event()
        commands[command.id] = command
        while len(commands) > RESULT_LIMIT:
            oldest = next((key for key, value in commands.items() if value is not active))
            commands.pop(oldest)
        return command.result()

    @router.post("/claim")
    async def claim(body: WindowClaim, request: Request):
        nonlocal active
        assemblies.window(request)
        if body.window in waiting:
            raise HTTPException(409, "已有窗口领取请求")
        waiting.add(body.window)
        disconnected = asyncio.create_task(request.receive())
        try:
            command = current()
            if not command and body.seen in (None, writes):
                alert = asyncio.create_task(wake.wait())
                try:
                    done, _ = await asyncio.wait({alert, disconnected}, timeout=CLAIM_WAIT,
                                                 return_when=asyncio.FIRST_COMPLETED)
                    if disconnected in done or not done:
                        return {"command": None, "writes": writes}
                finally:
                    alert.cancel()
                command = current()
            if not command or command.status != "queued" or command.window != body.window:
                return {"command": None, "writes": writes}
            frame, _ = snapshot()
            reason = guard(frame)
            if not reason and (frame.navigationWindow != command.window or frame.navigationRevision != command.revision):
                reason = "context_changed"
            if reason:
                command.finish(reason)
                active = None
                return {"command": None, "writes": writes}
            command.status = "claimed"
            return {"command": {**command.result(), "revision": command.revision}, "writes": writes}
        finally:
            disconnected.cancel()
            waiting.discard(body.window)

    @router.get("/{ident}")
    async def status(ident: HexId, request: Request):
        mcp(request)
        current()
        command = commands.get(ident)
        if not command:
            raise HTTPException(404, "导航结果不存在或已被后续记录替换")
        return answer(command)

    @router.post("/{ident}/complete")
    async def complete(ident: HexId, body: Completion, request: Request):
        nonlocal active
        assemblies.window(request)
        command = current()
        if not command or command.id != ident or command.status != "claimed" or command.window != body.window:
            raise HTTPException(409, "导航命令已结束或不属于此窗口")
        command.finish(body.code)
        active = None
        return {"ok": True}

    return router


def register(tool, client):
    @tool(read_only=False)
    def hmi_navigate_workbench(target: Target, workspace_id: Workspace | None = None,
                               object_id: str | None = None, page_id: str | None = None,
                               workfile: str | None = None, tab: Tab | None = None,
                               step_id: str | None = None) -> dict[str, Any]:
        """请桌面窗口打开项目页面，或已保存的画面、PLC 工程、逻辑、工站，可以直接到其中的某一页。先读取当前工作台。
        省略 workspace_id 时使用窗口当前项目。省略 object_id 时打开对应清单。object_id 按 target 填写：
        hmi 填画面工程 id，可加 page_id 打开指定画面页；
        plc 填 PLC 工程 id，可加 workfile（点表文件名）或 tab：info 工程信息、plan 文字方案、devices 设备清单、documents 工程资料、checks IO 打点、monitor IO 监控画面、framework 程序框架；
        simulation 填工站（vsim）id，可加 tab：build 搭建、run 仿真、report 检查报告、timing 每步耗时、source 项目数据，只切换页面，不启动仿真；
        sequence 填逻辑 id（必填），可加 step_id 选中一步。
        target=plans 打开项目的实施方案页，overview 返回项目概览。没有未保存内容时可直接离开当前页面，返回 dirty 时请用户先保存。queued/claimed 表示待确认，按返回 id 查询结果；命令过期后先核对工作台位置。"""
        given = [(kind, value) for kind, value in (
            ("hmi", page_id), ("plc", workfile), ("sequence", step_id),
            (target if target in ("plc", "simulation") else "plc", tab)) if value is not None]
        if len(given) > 1:
            raise ValueError("page_id、workfile、tab、step_id 一次只能指定一个")
        place = None
        if given:
            kind, place = given[0]
            if kind != target:
                raise ValueError("page_id 只用于 hmi，workfile 只用于 plc，tab 用于 plc 或 simulation，step_id 只用于 sequence")
            if tab is not None:
                names = PLC_TABS if target == "plc" else STATION_TABS
                if tab not in names:
                    raise ValueError(f"{target} 可用的 tab：" + "、".join(names))
                place = names[tab]
        body = Navigation(target=target, workspaceId=workspace_id, objectId=object_id, place=place)
        return client.request(PATH, "POST", body.model_dump(exclude_none=True))

    @tool()
    def hmi_get_workbench_navigation(navigation_id: HexId) -> dict[str, Any]:
        """查询此前桌面导航的结果。opened 表示窗口确认已打开，position 是窗口现在的位置。其余状态请看 code 和 message。"""
        return client.request(f"{PATH}/{navigation_id}")

    @tool(read_only=False)
    def hmi_open_project_index(path: str) -> dict[str, Any]:
        """请桌面窗口打开一个项目索引文件，path 为 *.hmistudio 文件的本机绝对路径，不能填文件夹。
        其中有尚未登记的项目时，窗口会弹出对话框，由用户确认后加入，不会代替用户确认。已在列表中的项目直接打开。
        返回 queued 只表示已交给窗口。请告诉用户到窗口确认，之后用 hmi_list_workspaces 核对。"""
        return client.request("/project-tree/open", "POST", {"path": path})
