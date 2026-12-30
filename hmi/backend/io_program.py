"""IO mapping and alarms for a generated program framework, from a PLC project's point tables.

The template's input and output mapping FCs get one assignment per point between the PLC tags (TIA tag table or
CODESYS GVL, as exported from the point table) and an IO image data block; analog points with a range in the
source table are scaled to engineering values. Fault signals become bits of alarm words set in the template's alarm
FC, listed with their texts in 报警清单.csv for the HMI. Statements are text: like the rest of the framework they
are written for the engineer to compile and adjust.
"""
from __future__ import annotations

import csv
import io
import json
import re
from typing import Any

from fastapi import HTTPException

from . import plc

ALARM_WORDS = re.compile(r"故障|报警|告警|过载|过流|跳闸|急停|超温|过热|超压|欠压|泄漏|断线|断带|跑偏|堵料|失速|异常|"
                         r"(?<![A-Za-z])(?:Flt|Fault|Alm|Alarm|Err|Trip|EStop|Ovl)(?![a-z])")
WARNING_WORDS = re.compile(r"报警|告警|预警|(?<![A-Za-z])(?:Alm|Alarm|Warn)(?![a-z])")
NUMBER = re.compile(r"(-?\d+(?:\.\d+)?)\s*(?:-|~|～|至|到|\.\.|–)\s*(-?\d+(?:\.\d+)?)")
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
ANALOG = ("AI", "AO")
RAW_TYPES = {"int": "Int", "word": "Word", "uint": "UInt", "dint": "DInt", "real": "Real", "lreal": "LReal"}
INPUT_HINTS = ("输入映射", "inputmap")
OUTPUT_HINTS = ("输出映射", "outputmap")
ALARM_HINTS = ("报警",)


def range_of(raw: dict[str, Any] | None) -> tuple[float, float, str] | None:
    """Engineering range and unit from source columns titled like 量程 / Range; a 4–20 mA signal range is not one."""
    span = unit = None
    for header, value in (raw or {}).items():
        key, text = str(header).lower(), str(value or "").strip()
        if not text:
            continue
        if unit is None and ("单位" in key or "unit" in key):
            unit = text[:12]
        elif span is None and ("量程" in key or "range" in key or "范围" in key):
            match = NUMBER.search(text)
            if match and "ma" not in text[match.end():].lower()[:4]:
                span = (float(match.group(1)), float(match.group(2)))
                if unit is None:
                    unit = text[match.end():].strip()[:12] or None
    if not span or span[0] == span[1]:
        return None
    return span[0], span[1], unit or ""


def alarm_class(point: dict[str, Any]) -> str | None:
    if point.get("signal") != "DI":
        return None
    text = f"{point.get('description') or ''} {point.get('name') or ''}"
    if not ALARM_WORDS.search(text):
        return None
    return "警告" if WARNING_WORDS.search(text) and not re.search(r"故障|跳闸|急停|Flt|Fault|Trip|EStop", text) else "故障"


def load_points(pid: str, workfiles: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """Named, non-spare points of the chosen tables; the rest are reported with a reason."""
    points, skipped, names = [], [], {}
    for name in workfiles:
        path = plc.workfile_path(pid, name)
        for p in json.loads(path.read_text(encoding="utf-8")).get("points", []):
            label = p.get("name") or p.get("id", "")
            address = (p.get("address") or {}).get("raw", "")
            if p.get("spare"):
                continue
            if p.get("signal") not in ("DI", "DO", "AI", "AO"):
                skipped.append({"point": label, "address": address, "workfile": name, "reason": "信号类型未知"})
            elif not p.get("name") or p.get("name_status") == "pending":
                skipped.append({"point": p.get("id", ""), "address": address, "workfile": name, "reason": "未命名"})
            elif not IDENT.match(p["name"]):
                skipped.append({"point": label, "address": address, "workfile": name, "reason": "名称不是合法的变量名"})
            elif p["name"].upper() in names:
                skipped.append({"point": label, "address": address, "workfile": name, "reason": f"与 {names[p['name'].upper()]} 中的点重名"})
            else:
                names[p["name"].upper()] = name
                points.append({**p, "workfile": name})
    return points, skipped


def gvl_name(pid: str) -> str:
    """The CODESYS GVL the point table export writes, so mapping statements can name it."""
    try:
        from plc_kernel.paths import resolve_rules_ref
        from plc_kernel.rules.parser import parse_rules
        with plc.scoped(plc.work_dir(pid)):
            return parse_rules(resolve_rules_ref(plc.RULES)).export_settings.get("codesys_gvl_name") or "GVL_IO"
    except Exception:  # noqa: BLE001 - the default name is right for the shipped rules
        return "GVL_IO"


def number(value: float) -> str:
    return f"{value:.6g}" + ("" if "." in f"{value:.6g}" or "e" in f"{value:.6g}" else ".0")


def find_block(fw, source_ids: tuple[str, ...], hints: tuple[str, ...]):
    """The template FC playing a role: by the built-in templates' block id, else by its title or name."""
    fcs = [o for o in fw.blocks if o.kind == "FC"]
    for o in fcs:
        if o.source_id in source_ids:
            return o
    for o in fcs:
        text = f"{o.title} {o.name}".lower()
        if any(h in text for h in hints):
            return o
    return None


def region_for(o, words: tuple[str, ...], fallback: str) -> str:
    for region in o.regions:
        if all(w in region for w in words):
            return region
    return fallback


def apply(fw, pid: str, workfiles: list[str], alarms: bool, alarm_points: list[str] | None, full_scale: int) -> None:
    """Add the IO image and alarm data blocks and write mapping and alarm statements into the framework."""
    from .frameworks import Check, Out, final_name

    if not workfiles and not alarms:
        return
    tables = workfiles or [w["filename"] for w in plc.current_workfiles(plc.work_dir(pid))["workfiles"]]
    points, skipped = load_points(pid, tables)
    tia = fw.platform == "tia"
    prefix = fw.values.get("prefix", "")
    gvl = "" if tia else gvl_name(pid)
    tag = (lambda n: f'"{n}"') if tia else (lambda n: f"{gvl}.{n}")
    summary: dict[str, Any] = {"workfiles": tables, "mapping": bool(workfiles), "full_scale": full_scale, "inputs": 0, "outputs": 0,
                               "scaled": 0, "raw": 0, "skipped": skipped[:50], "skipped_count": len(skipped), "alarms": [], "gvl": gvl}
    fw.io = summary
    image_name = image = None

    if workfiles:
        image = Out(key="io:image", kind="DB", name=final_name(fw.platform, "DB", prefix + "IoImage"), title="IO 映像（点表生成）",
                    folder="07_数据", source_id="io_image")
        image_name = image.name
        ref = (lambda n: f'"{image_name}".{n}') if tia else (lambda n: f"{image_name}.{n}")
        inputs = find_block(fw, ("inputs",), INPUT_HINTS)
        outputs = find_block(fw, ("outputs",), OUTPUT_HINTS)
        for role, block in (("输入映射", inputs), ("输出映射", outputs)):
            if block is None:
                fw.checks.append(Check("warning", f"模板中没有{role}块（编号 inputs / outputs，或标题含“{role}”），{role}语句未写入", "io"))
        for p in points:
            signal, name = p["signal"], p["name"]
            raw_type = RAW_TYPES.get(str(p.get("data_type") or "").lower(), "Bool" if signal in ("DI", "DO") else "Int")
            scale = range_of(p.get("raw")) if signal in ANALOG and raw_type in ("Int", "Word", "UInt") else None
            unit = f" {scale[2]}" if scale and scale[2] else ""
            comment = (p.get("description") or "") + (f"（{number(scale[0])}–{number(scale[1])}{unit}）" if scale else "")
            image.members.append({"name": name, "type": "Real" if scale else raw_type, "default": "",
                                  "comment": f"{(p.get('address') or {}).get('raw', '')} {comment}".strip()})
            if signal in ("DI", "AI") and inputs is not None:
                if scale:
                    lo, hi = number(scale[0]), number(scale[1])
                    value = {"Int": f"INT_TO_REAL({tag(name)})", "UInt": f"UINT_TO_REAL({tag(name)})",
                             "Word": f"INT_TO_REAL(WORD_TO_INT({tag(name)}))" if tia else f"WORD_TO_REAL({tag(name)})"}[raw_type]
                    line = f"{ref(name)} := {lo} + {value} / {number(full_scale)} * ({hi} - {lo});"
                    summary["scaled"] += 1
                else:
                    line = f"{ref(name)} := {tag(name)};"
                    summary["raw"] += signal == "AI"
                region = region_for(inputs, ("数字量",) if signal == "DI" else ("模拟量",), "数字量输入（点表生成）" if signal == "DI" else "模拟量输入（点表生成）")
                inputs.code.setdefault(region, []).append(line + (f"   // {p.get('description')}" if p.get("description") else ""))
                summary["inputs"] += 1
            elif signal in ("DO", "AO") and outputs is not None:
                if scale:
                    lo, hi = number(scale[0]), number(scale[1])
                    limited = (f"LIMIT(MN := 0.0, IN := ({ref(name)} - {lo}) / ({hi} - {lo}) * {number(full_scale)}, MX := {number(full_scale)})" if tia
                               else f"LIMIT(0.0, ({ref(name)} - {lo}) / ({hi} - {lo}) * {number(full_scale)}, {number(full_scale)})")
                    value = {"Int": f"REAL_TO_INT({limited})", "UInt": f"REAL_TO_UINT({limited})",
                             "Word": f"INT_TO_WORD(REAL_TO_INT({limited}))" if tia else f"REAL_TO_WORD({limited})"}[raw_type]
                    line = f"{tag(name)} := {value};"
                    summary["scaled"] += 1
                else:
                    line = f"{tag(name)} := {ref(name)};"
                    summary["raw"] += signal == "AO"
                region = region_for(outputs, ("数字量",) if signal == "DO" else ("模拟量",), "数字量输出（点表生成）" if signal == "DO" else "模拟量输出（点表生成）")
                outputs.code.setdefault(region, []).append(line + (f"   // {p.get('description')}" if p.get("description") else ""))
                summary["outputs"] += 1
        if image.members:
            fw.blocks.append(image)
        if summary["scaled"]:
            fw.checks.append(Check("warning", f"{summary['scaled']} 个模拟量按原表量程换算，满量程按 {full_scale}"
                                              + ("（西门子模块常用值）" if tia else "（默认值取自西门子模块）") + "；"
                                              "其他模块请改满量程参数", "io"))

    if alarms:
        if alarm_points is not None:
            chosen = set(alarm_points)
            named = {ref: p for p in points for ref in (p.get("id"), f"{p['workfile']}#{p.get('id')}") if ref in chosen}
            found = [p for p in points if p.get("id") in chosen or f"{p['workfile']}#{p.get('id')}" in chosen]
            missing = chosen - set(named)
            if missing:
                fw.checks.append(Check("warning", f"报警点 {', '.join(sorted(missing))} 不在所选点表中或未命名，已忽略", "alarms"))
        else:
            found = [p for p in points if alarm_class(p)]
        if not found:
            fw.checks.append(Check("warning", "所选点表中没有识别出故障或报警信号，未生成报警", "alarms"))
        else:
            words = (len(found) + 15) // 16
            data = Out(key="io:alarm", kind="DB", name=final_name(fw.platform, "DB", prefix + "Alarm"), title="报警（点表生成）",
                       folder="07_数据", source_id="io_alarm",
                       members=[{"name": "Words", "type": f"Array[1..{words}] of Word", "default": "", "comment": "报警字，每位一条报警，见报警清单.csv"},
                                {"name": "Active", "type": "Bool", "default": "", "comment": "有报警"}])
            fw.blocks.append(data)
            db = f'"{data.name}"' if tia else data.name
            in_image = image is not None and bool(image.members)
            collector = find_block(fw, ("alarms",), ALARM_HINTS)
            lines = []
            for i, p in enumerate(found):
                word, bit = i // 16 + 1, i % 16
                source = (f'"{image_name}".{p["name"]}' if tia else f"{image_name}.{p['name']}") if in_image else tag(p["name"])
                target = f"{db}.Words[{word}].%X{bit}" if tia else f"{db}.Words[{word}].{bit}"
                lines.append(f"{target} := {source};   // {p.get('description') or p['name']}")
                summary["alarms"].append({"no": i + 1, "id": p.get("id"), "point": p["name"], "address": (p.get("address") or {}).get("raw", ""),
                                          "text": p.get("description") or p["name"], "class": alarm_class(p) or "故障",
                                          "word": f"{data.name}.Words[{word}]", "bit": bit, "workfile": p["workfile"]})
            zero = "W#16#0" if tia else "0"
            active = f"{db}.Active := " + " OR ".join(f"{db}.Words[{w}] <> {zero}" for w in range(1, words + 1)) + ";"
            if collector is None:
                fw.checks.append(Check("warning", "模板中没有报警汇总块（编号 alarms，或标题含“报警”），报警位的赋值语句未写入", "alarms"))
            else:
                collector.code.setdefault(region_for(collector, ("采集",), "报警采集（点表生成）"), []).extend(lines)
                collector.code.setdefault(region_for(collector, ("汇总",), "报警汇总（点表生成）"), []).append(active)
            fw.checks.append(Check("warning", f"{len(found)} 条报警按高电平触发生成；常闭触点的故障信号请在报警采集中取反", "alarms"))
    summary["blocks"] = [o.name for o in fw.blocks if o.code or o.source_id in ("io_image", "io_alarm")]


def alarm_csv(fw) -> str:
    rows = (fw.io or {}).get("alarms", [])
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["编号", "报警文本", "类别", "触发变量", "位", "点 ID", "地址", "点名称", "点表"])
    for a in rows:
        writer.writerow([a["no"], a["text"], a["class"], a["word"], a["bit"], a["id"], a["address"], a["point"], a["workfile"]])
    return out.getvalue()


def guide_lines(fw) -> list[str]:
    s = fw.io or {}
    if not s:
        return []
    lines = ["", "附、IO 映射与报警（按点表生成）"]
    if s.get("mapping"):
        source = "PLC 变量表（点表导出的博途变量表）" if fw.platform == "tia" else f"点表导出的 {s['gvl']}"
        lines += [f"  点表：{'、'.join(s['workfiles'])}",
                  f"  输入 {s['inputs']} 点、输出 {s['outputs']} 点在映射块中与 IO 映像数据块对应，变量来自{source}，请先导入。",
                  f"  模拟量：{s['scaled']} 点按原表量程换算为工程量（满量程 {s['full_scale']}），{s['raw']} 点没有量程，按原始值复制。"]
        if s.get("skipped_count"):
            lines.append(f"  未写入 {s['skipped_count']} 点（未命名、重名或名称不合法），见生成预览。")
    if s.get("alarms"):
        lines += [f"  报警：{len(s['alarms'])} 条，写入报警字的各个位；HMI 中按“报警清单.csv”建离散量报警，触发变量为报警字、位号见清单。",
                  "  报警按高电平触发；常闭触点的故障信号请在报警采集中取反。"]
    return lines


def check_workfiles(pid: str, names: list[str]) -> list[str]:
    for name in names:
        plc.workfile_path(pid, name)
    if len(set(names)) != len(names):
        raise HTTPException(400, "点表重复")
    return names
