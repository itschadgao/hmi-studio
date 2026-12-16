"""Parser for rules/naming.md conforming to KERNEL-SPEC Section 7."""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Optional, Union

from ..errors import KernelError


@dataclass
class DictTerm:
    """Dictionary term item."""

    zh: str
    en: str
    abbr: str
    category: str = ""
    comment: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SignalRule:
    """Signal type naming and data type mapping rule."""

    signal: str
    prefix: str
    suffix: str
    tia_type: str
    codesys_type: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class NamingRules:
    """Parsed naming rules object."""

    naming_format: dict[str, Any] = field(default_factory=dict)
    signals: dict[str, SignalRule] = field(default_factory=dict)
    dictionary: dict[str, DictTerm] = field(default_factory=dict)
    raw_terms: list[dict[str, Any]] = field(default_factory=list)
    organize_rules: dict[str, Any] = field(default_factory=dict)
    export_settings: dict[str, Any] = field(default_factory=dict)
    ai_notes: str = ""
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "naming_format": dict(self.naming_format),
            "signals": {k: v.to_dict() for k, v in self.signals.items()},
            "dictionary": {k: v.to_dict() for k, v in self.dictionary.items()},
            "raw_terms": list(self.raw_terms),
            "organize_rules": dict(self.organize_rules),
            "export_settings": dict(self.export_settings),
            "ai_notes": self.ai_notes,
            "warnings": list(self.warnings),
        }


def _split_markdown_row(line: str) -> list[str]:
    """Split a markdown table row like '| a | b |' into clean cell strings."""
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [col.strip() for col in s.split("|")]


def _is_table_separator(row: list[str]) -> bool:
    """Check if row is a markdown header separator row like |---|---|."""
    if not row:
        return False
    return all(re.match(r"^:?-+:?$", cell) is not None for cell in row if cell)


def parse_rules(path: Union[str, Path]) -> NamingRules:
    """
    Parse naming rules from markdown file.
    Follows KERNEL-SPEC Section 7.
    """
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Rules file not found: {path}")

    try:
        content = p.read_text(encoding="utf-8")
    except Exception as exc:
        raise KernelError("BAD_RULES", f"Failed to read rules file: {exc}")

    lines = content.splitlines()

    # Split into sections by ## <Section Name>
    sections: dict[str, list[tuple[int, str]]] = {}
    current_sec: Optional[str] = None
    ai_notes_lines: list[str] = []

    sec_header_re = re.compile(r"^##\s+(.+?)\s*$")

    for idx, line in enumerate(lines, start=1):
        m = sec_header_re.match(line)
        if m:
            sec_name = m.group(1).strip()
            current_sec = sec_name
            sections[current_sec] = []
            continue

        if current_sec is not None:
            if current_sec == "补充说明":
                ai_notes_lines.append(line)
            else:
                sections[current_sec].append((idx, line))

    warnings: list[str] = []

    # 1. 命名格式
    naming_format = {
        "case_style": "PascalCase",
        "separator": "_",
        "max_length": 32,
        "number_position": "设备后",
        "spare_format": "Spare_{地址}",
    }
    fmt_raw: dict[str, str] = {}
    if "命名格式" in sections:
        header_seen = False
        for line_num, l_str in sections["命名格式"]:
            if not l_str.strip() or not l_str.strip().startswith("|"):
                continue
            cells = _split_markdown_row(l_str)
            if not header_seen:
                header_seen = True
                continue
            if _is_table_separator(cells):
                continue
            if len(cells) >= 2:
                fmt_raw[cells[0]] = cells[1]
            else:
                warnings.append(f"第 {line_num} 行：命名格式表格列数不足")

    if "大小写风格" in fmt_raw:
        naming_format["case_style"] = fmt_raw["大小写风格"]
    if "分隔符" in fmt_raw:
        naming_format["separator"] = fmt_raw["分隔符"]
    if "最大长度" in fmt_raw:
        try:
            naming_format["max_length"] = int(fmt_raw["最大长度"])
        except ValueError:
            warnings.append("命名格式中最大长度不是有效整数，采用默认值 32")
    if "编号位置" in fmt_raw:
        naming_format["number_position"] = fmt_raw["编号位置"]
    if "备用点命名" in fmt_raw:
        naming_format["spare_format"] = fmt_raw["备用点命名"]

    # 2. 信号类型
    signals: dict[str, SignalRule] = {}
    if "信号类型" in sections:
        header_seen = False
        for line_num, l_str in sections["信号类型"]:
            if not l_str.strip() or not l_str.strip().startswith("|"):
                continue
            cells = _split_markdown_row(l_str)
            if not header_seen:
                header_seen = True
                continue
            if _is_table_separator(cells):
                continue
            if len(cells) >= 1 and cells[0]:
                sig = cells[0].upper()
                prefix = cells[1] if len(cells) > 1 else ""
                suffix = cells[2] if len(cells) > 2 else ""
                tia_t = cells[3] if len(cells) > 3 else ""
                cds_t = cells[4] if len(cells) > 4 else ""
                signals[sig] = SignalRule(
                    signal=sig,
                    prefix=prefix,
                    suffix=suffix,
                    tia_type=tia_t,
                    codesys_type=cds_t,
                )
            else:
                warnings.append(f"第 {line_num} 行：信号类型表格行格式无效")

    # Fallback default signals if missing
    if not signals:
        signals = {
            "DI": SignalRule("DI", "DI_", "", "Bool", "BOOL"),
            "DO": SignalRule("DO", "DO_", "", "Bool", "BOOL"),
            "AI": SignalRule("AI", "AI_", "", "Int", "INT"),
            "AO": SignalRule("AO", "AO_", "", "Int", "INT"),
        }

    # 3. 缩写词典
    dictionary: dict[str, DictTerm] = {}
    raw_terms: list[dict[str, Any]] = []
    if "缩写词典" in sections:
        header_seen = False
        for line_num, l_str in sections["缩写词典"]:
            if not l_str.strip() or not l_str.strip().startswith("|"):
                continue
            cells = _split_markdown_row(l_str)
            if not header_seen:
                header_seen = True
                continue
            if _is_table_separator(cells):
                continue
            if len(cells) >= 3 and cells[0]:
                zh_raw = cells[0]
                en = cells[1]
                abbr = cells[2]
                category = cells[3] if len(cells) > 3 else ""
                comment = cells[4] if len(cells) > 4 else ""

                term_data = {
                    "zh": zh_raw,
                    "en": en,
                    "abbr": abbr,
                    "category": category,
                    "comment": comment,
                    "line": line_num,
                }
                raw_terms.append(term_data)

                # Split synonyms by /
                synonyms = [s.strip() for s in zh_raw.split("/") if s.strip()]
                for syn in synonyms:
                    if syn in dictionary:
                        warnings.append(f"第 {line_num} 行：缩写词典中重复定义词条 '{syn}'")
                    dictionary[syn] = DictTerm(
                        zh=syn,
                        en=en,
                        abbr=abbr,
                        category=category,
                        comment=comment,
                    )
            else:
                warnings.append(f"第 {line_num} 行：缩写词典行有效列不足 3 列")

    # 4. 整理规则
    organize_rules = {
        "sort_by": "信号类型, 地址",
        "signal_order": ["DI", "DO", "AI", "AO"],
        "spare_keywords": ["备用", "预留", "spare", "reserve"],
    }
    org_raw: dict[str, str] = {}
    if "整理规则" in sections:
        header_seen = False
        for line_num, l_str in sections["整理规则"]:
            if not l_str.strip() or not l_str.strip().startswith("|"):
                continue
            cells = _split_markdown_row(l_str)
            if not header_seen:
                header_seen = True
                continue
            if _is_table_separator(cells):
                continue
            if len(cells) >= 2:
                org_raw[cells[0]] = cells[1]
            else:
                warnings.append(f"第 {line_num} 行：整理规则表格列数不足")

    if "排序方式" in org_raw:
        organize_rules["sort_by"] = org_raw["排序方式"]
    if "信号类型顺序" in org_raw:
        organize_rules["signal_order"] = [
            s.strip().upper() for s in org_raw["信号类型顺序"].split(",") if s.strip()
        ]
    if "备用点关键字" in org_raw:
        organize_rules["spare_keywords"] = [
            s.strip().lower() for s in org_raw["备用点关键字"].split(",") if s.strip()
        ]

    # 5. 导出设置
    export_settings = {
        "tia_table_name": "IO_{signal}",
        "codesys_gvl_name": "GVL_IO",
        "codesys_write_at": True,
    }
    exp_raw: dict[str, str] = {}
    if "导出设置" in sections:
        header_seen = False
        for line_num, l_str in sections["导出设置"]:
            if not l_str.strip() or not l_str.strip().startswith("|"):
                continue
            cells = _split_markdown_row(l_str)
            if not header_seen:
                header_seen = True
                continue
            if _is_table_separator(cells):
                continue
            if len(cells) >= 2:
                exp_raw[cells[0]] = cells[1]
            else:
                warnings.append(f"第 {line_num} 行：导出设置表格列数不足")

    if "博途变量表名" in exp_raw:
        export_settings["tia_table_name"] = exp_raw["博途变量表名"]
    if "CODESYS GVL 名" in exp_raw:
        export_settings["codesys_gvl_name"] = exp_raw["CODESYS GVL 名"]
    if "CODESYS 写 AT 地址" in exp_raw:
        val = exp_raw["CODESYS 写 AT 地址"].strip().lower()
        export_settings["codesys_write_at"] = val in ("是", "true", "yes", "1")

    # 6. 补充说明 (ai_notes)
    ai_notes = "\n".join(ai_notes_lines).strip()

    return NamingRules(
        naming_format=naming_format,
        signals=signals,
        dictionary=dictionary,
        raw_terms=raw_terms,
        organize_rules=organize_rules,
        export_settings=export_settings,
        ai_notes=ai_notes,
        warnings=warnings,
    )
