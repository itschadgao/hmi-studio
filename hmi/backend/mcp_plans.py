"""MCP tools for the implementation plan an engineer confirms before programming starts."""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlencode

from .storage import valid_id

BASE = "/plc/implementation-plans"


def register(tool, client):
    def request(workspace_id: str, tail: str = "", method: str = "GET", body: dict | None = None, **query: str):
        if workspace_id != "local":
            valid_id(workspace_id)
        path = BASE + tail + "?" + urlencode({"workspaceId": workspace_id, **query})
        return client.request(path) if method == "GET" else client.request(path, method, body)

    def plan_id(plan: str) -> str:
        if not re.fullmatch(r"[0-9a-f]{12}", plan or ""):
            raise ValueError("plan 须为 hmi_list_plans 返回的 id")
        return "/" + plan

    @tool()
    def hmi_list_plans(workspace_id: str) -> dict[str, Any]:
        """列出项目的图形实施方案：id、名称、节拍数、未回答的问题数和 status（waiting 等工程师回答 / ready 等确认 / confirmed 已确认 / changed 确认后有改动）。"""
        return request(workspace_id)

    @tool()
    def hmi_get_plan(plan: str, workspace_id: str) -> dict[str, Any]:
        """读取一份实施方案：plan 为内容，answers 为工程师对各问题的答案（option 是选项 id，text 是补充或自定义答案），
        notes 为工程师对节拍的意见，signals 为各信号在点表、逻辑和变量中的核对结果，changes 为确认后的改动，next 为下一步该做什么。
        status 不是 confirmed 时不要开始编程。"""
        return request(workspace_id, plan_id(plan))

    @tool(read_only=False)
    def hmi_save_plan(plan_data: dict[str, Any], workspace_id: str, plan: str = "", base: str = "",
                      dry_run: bool = True) -> dict[str, Any]:
        """编程前把实施方案写成动作分镜，工程师在项目页「实施方案」中逐拍查看、回答问题并确认。文字要短，一拍只讲一件事。
        plan_data：name 设备名（40 字内）；summary 一句话说明（200 字内）；facts 最多 6 条 {label, value}，如 CPU、点数；
        layout {kind, length, speed, part, stations}：kind 取 line（工件沿直线经过各位置，length 总长 mm 必填，speed 为 mm/s，填了会算出到达时间）、
        cell（设备围绕一个工位）、none（转盘、机器人等先不画图）；part 为工件名称，如「箱」；
        stations 最多 12 个 {id, name 12 字内, type: sensor 检测 / actuator 执行机构 / station 工位 / exit 出口, at 距起点 mm，仅 line 使用}；
        beats 1–40 个 {id, name 16 字内, station 所在位置 id 或空, see 看到什么, act 做什么, done 怎样算完成, fault 出错怎么办, blocks 功能块名列表，如 ["FB_MotorDol"], note 补充}，
        see / act / done / fault 都是 {text 60 字内, signals 信号名列表}；信号名优先用点表中的准确名称（可带出地址），点表没有的再用逻辑或变量名；
        decisions 最多 20 个 {id, question, why 为什么要定, beats 影响的节拍 id, options 2–4 个 {id, label, detail, recommended}}。
        资料没写清楚或有多种做法时，必须列进 decisions，不要自己假定。
        dry_run=true（默认）只校验并返回信号核对结果。保存已有方案时传 plan（方案 id）和 base（hmi_get_plan 返回的 updated_at），409 时重读后合并。
        不能填写答案、意见或确认状态，这些只由工程师在窗口中操作。问题和选项不变时保留原答案，改了则需重新回答。留有意见的节拍不能删除。"""
        if dry_run:
            return {"dry_run": True, **request(workspace_id, "/check", "POST", plan_data)}
        if plan:
            if not base:
                raise ValueError("修改已有方案须传 base，即 hmi_get_plan 返回的 updated_at")
            return {"dry_run": False, **request(workspace_id, plan_id(plan), "POST", plan_data, base=base)}
        return {"dry_run": False, **request(workspace_id, "", "POST", plan_data)}
