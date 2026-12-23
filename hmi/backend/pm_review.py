"""Read-only commissioning evidence for one PM selection, never the default workspace."""
from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from . import assemblies, commissioning_review, io_checks, plc, pm_link, sequences, vsims
from .pm_link import Id, ProjectId, Short, _plain
from .workspaces import DIRECTORY


class Selection(BaseModel):
    id: Short
    sequenceId: Short
    updatedAt: str
    sequenceUpdatedAt: str | None
    reportAt: str | None
    assemblyId: Short | None = None
    assemblyRevision: str | None = None


class Snapshot(BaseModel):
    version: int
    projectId: ProjectId
    workspaceId: Id
    linkId: Id
    observedAt: datetime
    plcs: list[dict]
    screens: list[dict]
    simulations: list[Selection] = Field(max_length=128)
    sources: dict[str, str]


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def scope_hash(folder, link, summary=b""):
    # Same canonical order as PM Studio. A summary must be explicitly selected by PM.
    parts = [str(folder).lower(), ",".join(link.plcIds), ",".join(link.screenIds),
             _digest(summary) if summary else ""]
    return _digest("|".join(parts).encode())


def _scope(folder, link, expected):
    if expected == scope_hash(folder, link):
        return None
    path = _plain(folder / pm_link.SUMMARY)
    if path.stat().st_size > 2 << 20:
        raise ValueError
    raw = path.read_bytes()
    if scope_hash(folder, link, raw) != expected:
        raise ValueError
    data = Snapshot.model_validate_json(raw)
    if (data.version != 1 or data.projectId != link.projectId or data.workspaceId != link.workspaceId
            or data.linkId != link.linkId or [p["id"] for p in data.plcs] != link.plcIds
            or [p["id"] for p in data.screens] != link.screenIds
            or len({s.id for s in data.simulations}) != len(data.simulations)):
        raise ValueError
    return data


def _points(base, row):
    project = base / "plc-projects" / row["id"]
    checks = _plain(project / "checks.json")
    files = pm_link._read(checks)["workfiles"] if checks.is_file() else {}
    counts = dict(total=0, open=0, fail=0, skip=0, spare=0, done=0)
    samples = {"fail": [], "open": [], "skip": []}
    tables = sorted(_plain(project / "work").glob("*.points.json"))
    for table in tables:
        wf = json.loads(_plain(table).read_text(encoding="utf-8"))
        points = io_checks.table_rows(wf, files.get(table.name) or {}, {})
        progress = io_checks.progress(points)
        for key in counts:
            counts[key] += progress[key]
        for p in points:
            if p["spare"]:
                continue
            status = p["status"] or "open"
            if status == "pass":
                continue
            group = samples[status]
            if len(group) < 3:
                group.append({"table": table.name, "address": p["address"], "name": p["name"][:80],
                              "description": p["description"][:100], "note": p["note"][:120]})
    return {**row, **counts, "tables": len(tables), "samples": samples}


def _references(base, row, plcs):
    name = row["id"] + ".json"
    path = _plain(base / "projects" / name)
    data = pm_link._read(path if path.is_file() else base / "weintek-projects" / name)
    refs = data.get("plcProjects", [])
    if not isinstance(refs, list):
        raise ValueError
    return {**row, "plcIds": [p for p in plcs if p in refs],
            "outside": sum(p not in plcs for p in refs)}


def _issues(check):
    return {"errors": check["errors"], "warnings": check["warnings"],
            "issues": [{k: str(i[k])[:160] for k in ("level", "kind", "part", "text") if k in i}
                       for i in check["issues"][:3]]}


def _design(config, seq, selection, frame, watch):
    aid = pm_link.assembly_id(config)
    if not aid and not selection.assemblyId:
        return None
    if not aid or aid != selection.assemblyId or not selection.assemblyRevision:
        return {"state": "unverified"}
    try:
        watch(assemblies.root() / (aid + ".json"))
        doc = assemblies.read(aid)
        if doc.id != aid:
            raise ValueError
    except (HTTPException, ValueError, OSError):
        return {"state": "missing", "id": aid}
    result = commissioning_review.assembly_review(doc, config, seq, "", 0, 0)
    result = {"state": "saved" if doc.revision == selection.assemblyRevision else "changed",
              "id": aid, "name": doc.name, "revision": doc.revision, "parts": len(doc.parts),
              "check": _issues(result["check"])}
    if frame and frame.layout and frame.layout.id == aid:
        result["window"] = {"dirty": frame.dirty, "revision": frame.layout.revision,
                            "selectedPartId": frame.selectedPartId, "parts": len(frame.layout.parts)}
    return result


def _simulation(selection, frame, step, watch, detail):
    vid = selection.id
    folder = vsims.vsims_dir() / vid
    for filename in ("vsim.json", "report.json", vsims.scene.FILE_NAME):
        watch(folder / filename)
    config = vsims.get_vsim(vid)
    if config["id"] != vid or config["sequenceId"] != selection.sequenceId:
        return {"id": vid, "state": "relinked", "retest": True, "changed": True}
    sid = selection.sequenceId
    watch(sequences.sequences_dir() / (sid + ".json"))
    seq = vsims._sequence(sid)
    if seq and seq["id"] != sid:
        raise ValueError
    report = vsims.read_report(vid)
    if frame.vsimId != vid or frame.sequenceId != sid:
        frame = None
    steps = {s["id"] for s in (seq or {}).get("steps", [])}
    if step and step not in steps:
        raise HTTPException(422, "请使用已关联逻辑中的步 id")
    if not step and frame and frame.stepId in steps:
        step = frame.stepId
    review = commissioning_review.review(config, seq, report, step)
    version = review["report"]
    scenarios = (report or {}).get("scenarios", [])
    coverage = version.get("coverage", {})
    design = _design(config, seq, selection, frame, watch)
    saved = (config["updatedAt"], (seq or {}).get("updated_at"), version.get("savedAt"))
    changed = (saved != (selection.updatedAt, selection.sequenceUpdatedAt, selection.reportAt)
               or bool(design and design["state"] != "saved"))
    check = _issues(review["check"])
    focused = review["sequence"]
    evidence = {**review["vsim"], "sequenceUpdatedAt": saved[1], "reportAt": saved[2],
                "state": version["state"], "reasons": version.get("reasons", []),
                "reportConfigAt": version.get("configUpdatedAt"), "reportSequenceAt": version.get("sequenceUpdatedAt"),
                "failed": version.get("failedCount", 0), "cases": version.get("scenarioCount", 0),
                "expectedAlarms": sum(s["passed"] and s["outcome"] == "alarm" for s in scenarios),
                "missedSteps": coverage.get("missedSteps", {}).get("count", 0),
                "missedTransitions": coverage.get("missedTransitions", {}).get("count", 0),
                "changed": changed, "check": check, "assembly": design, "sensors": len(review["scene"]["sensors"])}
    if focused:
        evidence.update(stepId=focused["stepId"], sequenceCheck=_issues(focused["check"]),
                        outgoing=focused["outgoing"][:3], transitionCount=focused["transitionCount"])
    if frame:
        evidence["window"] = {"dirty": frame.dirty, "running": frame.running, "stepId": frame.stepId}
    if detail:
        evidence["detail"] = review
    evidence["retest"] = (version["state"] != "current" or not evidence["cases"] or bool(evidence["failed"])
                          or bool(check["errors"]) or not focused or bool(focused["check"]["errors"])
                          or bool(design and (design["state"] != "saved" or design["check"]["errors"])))
    return evidence


def _findings(data):
    rows = []

    def add(subject, evidence, retest, level="warning"):
        rows.append({"subject": subject, "evidence": evidence, "retest": retest, "level": level})

    if data["summaryState"] != "current":
        add("PM 摘要", {"absent": "无有效摘要，仅核对已关联的 PLC 和画面", "stale": "点表、打点、画面或仿真证据已变化"}
            [data["summaryState"]], "在画面工坊核对仿真选择，更新 PM 工程摘要后再联查。")
    if data["window"]["dirty"]:
        add("工作台", "当前模块有编辑稿，未计入保存版结论", "确认编辑稿归属，按需应用并保存后再查。")
    for p in data["plcs"]:
        subject = p["name"] + " · " + p["id"]
        if not p["total"]:
            add(subject, "没有应测 IO", "确认点表已生成，核对备用点划分。")
        if p["fail"]:
            add(subject, f'{p["fail"]} 点不通过', "按表名和地址逐点检查反馈与记录，复测不通过项。", "error")
        if p["open"] or p["skip"]:
            add(subject, f'未测 {p["open"]} 点，跳过 {p["skip"]} 点', "补测未测点，复核跳过原因并留存记录。")
    for s in data["screens"]:
        if s["outside"] or not s["plcIds"]:
            add(f'{s["name"]} · r{s["revision"]}', f'{s["outside"]} 个 PLC 引用未纳入关联' if s["outside"] else "没有引用 PLC",
                "在画面工程检查 PLC 引用，再核对 PM 关联范围。")
    for s in data["simulations"]:
        subject = s.get("name", "仿真") + " · " + s["id"]
        state = s["state"]
        if state in ("unavailable", "relinked"):
            add(subject, "关联逻辑已更换" if state == "relinked" else "仿真不存在或无法核对",
                "在画面工坊核对所选仿真与逻辑，再生成摘要。", "error")
            continue
        if state != "current" or not s["cases"]:
            label = {"stale": "报告过期", "unknown": "报告版本未知", "missing": "未保存报告", "current": "没有测试用例"}
            add(subject, " · ".join([label[state], *s["reasons"]]), "用当前配置与逻辑重新运行基准和故障测试，保存新报告。")
        if s["failed"]:
            add(subject, ("当前" if state == "current" else "历史") + f'报告有 {s["failed"]} 项失败',
                "按失败用例复现，检查等待条件、输入反馈与超时设置。", "error" if state == "current" else "warning")
        if s["missedSteps"] or s["missedTransitions"]:
            add(subject, f'报告未覆盖 {s["missedSteps"]} 步、{s["missedTransitions"]} 条转移', "核对未覆盖编号，补充场景后再检查覆盖率。")
        design = s["assembly"] or {}
        if design and design["state"] != "saved":
            add(subject, "3D 场景来源未确认、源文件缺失或保存修订已变化", "在工站的「搭建」核对 3D 场景是否已使用，重新保存仿真并更新摘要。")
        for label, check in [("3D 场景", design.get("check")), ("仿真", s["check"]), ("逻辑", s.get("sequenceCheck"))]:
            if check and check["issues"]:
                item = check["issues"][0]
                add(subject, f'{label}校验有 {check["errors"]} 个错误、{check["warnings"]} 个提醒。' + item.get("text", ""),
                    "核对部件绑定、传感器写入和转移条件，重新校验后复测。", "error" if check["errors"] else "warning")
    return sorted(rows, key=lambda r: r["level"] != "error")


def _stamp(path):
    path = _plain(path)
    if not path.exists():
        return None
    stat = path.stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns


def create_router(catalog, snapshot):
    router = APIRouter()

    @router.get("/pm-review")
    def review(request: Request, targetWorkspace: Id, projectId: ProjectId, linkId: Id,
               scopeHash: Annotated[str, Query(pattern="^[0-9a-f]{64}$")],
               vsim: Short | None = None, step: Annotated[str, Query(pattern="^[A-Za-z0-9_-]{0,32}$")] = ""):
        # targetWorkspace bypasses automatic store creation. Never switch or initialize a workspace here.
        instance = request.headers.get("x-hmistudio-instance")
        if instance and instance != os.environ.get("HMI_STUDIO_INSTANCE"):
            raise HTTPException(409, "应用实例已变更，请重新核对")
        frame, at = snapshot()
        target = dict(projectId=projectId, workspaceId=targetWorkspace, linkId=linkId, scopeHash=scopeHash)

        def response(current, stamp, status, reason=""):
            window = {"workspaceId": current.workspaceId, "module": current.module} if current else {}
            return {"target": target, "window": {**window, "observedAt": stamp}, "status": status,
                    "reason": reason, "checkedAt": datetime.now().astimezone().isoformat(timespec="seconds")}

        if not frame:
            return response(None, at, "unbound", "没有有效的工作台快照，请回到画面工坊后重新联查。")
        if frame.workspaceId != targetWorkspace:
            return response(frame, at, "mismatch", "当前工作区与 PM 工程不一致，已停止联查。请手动核对工作区。")
        watched = {}

        def watch(path):
            watched[path] = _stamp(path)

        try:
            folder, link, _ = pm_link._resolve(catalog, targetWorkspace)
            if projectId != link.projectId or linkId != link.linkId:
                raise ValueError
            summary = _scope(folder, link, scopeHash)
            selected = summary.simulations if summary else []
            if vsim:
                selected = [s for s in selected if s.id == vsim]
                if not selected:
                    raise HTTPException(422, "仿真未列入本次工程摘要")
            elif step:
                raise HTTPException(422, "指定步时必须指定摘要内的仿真")
            sources = pm_link._sources(folder, link)
            base = folder / DIRECTORY
            plcs, screens = pm_link._selected(folder, link)
            points = [_points(base, row) for row in plcs]
            refs = [_references(base, row, link.plcIds) for row in screens]
            sims = []
            for selection in selected:
                try:
                    with plc.automation_scope(base):
                        sims.append(_simulation(selection, frame, step, watch, bool(vsim)))
                except (HTTPException, ValueError, KeyError, TypeError, OSError, AttributeError, IndexError) as exc:
                    if isinstance(exc, HTTPException) and exc.status_code == 422 and step:
                        raise
                    sims.append({"id": selection.id, "state": "unavailable", "changed": True, "retest": True})
            if (pm_link._resolve(catalog, targetWorkspace)[:2] != (folder, link)
                    or _scope(folder, link, scopeHash) != summary or pm_link._sources(folder, link) != sources
                    or any(_stamp(p) != stamp for p, stamp in watched.items())):
                raise ValueError
        except (HTTPException, ValueError, KeyError, TypeError, OSError, AttributeError, IndexError) as exc:
            if isinstance(exc, HTTPException) and exc.status_code == 422:
                raise
            return response(*snapshot(), "changed", "工程身份、关联范围、摘要或源文件无法核对。请刷新 PM 工程后重试。")
        latest, stamp = snapshot()
        if latest != frame:
            return response(latest, stamp, "changed", "核对期间工作台发生变化，请重新联查。")
        result = response(frame, stamp, "matched")
        result["window"].update(dirty=frame.dirty, running=frame.running, tab=frame.tab)
        stale = bool(summary and summary.sources != sources) or any(s["changed"] for s in sims)
        result.update(plcs=points, screens=refs, simulations=sims,
                      summaryState=("stale" if stale else "current") if summary else "absent",
                      observedAt=summary.observedAt.isoformat() if summary else None,
                      basis="已保存文件与最新报告。编辑稿未参与校验，未启动仿真。", focused=bool(vsim))
        result["findings"] = _findings(result)
        return result

    return router
