"""Mapping suggestion and validation from workbook inspection."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Optional, Union

from .inspector import inspect_workbook

# Roles expected in columns mapping
KNOWN_ROLES = (
    "address",
    "description",
    "signal",
    "byte",
    "bit",
    "name",
    "comment",
    "data_type",
    "cabinet",
    "module",
    "channel",
    "index",
)


def suggest_mapping(inspection_or_path: Union[dict[str, Any], str, Path]) -> dict[str, Any]:
    """
    Generate suggested mapping from inspection result or workbook path.
    Conforms to KERNEL-SPEC Section 6.2.
    """
    if isinstance(inspection_or_path, (str, Path)):
        inspection = inspect_workbook(inspection_or_path)
    else:
        inspection = inspection_or_path

    sheets_mapping: list[dict[str, Any]] = []

    for sheet in inspection.get("sheets", []):
        sheet_name = sheet.get("name", "")
        header_candidates = sheet.get("header_candidates", [])
        column_guesses = sheet.get("column_guesses", [])
        sample_rows = sheet.get("sample_rows", [])

        if header_candidates:
            best_cand = header_candidates[0]
            header_row = int(best_cand["row"])
            data_start_row = int(best_cand.get("data_start_row", header_row + 1))
        else:
            header_row = 1
            data_start_row = 2

        # Role to column mapping
        columns: dict[str, Optional[str]] = {role: None for role in KNOWN_ROLES}

        # Group guesses by role with confidence >= 0.6
        role_candidates: dict[str, list[dict[str, Any]]] = {}
        for guess in column_guesses:
            role = guess.get("role")
            conf = float(guess.get("confidence", 0.0))
            if role in KNOWN_ROLES and conf >= 0.6:
                role_candidates.setdefault(role, []).append(guess)

        # Select highest confidence column for each role
        for role, guesses in role_candidates.items():
            guesses.sort(key=lambda g: float(g.get("confidence", 0.0)), reverse=True)
            columns[role] = guesses[0]["col"]

        # Default signal from sheet name
        default_signal = None
        s_upper = sheet_name.strip().upper()
        if s_upper in ("DI", "DO", "AI", "AO"):
            default_signal = s_upper
        elif "DI" in s_upper or "数字输入" in s_upper or "开关量输入" in s_upper:
            default_signal = "DI"
        elif "DO" in s_upper or "数字输出" in s_upper or "开关量输出" in s_upper:
            default_signal = "DO"
        elif "AI" in s_upper or "模拟量输入" in s_upper:
            default_signal = "AI"
        elif "AO" in s_upper or "模拟量输出" in s_upper:
            default_signal = "AO"

        # Detect CODESYS address style from address column samples
        address_style = "auto"
        addr_col = columns.get("address")
        if addr_col:
            # Check sample rows or cell values for %IX / %QX
            all_text_samples = " ".join(
                str(cell) for row in sample_rows for cell in row if cell is not None
            )
            if re.search(r"%[IQ]X\d+\.[0-7]", all_text_samples, re.IGNORECASE):
                address_style = "codesys"

        sheet_mapping = {
            "name": sheet_name,
            "header_row": header_row,
            "data_start_row": data_start_row,
            "data_end_row": None,
            "columns": columns,
            "default_signal": default_signal,
            "address_style": address_style,
            "skip_rows_when": ["description 为空且 address 为空"],
        }
        sheets_mapping.append(sheet_mapping)

    return {"sheets": sheets_mapping}
