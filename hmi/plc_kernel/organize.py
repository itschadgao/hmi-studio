"""Point organization logic conforming to KERNEL-SPEC Section 9."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from .model import HistoryItem, Point, Workfile
from .paths import resolve_rules_ref
from .rules.parser import NamingRules, parse_rules


def _get_sort_key(point: Point, signal_order: list[str]) -> tuple:
    """Generate sorting key for a point based on signal type and address."""
    # 1. Signal type rank
    sig = point.signal.upper() if point.signal else ""
    if sig in signal_order:
        sig_rank = signal_order.index(sig)
    else:
        sig_rank = len(signal_order)

    # 2. Address rank
    if point.address:
        has_addr = 0
        area_map = {"I": 0, "Q": 1, "AI": 2, "AQ": 3, "M": 4, "V": 5}
        area_rank = area_map.get(point.address.area.upper(), 9)
        byte_val = point.address.byte
        bit_val = point.address.bit if point.address.bit is not None else -1
        width_map = {"X": 0, "B": 1, "W": 2, "D": 3}
        width_rank = width_map.get(point.address.width.upper(), 9)
    else:
        has_addr = 1
        area_rank = 9
        byte_val = 999999
        bit_val = 999999
        width_rank = 9

    return (sig_rank, has_addr, area_rank, byte_val, bit_val, width_rank)


def organize(
    workfile: Workfile,
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
) -> Workfile:
    """
    Sort points in workfile by signal type and memory address.
    Preserves point IDs and filters completely blank rows.
    Follows KERNEL-SPEC Section 9.
    """
    if rules is None:
        rules_path = resolve_rules_ref(workfile.rules_path)
        rules_obj = parse_rules(rules_path)
    elif isinstance(rules, (str, Path)):
        rules_obj = parse_rules(rules)
    elif isinstance(rules, dict):
        rules_obj = NamingRules(
            organize_rules=rules.get("organize_rules", {}),
        )
    else:
        rules_obj = rules

    org_cfg = rules_obj.organize_rules
    signal_order = [s.upper() for s in org_cfg.get("signal_order", ["DI", "DO", "AI", "AO"])]

    # Filter out completely empty points (no description, no address, no raw values)
    valid_points = []
    for p in workfile.points:
        is_empty = (
            not p.description.strip()
            and p.address is None
            and not any(str(v).strip() for v in p.raw.values() if v is not None)
        )
        if not is_empty:
            valid_points.append(p)

    # Sort points using Python's stable Timsort
    valid_points.sort(key=lambda p: _get_sort_key(p, signal_order))

    workfile.points = valid_points
    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="organize",
            summary=f"按信号顺序 ({', '.join(signal_order)}) 和地址整理了 {len(valid_points)} 个点位，保留稳定 ID",
        )
    )

    return workfile
