"""Validation logic for IO points conforming to KERNEL-SPEC Section 10."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from .address import SMART_AREAS
from .model import HistoryItem, Issue, Point, Workfile
from .paths import resolve_rules_ref
from .rules.parser import NamingRules, parse_rules

# IEC 61131-3 Keywords and Data Types
IEC_KEYWORDS = {
    "ACTION", "AND", "ARRAY", "AT", "BY", "CASE", "CONFIGURATION",
    "CONSTANT", "DO", "ELSE", "ELSIF", "END_ACTION", "END_CASE",
    "END_CONFIGURATION", "END_FOR", "END_FUNCTION", "END_FUNCTION_BLOCK",
    "END_IF", "END_PROGRAM", "END_REPEAT", "END_RESOURCE", "END_STRUCT",
    "END_TRANSITION", "END_TYPE", "END_VAR", "END_WHILE", "EXIT", "FALSE",
    "F_EDGE", "FOR", "FUNCTION", "FUNCTION_BLOCK", "IF", "INITIAL_STEP",
    "MOD", "NOT", "OF", "OR", "PROGRAM", "READ_ONLY", "READ_WRITE",
    "REPEAT", "RESOURCE", "RETAIN", "RETURN", "R_EDGE", "STEP", "STRUCT",
    "THEN", "TO", "TRANSITION", "TRUE", "TYPE", "UNTIL", "VAR",
    "VAR_ACCESS", "VAR_CONFIG", "VAR_EXTERNAL", "VAR_GLOBAL", "VAR_INPUT",
    "VAR_IN_OUT", "VAR_OUTPUT", "VAR_TEMP", "WHILE", "WITH", "XOR",
}

IEC_DATA_TYPES = {
    "BOOL", "BYTE", "WORD", "DWORD", "LWORD",
    "SINT", "INT", "DINT", "LINT",
    "USINT", "UINT", "UDINT", "ULINT",
    "REAL", "LREAL",
    "TIME", "TOD", "TIME_OF_DAY", "DATE", "DATE_AND_TIME", "DT",
    "STRING", "WSTRING", "CHAR", "WCHAR",
}


def _get_byte_span(point: Point) -> Optional[tuple[str, int, int, Optional[int], str]]:
    """Return (area, start_byte, end_byte, bit, width) if point has address."""
    addr = point.address
    if not addr:
        return None
    area = addr.area.upper()
    start_b = addr.byte
    w = addr.width.upper()
    if w == "X":
        return (area, start_b, start_b, addr.bit, "X")
    elif w == "B":
        return (area, start_b, start_b, None, "B")
    elif w == "W":
        return (area, start_b, start_b + 1, None, "W")
    elif w == "D":
        return (area, start_b, start_b + 3, None, "D")
    return (area, start_b, start_b, None, w)


def validate(
    workfile: Workfile,
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
) -> dict[str, Any]:
    """
    Run comprehensive validation on all points in workfile.
    Conforms to KERNEL-SPEC Section 10.
    """
    if rules is None:
        rules_path = resolve_rules_ref(workfile.rules_path)
        rules_obj = parse_rules(rules_path)
    elif isinstance(rules, (str, Path)):
        rules_obj = parse_rules(rules)
    elif isinstance(rules, dict):
        rules_obj = NamingRules(
            naming_format=rules.get("naming_format", {}),
            signals=rules.get("signals", {}),
        )
    else:
        rules_obj = rules

    max_length = rules_obj.naming_format.get("最大长度") or rules_obj.naming_format.get("max_length", 32)
    try:
        max_length = int(max_length)
    except (ValueError, TypeError):
        max_length = 32

    # Map of point_id -> list of Issue objects
    point_issues: dict[str, list[Issue]] = {p.id: [] for p in workfile.points}

    # 1. Point-level checks
    for p in workfile.points:
        issues = point_issues[p.id]

        # Address missing vs invalid
        if not p.spare:
            if p.address is None:
                # Check if raw address or byte was provided but failed parsing
                raw_addr = ""
                for k, v in p.raw.items():
                    if any(sub in k for sub in ("地址", "Address", "Adresse", "byte", "字节")) and v is not None and str(v).strip():
                        raw_addr = str(v).strip()
                        break
                if raw_addr:
                    issues.append(Issue(code="ADDR_INVALID", level="error", message=f"地址无法解析: {raw_addr}"))
                else:
                    issues.append(Issue(code="ADDR_MISSING", level="error", message="非备用点缺少地址"))

        # Signal Unknown
        if not p.signal or p.signal.upper() not in ("DI", "DO", "AI", "AO"):
            issues.append(Issue(code="SIGNAL_UNKNOWN", level="warning", message=f"无法判定信号类型: {p.signal}"))

        # Signal Mismatch with Address
        if p.address and p.signal:
            sig_u = p.signal.upper()
            area_u = p.address.area.upper()
            if area_u == "V":
                pass  # Mapped or communicated points of an S7-200 SMART may sit in V memory.
            elif sig_u in ("DI", "AI") and area_u != "I" and (sig_u, area_u) != ("AI", "AI"):
                issues.append(Issue(code="SIGNAL_MISMATCH", level="error", message=f"信号类型为 {sig_u} 但地址区域为 {area_u}"))
            elif sig_u in ("DO", "AO") and area_u != "Q" and (sig_u, area_u) != ("AO", "AQ"):
                issues.append(Issue(code="SIGNAL_MISMATCH", level="error", message=f"信号类型为 {sig_u} 但地址区域为 {area_u}"))

        # CODESYS Address Alignment
        if p.address and p.address.area.upper() in ("AI", "AQ") and p.address.byte % 2:
            issues.append(Issue(code="ADDR_INVALID", level="error", message=f"模拟量地址须为偶数: {p.address.raw}"))
        if p.address and p.address.area.upper() not in SMART_AREAS:
            w_u = p.address.width.upper()
            b_val = p.address.byte
            if w_u == "W" and b_val % 2 != 0:
                issues.append(Issue(code="CODESYS_ADDR_ALIGN", level="warning", message=f"字地址字节偏移 {b_val} 在 CODESYS 下未按 2 字节对齐"))
            elif w_u == "D" and b_val % 4 != 0:
                issues.append(Issue(code="CODESYS_ADDR_ALIGN", level="warning", message=f"双字地址字节偏移 {b_val} 在 CODESYS 下未按 4 字节对齐"))

        # Name Checks
        if not p.name or p.name_status == "pending":
            issues.append(Issue(code="NAME_MISSING", level="warning", message="点位缺少规范名称（或包含未翻译词）"))
        else:
            name = p.name
            # NAME_TOO_LONG
            if len(name) > max_length:
                issues.append(Issue(code="NAME_TOO_LONG", level="warning", message=f"名称长度 {len(name)} 超过最大长度 {max_length}"))

            # NAME_INVALID (只能字母、数字、下划线，不能数字开头，不能连续下划线，不能以下划线结尾)
            is_valid_ident = (
                bool(re.match(r"^[A-Za-z][A-Za-z0-9_]*$", name))
                and not name.endswith("_")
                and "__" not in name
            )
            if not is_valid_ident:
                issues.append(Issue(code="NAME_INVALID", level="error", message=f"名称不是合法标识符: '{name}'"))

            # NAME_KEYWORD
            if name.upper() in IEC_KEYWORDS or name.upper() in IEC_DATA_TYPES:
                issues.append(Issue(code="NAME_KEYWORD", level="error", message=f"名称是 IEC 61131-3 关键字或数据类型: '{name}'"))

    # 2. Cross-point checks: ADDR_DUPLICATE
    addr_groups: dict[tuple, list[Point]] = {}
    for p in workfile.points:
        if not p.spare and p.address:
            key = (p.address.area.upper(), p.address.width.upper(), p.address.byte, p.address.bit)
            addr_groups.setdefault(key, []).append(p)

    for key, pts in addr_groups.items():
        if len(pts) > 1:
            for p in pts:
                issues = point_issues[p.id]
                addr_text = p.address.raw or f"{key[0]}{key[1]}{key[2]}"
                if not any(i.code == "ADDR_DUPLICATE" for i in issues):
                    issues.append(Issue(code="ADDR_DUPLICATE", level="error", message=f"与点位 {[x.id for x in pts if x.id != p.id]} 地址完全重复: {addr_text}"))

    # 3. Cross-point checks: ADDR_OVERLAP
    # Check overlaps between word/dword and bits/bytes in the same area
    spans = []
    for p in workfile.points:
        if not p.spare and p.address:
            sp = _get_byte_span(p)
            if sp:
                spans.append((p, sp))

    for i in range(len(spans)):
        p1, (area1, s1, e1, bit1, w1) = spans[i]
        for j in range(i + 1, len(spans)):
            p2, (area2, s2, e2, bit2, w2) = spans[j]
            if area1 != area2:
                continue

            # Skip if exact same address (handled by ADDR_DUPLICATE)
            if w1 == w2 and s1 == s2 and bit1 == bit2:
                continue

            # If both are bit addresses (X) on the same byte, different bits do not overlap
            if w1 == "X" and w2 == "X" and s1 == s2 and bit1 != bit2:
                continue

            # Check byte interval intersection
            if max(s1, s2) <= min(e1, e2):
                msg = f"地址区间 [{s1}..{e1}] 与点位 {p2.id} 地址区间 [{s2}..{e2}] 发生重叠"
                if not any(iss.code == "ADDR_OVERLAP" for iss in point_issues[p1.id]):
                    point_issues[p1.id].append(Issue(code="ADDR_OVERLAP", level="error", message=msg))
                msg2 = f"地址区间 [{s2}..{e2}] 与点位 {p1.id} 地址区间 [{s1}..{e1}] 发生重叠"
                if not any(iss.code == "ADDR_OVERLAP" for iss in point_issues[p2.id]):
                    point_issues[p2.id].append(Issue(code="ADDR_OVERLAP", level="error", message=msg2))

    # 4. Cross-point checks: NAME_DUPLICATE
    name_groups: dict[str, list[Point]] = {}
    for p in workfile.points:
        if p.name and p.name_status != "pending":
            name_lower = p.name.strip().lower()
            name_groups.setdefault(name_lower, []).append(p)

    for n_lower, pts in name_groups.items():
        if len(pts) > 1:
            for p in pts:
                issues = point_issues[p.id]
                other_ids = [x.id for x in pts if x.id != p.id]
                if not any(i.code == "NAME_DUPLICATE" for i in issues):
                    issues.append(Issue(code="NAME_DUPLICATE", level="error", message=f"名称与点位 {other_ids} 重复: '{p.name}'"))

    # Update point.issues and build summary
    total_errors = 0
    total_warnings = 0
    issues_by_code: dict[str, int] = {}
    all_issues_flat = []

    for p in workfile.points:
        p.issues = point_issues[p.id]
        for iss in p.issues:
            if iss.level == "error":
                total_errors += 1
            else:
                total_warnings += 1
            issues_by_code[iss.code] = issues_by_code.get(iss.code, 0) + 1
            all_issues_flat.append({
                "point_id": p.id,
                "code": iss.code,
                "level": iss.level,
                "message": iss.message,
            })

    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="validate",
            summary=f"完成校验：发现 {total_errors} 个错误，{total_warnings} 个警告",
        )
    )

    return {
        "valid": total_errors == 0,
        "summary": {
            "total_points": len(workfile.points),
            "error_count": total_errors,
            "warning_count": total_warnings,
            "issues_by_code": issues_by_code,
        },
        "issues": all_issues_flat,
    }
