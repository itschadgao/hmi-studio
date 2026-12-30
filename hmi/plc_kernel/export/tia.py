"""Siemens TIA Portal V20 PLC Tags table export (xlsx)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

from ..address import SMART_AREAS, to_tia
from ..model import HistoryItem, Workfile
from ..rules.parser import NamingRules
from .common import check_file_overwrite, export_names, export_warning, resolve_rules, validate_before_export

TIA_HEADERS = [
    "Name",
    "Path",
    "Data Type",
    "Logical Address",
    "Comment",
    "Hmi Visible",
    "Hmi Accessible",
    "Hmi Writeable",
    "Typeobject ID",
    "Version ID",
]


def export_tia(
    workfile: Workfile,
    out_path: Union[str, Path],
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export workfile points to Siemens TIA Portal V20 PLC Tags table (*.xlsx).

    Args:
        workfile: Loaded Workfile object.
        out_path: Destination .xlsx path.
        rules: Optional rules object/path/dict. Defaults to workfile rules.
        force: If True, proceed even if validation reports errors.
        overwrite: If True, overwrite destination if it exists.

    Returns:
        dict with export summary, points count, and calibration notes.
    """
    dest = Path(out_path)
    check_file_overwrite(dest, overwrite=overwrite)

    rules_obj = resolve_rules(workfile, rules)
    val_res = validate_before_export(workfile, rules_obj, force=force)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "PLC Tags"

    # Style definitions
    header_font = Font(name="Segoe UI", size=10, bold=True, color="1F2937")
    header_fill = PatternFill(start_color="F3F4F6", end_color="F3F4F6", fill_type="solid")
    regular_font = Font(name="Segoe UI", size=10)
    thin_border = Border(
        left=Side(style="thin", color="E5E7EB"),
        right=Side(style="thin", color="E5E7EB"),
        top=Side(style="thin", color="E5E7EB"),
        bottom=Side(style="thin", color="E5E7EB"),
    )

    # 1. Write Header Row
    for col_idx, col_name in enumerate(TIA_HEADERS, start=1):
        cell = ws.cell(row=1, column=col_idx, value=col_name)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = thin_border
        cell.alignment = Alignment(horizontal="center", vertical="center")

    ws.row_dimensions[1].height = 24

    # Table name template
    table_template = rules_obj.export_settings.get("tia_table_name") or "IO_{signal}"

    # 2. Write Data Rows
    names, warnings = export_names(workfile.points)
    mismatched, unaddressed, smart_only = [], [], []
    for row_idx, (point, name_val) in enumerate(zip(workfile.points, names), start=2):
        sig = (point.signal or "").upper()
        # Compute Path
        if "{signal}" in table_template:
            sig_part = sig if sig else "IO"
            path_val = table_template.replace("{signal}", sig_part)
        else:
            path_val = table_template

        # Compute Data Type
        data_type = ""
        if sig in rules_obj.signals:
            data_type = rules_obj.signals[sig].tia_type
        if not data_type:
            data_type = point.data_type or ("Bool" if sig in ("DI", "DO") else "Int")

        # Logical Address
        addr_str = to_tia(point.address) if point.address else ""

        if not point.address:
            unaddressed.append((point, name_val))
        elif point.address.area in SMART_AREAS:
            smart_only.append((point, name_val))
        elif (point.address.width == "X") != (data_type.lower() == "bool"):
            mismatched.append((point, name_val))

        row_values = [
            name_val,
            path_val,
            data_type,
            addr_str,
            point.description or "",
            True,   # Hmi Visible
            True,   # Hmi Accessible
            True,   # Hmi Writeable
            "",     # Typeobject ID
            "",     # Version ID
        ]

        for col_idx, val in enumerate(row_values, start=1):
            cell = ws.cell(row=row_idx, column=col_idx, value=val)
            cell.font = regular_font
            cell.border = thin_border
            if isinstance(val, bool):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif col_idx in (1, 4):  # Name, Logical Address
                cell.alignment = Alignment(horizontal="left", vertical="center")
            else:
                cell.alignment = Alignment(vertical="center")

        ws.row_dimensions[row_idx].height = 20

    # Auto-adjust column widths
    for col in ws.columns:
        col_letter = get_column_letter(col[0].column)
        max_len = 0
        for cell in col:
            val = cell.value
            if val is not None:
                s = str(val)
                # Count length with wide characters counted as 2
                char_len = sum(2 if ord(c) > 127 else 1 for c in s)
                if char_len > max_len:
                    max_len = char_len
        ws.column_dimensions[col_letter].width = max(max_len + 3, 12)

    wb.save(dest)

    if mismatched:
        warnings.append(export_warning("mismatched", "的地址与数据类型不符，导入博途前请改正", mismatched))
    if unaddressed:
        warnings.append(export_warning("unaddressed", "缺少地址，导入博途前请补上", unaddressed))

    if smart_only:
        warnings.append(export_warning("smart_only", "使用 S7-200 SMART 的 V、AIW 或 AQW 地址，博途没有这些地址区，已留空", smart_only))

    # Append history to workfile
    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="export_tia",
            summary=f"导出博途 V20 变量表：共 {len(workfile.points)} 个点位至 {dest.name}",
        )
    )

    return {
        "success": True,
        "format": "tia",
        "out_file": str(dest.resolve()),
        "points_count": len(workfile.points),
        "warnings": warnings,
        "validation_summary": val_res.get("summary", {}),
        "uncalibrated": True,
        "notes": [
            "Exported according to Siemens TIA Portal V20 PLC Tags specification.",
            "Uncalibrated against user reference files (samples/reference/ is empty).",
            "Uncertain format detail: Verify whether column headers require localized names or specific casing in TIA V20 Chinese edition.",
        ],
    }
