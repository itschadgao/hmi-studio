"""Excel and CSV processing package for PLC Kernel."""

from __future__ import annotations

from .inspector import inspect_workbook
from .loader import load_points
from .mapping import suggest_mapping
from .profiles import list_profiles, load_profile, save_profile
from .reader import (
    SheetGrid,
    col_index_to_letter,
    col_letter_to_index,
    read_csv_file,
    read_xls_file,
    read_xlsx_file,
    read_workbook_grids,
)

__all__ = [
    "SheetGrid",
    "col_letter_to_index",
    "col_index_to_letter",
    "read_csv_file",
    "read_excel_file",
    "read_workbook_grids",
    "inspect_workbook",
    "suggest_mapping",
    "save_profile",
    "load_profile",
    "list_profiles",
    "load_points",
]
