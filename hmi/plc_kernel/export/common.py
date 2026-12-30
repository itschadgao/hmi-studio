"""Common utilities and pre-export validation for export modules."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional, Union

from ..errors import KernelError
from ..address import to_tia
from ..model import Point, Workfile
from ..paths import resolve_rules_ref
from ..rules.parser import NamingRules, parse_rules
from ..validate import validate


def resolve_rules(
    workfile: Workfile,
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
) -> NamingRules:
    """Resolve and parse NamingRules from various input types."""
    if rules is None:
        rules_path = resolve_rules_ref(workfile.rules_path)
        return parse_rules(rules_path)
    if isinstance(rules, NamingRules):
        return rules
    if isinstance(rules, (str, Path)):
        return parse_rules(rules)
    if isinstance(rules, dict):
        return NamingRules(
            naming_format=rules.get("naming_format", {}),
            signals=rules.get("signals", {}),
            export_settings=rules.get("export_settings", {}),
            organize_rules=rules.get("organize_rules", {}),
        )
    return parse_rules(resolve_rules_ref("rules/naming.md"))


def validate_before_export(
    workfile: Workfile,
    rules_obj: NamingRules,
    force: bool = False,
) -> dict[str, Any]:
    """
    Run validation before export.
    If error_count > 0 and force is False, raises KernelError('VALIDATION_ERROR').
    Returns validation result dict.
    """
    val_res = validate(workfile, rules=rules_obj)
    err_count = val_res.get("summary", {}).get("error_count", 0)
    if err_count > 0 and not force:
        rows = [f"{row['point_id']} {row['message']}" for row in val_res["issues"] if row["level"] == "error"]
        more = f"；另有 {len(rows) - 3} 个" if len(rows) > 3 else ""
        raise KernelError(
            code="VALIDATION_ERROR",
            message=f"点表有 {err_count} 个错误，没有导出：{'；'.join(rows[:3])}{more}。请先修正，确认仍要导出时再选择强制导出（force=true）。",
            detail=val_res,
        )
    return val_res


def export_warning(kind: str, text: str, rows: list[tuple[Point, str]]) -> dict[str, Any]:
    """One kind of problem the engineer should know about, with the points it concerns."""
    return {
        "kind": kind,
        "text": f"{len(rows)} 个点" + text,
        "count": len(rows),
        "points": [{"id": point.id, "name": name, "description": point.description or "",
                    "address": (point.address.raw or to_tia(point.address)) if point.address else ""}
                   for point, name in rows[:50]],
    }


def export_names(points: list[Point]) -> tuple[list[str], list[dict[str, Any]]]:
    """
    Give every exported point a name that no other point has (PLC names ignore case).
    A repeated name gets a suffix, and a point without a name uses its ID.
    Returns the names in point order, and warnings that list those points.
    """
    taken = {point.name.lower() for point in points if point.name}
    used: set[str] = set()
    names: list[str] = []
    renamed: list[tuple[Point, str]] = []
    unnamed: list[tuple[Point, str]] = []
    for point in points:
        base = point.name or point.id
        name, n = base, 2
        while name.lower() in used or (name.lower() in taken and name != point.name):
            name, n = f"{base}_{n}", n + 1
        used.add(name.lower())
        names.append(name)
        if not point.name:
            unnamed.append((point, name))
        elif name != base:
            renamed.append((point, name))
    warnings = []
    if renamed:
        warnings.append(export_warning("renamed", "与其他点重名，已加后缀导出，请核对是否重复录入", renamed))
    if unnamed:
        warnings.append(export_warning("unnamed", "还没有名称，暂用点号作变量名", unnamed))
    return names, warnings


def check_file_overwrite(target_path: Path, overwrite: bool = False) -> None:
    """Ensure target path does not exist or overwrite is enabled."""
    if target_path.exists() and not overwrite:
        raise KernelError(
            code="FILE_EXISTS",
            message=f"Output file already exists: {target_path}. Pass overwrite=True to overwrite.",
        )
    target_path.parent.mkdir(parents=True, exist_ok=True)
