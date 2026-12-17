"""IO commissioning check sheets: point-by-point test results for a PLC project's point tables.

Results live beside the project in checks.json, keyed by point table and by address, so a re-imported table keeps the
results of points that stayed where they were; a point that moved has to be tested again. Writing results is a window
action (the MCP client only reads progress and open points); the Excel record is written next to the table's exports.
"""
from __future__ import annotations

import json
import threading
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import plc
from . import plc_insight as insight

FILE = "checks.json"
STATUSES = ("pass", "fail", "skip")
STATUS_TEXT = {"pass": "通过", "fail": "不通过", "skip": "跳过", "": "未测"}
METHOD = {
    "DI": "触发现场元件（按钮、开关、传感器），确认 PLC 输入点亮",
    "DO": "在 PLC 强制输出，确认现场执行元件动作（指示灯、继电器、阀）",
    "AI": "加 4 / 12 / 20 mA 或现场实际值，核对 PLC 中的工程量",
    "AO": "输出 0 / 50 / 100%，在现场测量或观察执行机构",
}
SPARE_METHOD = "备用点，确认未接线或已做好标识"
MAX_TEXT = 200

router = APIRouter(prefix="/api/plc", dependencies=[Depends(plc.ready)])
lock = threading.Lock()


def key_of(point: dict[str, Any]) -> str:
    """Address key that survives a re-import: area, byte, bit and width; points without an address fall back to their id."""
    a = point.get("address") or {}
    if a.get("area") is None or a.get("byte") is None:
        return "id:" + str(point.get("id"))
    return f"{a['area']}:{a['byte']}:{'' if a.get('bit') is None else a['bit']}:{a.get('width') or ''}"


def read(pid: str) -> dict[str, Any]:
    path = plc.project_dir(pid) / FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    data.setdefault("tester", "")
    data.setdefault("workfiles", {})
    return data


def write(pid: str, data: dict[str, Any]) -> None:
    folder = plc.project_dir(pid)
    tmp = folder / (FILE + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(folder / FILE)


def method_of(point: dict[str, Any]) -> str:
    return SPARE_METHOD if point.get("spare") else METHOD.get(point.get("signal") or "", "按点位含义确认现场动作")


def rows(pid: str, name: str, data: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Every point of a table in address order, with what the sheet needs: where it is, how to test it, its result."""
    records = ((data or read(pid))["workfiles"].get(name) or {})
    return table_rows(insight.load(pid, name), records, insight.term_categories())


def table_rows(wf: dict, records: dict, categories: dict) -> list[dict[str, Any]]:
    """Join one saved table with its records, without opening a store or initializing rules."""
    roles = insight.role_keys(wf)
    points = sorted(wf.get("points") or [], key=lambda p: insight.address_key(p.get("address")))
    # Two points on one address are a table error; each still gets its own result, told apart by its id.
    used = Counter(key_of(p) for p in points)
    out = []
    for point in points:
        item = insight.view(point, roles, categories)
        key = key_of(point)
        duplicate = used[key] > 1
        if duplicate:
            key = f"{key}#{point.get('id')}"
        record = records.get(key) or {}
        out.append({
            "key": key, "id": item["id"], "address": item["address"], "signal": item["signal"], "name": item["name"],
            "description": item["description"], "spare": item["spare"], "device": item["device"],
            "cabinet": item.get("cabinet", ""), "module": item.get("module", ""), "method": method_of(point), "duplicate": duplicate,
            "status": record.get("status", ""), "value": record.get("value", ""), "note": record.get("note", ""),
            "at": record.get("at", ""), "by": record.get("by", ""),
        })
    return out


def progress(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Counts over the points that need testing; spares are counted apart and never hold the sheet back."""
    live = [i for i in items if not i["spare"]]
    counts = Counter(i["status"] or "open" for i in live)
    by_signal = {}
    for signal in insight.SIGNALS:
        part = [i for i in live if i["signal"] == signal]
        if part:
            c = Counter(i["status"] or "open" for i in part)
            by_signal[signal] = {"total": len(part), "pass": c["pass"], "fail": c["fail"], "skip": c["skip"], "open": c["open"]}
    done = counts["pass"] + counts["fail"] + counts["skip"]
    return {"total": len(live), "pass": counts["pass"], "fail": counts["fail"], "skip": counts["skip"], "open": counts["open"],
            "done": done, "percent": round(done / len(live) * 100, 1) if live else 0.0, "spare": len(items) - len(live),
            "by_signal": by_signal}


def summary(pid: str) -> dict[str, Any]:
    data = read(pid)
    tables = []
    for name in insight.workfile_names(pid):
        try:
            tables.append({"workfile": name, **progress(rows(pid, name, data))})
        except (OSError, ValueError):
            continue
    return {"tester": data["tester"], "workfiles": tables}


# ---------------------------------------------------------------- routes


class Record(BaseModel):
    key: str = Field(min_length=1, max_length=128)
    status: Literal["pass", "fail", "skip", ""] | None = None
    value: str | None = Field(default=None, max_length=MAX_TEXT)
    note: str | None = Field(default=None, max_length=MAX_TEXT)


class ChecksBody(BaseModel):
    workfile: str | None = None
    records: list[Record] = Field(default_factory=list, max_length=5000)
    tester: str | None = Field(default=None, max_length=40)


class ExportBody(BaseModel):
    workfile: str


@router.get("/projects/{pid}/checks")
def get_checks(pid: str, workfile: str | None = None):
    if not workfile:
        return summary(pid)
    plc.workfile_path(pid, workfile)
    data = read(pid)
    items = rows(pid, workfile, data)
    return {"workfile": workfile, "tester": data["tester"], "progress": progress(items), "points": items}


@router.post("/projects/{pid}/checks")
def save_checks(pid: str, body: ChecksBody):
    with lock:
        data = read(pid)
        if body.tester is not None:
            data["tester"] = body.tester.strip()
        if body.records:
            if not body.workfile:
                raise HTTPException(400, "保存结果时须指明点表")
            plc.workfile_path(pid, body.workfile)
            known = {i["key"] for i in rows(pid, body.workfile, data)}
            records = data["workfiles"].setdefault(body.workfile, {})
            stamp = plc.now()
            for r in body.records:
                if r.key not in known:
                    raise HTTPException(400, f"点表中没有地址键为 {r.key} 的点，请刷新后再试")
                current = dict(records.get(r.key) or {})
                if r.status is not None:
                    current["status"] = r.status
                if r.value is not None:
                    current["value"] = r.value.strip()
                if r.note is not None:
                    current["note"] = r.note.strip()
                if not current.get("status") and not current.get("value") and not current.get("note"):
                    records.pop(r.key, None)
                    continue
                current["at"] = stamp
                current["by"] = data["tester"]
                records[r.key] = current
        data["updated_at"] = plc.now()
        write(pid, data)
    if body.workfile:
        items = rows(pid, body.workfile)
        return {"workfile": body.workfile, "progress": progress(items),
                "points": [i for i in items if i["key"] in {r.key for r in body.records}]}
    return {"tester": data["tester"]}


@router.post("/projects/{pid}/checks/export")
def export_checks(pid: str, body: ExportBody):
    plc.workfile_path(pid, body.workfile)
    project = plc.read_project(plc.project_dir(pid))
    data = read(pid)
    items = rows(pid, body.workfile, data)
    stem = body.workfile[: -len(plc.SUFFIX)]
    folder = plc.tables_dir(pid, body.workfile)
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{stem}-IO打点记录-{datetime.now().strftime('%Y%m%d-%H%M')}.xlsx"
    workbook(project, stem, data["tester"], items).save(target)
    return {"file": str(target), "folder": str(folder)}


def workbook(project: dict[str, Any], table: str, tester: str, items: list[dict[str, Any]]):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    p = progress(items)
    wb = Workbook()
    ws = wb.active
    ws.title = "IO打点记录"
    bold = Font(bold=True)
    ws.append([f"IO 打点调试记录 · {project.get('name', '')}"])
    ws["A1"].font = Font(bold=True, size=14)
    meta = [
        ("点表", table), ("CPU", project.get("cpu", "")), ("调试人", tester),
        ("导出时间", datetime.now().strftime("%Y-%m-%d %H:%M")),
        ("进度", f"共 {p['total']} 点：通过 {p['pass']}，不通过 {p['fail']}，跳过 {p['skip']}，未测 {p['open']}；完成 {p['percent']}%"
                 + (f"；另有备用 {p['spare']} 点" if p["spare"] else "")),
    ]
    for label, value in meta:
        ws.append([label, value])
        ws.cell(ws.max_row, 1).font = bold
    ws.append([])
    has = {role: any(i[role] for i in items) for role in ("cabinet", "module")}
    columns = [("序号", 6)] + ([("柜号", 10)] if has["cabinet"] else []) + ([("模块", 10)] if has["module"] else []) + [
        ("地址", 10), ("信号", 6), ("名称", 22), ("描述", 28), ("测试方法", 40), ("结果", 8), ("实测值", 14), ("备注", 24),
        ("测试时间", 18), ("测试人", 10)]
    head = ws.max_row + 1
    ws.append([c for c, _ in columns])
    thin = Side(style="thin", color="BFBFBF")
    fills = {"pass": PatternFill("solid", fgColor="E2F0D9"), "fail": PatternFill("solid", fgColor="F8D7DA"),
             "skip": PatternFill("solid", fgColor="EDEDED")}
    for cell in ws[head]:
        cell.font = bold
        cell.fill = PatternFill("solid", fgColor="DDEBF7")
    for n, i in enumerate(items, 1):
        status = "备用" if i["spare"] and not i["status"] else STATUS_TEXT[i["status"]]
        at = i["at"][:16].replace("T", " ") if i["at"] else ""
        ws.append([n] + ([i["cabinet"]] if has["cabinet"] else []) + ([i["module"]] if has["module"] else []) + [
            i["address"], i["signal"] or "", i["name"], i["description"], i["method"], status, i["value"], i["note"], at, i["by"]])
        if i["status"] in fills:
            ws.cell(ws.max_row, len(columns) - 4).fill = fills[i["status"]]
    for row in ws.iter_rows(min_row=head, max_row=ws.max_row):
        for cell in row:
            cell.border = Border(top=thin, bottom=thin, left=thin, right=thin)
            cell.alignment = Alignment(vertical="center", wrap_text=True)
    for index, (_, width) in enumerate(columns, 1):
        ws.column_dimensions[get_column_letter(index)].width = width
    ws.freeze_panes = ws.cell(head + 1, 1)
    ws.auto_filter.ref = f"A{head}:{get_column_letter(len(columns))}{ws.max_row}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = f"{head}:{head}"
    return wb
