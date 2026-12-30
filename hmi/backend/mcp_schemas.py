"""JSON Schemas of the tool parameters that arrive as plain objects.

The tool list stays short: an agent asks for one tool's fields when it is about to fill them in.
"""
from __future__ import annotations

from importlib import import_module
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .models import Control, Page, Screen, Variable


class Edit(BaseModel):
    """One change of hmi_edit_objects. The fields of each target are listed in $defs."""
    model_config = ConfigDict(extra="forbid")
    target: Literal["project", "page", "variable", "control"]
    page: str | None = Field(default=None, description="控件所在画面的 id，仅 target=control 时填写。")
    id: str | None = Field(default=None, description="对象 id，除 project 外必填。")
    fields: dict[str, Any] = Field(description="要改的字段，按 target 对照 $defs 中的 Page、Variable、Control，"
                                               "project 只能改 name、design、screen。action 等嵌套字段整项替换，须写全。不能包含 id。")
    add: bool = Field(default=False, description="true 为新增，此时 fields 须为完整对象。")


# tool: {parameter: (module or model, model name, whether the parameter is a list)}
PARAMETERS: dict[str, dict[str, tuple]] = {
    "hmi_edit_objects": {"edits": (None, "Edit", True)},
    "hmi_save_plan": {"plan_data": ("implementation_plans", "Plan", False)},
    "hmi_save_line_plan": {"plan": ("line", "Plan", False)},
    "hmi_save_project_variables": {"definitions": ("mcp_data", "VariableDraft", True)},
    "hmi_save_project_device": {"device": ("device_registry", "Draft", False)},
    "plc_save_devices": {"devices": ("plc_plan", "DeviceItem", True)},
    "plc_save_cam": {"profile": ("cams", "CamProfile", False)},
    "plc_save_timing": {"chart": ("timings", "TimingChart", False)},
    "plc_save_sequence": {"sequence_data": ("sequences", "Sequence", False)},
    "plc_save_vsim": {"config": ("vsim_validation", "VSim", False)},
    "plc_save_sizing": {"sizing_data": ("sizings", "Sizing", False)},
    "plc_save_pid_loop": {"loop_data": ("pid_loops", "PidLoop", False)},
    "plc_save_motion": {"motion_data": ("motions", "Motion", False)},
    "plc_create_assembly": {"parts": ("assemblies", "Component", True), "physics": ("spatial", "PhysicsOptions", False)},
    "plc_update_assembly": {"parts": ("assemblies", "Component", True), "physics": ("spatial", "PhysicsOptions", False)},
}
HINT = "复杂参数的字段类型、取值和必填项用 hmi_get_tool_schema 查询。"
NOTES = {
    "plc_save_vsim": "scene 由软件维护，提交时会忽略，更换 3D 场景用 hmi_apply_assembly。faults 的 expect 只能填 alarm（应当报警）或 any（不限），"
                     "alarmSteps 填逻辑中的步号（整数，如 [20]），不是步 id。",
    "hmi_save_line_plan": "signals 至少一条。还没有绑定的工站不要列入 stations；只想单独运行的工站照常绑定，再填 inLine=false。",
    "plc_create_assembly": "用 plc_list_assembly_models 返回的 partTemplate 改 id、name 和位置，不必从空白填写。",
    "plc_update_assembly": "parts 整体替换，先用 plc_read_assembly 取得现有部件再改。",
}


def _model(module: str | None, name: str):
    return globals()[name] if module is None else getattr(import_module("." + module, __package__), name)


def tool_schema(name: str) -> dict[str, Any]:
    if name not in PARAMETERS:
        raise ValueError("该工具的参数在工具列表中已经完整。可查询的工具：" + "、".join(PARAMETERS))
    schemas = {}
    for key, (module, model, many) in PARAMETERS[name].items():
        cls = _model(module, model)
        schemas[key] = TypeAdapter(list[cls] if many else cls).json_schema(by_alias=True)
    if name == "hmi_edit_objects":
        found = schemas["edits"].setdefault("$defs", {})
        for cls in (Page, Variable, Control, Screen):
            part = cls.model_json_schema()
            found.update(part.pop("$defs", {}))
            found[cls.__name__] = part
    return {"tool": name, "parameters": schemas, **({"note": NOTES[name]} if name in NOTES else {})}


def register(tool, _client):
    @tool()
    def hmi_get_tool_schema(tool_name: str) -> dict[str, Any]:
        """查询一个工具中对象或列表参数的完整字段：类型、取值范围、枚举和必填项。首次调用 plc_save_vsim、plc_save_sequence、
        plc_save_timing、plc_save_sizing、plc_save_motion、plc_save_pid_loop、hmi_save_plan、hmi_edit_objects 等工具前先看这里，不要猜字段。"""
        return tool_schema(tool_name)
