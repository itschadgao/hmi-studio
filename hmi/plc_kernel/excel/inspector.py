"""Workbook structure inspection and column role guessing."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Optional, Union

from ..address import parse_address
from .reader import SheetGrid, col_index_to_letter, read_workbook_grids

# Common header keywords for scoring and role detection
_HEADER_KEYWORDS = {
    "序号", "no", "no.", "id", "index", "item", "seq",
    "地址", "address", "adresse", "addr", "iec address", "plc address",
    "描述", "说明", "注释", "description", "beschreibung", "comment", "kommentar",
    "类型", "信号", "type", "signal", "io",
    "旧变量名", "变量名", "tag", "old tag", "name", "symbol", "identifier",
    "柜号", "机柜", "cabinet", "panel", "盘柜",
    "模块", "module", "slot", "卡件",
    "通道", "channel", "ch",
    "备注", "备考", "remark", "notes",
    "字节", "byte", "ib", "qb",
    "位", "bit",
    "量程", "range", "单位", "unit", "参数",
}

_SIGNAL_KEYWORDS = {
    "di", "do", "ai", "ao",
    "输入", "输出",
    "模拟量输入", "模拟量输出",
    "数字量输入", "数字量输出",
    "开关量输入", "开关量输出",
    "数字输入", "数字输出",
    "模拟输入", "模拟输出",
    "input", "output",
}

_PLC_DATA_TYPES = {
    "bool", "int", "dint", "sint", "uint", "udint", "usint",
    "real", "lreal", "word", "dword", "lword", "byte", "time", "string",
}


def _is_probable_address(val: Any) -> bool:
    """Check if cell string looks like a PLC address."""
    if val is None:
        return False
    s = str(val).strip()
    if not s:
        return False
    # Quick regex or address parsing
    addr = parse_address(s, address_style="auto")
    return addr is not None


def _is_probable_signal(val: Any) -> bool:
    """Check if cell value matches signal type keywords."""
    if val is None:
        return False
    s = str(val).strip().lower()
    return s in _SIGNAL_KEYWORDS


def _is_probable_data_type(val: Any) -> bool:
    """Check if cell value matches PLC standard data types."""
    if val is None:
        return False
    s = str(val).strip().lower()
    return s in _PLC_DATA_TYPES


def _is_pure_integer(val: Any) -> bool:
    """Check if cell value is an integer (including int formatted as float/str)."""
    if val is None:
        return False
    if isinstance(val, int) and not isinstance(val, bool):
        return True
    if isinstance(val, float) and val.is_integer():
        return True
    s = str(val).strip()
    return s.isdigit()


def _is_bit_number(val: Any) -> bool:
    """Check if cell value is a bit index (0..7)."""
    if not _is_pure_integer(val):
        return False
    try:
        n = int(val)
        return 0 <= n <= 7
    except (ValueError, TypeError):
        return False


def _find_header_candidates(grid: SheetGrid) -> tuple[list[dict[str, Any]], list[str]]:
    """
    Search first min(30, rows) for header row candidates.
    Supports single-row headers and two-row headers with merged cells.
    """
    candidates: list[dict[str, Any]] = []
    notes: list[str] = []
    num_rows = min(30, grid.rows)
    cols = grid.cols

    if num_rows == 0 or cols == 0:
        return candidates, notes

    # Check for title row in row 1
    row1 = grid.data[0]
    row1_non_empty = [c for c in row1 if c is not None and str(c).strip()]
    if (len(row1_non_empty) == 1 and cols > 1) or (
        len(row1_non_empty) > 0 and all(c == row1_non_empty[0] for c in row1_non_empty) and cols > 2
    ):
        notes.append("第 1 行为合并的标题行")
        # Row 1 is a title row, not a header candidate
        r = 2
    else:
        r = 1
    while r <= num_rows:
        row_idx = r - 1
        row_vals = grid.data[row_idx]
        non_empty = [c for c in row_vals if c is not None and str(c).strip()]

        # If row contains any PLC address, it is definitely a DATA row, not a header!
        if any(_is_probable_address(c) for c in non_empty):
            r += 1
            continue

        # Skip rows that are mostly empty or single-cell merged title
        if len(non_empty) < max(2, cols // 3) or (
            len(non_empty) == 1 and cols > 1
        ):
            r += 1
            continue

        # Check if row is purely numeric sequence (e.g. data row without addresses)
        numeric_count = sum(1 for c in non_empty if _is_pure_integer(c))
        if numeric_count >= max(2, cols // 2):
            r += 1
            continue

        # Check if row r and row r+1 form a two-row header
        if r < num_rows:
            next_row_vals = grid.data[r]
            next_non_empty = [c for c in next_row_vals if c is not None and str(c).strip()]
            next_has_addr = any(_is_probable_address(c) for c in next_row_vals)
            next_num_count = sum(1 for c in next_non_empty if _is_pure_integer(c))

            # Both rows consist of text without addresses, and neither is numeric data
            row_kw_count = sum(1 for c in non_empty if any(kw in str(c).lower() for kw in _HEADER_KEYWORDS))
            next_kw_count = sum(1 for c in next_non_empty if any(kw in str(c).lower() for kw in _HEADER_KEYWORDS))

            if (
                not next_has_addr
                and next_num_count < max(2, cols // 2)
                and len(next_non_empty) >= max(2, cols // 2)
                and (row_kw_count >= 1 or next_kw_count >= 1)
            ):
                # Verify row r+2 has data (e.g. has addresses or numbers)
                r3_has_data = False
                if r + 1 < num_rows:
                    r3_vals = grid.data[r + 1]
                    if any(_is_probable_address(c) for c in r3_vals) or any(_is_pure_integer(c) for c in r3_vals):
                        r3_has_data = True
                else:
                    r3_has_data = True

                if r3_has_data:
                    # Construct combined headers
                    combined_headers: list[str] = []
                    for c_idx in range(cols):
                        v1 = str(row_vals[c_idx] or "").strip()
                        v2 = str(next_row_vals[c_idx] or "").strip()
                        if v1 and v2 and v1 != v2:
                            combined_headers.append(f"{v1} / {v2}")
                        elif v2:
                            combined_headers.append(v2)
                        else:
                            combined_headers.append(v1)

                    cand_score = 0.98
                    candidates.append({
                        "row": r + 1,  # pointing to bottom header row
                        "score": cand_score,
                        "headers": combined_headers,
                        "data_start_row": r + 2,
                        "is_two_row": True,
                        "header_row_start": r,
                        "header_row_end": r + 1,
                    })
                    # Also record candidate pointing to row r
                    candidates.append({
                        "row": r,
                        "score": 0.90,
                        "headers": [str(c or "").strip() for c in row_vals],
                        "data_start_row": r + 2,
                        "is_two_row": True,
                    })
                    notes.append(f"第 {r}-{r+1} 行为两行表头")
                    r += 2
                    continue

        # Single row header candidate evaluation
        kw_matches = sum(1 for c in non_empty if any(kw in str(c).lower() for kw in _HEADER_KEYWORDS))
        kw_ratio = kw_matches / len(non_empty) if non_empty else 0.0
        str_count = sum(1 for c in non_empty if isinstance(c, str))
        str_ratio = str_count / cols

        # Check next row data characteristics
        data_next_score = 0.5
        if r < num_rows:
            next_row = grid.data[r]
            if any(_is_probable_address(c) for c in next_row) or any(_is_pure_integer(c) for c in next_row):
                data_next_score = 1.0

        score = round(0.4 * str_ratio + 0.4 * kw_ratio + 0.2 * data_next_score, 2)
        if score >= 0.5:
            headers_list = [str(c or "").strip() for c in row_vals]
            candidates.append({
                "row": r,
                "score": score,
                "headers": headers_list,
                "data_start_row": r + 1,
                "is_two_row": False,
            })
        r += 1

    candidates.sort(key=lambda x: x["score"], reverse=True)
    return candidates, notes


def _guess_column_role(
    col_idx: int,
    header_text: str,
    cells: list[Any],
    all_headers: list[str],
) -> dict[str, Any]:
    """
    Determine the role of a column given header text and data cells.
    Returns: { "col": letter, "header": text, "role": role, "confidence": float, "evidence": text }
    """
    col_letter = col_index_to_letter(col_idx)
    clean_header = header_text.strip()
    h_lower = clean_header.lower()

    non_empty = [c for c in cells if c is not None and str(c).strip() != ""]
    total_non_empty = len(non_empty)

    # 1. Check address
    addr_match_count = sum(1 for c in non_empty if _is_probable_address(c))
    addr_ratio = addr_match_count / total_non_empty if total_non_empty > 0 else 0.0

    has_addr_kw = any(kw in h_lower for kw in ("地址", "address", "adresse", "addr"))
    if has_addr_kw and (addr_ratio >= 0.7 or total_non_empty == 0):
        conf = 0.98 if addr_ratio >= 0.8 else 0.85
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "address",
            "confidence": conf,
            "evidence": f"列标题含地址关键字; {addr_ratio:.0%} 单元格能解析为 PLC 地址",
        }
    elif addr_ratio >= 0.8 and total_non_empty >= 2:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "address",
            "confidence": 0.90,
            "evidence": f"{addr_ratio:.0%} 单元格能解析为 PLC 地址",
        }

    # 2. Check byte offset column (split addressing)
    has_byte_kw = any(kw in h_lower for kw in ("字节", "byte", "ib", "qb"))
    all_integers = total_non_empty > 0 and all(_is_pure_integer(c) for c in non_empty)
    no_dots = total_non_empty > 0 and all("." not in str(c) for c in non_empty)

    if has_byte_kw and all_integers and no_dots:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "byte",
            "confidence": 0.95,
            "evidence": "列标题含'字节'; 单元格为纯数字字节偏移",
        }

    # 3. Check bit offset column (split addressing)
    has_bit_kw = any(kw in h_lower for kw in ("位", "bit")) and not any(kw in h_lower for kw in ("单位", "unit", "位置"))
    bit_valid_count = sum(1 for c in non_empty if _is_bit_number(c))
    bit_ratio = bit_valid_count / total_non_empty if total_non_empty > 0 else 0.0

    if has_bit_kw and bit_ratio >= 0.8:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "bit",
            "confidence": 0.95,
            "evidence": f"列标题含'位'; {bit_ratio:.0%} 单元格为 0-7 位偏移",
        }

    # 4. Check data_type vs signal
    data_type_count = sum(1 for c in non_empty if _is_probable_data_type(c))
    dtype_ratio = data_type_count / total_non_empty if total_non_empty > 0 else 0.0

    if dtype_ratio >= 0.7:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "data_type",
            "confidence": 0.95,
            "evidence": f"列内容包含标准 PLC 数据类型 ({dtype_ratio:.0%})",
        }

    # 5. Check signal type
    sig_match_count = sum(1 for c in non_empty if _is_probable_signal(c))
    sig_ratio = sig_match_count / total_non_empty if total_non_empty > 0 else 0.0
    has_sig_kw = any(kw in h_lower for kw in ("信号类型", "类型", "信号", "type", "signal", "io"))

    if has_sig_kw and sig_ratio >= 0.7:
        sample_sigs = sorted(list({str(c).strip().upper() for c in non_empty[:5]}))
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "signal",
            "confidence": 0.95,
            "evidence": f"列标题含'类型/信号'; 内容包含信号类型标识（{', '.join(sample_sigs)}）",
        }
    elif sig_ratio >= 0.8 and total_non_empty >= 2:
        sample_sigs = sorted(list({str(c).strip().upper() for c in non_empty[:5]}))
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "signal",
            "confidence": 0.88,
            "evidence": f"内容包含信号类型标识（{', '.join(sample_sigs)}）",
        }

    # 6. Check description
    has_desc_kw = any(kw in h_lower for kw in ("描述", "说明", "description", "beschreibung"))
    has_comment_kw = any(kw in h_lower for kw in ("注释", "comment", "kommentar"))

    # Check if there's another column that already explicitly claims description
    other_has_desc = any(
        any(kw in other.lower() for kw in ("描述", "说明", "description", "beschreibung"))
        for idx, other in enumerate(all_headers)
        if idx != col_idx
    )

    if has_desc_kw:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "description",
            "confidence": 0.95,
            "evidence": "列标题含描述/说明关键字; 内容为设备/信号文本描述",
        }
    elif has_comment_kw and not other_has_desc:
        # If no other column has "描述", "注释" is the description column (e.g. Sample C)
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "description",
            "confidence": 0.92,
            "evidence": "列标题含'注释'且无其他独立描述列; 内容为设备/信号描述",
        }

    # 7. Check variable name (old tag / tag name)
    has_name_kw = any(kw in h_lower for kw in ("旧变量名", "变量名", "tag", "old tag", "name", "symbol", "identifier"))
    if has_name_kw:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "name",
            "confidence": 0.90,
            "evidence": "列标题含变量名/Tag 标识; 内容为变量标识符",
        }

    # 8. Check index / sequence number
    has_idx_kw = any(kw in h_lower for kw in ("序号", "no.", "no", "id", "index", "seq", "item"))
    if has_idx_kw and all_integers:
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "index",
            "confidence": 0.95,
            "evidence": "列标题含序号关键字; 单元格为递增整数序号",
        }

    # 9. Hardware structure: cabinet, module, channel
    if any(kw in h_lower for kw in ("柜号", "cabinet", "机柜", "panel")):
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "cabinet",
            "confidence": 0.90,
            "evidence": "列标题含机柜关键字",
        }
    if any(kw in h_lower for kw in ("模块", "module", "slot")):
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "module",
            "confidence": 0.90,
            "evidence": "列标题含模块/Slot 关键字",
        }
    if any(kw in h_lower for kw in ("通道", "channel", "ch")):
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "channel",
            "confidence": 0.90,
            "evidence": "列标题含通道/Channel 关键字",
        }

    # 10. Comment / remark
    if any(kw in h_lower for kw in ("备注", "备考", "remark", "notes", "comment", "kommentar")):
        return {
            "col": col_letter,
            "header": clean_header,
            "role": "comment",
            "confidence": 0.85,
            "evidence": "列标题含备注/注释关键字",
        }

    # Default to unknown with confidence < 0.6
    return {
        "col": col_letter,
        "header": clean_header,
        "role": "unknown",
        "confidence": 0.30,
        "evidence": f"未匹配到明确的 PLC IO 属性特征 (置信度不足 0.6)",
    }


def inspect_workbook(path: Union[str, Path]) -> dict[str, Any]:
    """
    Inspect workbook structure and column roles.
    Returns: JSON-serializable dictionary meeting KERNEL-SPEC Section 6.1.
    """
    p = Path(path)
    sheet_grids, file_meta = read_workbook_grids(p)

    inspected_sheets: list[dict[str, Any]] = []

    for grid in sheet_grids:
        candidates, sheet_notes = _find_header_candidates(grid)

        # Pick best candidate for column role guessing
        if candidates:
            best_cand = candidates[0]
            headers = best_cand["headers"]
            data_start = best_cand["data_start_row"]
        else:
            headers = [f"Col_{col_index_to_letter(c)}" for c in range(grid.cols)]
            data_start = 2

        # Extract sample rows (up to 8 rows under header)
        sample_rows: list[list[Any]] = []
        for r_idx in range(data_start, min(data_start + 8, grid.rows + 1)):
            sample_rows.append(grid.data[r_idx - 1][:grid.cols])

        # Guess column roles
        column_guesses: list[dict[str, Any]] = []
        for c in range(grid.cols):
            h_text = headers[c] if c < len(headers) else ""
            cells = [grid.data[r - 1][c] for r in range(data_start, grid.rows + 1)]
            guess = _guess_column_role(c, h_text, cells, headers)
            column_guesses.append(guess)

            # Check column sparsity for notes
            non_empty_cnt = sum(1 for val in cells if val is not None and str(val).strip() != "")
            total_cnt = len(cells)
            if total_cnt > 0 and (total_cnt - non_empty_cnt) / total_cnt >= 0.5:
                empty_pct = int(((total_cnt - non_empty_cnt) / total_cnt) * 100)
                col_let = col_index_to_letter(c)
                sheet_notes.append(f"{col_let} 列 {empty_pct}% 为空")

        # Sheet name clues
        upper_name = grid.name.strip().upper()
        if upper_name in ("DI", "DO", "AI", "AO"):
            sheet_notes.append(f"工作表名 '{grid.name}' 提供默认信号类型 {upper_name}")

        inspected_sheets.append({
            "name": grid.name,
            "rows": grid.rows,
            "cols": grid.cols,
            "merged_ranges": grid.merged_ranges,
            "header_candidates": candidates,
            "column_guesses": column_guesses,
            "sample_rows": sample_rows,
            "notes": sheet_notes,
        })

    result: dict[str, Any] = {
        "file": str(p),
        "sheets": inspected_sheets,
    }
    if "encoding" in file_meta:
        result["encoding"] = file_meta["encoding"]

    return result
