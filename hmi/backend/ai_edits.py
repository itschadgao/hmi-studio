"""Project-scoped AI edit settings and durable preview proposals."""

import json
import time
from uuid import uuid4
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from .models import Project
from .storage import atomic_json, valid_id


class Mode(BaseModel):
    mode: str


class Proposal(BaseModel):
    project: Project
    proposalId: str | None = None


def changes(before, after):
    result = []
    if [p.id for p in before.pages] != [p.id for p in after.pages] and {p.id for p in before.pages} == {
        p.id for p in after.pages
    }:
        result.append({"label": "调整画面顺序"})
    if before.model_dump(exclude={"pages", "variables"}) != after.model_dump(exclude={"pages", "variables"}):
        result.append({"label": "修改工程属性"})
    old_pages = {p.id: p for p in before.pages}
    for page in after.pages:
        old = old_pages.pop(page.id, None)
        if old is None:
            result.append({"pageId": page.id, "label": f"新增画面：{page.name}"})
            continue
        if old.model_dump(exclude={"controls"}) != page.model_dump(exclude={"controls"}):
            result.append({"pageId": page.id, "label": f"修改画面：{page.name}"})
        controls = {c.id: c for c in old.controls}
        if [c.id for c in old.controls] != [c.id for c in page.controls] and controls.keys() == {
            c.id for c in page.controls
        }:
            result.append({"pageId": page.id, "label": f"调整图层顺序：{page.name}"})
        for control in page.controls:
            previous = controls.pop(control.id, None)
            if previous is None or previous != control:
                result.append(
                    {
                        "pageId": page.id,
                        "controlId": control.id,
                        "label": f"{'新增' if previous is None else '修改'}控件：{page.name} / {control.name}",
                    }
                )
        result.extend(
            {"pageId": page.id, "label": f"删除控件：{page.name} / {control.name}"}
            for control in controls.values()
        )
    result.extend({"label": f"删除画面：{page.name}"} for page in old_pages.values())
    if before.variables != after.variables:
        result.append({"label": "修改工程变量"})
    return result


def create_router(active_store, load_project, validate_project, save_project):
    router = APIRouter(prefix="/api/projects/{ident}/ai-edit")

    def path(ident):
        valid_id(ident)
        return active_store().root / "ai-edits" / (ident + ".json")

    def read(ident):
        load_project(ident)
        p = path(ident)
        return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {"mode": "direct", "draft": None}

    @router.get("")
    def get_edit(ident: str, at: int | None = None):
        with active_store().lock:
            state = read(ident)
            timeline = state.pop("timeline", [])
            if at is not None:
                selected = state["mode"] if not timeline else "direct"
                for entry in timeline:
                    if entry["at"] <= at:
                        selected = entry["mode"]
                return {"mode": selected}
            return state

    @router.put("/mode")
    def set_mode(ident: str, body: Mode):
        if body.mode not in ("direct", "preview"):
            raise HTTPException(422, "无效的 AI 编辑模式")
        with active_store().lock:
            state = read(ident)
            if state["mode"] != body.mode:
                history = state.setdefault("timeline", [{"at": 0, "mode": state["mode"]}])
                history.append({"at": time.time_ns() // 1_000_000, "mode": body.mode})
            state["mode"] = body.mode
            atomic_json(path(ident), state)
            return state

    @router.put("/draft")
    def put_draft(ident: str, body: Proposal):
        with active_store().lock:
            state = read(ident)
            current = load_project(ident)
            pending = (state.get("draft") or {}).get("proposalId")
            if pending != body.proposalId:
                if not body.proposalId:
                    raise HTTPException(409, f"这个工程已有待审草案。要替换它，请传 proposal_id={pending}，否则请用户先应用或放弃")
                if not pending:
                    raise HTTPException(409, "待审草案已被应用或放弃。请重新读取工程，不带 proposal_id 再提交")
                raise HTTPException(409, "待审草案已更新，请用 hmi_get_draft 读取新的 proposal_id 后再提交")
            project = body.project
            if project.id != ident:
                raise HTTPException(400, "工程 ID 不匹配")
            if current.revision != project.revision:
                raise HTTPException(409, "工程已更新，预览草稿发生冲突，请重新读取工程")
            validate_project(project)
            state["draft"] = {
                "proposalId": uuid4().hex,
                "baseRevision": project.revision,
                "project": project.model_dump(),
                "changes": changes(current, project),
            }
            atomic_json(path(ident), state)
            return state["draft"]

    @router.put("/direct")
    def put_direct(ident: str, body: Proposal):
        with active_store().lock:
            state = read(ident)
            before = load_project(ident)
            if body.project.id != ident:
                raise HTTPException(400, "工程 ID 不匹配")
            validate_project(body.project)
            result = save_project(ident, body.project)
            state["direct"] = {"baseRevision": before.revision, "changes": changes(before, body.project)}
            atomic_json(path(ident), state)
            return result

    @router.post("/apply")
    def apply_draft(ident: str, proposalId: str):
        with active_store().lock:
            state = read(ident)
            draft = state.get("draft")
            if not draft:
                raise HTTPException(404, "没有待应用的预览草稿")
            if draft.get("proposalId") != proposalId:
                raise HTTPException(409, "预览草稿已更新，请重新读取")
            project = Project.model_validate(draft["project"])
            if load_project(ident).revision != draft["baseRevision"]:
                raise HTTPException(409, "工程已更新，预览草稿发生冲突，请重新生成")
            validate_project(project)
            result = save_project(ident, project)
            state["draft"] = None
            atomic_json(path(ident), state)
            return result

    @router.delete("/draft")
    def discard_draft(ident: str, proposalId: str):
        with active_store().lock:
            state = read(ident)
            if (state.get("draft") or {}).get("proposalId") != proposalId:
                raise HTTPException(409, "预览草稿已更新，请重新读取")
            state["draft"] = None
            atomic_json(path(ident), state)
            return state

    return router
