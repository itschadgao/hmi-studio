"""Excel and CSV reader module supporting merged cells expansion and encoding auto-detection."""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional, Union

import openpyxl
import xlrd

from ..errors import KernelError


def col_letter_to_index(letter: str) -> int:
    """Convert column letter 'A' -> 0, 'B' -> 1, 'AA' -> 26."""
    res = 0
    clean = letter.strip().upper()
    if not clean:
        raise ValueError("Empty column letter")
    for ch in clean:
        if "A" <= ch <= "Z":
            res = res * 26 + (ord(ch) - ord("A") + 1)
        else:
            raise ValueError(f"Invalid character in column letter: {letter!r}")
    return res - 1


def col_index_to_letter(idx: int) -> str:
    """Convert 0-based column index 0 -> 'A', 1 -> 'B', 26 -> 'AA'."""
    if idx < 0:
        raise ValueError(f"Column index cannot be negative: {idx}")
    idx += 1
    res: list[str] = []
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        res.append(chr(ord("A") + rem))
    return "".join(reversed(res))


@dataclass
class SheetGrid:
    """In-memory 2D representation of a worksheet."""

    name: str
    rows: int
    cols: int
    data: list[list[Any]] = field(default_factory=list)
    merged_ranges: list[str] = field(default_factory=list)


def _normalize_cell_value(val: Any) -> Any:
    """Normalize raw cell value to JSON-friendly scalar."""
    if val is None:
        return None
    if isinstance(val, str):
        s = val.strip()
        return s if s else None
    if isinstance(val, float) and val.is_integer():
        return int(val)
    if hasattr(val, "isoformat"):
        return val.isoformat()
    return val


def read_csv_file(path: Union[str, Path]) -> tuple[list[SheetGrid], dict[str, Any]]:
    """Read CSV file trying UTF-8-BOM, UTF-8, and GBK encodings."""
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"CSV file not found: {path}")

    raw_bytes = p.read_bytes()
    encodings = ["utf-8-sig", "utf-8", "gbk"]
    used_encoding = None
    decoded_text = None

    for enc in encodings:
        try:
            if enc == "utf-8-sig" and not raw_bytes.startswith(b"\xef\xbb\xbf"):
                continue
            text = raw_bytes.decode(enc)
            used_encoding = "utf-8-bom" if enc == "utf-8-sig" else enc
            decoded_text = text
            break
        except UnicodeDecodeError:
            continue

    if decoded_text is None:
        raise KernelError("FILE_ENCODING_ERROR", f"Cannot decode CSV file {path} with UTF-8-BOM, UTF-8, or GBK")

    reader = csv.reader(io.StringIO(decoded_text))
    raw_rows = [list(r) for r in reader]

    # Clean rows and trim trailing empty rows
    data: list[list[Any]] = []
    max_cols = 0
    for row in raw_rows:
        cleaned_row = [_normalize_cell_value(c) for c in row]
        if any(c is not None for c in cleaned_row):
            max_cols = max(max_cols, len(cleaned_row))
            data.append(cleaned_row)

    # Pad rows to uniform width
    for row in data:
        if len(row) < max_cols:
            row.extend([None] * (max_cols - len(row)))

    grid = SheetGrid(
        name=p.stem,
        rows=len(data),
        cols=max_cols,
        data=data,
        merged_ranges=[],
    )
    return [grid], {"encoding": used_encoding}


def read_xlsx_file(path: Union[str, Path]) -> tuple[list[SheetGrid], dict[str, Any]]:
    """Read .xlsx / .xlsm workbook expanding merged cells to top-left value."""
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Excel file not found: {path}")

    try:
        wb = openpyxl.load_workbook(p, data_only=True)
    except Exception as exc:
        raise KernelError("BAD_FILE", f"Failed to load workbook {path}: {exc}")

    sheets: list[SheetGrid] = []

    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        merged_strs = [str(r) for r in ws.merged_cells.ranges]

        # Read initial values
        raw_rows: list[list[Any]] = []
        max_r = ws.max_row or 0
        max_c = ws.max_column or 0

        for r in range(1, max_r + 1):
            row_vals = [_normalize_cell_value(ws.cell(r, c).value) for c in range(1, max_c + 1)]
            raw_rows.append(row_vals)

        # Expand merged cells
        for rng in ws.merged_cells.ranges:
            top_val = _normalize_cell_value(ws.cell(rng.min_row, rng.min_col).value)
            for r in range(rng.min_row, rng.max_row + 1):
                if r - 1 < len(raw_rows):
                    for c in range(rng.min_col, rng.max_col + 1):
                        if c - 1 < len(raw_rows[r - 1]):
                            raw_rows[r - 1][c - 1] = top_val

        # Trim trailing empty rows
        while raw_rows and all(v is None for v in raw_rows[-1]):
            raw_rows.pop()

        # Find actual max non-empty column
        actual_max_cols = 0
        for row in raw_rows:
            for idx in range(len(row) - 1, -1, -1):
                if row[idx] is not None:
                    actual_max_cols = max(actual_max_cols, idx + 1)
                    break

        trimmed_data = [row[:actual_max_cols] for row in raw_rows]

        sheets.append(
            SheetGrid(
                name=sheet_name,
                rows=len(trimmed_data),
                cols=actual_max_cols,
                data=trimmed_data,
                merged_ranges=merged_strs,
            )
        )

    return sheets, {"format": "xlsx"}


def read_xls_file(path: Union[str, Path]) -> tuple[list[SheetGrid], dict[str, Any]]:
    """Read legacy .xls workbook expanding merged cells to top-left value."""
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Excel file not found: {path}")

    try:
        book = xlrd.open_workbook(p, formatting_info=True)
    except Exception:
        # Fallback if formatting_info fails
        try:
            book = xlrd.open_workbook(p)
        except Exception as exc:
            raise KernelError("BAD_FILE", f"Failed to load .xls file {path}: {exc}")

    sheets: list[SheetGrid] = []

    for sheet_idx in range(book.nsheets):
        sh = book.sheet_by_index(sheet_idx)
        raw_rows: list[list[Any]] = []
        for r in range(sh.nrows):
            row_vals = [_normalize_cell_value(sh.cell_value(r, c)) for c in range(sh.ncols)]
            raw_rows.append(row_vals)

        # Merge ranges in xlrd: (rlow, rhigh, clow, chigh)
        merged_strs: list[str] = []
        merged_cells = getattr(sh, "merged_cells", [])
        for rlow, rhigh, clow, chigh in merged_cells:
            start_ref = f"{col_index_to_letter(clow)}{rlow + 1}"
            end_ref = f"{col_index_to_letter(chigh - 1)}{rhigh}"
            merged_strs.append(f"{start_ref}:{end_ref}")
            top_val = _normalize_cell_value(sh.cell_value(rlow, clow))
            for r in range(rlow, rhigh):
                if r < len(raw_rows):
                    for c in range(clow, chigh):
                        if c < len(raw_rows[r]):
                            raw_rows[r][c] = top_val

        # Trim trailing empty rows
        while raw_rows and all(v is None for v in raw_rows[-1]):
            raw_rows.pop()

        actual_max_cols = 0
        for row in raw_rows:
            for idx in range(len(row) - 1, -1, -1):
                if row[idx] is not None:
                    actual_max_cols = max(actual_max_cols, idx + 1)
                    break

        trimmed_data = [row[:actual_max_cols] for row in raw_rows]

        sheets.append(
            SheetGrid(
                name=sh.name,
                rows=len(trimmed_data),
                cols=actual_max_cols,
                data=trimmed_data,
                merged_ranges=merged_strs,
            )
        )

    return sheets, {"format": "xls"}


def read_workbook_grids(path: Union[str, Path]) -> tuple[list[SheetGrid], dict[str, Any]]:
    """Inspect file extension and read sheets into SheetGrid objects."""
    p = Path(path)
    suffix = p.suffix.lower()

    if suffix in (".xlsx", ".xlsm"):
        return read_xlsx_file(p)
    elif suffix == ".xls":
        return read_xls_file(p)
    elif suffix == ".csv":
        return read_csv_file(p)
    else:
        raise KernelError("UNSUPPORTED_FORMAT", f"Unsupported file extension: {p.suffix}")
