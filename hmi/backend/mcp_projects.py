"""Offline, versioned HMI edits and recovery through the desktop gateway."""
import json
from typing import Any, Literal
from urllib.parse import urlencode
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError

from . import agent_history as history
from .ai_edits import changes
from .models import Project
from .pm_link import _plain
from .storage import Conflict, valid_id

Scope = Literal["hmi", "assembly", "device-registry", "project-variables", "line"]


class Commit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(gt=0, strict=True)
    dry_run: StrictBool = True
    project: Project | None = None
    historyId: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    edits: list[dict[str, Any]] | None = Field(default=None, min_length=1, max_length=500)


def require_retained(before: Project, after: Project):
    if before.id != after.id or before.nativeSource != after.nativeSource or before.platform_id != after.platform_id:
        raise HTTPException(422, "不能改变工程编号、平台或原工程关联")
    old = {p.id: {c.id for c in p.controls} for p in before.pages}
    new = {p.id: {c.id for c in p.controls} for p in after.pages}
    if (not old.keys() <= new.keys() or any(not controls <= new[key] for key, controls in old.items())
            or not {v.id for v in before.variables} <= {v.id for v in after.variables}
            or not set(before.plcProjects) <= set(after.plcProjects)):
        raise HTTPException(409, "涉及移除画面、控件、变量或 PLC 关联，请提交草案并在窗口确认")


def patch(before, edits):
    base = before.model_dump()

    def find(rows, ident):
        row = next((row for row in rows if row["id"] == ident), None)
        if row is None:
            raise HTTPException(422, "找不到指定画面或对象，请核对 ID")
        return row

    for change in edits:
        target, fields = change.get("target"), change.get("fields")
        if (set(change) - {"target", "page", "id", "fields", "add"} or type(change.get("add", False)) is not bool
                or not isinstance(fields, dict) or not fields or "id" in fields):
            raise HTTPException(422, "批量编辑需要明确目标和 fields，id 单独指定")
        if target == "project":
            if change.keys() - {"target", "fields"} or fields.keys() - {"name", "design", "screen"}:
                raise HTTPException(422, "工程属性仅允许编辑 name、design 和 screen")
            base.update(fields)
            continue
        if target not in ("control", "page", "variable") or not isinstance(change.get("id"), str):
            raise HTTPException(422, "仅支持按编号编辑页面、控件或变量")
        if target == "control":
            rows = find(base["pages"], change.get("page"))["controls"]
        else:
            if "page" in change or target == "page" and "controls" in fields and not change.get("add"):
                raise HTTPException(422, "请单独指定要修改的控件")
            rows = base["pages" if target == "page" else "variables"]
        if change.get("add"):
            if any(row["id"] == change["id"] for row in rows):
                raise HTTPException(409, "对象已存在")
            rows.append({"id": change["id"], **({"controls": []} if target == "page" else {}), **fields})
        else:
            find(rows, change["id"]).update(fields)
    return base


def create_router(active_store, load_project, validate_project, guard):
    router = APIRouter(prefix="/api/agent")

    @router.get("/history")
    def versions(workspaceId: str, kind: Scope, identity: str, offset: int = Query(0, ge=0),
                 limit: int = Query(20, ge=1, le=100), entry: str | None = None, part: int = Query(0, ge=0)):
        try:
            if entry is not None:
                row = history.read(workspaceId, kind, identity, entry)
                raw = json.dumps(row["payload"], ensure_ascii=False, separators=(",", ":"))
                if len(raw) <= 120_000 and part == 0:
                    return row
                start = part * 120_000
                if start >= len(raw):
                    raise HTTPException(422, "历史片段编号超出范围")
                return {**{k: v for k, v in row.items() if k != "payload"}, "part": part,
                        "parts": (len(raw) + 119_999) // 120_000, "jsonText": raw[start:start+120_000]}
            return history.entries(workspaceId, kind, identity, offset, limit)
        except ValueError as exc:
            raise HTTPException(422, "请核对历史对象标识") from exc

    @router.post("/projects/{ident}/commit")
    def commit(ident: str, body: Commit, workspaceId: str):
        if sum(p is not None for p in (body.project, body.historyId, body.edits)) != 1:
            raise HTTPException(422, "只能指定工程、编辑列表、历史副本中的一项")
        store = active_store()
        with store.lock:
            try:
                _plain(store.path_for(ident))
                _plain(store.path_for(ident, "weintek-ebpro"))
            except ValueError as exc:
                raise HTTPException(422, "无效工程编号") from exc
            current = load_project(ident)
            if body.revision != current.revision:
                raise HTTPException(409, "工程修订已变化，请重新读取")
            try:
                if body.project is not None:
                    after = body.project
                elif body.historyId:
                    row = history.read(workspaceId, "hmi", ident, body.historyId)
                    after = Project.model_validate({**row["payload"], "revision": current.revision})
                else:
                    after = Project.model_validate(patch(current, body.edits))
            except ValidationError as exc:
                raise HTTPException(422, exc.errors(include_input=False, include_url=False, include_context=False)[:20]) from exc
            if after.revision != current.revision:
                raise HTTPException(409, "不能使用其他版本的工程覆盖当前工程")
            require_retained(current, after)
            validation = validate_project(after)
            diff = changes(current, after)
            result = {"id": ident, "workspaceId": workspaceId, "revision": current.revision, "dry_run": body.dry_run,
                      "changeCount": len(diff), "changes": diff[:100], "validation": validation, "saved": False}
            if body.dry_run or not diff:
                return result
            guard(workspaceId, current, store)
            snapshot = history.archive(workspaceId, "hmi", ident, current.model_dump(mode="json"))
            try:
                # Never fan out an agent commit to a native editor or a PLC.
                saved = store.save(after, notify=False)
            except Conflict as exc:
                raise HTTPException(409, str(exc)) from exc
            return {**result, "saved": True, "revision": saved.revision, "historyId": snapshot}

    return router


def register(tool, client):
    def endpoint(workspace_id, path, **params):
        if workspace_id != "local":
            valid_id(workspace_id)
        return "/agent/" + path + "?" + urlencode(dict(workspaceId=workspace_id, **params))

    def save(workspace_id, project_id, revision, dry_run, **values):
        path = endpoint(workspace_id, "projects/" + valid_id(project_id) + "/commit")
        return client.request(path, "POST", dict(revision=revision, dry_run=dry_run, **values))

    @tool(read_only=False)
    def hmi_commit_project(workspace_id: str, project: Project, dry_run: bool = True) -> dict[str, Any]:
        """直接保存修改后的画面工程。写入（dry_run=false）要求桌面窗口正打开该工程所在的项目，且没有未保存的修改，否则改用 hmi_propose_project 提交草案。读取工程后原样保留 id、revision 和原有对象 ID。默认检查，dry_run=false 对当前项目直接保存并返回 historyId。删除须改用草案在窗口确认。"""
        return save(workspace_id, project.id, project.revision, dry_run, project=project.model_dump())

    @tool(read_only=False)
    def hmi_edit_objects(workspace_id: str, project_id: str, revision: int, edits: list[dict[str, Any]],
                         dry_run: bool = True) -> dict[str, Any]:
        """一次编辑 1–500 项，整批校验并保存一个修订。写入（dry_run=false）要求桌面窗口正打开该工程所在的项目，且没有未保存的修改。例 [{"target":"control","page":"main","id":"temp","fields":{"x":50}}]。
        target 为 project（仅 name/design/screen）、page、variable 或 control。除 project 必填 id，控件指定 page。
        新增用 add=true 并提供完整字段。action 等嵌套字段整项替换，须写全其中的子字段。dry_run=false 执行并留历史。"""
        return save(workspace_id, project_id, revision, dry_run, edits=edits)

    @tool()
    def hmi_agent_history(workspace_id: str, kind: Scope, identity: str, entry: str = "",
                          offset: int = 0, limit: int = 20, part: int = 0) -> dict[str, Any]:
        """按项目列出 Agent 改写前的历史，传 entry 读取副本。大副本按 part 从 0 开始依序拼接 parts 个 jsonText。kind/identity 为 hmi/工程ID、assembly/装配ID、project-variables/definitions、device-registry/registry 或 line/plan。"""
        return client.request(endpoint(workspace_id, "history", kind=kind, identity=identity, offset=offset, limit=limit, part=part,
                                       **({"entry": valid_id(entry)} if entry else {})))

    @tool(read_only=False)
    def hmi_restore_project(workspace_id: str, project_id: str, revision: int, history_id: str,
                             dry_run: bool = True) -> dict[str, Any]:
        """指定当前修订和当前工程的 historyId 恢复到一个新修订，执行前再次留历史。若涉及删除，读取副本后改为提交草案由窗口确认。"""
        return save(workspace_id, project_id, revision, dry_run, historyId=valid_id(history_id))
