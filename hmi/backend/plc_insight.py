"""Read-only views of a PLC project for planning before programming.

An agent connected through MCP uses these to understand a project: one overview call, point queries with filters
and paging, compact tables, and an IO analysis (address use, module occupancy, spares and consistency checks).
Everything here only reads the workfiles; counting and checking are done here so the agent can explain the result.
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable

from fastapi import APIRouter, Depends, HTTPException

from . import frameworks as frameworks_module, plc

SIGNALS = ("DI", "DO", "AI", "AO")
# The area a signal type normally sits in, and whether it is a bit or a word.
EXPECTED_AREA = {"DI": ("I", "V"), "DO": ("Q", "V"), "AI": ("I", "AI", "V"), "AO": ("Q", "AQ", "V")}
ROLES = ("cabinet", "module", "channel", "comment")
TABLE_COLUMNS = ("id", "signal", "address", "name", "description", "data_type", "spare", "name_status", "device",
                 "cabinet", "module", "channel", "comment", "issues")
MAX_LIMIT = 500
MAX_LISTED = 20

router = APIRouter(prefix="/api/plc", dependencies=[Depends(plc.ready)])


# ---------------------------------------------------------------- reading


def load(pid: str, name: str) -> dict[str, Any]:
    return json.loads(plc.workfile_path(pid, name).read_text(encoding="utf-8"))


def workfile_names(pid: str) -> list[str]:
    return sorted(p.name for p in plc.work_dir(pid).glob("*" + plc.SUFFIX))


def column_index(letter: str) -> int:
    n = 0
    for ch in letter.upper():
        if not "A" <= ch <= "Z":
            return -1
        n = n * 26 + ord(ch) - 64
    return n - 1


def role_keys(workfile: dict[str, Any]) -> dict[str, str]:
    """Original column headers of the cabinet, module, channel and comment roles.

    Points keep every original column in `raw`, in sheet column order; the confirmed mapping says which column
    letter plays which role.
    """
    sheets = (workfile.get("mapping") or {}).get("sheets") or []
    points = workfile.get("points") or []
    if not sheets or not points:
        return {}
    headers = list((points[0].get("raw") or {}).keys())
    found = {}
    for role in ROLES:
        letter = (sheets[0].get("columns") or {}).get(role)
        index = column_index(letter) if isinstance(letter, str) else -1
        if 0 <= index < len(headers):
            found[role] = headers[index]
    return found


def term_categories() -> dict[str, str]:
    """Dictionary abbreviation → category (设备, 动作, 状态 …)."""
    with plc.lock:
        rules = plc.api.get_rules(plc.RULES)
    return {t.get("abbr", ""): t.get("category", "") for t in rules.get("raw_terms", [])}


def split_point(point: dict[str, Any], categories: dict[str, str]) -> tuple[str, list[str], str]:
    """Split a point's description terms into its device, the remaining function terms and the device noun.

    "1#泵就绪" → ("Pmp1", ["Rdy"], "Pmp"); "1#搅拌电机停止" → ("Mix1_Mtr", ["Stop"], "Mtr"). Numbers attach to the
    term after them (编号在设备后). Points without a device term have no device and keep all terms as functions.
    """
    parts: list[str] = []
    plain: list[str] = []
    last_device = -1
    number = ""
    for token in point.get("tokens") or []:
        kind, en = token.get("kind"), (token.get("en") or "").strip()
        if kind == "number":
            if parts and not number and last_device == len(parts) - 1:
                parts[-1] += en
            else:
                number += en
            continue
        if kind not in ("term", "latin") or not en:
            continue
        parts.append(en + number)
        plain.append(en)
        number = ""
        if categories.get(en) == "设备":
            last_device = len(parts) - 1
    if last_device < 0:
        return "", plain, ""
    return "_".join(parts[: last_device + 1]), plain[last_device + 1:], plain[last_device]


def device_of(point: dict[str, Any], categories: dict[str, str]) -> str:
    """The device a point belongs to (see split_point)."""
    return split_point(point, categories)[0]


def address_text(point: dict[str, Any]) -> str:
    return ((point.get("address") or {}).get("raw") or "").strip()


def address_key(address: dict[str, Any] | None) -> tuple:
    if not address:
        return ("~", 0, 0, 0)
    return (address.get("area") or "~", int(address.get("byte") or 0),
            -1 if address.get("bit") is None else int(address["bit"]), {"X": 0, "B": 1, "W": 2, "D": 3}.get(address.get("width"), 4))


def parse_bound(text: str | None) -> dict[str, Any] | None:
    if not text:
        return None
    from plc_kernel.address import parse_address
    parsed = parse_address(text)
    if parsed is None:
        raise HTTPException(400, f"地址“{text}”无法识别，示例：I0.0、%IX10.0、IW64、AIW16")
    return parsed.to_dict()


def view(point: dict[str, Any], roles: dict[str, str], categories: dict[str, str], raw: bool = False) -> dict[str, Any]:
    original = point.get("raw") or {}
    item = {
        "id": point.get("id"), "signal": point.get("signal"), "address": address_text(point),
        "data_type": point.get("data_type"), "description": point.get("description") or "",
        "name": point.get("name") or "", "name_status": point.get("name_status"), "spare": bool(point.get("spare")),
        "device": device_of(point, categories),
        "issues": [i.get("message") for i in point.get("issues") or []],
    }
    for role, header in roles.items():
        value = original.get(header)
        item[role] = "" if value is None else str(value).strip()
    if raw:
        item["raw"] = {k: v for k, v in original.items() if v is not None}
    return item


def has_problem(point: dict[str, Any]) -> bool:
    return point.get("name_status") == "pending" or not point.get("name") or bool(point.get("issues"))


def select(workfile: dict[str, Any], roles: dict[str, str], categories: dict[str, str], *, signal: str | None = None,
           address_from: str | None = None, address_to: str | None = None, keyword: str | None = None,
           device: str | None = None, cabinet: str | None = None, module: str | None = None,
           spare: bool | None = None, problems: bool = False) -> list[dict[str, Any]]:
    wanted = {s.strip().upper() for s in (signal or "").split(",") if s.strip()}
    low, high = parse_bound(address_from), parse_bound(address_to)
    words = [w.lower() for w in (keyword or "").split() if w]
    found = []
    for point in workfile.get("points") or []:
        if wanted and (point.get("signal") or "") not in wanted:
            continue
        if spare is not None and bool(point.get("spare")) != spare:
            continue
        if problems and not has_problem(point):
            continue
        key = address_key(point.get("address"))
        if low and (key[0] != low.get("area") or key[:3] < address_key(low)[:3]):
            continue
        if high and (key[0] != high.get("area") or key[:3] > address_key(high)[:3]):
            continue
        item = view(point, roles, categories)
        if words:
            text = " ".join(str(item.get(k, "")) for k in ("description", "name", "address", "comment")).lower()
            if not all(w in text for w in words):
                continue
        if device and item["device"].lower() != device.lower():
            continue
        if cabinet and item.get("cabinet", "") != cabinet:
            continue
        if module and item.get("module", "") != module:
            continue
        found.append(point)
    return found


# ---------------------------------------------------------------- overview


def workfile_summary(name: str, workfile: dict[str, Any], roles: dict[str, str]) -> dict[str, Any]:
    points = workfile.get("points") or []
    by_signal = {s: {"total": 0, "spare": 0} for s in SIGNALS}
    other = 0
    for p in points:
        entry = by_signal.get(p.get("signal") or "")
        if entry is None:
            other += 1
            continue
        entry["total"] += 1
        entry["spare"] += 1 if p.get("spare") else 0
    levels = Counter(i.get("level") for p in points for i in p.get("issues") or [])
    source = workfile.get("source") or {}
    history = workfile.get("history") or []
    return {
        "name": name, "source_file": Path(source.get("path") or "").name, "points": len(points),
        "signals": by_signal, "unknown_signal": other,
        "pending_names": sum(1 for p in points if p.get("name_status") == "pending" or not p.get("name")),
        "errors": levels.get("error", 0), "warnings": levels.get("warning", 0),
        "pending_terms": len(workfile.get("pending_terms") or []),
        "columns": roles, "updated_at": history[-1].get("time") if history else "",
    }


def next_steps(workfiles: list[dict[str, Any]], frameworks: list[dict[str, Any]], platform: str = "") -> list[str]:
    steps = []
    if not workfiles:
        return ["工程还没有点表：请在 HMI Studio 的 PLC 工程中导入 Excel / CSV 点表，再继续分析。"]
    for w in workfiles:
        if w["errors"]:
            steps.append(f"{w['name']} 有 {w['errors']} 个错误：用 plc_query_points(problems_only=true) 查看，用 plc_analyze_io 看地址问题。")
        if w["pending_names"]:
            steps.append(f"{w['name']} 有 {w['pending_names']} 个点待命名，缺 {w['pending_terms']} 个词条：用 plc_get_workfile 的 pending_terms 补词典（plc_add_terms）或直接 plc_set_names。")
    steps.append("用 plc_analyze_io 查看 IO 分布、模块余量、备用点和一致性问题。")
    if platform == plc.SMART:
        steps.append("用 plc_points_table 通读点表，按设备整理实施方案。S7-200 SMART 不支持 SCL 和 ST，没有功能块库和程序框架；点表用 plc_export 导出 s7_200_smart 符号表。")
        return steps
    steps.append("用 plc_points_table 通读点表，按设备整理实施方案；可用功能块见 plc_list_blocks，程序结构模板见 plc_list_templates。")
    if not frameworks:
        steps.append("尚未生成程序框架；确定设备和功能块后可用 plc_generate_framework(dry_run=true) 预览结构。")
    return steps


@router.get("/projects/{pid}/overview")
def overview(pid: str):
    folder = plc.project_dir(pid)
    data = plc.read_project(folder)
    workfiles = []
    for name in workfile_names(pid):
        try:
            wf = load(pid, name)
        except (OSError, ValueError):
            continue
        workfiles.append(workfile_summary(name, wf, role_keys(wf)))
    frameworks = [{k: f.get(k) for k in ("template", "template_name", "platform", "values", "folder", "files", "blocks", "created_at")}
                  for f in frameworks_module.frameworks_of(pid, data)]
    totals = {s: sum(w["signals"][s]["total"] for w in workfiles) for s in SIGNALS}
    return {
        "project": {k: data.get(k, "") for k in ("id", "name", "platform", "platform_version", "cpu", "address", "station",
                                                 "description", "created_at", "updated_at")},
        "folder": str(folder),
        "totals": {"points": sum(w["points"] for w in workfiles), **totals,
                   "spare": sum(w["signals"][s]["spare"] for w in workfiles for s in SIGNALS)},
        "workfiles": workfiles,
        "hmi_projects": plc.linked_hmi_projects(pid),
        "frameworks": frameworks,
        "next_steps": next_steps(workfiles, frameworks, data.get("platform", "")),
    }


# ---------------------------------------------------------------- points


def filters(signal: str | None, address_from: str | None, address_to: str | None, keyword: str | None,
            device: str | None, cabinet: str | None, module: str | None, spare: bool | None, problems: bool):
    return dict(signal=signal, address_from=address_from, address_to=address_to, keyword=keyword, device=device,
                cabinet=cabinet, module=module, spare=spare, problems=problems)


@router.get("/projects/{pid}/workfiles/{name}/points")
def points(pid: str, name: str, signal: str | None = None, address_from: str | None = None, address_to: str | None = None,
           keyword: str | None = None, device: str | None = None, cabinet: str | None = None, module: str | None = None,
           spare: bool | None = None, problems: bool = False, raw: bool = False, offset: int = 0, limit: int = 100):
    if offset < 0 or not 1 <= limit <= MAX_LIMIT:
        raise HTTPException(400, f"offset 不能为负，limit 应在 1–{MAX_LIMIT} 之间")
    wf = load(pid, name)
    roles, categories = role_keys(wf), term_categories()
    found = select(wf, roles, categories, **filters(signal, address_from, address_to, keyword, device, cabinet, module, spare, problems))
    page = found[offset: offset + limit]
    return {"name": name, "total": len(wf.get("points") or []), "matched": len(found), "offset": offset,
            "returned": len(page), "next_offset": offset + len(page) if offset + len(page) < len(found) else None,
            "columns": roles, "points": [view(p, roles, categories, raw) for p in page]}


def cell(value: Any) -> str:
    if isinstance(value, list):
        return "；".join(str(v) for v in value)
    if isinstance(value, bool):
        return "是" if value else ""
    return "" if value is None else str(value)


@router.get("/projects/{pid}/workfiles/{name}/table")
def table(pid: str, name: str, columns: str = "id,signal,address,name,description,device", format: str = "markdown",
          signal: str | None = None, address_from: str | None = None, address_to: str | None = None,
          keyword: str | None = None, device: str | None = None, cabinet: str | None = None, module: str | None = None,
          spare: bool | None = None, problems: bool = False):
    chosen = [c.strip() for c in columns.split(",") if c.strip()]
    unknown = [c for c in chosen if c not in TABLE_COLUMNS]
    if unknown or not chosen:
        raise HTTPException(400, f"不认识的列：{', '.join(unknown) or '（空）'}。可用：{', '.join(TABLE_COLUMNS)}")
    if format not in ("markdown", "csv"):
        raise HTTPException(400, "format 只能是 markdown 或 csv")
    wf = load(pid, name)
    roles, categories = role_keys(wf), term_categories()
    rows = [[cell(view(p, roles, categories).get(c, "")) for c in chosen]
            for p in select(wf, roles, categories, **filters(signal, address_from, address_to, keyword, device, cabinet, module, spare, problems))]
    if format == "csv":
        out = io.StringIO()
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(chosen)
        writer.writerows(rows)
        text = out.getvalue()
    else:
        escape = lambda value: value.replace("|", "\\|").replace("\n", " ")  # noqa: E731
        lines = ["| " + " | ".join(chosen) + " |", "|" + "---|" * len(chosen)]
        lines += ["| " + " | ".join(escape(v) for v in row) + " |" for row in rows]
        text = "\n".join(lines) + "\n"
    return {"name": name, "total": len(wf.get("points") or []), "matched": len(rows), "columns": chosen, "format": format, "text": text}


# ---------------------------------------------------------------- analysis


def finding(level: str, code: str, message: str, ids: Iterable[str] = ()) -> dict[str, Any]:
    ids = list(ids)
    return {"level": level, "code": code, "message": message, "count": len(ids), "points": ids[:MAX_LISTED]}


def segments(values: list[int], step: int) -> list[tuple[int, int]]:
    """Contiguous runs of byte offsets, where a run continues while the next value is at most `step` further."""
    runs: list[tuple[int, int]] = []
    for v in sorted(set(values)):
        if runs and v - runs[-1][1] <= step:
            runs[-1] = (runs[-1][0], v)
        else:
            runs.append((v, v))
    return runs


def area_report(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Address use per area and width: byte ranges, gaps and how full each byte is."""
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for p in points:
        a = p.get("address")
        if a and a.get("area"):
            groups[(a["area"], "bit" if a.get("width") == "X" else "word")].append(p)
    report = []
    for (area, kind), members in sorted(groups.items()):
        bytes_used = [int(p["address"].get("byte") or 0) for p in members]
        if kind == "bit":
            runs = segments(bytes_used, 1)
            per_byte = Counter(bytes_used)
            report.append({
                "area": area, "kind": "位（数字量）", "points": len(members),
                "ranges": [f"{area}{a}.0–{area}{b}.7" for a, b in runs],
                "bytes": len(per_byte), "bits_free_in_used_bytes": len(per_byte) * 8 - len(members),
                "gaps": [f"{area}B{a + 1}–{area}B{b - 1}" if b - a > 2 else f"{area}B{a + 1}"
                         for (_, a), (b, _) in zip(runs, runs[1:])],
            })
        else:
            runs = segments(bytes_used, 2)
            report.append({
                "area": area, "kind": "字（模拟量）", "points": len(members),
                "ranges": [f"{area}W{a}–{area}W{b}" for a, b in runs],
                "gaps": [f"{area}W{a + 2}–{area}W{b - 2}" if b - a > 4 else f"{area}W{a + 2}"
                         for (_, a), (b, _) in zip(runs, runs[1:])],
            })
    return report


def capacity(signal: str, used: int) -> int:
    """The smallest usual module size that holds the channels seen (an estimate, not the real module)."""
    sizes = (8, 16, 32) if signal in ("DI", "DO") else (2, 4, 8, 16)
    return next((s for s in sizes if used <= s), used)


def module_report(points: list[dict[str, Any]], roles: dict[str, str]) -> dict[str, Any]:
    """Occupancy per module, from the cabinet and module columns when the point table has them, else from addresses."""
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    from_columns = "module" in roles
    for p in points:
        original = p.get("raw") or {}
        if from_columns:
            cab = str(original.get(roles.get("cabinet", ""), "") or "").strip()
            mod = str(original.get(roles["module"], "") or "").strip()
            if not mod:
                continue
            groups[(cab, mod)].append(p)
        else:
            a = p.get("address") or {}
            if not a.get("area") or not p.get("signal"):
                continue
            # Without a module column assume 16-channel digital and 8-channel analog modules on aligned addresses.
            span = 2 if a.get("width") == "X" else 16
            start = int(a.get("byte") or 0) // span * span
            groups[("", f"{a['area']}{'' if a.get('width') == 'X' else 'W'}{start}")].append(p)
    modules = []
    for (cab, mod), members in groups.items():
        signals = Counter(p.get("signal") or "?" for p in members)
        main = signals.most_common(1)[0][0]
        channels = len(members)
        size = capacity(main, channels)
        spare = sum(1 for p in members if p.get("spare"))
        ranges = {}
        for sig in signals:
            keys = sorted((address_key(p.get("address")), address_text(p)) for p in members
                          if (p.get("signal") or "?") == sig and address_text(p))
            if keys:
                ranges[sig] = keys[0][1] if keys[0][1] == keys[-1][1] else f"{keys[0][1]}–{keys[-1][1]}"
        first = min((address_key(p.get("address")) for p in members), default=("~",))
        modules.append({
            "cabinet": cab, "module": mod, "signals": dict(signals), "channels": channels, "spare": spare,
            "estimated_size": size, "free_estimated": size - channels, "addresses": ranges, "_sort": first,
        })
    modules.sort(key=lambda m: (m["cabinet"], m["_sort"], m["module"]))
    for m in modules:
        m.pop("_sort")
    return {"source": "点表的模块列" if from_columns else "按地址估算（每 2 字节一块 16 点数字量、每 16 字节一块 8 通道模拟量）",
            "modules": modules}


KERNEL_TITLES = {
    "ADDR_INVALID": "地址无法解析", "ADDR_MISSING": "非备用点缺少地址", "SIGNAL_UNKNOWN": "信号类型无法判定",
    "SIGNAL_MISMATCH": "信号类型与地址区不符", "CODESYS_ADDR_ALIGN": "字 / 双字地址未按 CODESYS 要求对齐",
    "NAME_MISSING": "缺少规范名称（或含未翻译词）", "NAME_TOO_LONG": "名称超过最大长度", "NAME_INVALID": "名称不是合法标识符",
    "NAME_KEYWORD": "名称是 IEC 61131-3 关键字或数据类型", "ADDR_DUPLICATE": "多个点使用同一地址",
    "ADDR_OVERLAP": "地址范围重叠", "NAME_DUPLICATE": "变量名重复",
}
# Our own check → the kernel check that covers it. Ours runs only when the workfile carries no result of that kernel
# check, e.g. a table validated before the check existed.
COVERED_BY = {"duplicate_address": "ADDR_DUPLICATE", "word_bit_overlap": "ADDR_OVERLAP", "missing_address": "ADDR_MISSING",
              "signal_area": "SIGNAL_MISMATCH", "duplicate_name": "NAME_DUPLICATE", "pending_name": "NAME_MISSING"}


def checks(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Findings grouped by kind: the kernel's validation of each point, plus checks the kernel does not make."""
    found: list[dict[str, Any]] = []
    kernel: dict[str, dict[str, Any]] = {}
    for p in points:
        for issue in p.get("issues") or []:
            code = issue.get("code") or "OTHER"
            entry = kernel.setdefault(code, {"level": issue.get("level", "warning"), "ids": [], "example": issue.get("message", "")})
            entry["ids"].append(p["id"])
            if issue.get("level") == "error":
                entry["level"] = "error"
    for code, entry in kernel.items():
        item = finding(entry["level"], code, KERNEL_TITLES.get(code, entry["example"]), dict.fromkeys(entry["ids"]))
        item["example"] = entry["example"]
        found.append(item)

    def add(code: str, level: str, message: str, ids: Iterable[str]) -> None:
        ids = list(dict.fromkeys(ids))
        if ids and COVERED_BY.get(code) not in kernel:
            found.append(finding(level, code, message, ids))

    by_address: dict[tuple, list[str]] = defaultdict(list)
    for p in points:
        a = p.get("address")
        if a and a.get("area"):
            by_address[(a["area"], a.get("width"), a.get("byte"), a.get("bit"))].append(p["id"])
    add("duplicate_address", "error", "多个点使用同一地址", [i for ids in by_address.values() if len(ids) > 1 for i in ids])
    # A word address overlapping bits of the same area (IW64 and I64.3) usually means a typo.
    bits = {(a, b) for (a, w, b, _) in by_address if w == "X"}
    add("word_bit_overlap", "warning", "字地址与同区的位地址重叠",
        [i for (a, w, b, _), ids in by_address.items() if w in ("W", "D") for n in range(2 if w == "W" else 4) if (a, b + n) in bits for i in ids])
    add("missing_address", "error", "没有地址", [p["id"] for p in points if not address_text(p) and not p.get("spare")])
    add("missing_signal", "error", "信号类型不明（不是 DI / DO / AI / AO）", [p["id"] for p in points if p.get("signal") not in SIGNALS])
    wrong_area, wrong_width, wrong_type = [], [], []
    for p in points:
        s, a = p.get("signal"), p.get("address") or {}
        if s not in SIGNALS or not a.get("area"):
            continue
        if a["area"] not in EXPECTED_AREA[s]:
            wrong_area.append(p["id"])
        digital = s in ("DI", "DO")
        if digital != (a.get("width") == "X"):
            wrong_width.append(p["id"])
        dtype = (p.get("data_type") or "").lower()
        if dtype and digital != (dtype == "bool"):
            wrong_type.append(p["id"])
    add("signal_area", "error", "信号类型与地址区不符（DI / AI 应在 I 区，DO / AO 应在 Q 区；S7-200 SMART 的模拟量为 AIW / AQW）", wrong_area)
    add("signal_width", "warning", "数字量用了字地址，或模拟量用了位地址", wrong_width)
    add("signal_type", "warning", "数据类型与信号类型不符（数字量应为 Bool，模拟量不应为 Bool）", wrong_type)
    names: dict[str, list[str]] = defaultdict(list)
    for p in points:
        if p.get("name"):
            names[p["name"].lower()].append(p["id"])
    add("duplicate_name", "error", "变量名重复", [i for ids in names.values() if len(ids) > 1 for i in ids])
    add("pending_name", "warning", "待命名", [p["id"] for p in points if p.get("name_status") == "pending" or not p.get("name")])
    found.sort(key=lambda f: (f["level"] != "error", -f["count"]))
    return found


def analyze_workfile(name: str, wf: dict[str, Any], categories: dict[str, str]) -> dict[str, Any]:
    pts = wf.get("points") or []
    roles = role_keys(wf)
    signals = {}
    for s in SIGNALS:
        members = [p for p in pts if p.get("signal") == s]
        spare = sum(1 for p in members if p.get("spare"))
        signals[s] = {"total": len(members), "used": len(members) - spare, "spare": spare,
                      "spare_ratio": round(spare / len(members), 3) if members else 0.0}
    devices = Counter(d for d in (device_of(p, categories) for p in pts if not p.get("spare")) if d)
    return {
        "name": name, "points": len(pts), "signals": signals, "columns": roles,
        "areas": area_report(pts), "modules": module_report(pts, roles),
        "devices": {"count": len(devices), "points_without_device": sum(1 for p in pts if not p.get("spare") and not device_of(p, categories)),
                    "largest": [{"device": d, "points": n} for d, n in devices.most_common(10)]},
        "findings": checks(pts),
    }


@router.get("/projects/{pid}/analysis")
def analysis(pid: str, workfile: str | None = None):
    names = [workfile] if workfile else workfile_names(pid)
    categories = term_categories()
    reports = [analyze_workfile(n, load(pid, n), categories) for n in names]
    totals = {s: {k: sum(r["signals"][s][k] for r in reports) for k in ("total", "used", "spare")} for s in SIGNALS}
    for s in SIGNALS:
        totals[s]["spare_ratio"] = round(totals[s]["spare"] / totals[s]["total"], 3) if totals[s]["total"] else 0.0
    return {"project": pid, "workfiles": reports, "totals": totals,
            "notes": ["模块大小按通道数向上取常见规格（数字量 8 / 16 / 32，模拟量 2 / 4 / 8 / 16）估算，实际以硬件组态为准。",
                      "设备按描述中的设备词条归类，词典里没有的设备不会被识别；归类方法与 plc_query_points 的 device 字段相同。"]}


# ---------------------------------------------------------------- rules


@router.get("/rules/full")
def rules_full():
    """The naming rules file as written, plus the parsed format, signals and dictionary by category."""
    plc.ready()
    path = Path(os.environ["PLC_STUDIO_DATA"]) / plc.RULES
    with plc.lock:
        rules = plc.api.get_rules(plc.RULES)
    by_category: dict[str, list[dict[str, str]]] = defaultdict(list)
    for t in rules.get("raw_terms", []):
        by_category[t.get("category") or "其他"].append({k: t.get(k, "") for k in ("zh", "en", "abbr")})
    return {"path": str(path), "text": path.read_text(encoding="utf-8") if path.is_file() else "",
            "format": rules.get("naming_format", {}), "signals": rules.get("signals", {}),
            "terms": len(rules.get("raw_terms", [])), "dictionary": dict(by_category), "warnings": rules.get("warnings", [])}
