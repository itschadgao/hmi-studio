"""Organized point table export for human review (*.xlsx)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from ..address import SMART_AREAS, to_codesys, to_s7_200_smart, to_tia
from ..model import HistoryItem, Workfile
from ..rules.parser import NamingRules
from .common import check_file_overwrite, resolve_rules, validate_before_export

ORGANIZED_HEADERS = [
    "序号",
    "原始描述",
    "信号",
    "博途地址",
    "CODESYS 地址",
    "规范名称",
    "状态",
    "问题",
]

PENDING_TERMS_HEADERS = [
    "未识别词",
    "出现次数",
    "示例描述",
]


def export_organized(
    workfile: Workfile,
    out_path: Union[str, Path],
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export workfile points to formatted Excel workbook for human review.
    Sheet 1: 整理后点表 (frozen header, colored issue rows, auto column widths)
    Sheet 2: 待翻译词 (pending unknown terms)

    Args:
        workfile: Loaded Workfile object.
        out_path: Destination .xlsx path.
        rules: Optional rules object/path/dict. Defaults to workfile rules.
        force: If True, proceed even if validation reports errors.
        overwrite: If True, overwrite destination if it exists.

    Returns:
        dict with export summary and points count.
    """
    dest = Path(out_path)
    check_file_overwrite(dest, overwrite=overwrite)

    rules_obj = resolve_rules(workfile, rules)
    val_res = validate_before_export(workfile, rules_obj, force=force)

    wb = openpyxl.Workbook()

    # Style definitions
    header_font = Font(name="Segoe UI", size=10, bold=True, color="111827")
    header_fill = PatternFill(start_color="F3F4F6", end_color="F3F4F6", fill_type="solid")
    regular_font = Font(name="Segoe UI", size=10)
    bold_font = Font(name="Segoe UI", size=10, bold=True)

    error_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")     # Light red (50/100)
    warning_fill = PatternFill(start_color="FEF9C3", end_color="FEF9C3", fill_type="solid")   # Light yellow (50/100)

    thin_border = Border(
        left=Side(style="thin", color="E5E7EB"),
        right=Side(style="thin", color="E5E7EB"),
        top=Side(style="thin", color="E5E7EB"),
        bottom=Side(style="thin", color="E5E7EB"),
    )

    # ==========================================
    # Sheet 1: 整理后点表
    # ==========================================
    ws_points = wb.active
    ws_points.title = "整理后点表"
    ws_points.freeze_panes = "A2"

    # Write Header
    # A table with V, AIW or AQW addresses belongs to an S7-200 SMART; the other notations do not apply to it.
    smart = any(p.address and p.address.area in SMART_AREAS for p in workfile.points)
    headers = [{"博途地址": "S7-200 SMART 地址"}.get(h, h) if smart else h for h in ORGANIZED_HEADERS]
    for col_idx, h_text in enumerate(headers, start=1):
        cell = ws_points.cell(row=1, column=col_idx, value=h_text)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = thin_border
        cell.alignment = Alignment(horizontal="center", vertical="center")

    ws_points.row_dimensions[1].height = 24

    # Write Data
    for row_idx, point in enumerate(workfile.points, start=2):
        has_error = any(i.level == "error" for i in point.issues)
        has_warning = any(i.level == "warning" for i in point.issues)

        # Background fill according to issue severity
        row_fill = None
        if has_error:
            row_fill = error_fill
        elif has_warning:
            row_fill = warning_fill

        tia_addr = (to_s7_200_smart if smart else to_tia)(point.address) if point.address else ""
        cds_addr = to_codesys(point.address) if point.address and not smart else ""
        if cds_addr is None:
            cds_addr = ""

        issues_summary = "; ".join(i.message for i in point.issues) if point.issues else ""

        row_values = [
            row_idx - 1,
            point.description or "",
            point.signal or "",
            tia_addr,
            cds_addr,
            point.name or "",
            point.name_status or "",
            issues_summary,
        ]

        for col_idx, val in enumerate(row_values, start=1):
            cell = ws_points.cell(row=row_idx, column=col_idx, value=val)
            cell.font = regular_font
            cell.border = thin_border
            if row_fill:
                cell.fill = row_fill

            if col_idx in (1, 3, 7):  # 序号, 信号, 状态
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif col_idx in (4, 5):   # 地址
                cell.alignment = Alignment(horizontal="center", vertical="center")
            else:
                cell.alignment = Alignment(vertical="center")

        ws_points.row_dimensions[row_idx].height = 20

    # Auto-adjust column widths for Sheet 1
    for col in ws_points.columns:
        col_letter = get_column_letter(col[0].column)
        max_len = 0
        for cell in col:
            val = cell.value
            if val is not None:
                s = str(val)
                char_len = sum(2 if ord(c) > 127 else 1 for c in s)
                if char_len > max_len:
                    max_len = char_len
        ws_points.column_dimensions[col_letter].width = max(max_len + 3, 10)

    # ==========================================
    # Sheet 2: 待翻译词
    # ==========================================
    ws_terms = wb.create_sheet(title="待翻译词")
    ws_terms.freeze_panes = "A2"

    for col_idx, h_text in enumerate(PENDING_TERMS_HEADERS, start=1):
        cell = ws_terms.cell(row=1, column=col_idx, value=h_text)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = thin_border
        cell.alignment = Alignment(horizontal="center", vertical="center")

    ws_terms.row_dimensions[1].height = 24

    for row_idx, item in enumerate(workfile.pending_terms, start=2):
        examples_str = "; ".join(item.examples) if item.examples else ""
        row_values = [
            item.term,
            item.count,
            examples_str,
        ]
        for col_idx, val in enumerate(row_values, start=1):
            cell = ws_terms.cell(row=row_idx, column=col_idx, value=val)
            cell.font = regular_font
            cell.border = thin_border
            if col_idx == 2:  # 出现次数
                cell.alignment = Alignment(horizontal="center", vertical="center")
            else:
                cell.alignment = Alignment(vertical="center")

        ws_terms.row_dimensions[row_idx].height = 20

    # Auto-adjust column widths for Sheet 2
    for col in ws_terms.columns:
        col_letter = get_column_letter(col[0].column)
        max_len = 0
        for cell in col:
            val = cell.value
            if val is not None:
                s = str(val)
                char_len = sum(2 if ord(c) > 127 else 1 for c in s)
                if char_len > max_len:
                    max_len = char_len
        ws_terms.column_dimensions[col_letter].width = max(max_len + 3, 12)

    wb.save(dest)

    # Append history to workfile
    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="export_organized",
            summary=(
                f"导出整理后点表：共 {len(workfile.points)} 个点位，"
                f"{len(workfile.pending_terms)} 个待翻译词至 {dest.name}"
            ),
        )
    )

    return {
        "success": True,
        "format": "organized",
        "out_file": str(dest.resolve()),
        "points_count": len(workfile.points),
        "pending_terms_count": len(workfile.pending_terms),
        "validation_summary": val_res.get("summary", {}),
    }
