"""Terms management for rules/naming.md conforming to KERNEL-SPEC Section 7."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Union

from ..errors import KernelError
from .parser import parse_rules


def add_terms(
    path: Union[str, Path],
    terms: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Append new terms to the '缩写词典' table in the rules markdown file.
    Preserves all other parts of the file byte-for-byte.
    Raises KernelError(TERM_CONFLICT) if any Chinese term already exists.
    """
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Rules file not found: {path}")

    if not terms:
        return {"added": 0, "path": str(p)}

    # Check for existing term conflicts
    existing_rules = parse_rules(p)
    for t in terms:
        zh_raw = t.get("zh", "").strip()
        if not zh_raw:
            raise KernelError("INVALID_TERM", "Term must have a non-empty 'zh' field")
        for syn in [s.strip() for s in zh_raw.split("/") if s.strip()]:
            if syn in existing_rules.dictionary:
                raise KernelError(
                    "TERM_CONFLICT",
                    f"Term '{syn}' already exists in dictionary",
                    detail={"conflict": syn},
                )

    raw_bytes = p.read_bytes()
    newline = "\r\n" if b"\r\n" in raw_bytes else "\n"
    content = raw_bytes.decode("utf-8")
    lines = content.splitlines(keepends=True)

    # Locate '## 缩写词典' section and the last row of its table
    sec_idx = -1
    for idx, line in enumerate(lines):
        if line.strip().startswith("##") and "缩写词典" in line:
            sec_idx = idx
            break

    if sec_idx == -1:
        raise KernelError("BAD_RULES", "Section '## 缩写词典' not found in rules file")

    # Scan forward to find the table header, separator, and data rows
    table_started = False
    last_table_line_idx = -1

    for idx in range(sec_idx + 1, len(lines)):
        line_str = lines[idx].strip()
        if line_str.startswith("##"):
            # Next section reached
            break

        if line_str.startswith("|") and line_str.endswith("|"):
            table_started = True
            last_table_line_idx = idx
        elif table_started:
            # End of table reached
            break

    if last_table_line_idx == -1:
        raise KernelError("BAD_RULES", "Table in '## 缩写词典' not found or empty")

    # Format new table rows
    formatted_new_lines = []
    for t in terms:
        zh = t.get("zh", "").strip()
        en = t.get("en", "").strip()
        abbr = t.get("abbr", "").strip()
        category = t.get("category", "").strip()
        comment = t.get("comment", "").strip()
        row_str = f"| {zh} | {en} | {abbr} | {category} | {comment} |" + newline
        formatted_new_lines.append(row_str)

    # Insert right after the last table line
    new_all_lines = (
        lines[: last_table_line_idx + 1]
        + formatted_new_lines
        + lines[last_table_line_idx + 1 :]
    )

    p.write_bytes("".join(new_all_lines).encode("utf-8"))

    return {
        "added": len(terms),
        "path": str(p),
    }
