"""Planning a PLC project before programming: devices, function block choice, program structure, documents and plan.

The agent reads the point tables through plc_insight; this module turns them into devices with a type and a signal
signature, matches device types against the function block library, suggests template parameters, reads the
engineer's project documents and keeps the implementation plan and device list in the project folder.

  <project>/docs/                      documents the engineer puts here (process description, requirements …)
  <project>/plan/实施方案.md           implementation plan, written by the agent, readable in the APP
  <project>/plan/设备清单.json         device list, proposed by the agent, confirmed by the engineer
  <project>/plan/history/              earlier versions of both
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import zipfile
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from xml.etree import ElementTree as ET

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import frameworks, plc, plc_insight

router = APIRouter(prefix="/api/plc", dependencies=[Depends(plc.ready)])

PLAN = "实施方案.md"
DEVICES = "设备清单.json"
KEEP_HISTORY = 20
MAX_PLAN = 400_000
DOC_TYPES = {".txt", ".md", ".csv", ".docx", ".xlsx", ".xlsm", ".xls", ".pdf", ".json", ".log"}
MAX_READ = 50_000

# ---------------------------------------------------------------- device types

TYPES = {
    "motor_dol": "直接启动电机", "motor_vfd": "变频电机", "valve_onoff": "两位阀", "valve_control": "调节阀",
    "measurement": "测量点", "operator": "操作元件", "sensor": "检测元件", "other": "其他",
}
# The library category each device type usually takes its block from.
TYPE_CATEGORY = {"motor_dol": "motor", "motor_vfd": "motor", "valve_onoff": "valve", "valve_control": "valve",
                 "measurement": "analog"}
FEATURES = {
    "cmd_start": "启动命令", "cmd_stop": "停止命令", "cmd_open": "开命令", "cmd_close": "关命令", "output": "输出",
    "fb_run": "运行反馈", "fault": "故障", "ready": "就绪", "mode": "手动 / 自动 / 远程", "reset": "复位",
    "ls_open": "开到位", "ls_close": "关到位", "limit": "高 / 低限", "input": "开关量输入",
    "sp_speed": "速度 / 频率给定", "fb_speed": "速度 / 频率反馈", "sp_position": "开度给定", "fb_position": "开度反馈",
    "measure": "测量值", "analog_out": "模拟量输出",
}
NOUNS = [
    ("motor", r"pump|fan|motor|mixer|agitator|conveyor|compressor|blower|cooling tower|crusher|screw|feeder"),
    ("valve", r"valve|damper|gate"),
    ("operator", r"button|lamp|light|switch|horn|buzzer|beacon|selector"),
    ("sensor", r"sensor|proximity|photoelectric|detector|limit"),
    ("vessel", r"tank|header|pipe|vessel|silo|bin|pit|well"),
]
MEASURE = {"Lvl", "Temp", "Press", "Flow", "Curr", "Weight", "Wt", "Ph", "Cond", "Dens", "Hum", "Volt", "Pwr"}
SPEED = {"Freq", "Spd", "Speed"}
MODE = {"Man", "Auto", "Rem", "Loc"}


def term_names() -> dict[str, str]:
    with plc.lock:
        rules = plc.api.get_rules(plc.RULES)
    return {t.get("abbr", ""): t.get("en", "") for t in rules.get("raw_terms", [])}


def feature(signal: str | None, terms: list[str]) -> str:
    t = set(terms)
    if signal == "DO":
        for key, words in (("cmd_start", {"Start"}), ("cmd_stop", {"Stop"}), ("cmd_open", {"Open"}), ("cmd_close", {"Close"})):
            if t & words:
                return key
        return "output"
    if signal == "DI":
        if t & {"OpnLs"}:
            return "ls_open"
        if t & {"ClsLs"}:
            return "ls_close"
        if t & {"Flt", "Alm", "Trip"}:
            return "fault"
        if "Run" in t:
            return "fb_run"
        if "Rdy" in t:
            return "ready"
        if t & MODE:
            return "mode"
        if "Rst" in t:
            return "reset"
        if t & {"Hi", "Lo"}:
            return "limit"
        return "input"
    if signal == "AO":
        if t & SPEED:
            return "sp_speed"
        if t & {"Opn", "Open", "Pos"} or "Sp" in t:
            return "sp_position"
        return "analog_out"
    if signal == "AI":
        if t & SPEED:
            return "fb_speed"
        if t & {"Opn", "Open", "Pos"}:
            return "fb_position"
        return "measure"
    return "input"


def noun_class(noun: str, names: dict[str, str]) -> str:
    text = (names.get(noun, "") + " " + noun).lower()
    return next((cls for cls, pattern in NOUNS if re.search(pattern, text)), "")


def device_type(noun_cls: str, features: set[str]) -> str:
    if noun_cls == "motor" or (not noun_cls and features & {"cmd_start", "fb_run"}):
        return "motor_vfd" if features & {"sp_speed", "fb_speed"} else "motor_dol"
    if noun_cls == "valve" or (not noun_cls and features & {"ls_open", "ls_close", "cmd_open", "cmd_close"}):
        return "valve_control" if features & {"sp_position", "fb_position"} else "valve_onoff"
    if noun_cls == "operator":
        return "operator"
    if noun_cls == "sensor":
        return "sensor"
    if features and features <= {"measure", "limit"}:
        return "measurement"
    return "other"


def table_ids(pid: str) -> dict[str, set[str]]:
    tables = {}
    for name in plc_insight.workfile_names(pid):
        try:
            tables[name] = {p["id"] for p in plc_insight.load(pid, name).get("points") or []}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue  # A damaged table is reported in the table list.
    return tables


def shared_ids(pid: str) -> set[str]:
    """Point IDs that several tables of the project use. Tables imported before numbering ran on have them."""
    counts = Counter(ident for ids in table_ids(pid).values() for ident in ids)
    return {ident for ident, count in counts.items() if count > 1}


def reference_issues(pid: str, devices: list[dict[str, Any]]) -> list[str]:
    """Point references of a device list that name no point, or more than one."""
    if not any(d.get("points") for d in devices):
        return []
    tables = table_ids(pid)
    issues = []
    for d in devices:
        for ref in d.get("points") or []:
            table, mark, ident = ref.rpartition("#")
            found = [name for name, ids in tables.items() if ident in ids and (not mark or name == table)]
            if not found:
                issues.append(f"设备“{d['name']}”的点号 {ref} 不存在")
            elif len(found) > 1:
                issues.append(f"设备“{d['name']}”的点号 {ref} 在 {len(found)} 张点表中都有，请写成“点表文件名#点号”，如 {found[0]}#{ident}")
    return issues[:50]


def group_devices(pid: str, workfile: str | None = None) -> dict[str, Any]:
    shared = shared_ids(pid)
    categories, names = plc_insight.term_categories(), term_names()
    devices: dict[str, dict[str, Any]] = {}
    unassigned = []
    for name in [workfile] if workfile else plc_insight.workfile_names(pid):
        wf = plc_insight.load(pid, name)
        roles = plc_insight.role_keys(wf)
        for p in wf.get("points") or []:
            if p.get("spare"):
                continue
            device, terms, noun = plc_insight.split_point(p, categories)
            view = plc_insight.view(p, roles, categories)
            item = {"id": p["id"], "ref": f"{name}#{p['id']}" if p["id"] in shared else p["id"], "workfile": name, "signal": p.get("signal"), "address": view["address"], "name": view["name"],
                    "description": view["description"], "feature": feature(p.get("signal"), terms)}
            if not device:
                unassigned.append(item)
                continue
            entry = devices.setdefault(device, {"device": device, "noun": noun, "points": [], "cabinet": set(), "module": set()})
            entry["points"].append(item)
            for role in ("cabinet", "module"):
                if view.get(role):
                    entry[role].add(view[role])
    result = []
    for d in devices.values():
        features = Counter(p["feature"] for p in d["points"])
        kind = device_type(noun_class(d["noun"], names), set(features))
        result.append({
            "device": d["device"], "type": kind, "type_text": TYPES[kind], "noun": names.get(d["noun"], d["noun"]),
            "signature": {FEATURES.get(f, f): n for f, n in features.items()}, "features": sorted(features),
            "signals": dict(Counter(p["signal"] for p in d["points"])), "cabinet": sorted(d["cabinet"]), "module": sorted(d["module"]),
            "points": [{k: p[k] for k in ("id", "ref", "workfile", "signal", "address", "name", "description", "feature")} for p in d["points"]],
        })
    result.sort(key=lambda d: (list(TYPES).index(d["type"]), d["device"]))
    return {"devices": result, "counts": {TYPES[k]: n for k, n in Counter(d["type"] for d in result).items()},
            "unassigned": unassigned,
            "notes": ["设备按描述中的“设备”类词条归类，类型由设备名词和信号组合推测（有速度给定或反馈视为变频电机，有开度给定视为调节阀），属于估算。",
                      "同一设备在多张点表中出现时合并为一台。"]}


@router.get("/projects/{pid}/devices/detected")
def detected_devices(pid: str, workfile: str | None = None):
    return group_devices(pid, workfile)


# ---------------------------------------------------------------- function block matching

# What a block member must look like to cover a device feature: section, Bool or not, name / comment pattern.
COVERS = {
    "command": ("Output", True, r"cmd|start|stop|run|open|close|on\b|off\b|启|停|开|关|运行"),
    "fb_run": ("Input", True, r"runfb|run_fb|running|feedback|运行反馈|反馈"),
    "fault": ("Input", True, r"trip|fault|flt|error|故障|跳闸"),
    "ready": ("Input", True, r"rdy|ready|avail|就绪|备妥"),
    "mode": ("Input", True, r"auto|man|remote|rem\b|local|mode|自动|手动|远程|就地"),
    "reset": ("Input", True, r"reset|rst|ack|复位"),
    "ls_open": ("Input", True, r"opn.?ls|open.?(ls|lim|pos)|opened|开到位"),
    "ls_close": ("Input", True, r"cls.?ls|close.?(ls|lim|pos)|closed|关到位"),
    "sp_speed": ("Output", False, r"speed|freq|spd|sp\b|setpoint|频率|速度|给定"),
    "fb_speed": ("Input", False, r"speed|freq|spd|fb|feedback|频率|速度|反馈"),
    "sp_position": ("Output", False, r"pos|open|sp\b|out|开度|给定|输出"),
    "fb_position": ("Input", False, r"pos|fb|feedback|开度|反馈"),
    "measure": ("Input", False, r"raw|in\b|input|value|pv|测量|原始|输入"),
    "limit": ("Output", True, r"hi|lo|high|low|alarm|limit|报警|高|低"),
}


def need(features: set[str]) -> set[str]:
    """Device features expressed as what a block has to offer."""
    wanted = {f for f in features if f in COVERS}
    if features & {"cmd_start", "cmd_stop", "cmd_open", "cmd_close"}:
        wanted.add("command")
    return wanted


def offers(interface: list[dict[str, Any]]) -> dict[str, list[str]]:
    found: dict[str, list[str]] = defaultdict(list)
    for m in interface:
        text = (m.get("name", "") + " " + m.get("comment", "")).lower()
        is_bool = (m.get("type") or "").strip('"').lower() == "bool"
        for key, (section, boolean, pattern) in COVERS.items():
            if m.get("section") in (section, "InOut") and is_bool == boolean and re.search(pattern, text):
                found[key].append(m["name"])
    return found


def library_blocks(platform: str) -> list[dict[str, Any]]:
    from .fblib import routes as library_routes
    lib = library_routes.library()
    blocks = []
    for b in lib.list():
        if b["kind"] not in ("FB", "FC"):
            continue
        data = lib.get(b["name"])
        interface = (data["platforms"].get(platform) or next(iter(data["platforms"].values()), {})).get("interface", [])
        blocks.append({"name": b["name"], "kind": b["kind"], "version": b["version"], "category": b["category"],
                       "description": b["description"], "has_platform": platform in data["platforms"],
                       "offers": offers(interface)})
    return blocks


def notes_for(kind: str, features: set[str], block: dict[str, Any]) -> list[str]:
    notes = []
    commands = [n for n in block["offers"].get("command", [])]
    if {"cmd_start", "cmd_stop"} <= features and len(commands) == 1:
        notes.append(f"块只有一个运行命令输出 {commands[0]}，现场为启动、停止两个输出，需要在输出映射中转换（脉冲或保持）。")
    if {"cmd_open", "cmd_close"} <= features and len(commands) == 1:
        notes.append(f"块只有一个命令输出 {commands[0]}，现场为开、关两个输出，需要在输出映射中转换。")
    if not block["has_platform"]:
        notes.append("库中没有该块的本工程平台源码。")
    return notes


def match_blocks(pid: str, workfile: str | None = None) -> dict[str, Any]:
    platform = plc.read_project(plc.project_dir(pid)).get("platform", "tia")
    if platform == plc.SMART:
        return {"platform": platform, "classes": [], "blocks_checked": 0, "notes": [plc.SMART_LIMIT.format("功能块库")]}
    devices = group_devices(pid, workfile)["devices"]
    blocks = library_blocks(platform)
    # One block per device type; it has to cover every signal any device of that type has.
    classes: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for d in devices:
        if d["type"] not in ("operator", "sensor", "other"):
            classes[d["type"]].append(d)
    result = []
    for kind, members in sorted(classes.items(), key=lambda kv: list(TYPES).index(kv[0])):
        features = sorted({f for d in members for f in d["features"]})
        wanted = need(set(features))
        candidates = []
        for b in blocks:
            covered = {f for f in wanted if b["offers"].get(f)}
            same_category = TYPE_CATEGORY.get(kind) == b["category"]
            if not covered and not same_category:
                continue
            # A filter, a controller or a queue has a value in and a value out like a valve has, but does not control one.
            if not same_category and b["category"] in ("analog", "pid", "alarm", "algo"):
                continue
            score = (len(covered) / len(wanted) if wanted else 0) * 0.8 + (0.2 if same_category else 0)
            candidates.append({
                "block": b["name"], "kind": b["kind"], "version": b["version"], "category": b["category"],
                "description": b["description"], "score": round(score, 2),
                "covers": sorted(FEATURES.get(f, "命令输出") for f in covered),
                "missing": sorted(FEATURES.get(f, "命令输出") for f in wanted - covered),
                "members": {FEATURES.get(f, "命令输出"): b["offers"][f] for f in sorted(covered)},
                "notes": notes_for(kind, set(features), b), "_covered": covered,
            })
        # Filters and tables take the same signal as a scaling block, but a measurement needs its raw value scaled first.
        candidates.sort(key=lambda c: (-c["score"], kind == "measurement" and not re.search(r"(?<!un)scale", c["block"], re.I)))
        best = candidates[0] if candidates and candidates[0]["score"] >= 0.6 else None
        # Which devices need a signal the best block does not take.
        short = []
        if best and best["missing"]:
            for d in members:
                lacking = sorted(FEATURES.get(f, "命令输出") for f in need(set(d["features"])) - best["_covered"])
                if lacking:
                    short.append({"device": d["device"], "missing": lacking})
        for c in candidates:
            c.pop("_covered")
        result.append({
            "type": kind, "type_text": TYPES[kind], "features": [FEATURES.get(f, f) for f in features],
            "devices": [d["device"] for d in members], "count": len(members), "candidates": candidates[:3],
            "devices_not_covered": short,
            "verdict": f"可用 {best['block']}" if best and not best["missing"] else
                       f"可参考 {best['block']}，块中没有：{'、'.join(best['missing'])}（需扩展或新写块）" if best else "库中没有合适的块，需要新写或导入",
        })
    return {"platform": platform, "classes": result, "blocks_checked": len(blocks),
            "notes": ["按功能块接口的名称和注释判断能否覆盖设备的信号，属于估算；请用 plc_get_block 看接口确认。",
                      "操作元件、检测元件和其他设备不参与匹配，一般直接在程序中使用。"]}


@router.get("/projects/{pid}/devices/blocks")
def device_blocks(pid: str, workfile: str | None = None):
    return match_blocks(pid, workfile)


# ---------------------------------------------------------------- program structure suggestion


def suggest_values(template: dict[str, Any], counts: Counter, cabinets: int) -> tuple[dict[str, Any], list[str]]:
    motors = counts["motor_dol"] + counts["motor_vfd"]
    valves = counts["valve_onoff"] + counts["valve_control"]
    values: dict[str, Any] = {}
    notes: list[str] = []
    units = None
    for p in template.get("parameters", []):
        key, kind = p["key"], p.get("kind", "text")
        if kind != "int":
            continue
        wanted = None
        if "unit" in key:
            units = wanted = max(1, cabinets or 1)
        elif "motor" in key:
            wanted = math.ceil(motors / units) if units else motors
        elif "valve" in key:
            wanted = valves
        if wanted is None:
            continue
        low, high = p.get("min"), p.get("max")
        if high is not None and wanted > high:
            notes.append(f"“{p.get('label', key)}”按设备算为 {wanted}，超过模板上限 {high}，已取 {high}。")
            wanted = high
        if low is not None and wanted < low:
            wanted = low
        values[key] = wanted
    return values, notes


@router.get("/projects/{pid}/devices/framework")
def suggest_framework(pid: str, workfile: str | None = None):
    platform = plc.read_project(plc.project_dir(pid)).get("platform", "tia")
    grouped = group_devices(pid, workfile)["devices"]
    counts = Counter(d["type"] for d in grouped)
    cabinets = len({c for d in grouped for c in d["cabinet"]})
    suggestions = []
    if platform == plc.SMART:
        return {"platform": platform, "devices": {TYPES[k]: n for k, n in counts.items()}, "cabinets": cabinets,
                "suggestions": [], "notes": [plc.SMART_LIMIT.format("程序框架")]}
    for summary in frameworks.list_templates():
        template = frameworks.get_template(summary["id"])
        values, notes = suggest_values(template, counts, cabinets)
        fw = frameworks.expand(template, platform, values)
        preview = frameworks.preview(fw)
        blocks = Counter(b["kind"] for b in preview["blocks"])
        suggestions.append({
            "template": template["id"], "name": template["name"], "builtin": template.get("builtin", False),
            "values": preview["values"], "ok": preview["ok"],
            "checks": [c for c in preview["checks"] if c["level"] == "error"][:10],
            "blocks": dict(blocks), "library": [b["name"] for b in preview["library"]], "notes": notes,
        })
    fit = lambda s: (not s["ok"], -sum(1 for k in s["values"] if k != "prefix"), -sum(s["blocks"].values()))  # noqa: E731
    suggestions.sort(key=fit)
    return {"platform": platform, "devices": {TYPES[k]: n for k, n in counts.items()}, "cabinets": cabinets,
            "suggestions": suggestions,
            "notes": ["参数按设备数量自动填写：电机数 = 直接启动 + 变频电机，阀门数 = 两位阀 + 调节阀，单元数 = 柜数。",
                      "这里只预览，生成文件用 plc_generate_framework。"]}


# ---------------------------------------------------------------- project documents


def docs_dir(pid: str) -> Path:
    return plc.project_dir(pid) / "docs"


def doc_path(pid: str, name: str) -> Path:
    folder = docs_dir(pid)
    path = (folder / name).resolve()
    if not path.is_relative_to(folder.resolve()) or not path.is_file() or any(part.startswith(".") for part in Path(name).parts):
        raise HTTPException(404, "资料文件不存在")
    return path


@router.get("/projects/{pid}/documents")
def list_documents(pid: str):
    folder = docs_dir(pid)
    files = []
    if folder.is_dir():
        for path in sorted(folder.rglob("*")):
            rel = path.relative_to(folder)
            if not path.is_file() or any(part.startswith((".", "~$")) for part in rel.parts):
                continue
            suffix = path.suffix.lower()
            stat = path.stat()
            files.append({"name": rel.as_posix(), "size": stat.st_size, "type": suffix.lstrip("."),
                          "readable": suffix in DOC_TYPES and suffix != ".pdf",
                          "modified": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds")})
    return {"folder": str(folder), "documents": files,
            "note": "把工艺说明、控制要求、技术条款等资料放进这个文件夹。可读取文本、Markdown、CSV、Word（.docx）和 Excel；PDF 暂不支持读取文字。"}


@router.post("/projects/{pid}/documents/reveal")
def reveal_documents(pid: str):
    return plc.reveal(docs_dir(pid))


def decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def docx_text(path: Path) -> str:
    """Paragraphs and tables of a Word document, in order; tables as tab-separated rows."""
    with zipfile.ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    body = root.find(f"{W}body")
    lines: list[str] = []

    def paragraph(p: ET.Element) -> str:
        return "".join(t.text or "" for t in p.iter(f"{W}t"))

    for block in list(body) if body is not None else []:
        if block.tag == f"{W}p":
            text = paragraph(block)
            style = block.find(f"{W}pPr/{W}pStyle")
            level = re.search(r"(\d)$", style.get(f"{W}val", "")) if style is not None else None
            if text and style is not None and "heading" in style.get(f"{W}val", "").lower() + "标题" and level:
                text = "#" * int(level.group(1)) + " " + text
            lines.append(text)
        elif block.tag == f"{W}tbl":
            for row in block.iter(f"{W}tr"):
                cells = [" ".join(paragraph(p) for p in cell.iter(f"{W}p")).strip() for cell in row.iter(f"{W}tc")]
                lines.append("\t".join(cells))
            lines.append("")
    return "\n".join(lines)


def sheet_text(path: Path) -> str:
    out: list[str] = []
    if path.suffix.lower() == ".xls":
        import xlrd
        book = xlrd.open_workbook(str(path))
        for sheet in book.sheets():
            out.append(f"## 工作表：{sheet.name}")
            for r in range(sheet.nrows):
                row = [str(v).strip() for v in sheet.row_values(r)]
                if any(row):
                    out.append("\t".join(row).rstrip())
        return "\n".join(out)
    from openpyxl import load_workbook
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        for sheet in book.worksheets:
            out.append(f"## 工作表：{sheet.title}")
            for row in sheet.iter_rows(values_only=True):
                cells = ["" if v is None else str(v).strip() for v in row]
                if any(cells):
                    out.append("\t".join(cells).rstrip())
    finally:
        book.close()
    return "\n".join(out)


def document_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == ".docx":
        return docx_text(path)
    if suffix in (".xlsx", ".xlsm", ".xls"):
        return sheet_text(path)
    if suffix == ".pdf":
        raise HTTPException(415, "PDF 暂不支持读取文字，请另存为 Word 或文本后放入资料文件夹")
    if suffix in (".txt", ".md", ".csv", ".json", ".log"):
        return decode(path.read_bytes())
    raise HTTPException(415, f"不支持读取 {suffix} 文件")


@router.get("/projects/{pid}/documents/read")
def read_document(pid: str, name: str, offset: int = 0, limit: int = 20_000):
    if offset < 0 or not 1 <= limit <= MAX_READ:
        raise HTTPException(400, f"offset 不能为负，limit 应在 1–{MAX_READ} 之间")
    path = doc_path(pid, name)
    try:
        text = document_text(path)
    except (zipfile.BadZipFile, KeyError, ET.ParseError, OSError, ValueError) as error:
        raise HTTPException(422, f"无法读取 {name}：{error}") from error
    part = text[offset: offset + limit]
    end = offset + len(part)
    return {"name": name, "length": len(text), "offset": offset, "returned": len(part),
            "next_offset": end if end < len(text) else None, "text": part}


# ---------------------------------------------------------------- implementation plan and device list


def plan_dir(pid: str) -> Path:
    return plc.project_dir(pid) / "plan"


def stamp(path: Path) -> str:
    return datetime.fromtimestamp(path.stat().st_mtime).astimezone().isoformat(timespec="microseconds") if path.is_file() else ""


def keep_history(path: Path) -> None:
    """Move the current version aside before it is replaced; keep the latest few."""
    if not path.is_file():
        return
    history = path.parent / "history"
    history.mkdir(parents=True, exist_ok=True)
    path.replace(history / f"{path.stem}-{datetime.now().strftime('%Y%m%d-%H%M%S-%f')}{path.suffix}")
    old = sorted(history.glob(f"{path.stem}-*{path.suffix}"))
    for extra in old[:-KEEP_HISTORY]:
        extra.unlink(missing_ok=True)


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    keep_history(path)
    tmp.replace(path)


def check_base(path: Path, base: str | None) -> None:
    """Refuse to overwrite a version the writer has not seen (another agent or the engineer changed it meanwhile)."""
    if base is not None and stamp(path) != base:
        raise HTTPException(409, "内容已被修改，请重新读取后再保存")


class PlanBody(BaseModel):
    text: str = Field(max_length=MAX_PLAN)
    base_updated_at: str | None = None
    author: Literal["agent", "engineer"] = "agent"


@router.get("/projects/{pid}/plan")
def get_plan(pid: str):
    path = plan_dir(pid) / PLAN
    return {"path": str(path), "exists": path.is_file(), "updated_at": stamp(path),
            "text": path.read_text(encoding="utf-8") if path.is_file() else "",
            "history": len(list((plan_dir(pid) / "history").glob("实施方案-*.md")))}


@router.post("/projects/{pid}/plan")
def save_plan(pid: str, body: PlanBody):
    path = plan_dir(pid) / PLAN
    with plc.lock:
        check_base(path, body.base_updated_at)
        write_text(path, body.text.rstrip() + "\n")
        plc.touch(pid)
    return get_plan(pid)


class DeviceItem(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    type: str = Field(default="other", max_length=32)
    description: str = Field(default="", max_length=200)
    points: list[str] = Field(default_factory=list, max_length=200)
    block: str = Field(default="", max_length=128)
    cabinet: str = Field(default="", max_length=64)
    comment: str = Field(default="", max_length=500)
    confirmed: bool = False


class DevicesBody(BaseModel):
    devices: list[DeviceItem] = Field(max_length=2000)
    base_updated_at: str | None = None
    author: Literal["agent", "engineer"] = "agent"


def read_devices(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"devices": [], "author": ""}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise HTTPException(422, f"设备清单文件已损坏：{error}") from error


@router.get("/projects/{pid}/devices")
def get_devices(pid: str):
    path = plan_dir(pid) / DEVICES
    data = read_devices(path)
    return {"path": str(path), "exists": path.is_file(), "updated_at": stamp(path), "author": data.get("author", ""),
            "devices": data.get("devices", []), "types": TYPES}


@router.post("/projects/{pid}/devices")
def save_devices(pid: str, body: DevicesBody):
    names = Counter(d.name.lower() for d in body.devices)
    same = [n for n, c in names.items() if c > 1]
    if same:
        raise HTTPException(400, "设备名重复：" + "、".join(same[:10]))
    path = plan_dir(pid) / DEVICES
    with plc.lock:
        check_base(path, body.base_updated_at)
        data = {"author": body.author, "devices": [d.model_dump() for d in body.devices]}
        write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
        plc.touch(pid)
    return {**get_devices(pid), "issues": reference_issues(pid, data["devices"])}


@router.post("/projects/{pid}/plan/reveal")
def reveal_plan(pid: str):
    return plc.reveal(plan_dir(pid))
