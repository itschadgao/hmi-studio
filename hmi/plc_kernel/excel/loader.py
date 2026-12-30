"""Load points from Excel / CSV workbook into a Workfile."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from ..address import infer_signal, parse_address, parse_split_address, to_tia
from ..errors import KernelError
from ..model import Address, HistoryItem, Issue, Point, SourceInfo, Workfile
from ..paths import resolve_project_path
from ..workfile import save as save_workfile
from .mapping import suggest_mapping
from .profiles import load_profile
from .reader import col_letter_to_index, read_workbook_grids

_SPARE_KEYWORDS = {"备用", "预留", "spare", "reserve"}

_SIGNAL_MAP = {
    "di": "DI",
    "do": "DO",
    "ai": "AI",
    "ao": "AO",
    "输入": "DI",
    "输出": "DO",
    "模拟量输入": "AI",
    "模拟量输出": "AO",
    "数字量输入": "DI",
    "数字量输出": "DO",
    "开关量输入": "DI",
    "开关量输出": "DO",
    "数字输入": "DI",
    "数字输出": "DO",
    "模拟输入": "AI",
    "模拟输出": "AO",
    "input": "DI",
    "output": "DO",
    "digital input": "DI",
    "digital output": "DO",
    "analog input": "AI",
    "analog output": "AO",
}


def _normalize_signal_text(val: Any) -> Optional[str]:
    """Map raw signal text to standard DI / DO / AI / AO."""
    if val is None:
        return None
    s = str(val).strip().lower()
    return _SIGNAL_MAP.get(s)


def load_points(
    path: Union[str, Path],
    mapping: Optional[dict[str, Any]] = None,
    out_workfile: Optional[Union[str, Path]] = None,
    rules_path: str = "rules/naming.md",
    profile: Optional[str] = None,
    overwrite: bool = False,
    first_id: int = 1,
    profiles_dir: Optional[Union[str, Path]] = None,
) -> Workfile:
    """
    Read points from source workbook into a Workfile according to mapping.
    Conforms to KERNEL-SPEC Section 6.3.
    """
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Point table file not found: {path}")

    # Determine mapping: explicit mapping > profile > suggested mapping
    if mapping is None:
        if profile:
            mapping = load_profile(profile, profiles_dir=profiles_dir)
        else:
            mapping = suggest_mapping(p)

    sheet_grids, _ = read_workbook_grids(p)
    sheet_by_name = {g.name: g for g in sheet_grids}

    # Resolve spare keywords from rules if available.
    # Relative references resolve against the runtime data root so the
    # installed build reads %APPDATA%\PLC Studio\rules\naming.md.
    spare_keywords = set(_SPARE_KEYWORDS)
    if rules_path:
        try:
            from ..rules import parse_rules
            resolved_rules = resolve_project_path(rules_path)
            rules_obj = parse_rules(str(resolved_rules) if resolved_rules else rules_path)
            kws = rules_obj.organize_rules.get("spare_keywords")
            if kws:
                spare_keywords = {k.lower() for k in kws}
        except Exception:
            pass

    points: list[Point] = []
    seen_addrs: dict[tuple, Point] = {}
    pt_counter = first_id

    mapped_sheets = mapping.get("sheets", [])
    if not mapped_sheets and sheet_grids:
        # Fallback to suggesting mapping if sheets list is empty
        mapping = suggest_mapping(p)
        mapped_sheets = mapping.get("sheets", [])

    for s_map in mapped_sheets:
        sheet_name = s_map.get("name", "")
        grid = sheet_by_name.get(sheet_name)
        if not grid:
            if len(sheet_grids) == 1:
                grid = sheet_grids[0]
            else:
                continue

        header_row = int(s_map.get("header_row", 1))
        data_start = int(s_map.get("data_start_row", header_row + 1))
        data_end = int(s_map["data_end_row"]) if s_map.get("data_end_row") else grid.rows
        cols_map = s_map.get("columns", {})
        default_signal = s_map.get("default_signal")
        address_style = s_map.get("address_style", "auto").lower()

        # Build column index lookups
        def get_col_idx(role_key: str) -> Optional[int]:
            let = cols_map.get(role_key)
            if not let:
                return None
            try:
                idx = col_letter_to_index(let)
                return idx if idx < grid.cols else None
            except ValueError:
                return None

        c_addr = get_col_idx("address")
        c_desc = get_col_idx("description")
        c_sig = get_col_idx("signal")
        c_byte = get_col_idx("byte")
        c_bit = get_col_idx("bit")
        c_name = get_col_idx("name")
        c_comm = get_col_idx("comment")
        c_dtype = get_col_idx("data_type")

        # Resolve effective address style (detect CODESYS in sheet if auto)
        effective_style = address_style
        if effective_style == "auto" and c_addr is not None:
            all_addr_texts = " ".join(
                str(grid.data[r][c_addr])
                for r in range(data_start - 1, min(data_end, grid.rows))
                if grid.data[r][c_addr] is not None
            )
            if re.search(r"%[IQ]X\d+\.[0-7]", all_addr_texts, re.IGNORECASE):
                effective_style = "codesys"

        # Headers for raw dict
        headers_row_idx = max(0, header_row - 1)
        raw_headers: list[str] = []
        if headers_row_idx < grid.rows:
            for c in range(grid.cols):
                val = grid.data[headers_row_idx][c]
                raw_headers.append(str(val) if val is not None else f"Col_{c + 1}")
        else:
            raw_headers = [f"Col_{c + 1}" for c in range(grid.cols)]

        # Iterate data rows
        for r_num in range(data_start, min(data_end + 1, grid.rows + 1)):
            row_idx = r_num - 1
            row_vals = grid.data[row_idx]

            # Raw column-value map
            raw_dict: dict[str, Any] = {}
            for c_i in range(min(len(raw_headers), len(row_vals))):
                raw_dict[raw_headers[c_i]] = row_vals[c_i]

            # Description
            desc_val = row_vals[c_desc] if c_desc is not None and c_desc < len(row_vals) else None
            desc_str = str(desc_val).strip() if desc_val is not None else ""

            # Comment
            comm_val = row_vals[c_comm] if c_comm is not None and c_comm < len(row_vals) else None
            comm_str = str(comm_val).strip() if comm_val is not None else ""

            # Check address raw values
            raw_addr_str = ""
            if c_addr is not None and c_addr < len(row_vals) and row_vals[c_addr] is not None:
                raw_addr_str = str(row_vals[c_addr]).strip()

            raw_byte_val = row_vals[c_byte] if c_byte is not None and c_byte < len(row_vals) else None
            raw_bit_val = row_vals[c_bit] if c_bit is not None and c_bit < len(row_vals) else None

            # Check skip condition: description empty and no address info
            has_no_addr = not raw_addr_str and (raw_byte_val is None or str(raw_byte_val).strip() == "")
            if not desc_str and has_no_addr:
                # Row is completely empty or meaningless
                continue

            # Signal determination: 1. explicit signal column
            raw_sig_val = row_vals[c_sig] if c_sig is not None and c_sig < len(row_vals) else None
            signal = _normalize_signal_text(raw_sig_val)

            # Address parsing
            addr: Optional[Address] = None
            if raw_addr_str:
                addr = parse_address(
                    raw_addr_str,
                    hint_signal=signal or default_signal,
                    address_style=effective_style,
                )
            elif raw_byte_val is not None and str(raw_byte_val).strip() != "":
                # Split addressing
                area = "Q" if (signal in ("DO", "AO") or default_signal in ("DO", "AO")) else "I"
                addr = parse_split_address(
                    raw_byte_val,
                    raw_bit_val,
                    area=area,
                    hint_signal=signal or default_signal,
                    address_style=effective_style,
                )

            # Signal determination: 2. address inference, 3. default_signal
            if not signal:
                signal = infer_signal(addr) or default_signal

            # Spare detection
            is_spare = any(kw in desc_str.lower() for kw in spare_keywords) or any(
                kw in comm_str.lower() for kw in spare_keywords
            )

            # Validation issues
            issues: list[Issue] = []
            if not is_spare and addr is None:
                if raw_addr_str or (raw_byte_val is not None and str(raw_byte_val).strip() != ""):
                    issues.append(
                        Issue(code="ADDR_INVALID", level="error", message=f"地址无法解析: {raw_addr_str or raw_byte_val}")
                    )
                else:
                    issues.append(Issue(code="ADDR_MISSING", level="error", message="非备用点缺少地址"))
            elif not is_spare and addr is not None:
                # Check duplicate addresses among non-spare points
                addr_key = (addr.area, addr.width, addr.byte, addr.bit)
                if addr_key in seen_addrs:
                    dup_point = seen_addrs[addr_key]
                    dup_msg = f"地址与其他点位重复: {to_tia(addr) or addr.raw}"
                    issues.append(Issue(code="ADDR_DUPLICATE", level="error", message=dup_msg))
                    if not any(i.code == "ADDR_DUPLICATE" for i in dup_point.issues):
                        dup_point.issues.append(Issue(code="ADDR_DUPLICATE", level="error", message=dup_msg))
                else:
                    seen_addrs[addr_key] = None  # Will link point below

            if not signal:
                issues.append(Issue(code="SIGNAL_UNKNOWN", level="warning", message="无法判定信号类型"))

            # Data Type
            raw_dtype = str(row_vals[c_dtype]).strip() if c_dtype is not None and c_dtype < len(row_vals) and row_vals[c_dtype] is not None else None
            if raw_dtype:
                data_type = raw_dtype
            else:
                data_type = "Bool" if signal in ("DI", "DO") else ("Int" if signal in ("AI", "AO") else None)

            pt_id = f"P{pt_counter:04d}"
            point = Point(
                id=pt_id,
                source={"sheet": sheet_name, "row": r_num},
                raw=raw_dict,
                description=desc_str,
                signal=signal,
                address=addr,
                data_type=data_type,
                spare=is_spare,
                tokens=[],
                name=None,
                name_status="pending",
                issues=issues,
            )

            if addr is not None and addr_key in seen_addrs and seen_addrs[addr_key] is None:
                seen_addrs[addr_key] = point

            points.append(point)
            pt_counter += 1

    workfile = Workfile(
        schema_version=1,
        source=SourceInfo(
            path=str(p),
            sheet_names=[s.get("name", "") for s in mapped_sheets if s.get("name")],
            profile=profile,
        ),
        mapping=mapping,
        rules_path=rules_path,
        points=points,
        pending_terms=[],
        history=[
            HistoryItem(
                time=datetime.now(timezone.utc).isoformat(),
                action="load",
                summary=f"从 {p.name} 读取了 {len(points)} 个点位",
            )
        ],
    )

    if out_workfile:
        save_workfile(workfile, out_workfile, overwrite=overwrite)

    return workfile
