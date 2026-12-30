"""Simulation linkage requested by an agent and carried out by the live desktop window.

The window owns the share and the running line, so nothing here starts them directly. A command waits for the
window to claim it and returns what the window reported. The operator grants this once in the settings.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import re
import time
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from . import assemblies
from .mcp_navigation import Claim, HexId, Workspace, mcp
from .runtime import DATA_ROOT
from .storage import atomic_json

PATH = "/workbench-context/linkage"
CLAIM_WAIT = 20
# The window long-polls. A command nobody picks up quickly means the window is closed or suspended.
PICKUP = 12
RUN_LIMIT = 50
ItemId = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]
FaultId = Annotated[str, Field(min_length=1, max_length=64)]
CODE = re.compile(r"LS[234]-[0-9a-f]{32}", re.I)
DENIED = "用户尚未允许 Agent 控制仿真联动。请用户在 HMI Studio「设置 → MCP 接入」打开「允许 Agent 控制仿真联动」。"


class Access(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allowed: StrictBool


class Probe(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: ItemId
    test: Literal["rise", "fall", "change", "gte", "lte"]
    value: float | None = Field(default=None, allow_inf_nan=False)

    @model_validator(mode="after")
    def value_matches_test(self):
        if (self.value is not None) != (self.test in ("gte", "lte")):
            raise ValueError("只有 gte 和 lte 断点需要比较值")
        return self


class Control(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: Literal["pause", "resume", "step", "force", "fault", "breakpoint"]
    id: ItemId | None = None
    value: bool | int | float | None = None
    station: ItemId | None = None
    faultId: FaultId | None = None
    point: Probe | None = None

    @model_validator(mode="after")
    def fields_match(self):
        given = {name for name in ("id", "value", "station", "faultId", "point") if getattr(self, name) is not None}
        # An empty value, fault or point releases it.
        needed, optional = {"force": ({"id"}, {"value"}), "fault": ({"station"}, {"faultId"}),
                            "breakpoint": (set(), {"point"})}.get(self.op, (set(), set()))
        if not needed <= given or not given <= needed | optional:
            raise ValueError("控制参数与操作不匹配")
        return self

    def wire(self):
        if self.op == "force":
            return {"op": "force", "id": self.id, "value": self.value}
        if self.op == "fault":
            return {"op": "fault", "station": self.station, "faultId": self.faultId or ""}
        if self.op == "breakpoint":
            return {"op": "breakpoint", "point": self.point.model_dump(exclude_none=True) if self.point else None}
        return {"op": self.op}


class Linkage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: Literal["status", "share", "unshare", "start_line", "stop_line", "control", "save_report", "apply_scene"]
    workspaceId: Workspace
    variableIds: list[ItemId] | None = Field(default=None, min_length=1, max_length=2000)
    pair: bool = True
    values: bool = False
    control: Control | None = None
    vsimId: ItemId | None = None
    assemblyId: ItemId | None = None

    @model_validator(mode="after")
    def control_only_when_needed(self):
        if (self.op == "control") != (self.control is not None):
            raise ValueError("控制参数与操作不匹配")
        if (self.op == "apply_scene") != (self.vsimId is not None and self.assemblyId is not None):
            raise ValueError("使用 3D 场景需要工站和装配编号")
        if self.vsimId is not None and self.op not in ("apply_scene", "start_line"):
            raise ValueError("此操作不使用工站编号")
        return self


class Completion(Claim):
    ok: bool
    message: str = Field(default="", max_length=600)
    result: dict[str, Any] | None = None


@dataclass
class Command:
    body: Linkage
    window: str
    id: str = field(default_factory=lambda: uuid4().hex)
    claimed: asyncio.Event = field(default_factory=asyncio.Event)
    done: asyncio.Event = field(default_factory=asyncio.Event)
    reply: Completion | None = None

    def wire(self):
        control = self.body.control
        return {"id": self.id, **self.body.model_dump(exclude={"control"}),
                "control": control.wire() if control else None,
                "expiresAt": int((time.time() + RUN_LIMIT) * 1000)}


def create_router(snapshot, access_file: Path | None = None):
    router = APIRouter(prefix="/linkage")
    store = access_file or DATA_ROOT / "agent-access.json"
    active: Command | None = None
    wake = asyncio.Event()
    waiting: set[str] = set()

    def allowed():
        # A damaged or missing file counts as not granted.
        try:
            return json.loads(store.read_text(encoding="utf-8")).get("linkage") is True
        except (OSError, ValueError, AttributeError):
            return False

    @router.get("/access")
    def read_access(request: Request):
        assemblies.window(request)
        return {"allowed": allowed()}

    @router.put("/access")
    def write_access(body: Access, request: Request):
        assemblies.window(request)
        atomic_json(store, {"linkage": body.allowed})
        return {"allowed": allowed()}

    @router.post("")
    async def submit(body: Linkage, request: Request):
        nonlocal active, wake
        mcp(request)
        # Clients add advice about merging revisions to 409, so refusals here use 422.
        if not allowed():
            if body.op == "status":
                return {"allowed": False, "missingSteps": [DENIED]}
            raise HTTPException(403, DENIED)
        frame, _ = snapshot()
        if not frame or not frame.navigationWindow:
            raise HTTPException(422, "没有可用的桌面窗口，请打开 HMI Studio 并进入目标项目。")
        if frame.workspaceId != body.workspaceId:
            raise HTTPException(422, "窗口当前不在目标项目。请先用 hmi_navigate_workbench 打开该项目的 variables 页面。")
        if active:
            raise HTTPException(422, "上一条联动命令仍在执行，请稍后用 hmi_linkage_status 查询。")
        command = active = Command(body, frame.navigationWindow)
        wake.set()
        wake = asyncio.Event()
        try:
            try:
                await asyncio.wait_for(command.claimed.wait(), PICKUP)
            except TimeoutError:
                raise HTTPException(422, "桌面窗口没有响应，命令未执行。请确认 HMI Studio 窗口已打开。") from None
            try:
                await asyncio.wait_for(command.done.wait(), RUN_LIMIT)
            except TimeoutError:
                raise HTTPException(504, "桌面窗口未在限定时间内确认结果，请用 hmi_linkage_status 核对当前状态。") from None
        finally:
            if active is command:
                active = None
        if not command.reply.ok:
            raise HTTPException(422, CODE.sub("[已隐藏]", command.reply.message) or "联动操作未完成。")
        return {"allowed": True, **(command.reply.result or {})}

    @router.post("/claim")
    async def claim(body: Claim, request: Request):
        assemblies.window(request)
        if body.window in waiting:
            raise HTTPException(409, "已有窗口领取请求")
        waiting.add(body.window)
        disconnected = asyncio.create_task(request.receive())
        try:
            if not active or active.claimed.is_set():
                alert = asyncio.create_task(wake.wait())
                try:
                    done, _ = await asyncio.wait({alert, disconnected}, timeout=CLAIM_WAIT,
                                                 return_when=asyncio.FIRST_COMPLETED)
                    if disconnected in done or not done:
                        return {"command": None}
                finally:
                    alert.cancel()
            command = active
            # The grant may have been withdrawn while the command was waiting.
            if not command or command.claimed.is_set() or command.window != body.window or not allowed():
                return {"command": None}
            command.claimed.set()
            return {"command": command.wire()}
        finally:
            disconnected.cancel()
            waiting.discard(body.window)

    @router.post("/{ident}/complete")
    async def complete(ident: HexId, body: Completion, request: Request):
        assemblies.window(request)
        command = active
        if not command or command.id != ident or not command.claimed.is_set() or command.done.is_set() \
                or command.window != body.window:
            raise HTTPException(409, "联动命令已结束或不属于此窗口")
        # The connection code stays between the two desktop applications.
        if body.result is not None and CODE.search(json.dumps(body.result, ensure_ascii=False)):
            body = body.model_copy(update={"ok": False, "message": "联动结果含连接码，已拦截。", "result": None})
        command.reply = body
        command.done.set()
        return {"ok": True}

    return router


def register(tool, client):
    def send(op, workspace_id, **fields):
        body = Linkage(op=op, workspaceId=workspace_id, **fields)
        return client.request(PATH, "POST", body.model_dump(exclude_none=True), timeout=PICKUP + RUN_LIMIT + 5)

    @tool()
    def hmi_linkage_status(workspace_id: Workspace, include_values: bool = False) -> dict[str, Any]:
        """查询仿真联动：用户是否已授权、变量共享与 LinkScope 连接、仿真状态、可注入的故障。missingSteps 列出还缺的步骤。include_values=true 时附运行中变量的当前值。"""
        return send("status", workspace_id, values=include_values)

    @tool(read_only=False)
    def hmi_share_variables(workspace_id: Workspace, variable_ids: list[ItemId] | None = None,
                            pair_linkscope: bool = True) -> dict[str, Any]:
        """共享项目变量并连接本机已打开的 LinkScope。省略 variable_ids 时共享全部变量。连接码由两个软件直接交接，不会返回。共享后 LinkScope 可读写这些变量，共享期间不能修改变量定义。"""
        return send("share", workspace_id, variableIds=variable_ids, pair=pair_linkscope)

    @tool(read_only=False)
    def hmi_stop_sharing(workspace_id: Workspace) -> dict[str, Any]:
        """停止变量共享，断开 LinkScope。用户在窗口开启的共享也会停止。"""
        return send("unshare", workspace_id)

    @tool(read_only=False)
    def hmi_start_line(workspace_id: Workspace, station_id: ItemId | None = None) -> dict[str, Any]:
        """启动已保存的仿真。station_id 填工站（vsim）id 时只运行该工站，窗口打开它的「运行」页。省略时运行全部参加联合运行的工位。工站自己的逻辑不参与，由外部程序按绑定的变量控制。先用 hmi_get_line_plan 确认绑定没有失效。只运行本机模型，运行期间不能修改变量、逻辑和仿真。"""
        return send("start_line", workspace_id, vsimId=station_id)

    @tool(read_only=False)
    def hmi_stop_line(workspace_id: Workspace) -> dict[str, Any]:
        """停止仿真。用户在窗口启动的仿真也会停止，反馈变量随之失效。"""
        return send("stop_line", workspace_id)

    @tool(read_only=False)
    def hmi_save_line_report(workspace_id: Workspace) -> dict[str, Any]:
        """把仿真的当前读数、工位节拍和近期事件存为诊断报告。运行中和停止后均可保存。返回 report.id，全文用 hmi_line_reports 读取。"""
        return send("save_report", workspace_id)

    @tool(read_only=False)
    def hmi_apply_assembly(workspace_id: Workspace, vsim_id: ItemId, assembly_id: ItemId) -> dict[str, Any]:
        """把已保存的装配设为工站的 3D 场景，相当于在工站的「搭建」点「使用」。只保存装配时工站的 3D 画面是空白，项目树也不单列场景，需要再调用本工具。需要仿真联动授权，未授权时请用户在窗口点「使用」。部件按编号、名称或类型自动绑定设备，建议部件 id 与设备 id 相同。返回的 hiddenParts 列出没有输送机模型的输送带，运行时看不到其工件，需补模型后重新调用。会替换工站原有场景。设备端口没有变化时，外部程序绑定继续有效。"""
        result = send("apply_scene", workspace_id, vsimId=vsim_id, assemblyId=assembly_id)
        if result.get("scene") and result.pop("missingSteps", None):
            # Those steps belong to running with LinkScope, and read as if the scene were not in place.
            result["note"] = "3D 场景已设好，不需要其他步骤。以后要由外部程序控制工站时，用 hmi_linkage_status 查看还缺什么。"
        return result

    @tool(read_only=False)
    def hmi_control_line(workspace_id: Workspace,
                         action: Literal["pause", "resume", "step", "force", "release", "inject_fault",
                                         "clear_fault", "set_breakpoint", "clear_breakpoint"],
                         variable_id: ItemId | None = None, value: bool | int | float | None = None,
                         station_id: ItemId | None = None, fault_id: FaultId | None = None,
                         test: Literal["rise", "fall", "change", "gte", "lte"] | None = None) -> dict[str, Any]:
        """调试运行中的仿真。force 需要 variable_id 和 value，release 解除强制。inject_fault 需要 station_id 和 fault_id，可选项见 hmi_linkage_status 的 availableFaults，为空时需先在工站的 faults 中配置故障并重新启动仿真，clear_fault 只需 station_id。set_breakpoint 需要 variable_id 和 test，gte、lte 另需 value。step 仅在暂停时有效。"""
        if action == "force" and value is None:
            raise ValueError("force 需要 value，解除强制请用 release")
        if action == "inject_fault" and fault_id is None:
            raise ValueError("inject_fault 需要 fault_id，可选项见 hmi_linkage_status 的 availableFaults。列表为空表示工站还没有配置故障，"
                             "请先停止仿真，用 plc_save_vsim 在 faults 中添加并保存，再启动仿真。解除故障请用 clear_fault")
        if action == "set_breakpoint" and (variable_id is None or test is None):
            raise ValueError("set_breakpoint 需要 variable_id 和 test")
        used = {"force": {"variable_id", "value"}, "release": {"variable_id"},
                "inject_fault": {"station_id", "fault_id"}, "clear_fault": {"station_id"},
                "set_breakpoint": {"variable_id", "test", "value"}}.get(action, set())
        given = {"variable_id": variable_id, "value": value, "station_id": station_id, "fault_id": fault_id, "test": test}
        if extra := [name for name, item in given.items() if item is not None and name not in used]:
            raise ValueError(f"{action} 不使用参数 {'、'.join(extra)}")
        if action in ("force", "release"):
            control = Control(op="force", id=variable_id, value=value)
        elif action in ("inject_fault", "clear_fault"):
            control = Control(op="fault", station=station_id, faultId=fault_id)
        elif action == "set_breakpoint":
            control = Control(op="breakpoint", point=Probe(id=variable_id, test=test, value=value))
        else:
            control = Control(op="breakpoint" if action == "clear_breakpoint" else action)
        return send("control", workspace_id, control=control)
