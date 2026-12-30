"""STEP 7-Micro/WIN SMART symbol table (xlsx with the columns symbol, address, comment)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

import openpyxl
from openpyxl.styles import Font

from ..address import to_s7_200_smart
from ..model import HistoryItem, Workfile
from ..rules.parser import NamingRules
from .common import check_file_overwrite, export_names, export_warning, resolve_rules, validate_before_export

SMART_HEADERS = ["符号", "地址", "注释"]
NAME_LIMIT = 23


def export_s7_200_smart(
    workfile: Workfile,
    out_path: Union[str, Path],
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Export the points in the column order of the symbol table, ready to paste into it."""
    dest = Path(out_path)
    check_file_overwrite(dest, overwrite=overwrite)
    val_res = validate_before_export(workfile, resolve_rules(workfile, rules), force=force)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "符号表"
    ws.append(SMART_HEADERS)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    names, warnings = export_names(workfile.points)
    unaddressed, analog, long = [], [], []
    for point, name in zip(workfile.points, names):
        address = to_s7_200_smart(point.address) if point.address else ""
        # Text cells, so a description that starts with "=" does not turn into a formula.
        ws.append([name, address, None])
        comment = ws.cell(row=ws.max_row, column=3, value=point.description or "")
        comment.data_type = "s"
        if not point.address:
            unaddressed.append((point, name))
        elif (point.signal or "").upper() in ("AI", "AO") and point.address.area in ("I", "Q"):
            analog.append((point, name))
        if len(name) > NAME_LIMIT:
            long.append((point, name))
    for column, width in zip("ABC", (30, 14, 50)):
        ws.column_dimensions[column].width = width
    ws.freeze_panes = "A2"
    wb.save(dest)

    if unaddressed:
        warnings.append(export_warning("unaddressed", "缺少地址，粘贴到符号表前请补上", unaddressed))
    if analog:
        warnings.append(export_warning("analog_area", "是模拟量，但用了 I 或 Q 区地址。S7-200 SMART 的模拟量通道为 AIW、AQW，请核对", analog))
    if long:
        warnings.append(export_warning("name_length", f"的名称超过 {NAME_LIMIT} 个字符，编程软件可能不接受，请缩短", long))
    workfile.history.append(HistoryItem(
        time=datetime.now(timezone.utc).isoformat(), action="export_s7_200_smart",
        summary=f"导出 S7-200 SMART 符号表：共 {len(workfile.points)} 个点位至 {dest.name}"))
    return {"success": True, "format": "s7_200_smart", "out_file": str(dest.resolve()), "points_count": len(workfile.points),
            "warnings": warnings, "validation_summary": val_res.get("summary", {})}
