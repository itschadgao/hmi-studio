"""Reads block declarations from TIA Portal SCL sources and CODESYS structured text.

Only the parts a library needs are understood: the block header, attributes, VERSION/TITLE,
the VAR sections and the type references. Statements are kept verbatim and never parsed.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Literal

Platform = Literal["tia", "codesys"]
Kind = Literal["FB", "FC", "UDT", "DB", "GVL"]

SECTION_NAMES = {
    "VAR_INPUT": "Input", "VAR_OUTPUT": "Output", "VAR_IN_OUT": "InOut", "VAR": "Static", "VAR_STAT": "Static",
    "VAR_TEMP": "Temp", "VAR_GLOBAL": "Global", "STRUCT": "Member",
}
ELEMENTARY = {
    "BOOL", "BYTE", "WORD", "DWORD", "LWORD", "SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT",
    "REAL", "LREAL", "TIME", "LTIME", "S5TIME", "DATE", "TIME_OF_DAY", "TOD", "LTOD", "DATE_AND_TIME", "DT", "LDT",
    "DTL", "STRING", "WSTRING", "CHAR", "WCHAR", "VOID", "VARIANT", "ANY", "POINTER", "STRUCT", "BIT",
}
# Library types of both platforms that never live in a user block library.
SYSTEM = {
    "TON", "TOF", "TP", "TONR", "TON_TIME", "TOF_TIME", "TP_TIME", "TONR_TIME", "TON_LTIME", "TOF_LTIME", "TP_LTIME",
    "R_TRIG", "F_TRIG", "CTU", "CTD", "CTUD", "CTU_INT", "CTD_INT", "CTUD_INT", "CTU_DINT", "CTD_DINT", "CTUD_DINT",
    "CTU_UDINT", "CTD_UDINT", "CTUD_UDINT", "IEC_TIMER", "IEC_LTIMER", "IEC_COUNTER", "IEC_SCOUNTER", "IEC_DCOUNTER",
    "IEC_UDCOUNTER", "PID_COMPACT", "PID_3STEP", "PID_TEMP", "TCON", "TDISCON", "TSEND", "TRCV", "TSEND_C", "TRCV_C",
    "MB_CLIENT", "MB_SERVER", "MB_MASTER", "MB_SLAVE", "RS", "SR", "SEMA", "BLINK", "RTC",
}
KEYWORDS = {"AND", "OR", "XOR", "NOT", "MOD", "IF", "ELSIF", "THEN", "WHILE", "UNTIL", "CASE", "OF", "TO", "BY", "DO", "RETURN", "EXIT"}
NAME_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")

_STARTS = {
    "FUNCTION_BLOCK": "FB", "FUNCTION": "FC", "TYPE": "UDT", "DATA_BLOCK": "DB", "VAR_GLOBAL": "GVL",
    "ORGANIZATION_BLOCK": "OB", "PROGRAM": "PROGRAM", "INTERFACE": "INTERFACE",
}
_ENDS = {
    "FB": "END_FUNCTION_BLOCK", "FC": "END_FUNCTION", "UDT": "END_TYPE", "DB": "END_DATA_BLOCK",
    "OB": "END_ORGANIZATION_BLOCK", "PROGRAM": "END_PROGRAM", "INTERFACE": "END_INTERFACE",
}
_START_RE = re.compile(r"(?im)^[ \t]*(FUNCTION_BLOCK|FUNCTION|TYPE|DATA_BLOCK|ORGANIZATION_BLOCK|PROGRAM|INTERFACE|VAR_GLOBAL)\b")
_SECTION_RE = re.compile(r"(?i)\b(VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|VAR_STAT|VAR_GLOBAL|VAR)\b((?:[ \t]+(?:CONSTANT|RETAIN|NON_RETAIN|PERSISTENT|DB_SPECIFIC))*)")


class ParseError(Exception):
    pass


@dataclass
class Member:
    section: str
    name: str
    type: str
    default: str = ""
    comment: str = ""
    constant: bool = False

    def as_dict(self) -> dict:
        data = {"section": self.section, "name": self.name, "type": self.type, "default": self.default, "comment": self.comment}
        if self.constant:
            data["constant"] = True
        return data


@dataclass
class Block:
    platform: Platform
    kind: Kind
    name: str
    source: str
    return_type: str = ""
    version: str = ""
    title: str = ""
    instance_of: str = ""
    interface: list[Member] = field(default_factory=list)
    body: str = ""
    refs: set[str] = field(default_factory=set)
    quoted_refs: set[str] = field(default_factory=set)
    warnings: list[str] = field(default_factory=list)

    def hash(self) -> str:
        return digest(normalize(self.source))

    def body_hash(self) -> str:
        """Same code under another name still counts as a duplicate."""
        return digest(re.sub(r"\b" + re.escape(self.name) + r"\b", "\0", normalize(self.source)))


@dataclass
class Failure:
    platform: Platform
    name: str
    message: str


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def normalize(text: str) -> str:
    """Line endings, trailing blanks, blank runs and the VERSION line do not change a block."""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").lstrip("﻿").split("\n")]
    lines = [line for line in lines if not re.match(r"(?i)^\s*VERSION\s*:", line)]
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip("\n")
    return out + "\n"


def mask(text: str) -> str:
    """Blank out comments and single-quoted strings, keeping offsets, so keywords can be searched safely."""
    out = list(text)
    i, n = 0, len(text)
    while i < n:
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
        elif text.startswith("(*", i):
            j = text.find("*)", i + 2)
            j = n if j < 0 else j + 2
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
        elif text[i] == "'":
            j = i + 1
            while j < n and text[j] != "'" and text[j] != "\n":
                j += 2 if text[j] == "$" else 1
            j = min(n, j + 1)
        else:
            i += 1
            continue
        for k in range(i, j):
            if out[k] != "\n":
                out[k] = " "
        i = j
    return "".join(out)


def strip_braces(text: str) -> str:
    return re.sub(r"\{[^{}]*\}", " ", text)


def base_type(type_text: str) -> str:
    t = type_text.strip()
    m = re.match(r"(?is)^array\s*\[.*?\]\s*of\s+(.+)$", t)
    if m:
        t = m.group(1).strip()
    t = re.sub(r"(?i)^(?:ref_to|pointer\s+to|reference\s+to)\s+", "", t)
    t = re.sub(r"\[.*\]$", "", t).strip()
    return t.strip('"')


def type_ref(type_text: str) -> str | None:
    name = base_type(type_text)
    upper = name.upper()
    if not name or upper in ELEMENTARY or upper in SYSTEM or upper.startswith("STRUCT"):
        return None
    if not re.match(r"^[A-Za-z_][\w.]*$", name):
        return None
    return name


def _comment_after(text: str, pos: int) -> str:
    """The trailing // or (* *) comment on the line where a declaration ends."""
    end = text.find("\n", pos)
    rest = text[pos:end if end >= 0 else len(text)]
    m = re.search(r"//(.*)$", rest)
    if m:
        return m.group(1).strip()
    m = re.search(r"\(\*(.*?)\*\)", rest)
    return m.group(1).strip() if m else ""


def _split_declarations(text: str, masked: str, start: int, stop: int) -> list[tuple[int, int]]:
    """Spans of `name : type := init` up to each top-level semicolon; nested STRUCT bodies stay inside."""
    spans, depth, begin = [], 0, start
    for m in re.finditer(r"(?i)\bEND_STRUCT\b|\bSTRUCT\b|;", masked[start:stop]):
        token = m.group(0).upper()
        at = start + m.start()
        if token == "STRUCT":
            depth += 1
        elif token == "END_STRUCT":
            depth -= 1
        elif depth == 0:
            spans.append((begin, at))
            begin = at + 1
    tail = masked[begin:stop].strip()
    if tail:
        spans.append((begin, stop))
    return spans


def _members(text: str, masked: str, start: int, stop: int, section: str, constant: bool) -> list[Member]:
    members: list[Member] = []
    for a, b in _split_declarations(text, masked, start, stop):
        decl = strip_braces(masked[a:b]).strip()
        if not decl or ":" not in decl:
            continue
        original = text[a:b]
        colon = decl.index(":") if ":=" not in decl or decl.index(":") < decl.index(":=") else -1
        if colon < 0:
            continue
        names = re.sub(r"(?i)\s+AT\s+%\S+", "", decl[:colon]).strip()
        rest = decl[colon + 1:].strip()
        default = ""
        if ":=" in rest:
            # Defaults may hold quoted strings, which the mask blanked out: read them from the original.
            init_at = original.find(":=", original.find(":") + 1)
            default = re.sub(r"\s+", " ", original[init_at + 2:].strip()) if init_at >= 0 else ""
            rest = rest[:rest.index(":=")].strip()
        type_text = re.sub(r"\s+", " ", rest)
        nested = re.search(r"(?i)\bstruct\b", type_text)
        if nested:
            # Anonymous nested STRUCT: keep the head ("Struct" / "Array[..] of Struct"); its comment sits on the first line.
            type_text = type_text[:nested.end()].strip()
            comment = _comment_after(text, masked.index(":", a) + 1)
        else:
            comment = _comment_after(text, b + 1) if b < len(text) and text[b:b + 1] == ";" else ""
        for name in [n.strip().strip('"') for n in names.split(",") if n.strip()]:
            members.append(Member(section, name, type_text, default, comment, constant))
    return members


def _name_at(masked: str, text: str, pos: int) -> tuple[str, int]:
    m = re.compile(r'\s*("([^"]+)"|([A-Za-z_][\w.]*))').match(masked, pos)
    if not m:
        raise ParseError("缺少块名")
    return (m.group(2) or m.group(3)), m.end()


def _block_spans(masked: str) -> list[tuple[str, int, int]]:
    starts = [(m.group(1).upper(), m.start(1)) for m in _START_RE.finditer(masked)]
    spans, skip_until = [], -1
    for i, (keyword, at) in enumerate(starts):
        if at < skip_until:
            continue
        kind = _STARTS[keyword]
        nxt = len(masked)
        for keyword2, at2 in starts[i + 1:]:
            if keyword2 == "VAR_GLOBAL" and kind != "GVL":
                continue
            nxt = at2
            break
        end_kw = _ENDS.get(kind, "END_VAR")
        m = re.compile(r"(?i)\b" + end_kw + r"\b\s*;?").search(masked, at, nxt if kind == "GVL" else len(masked))
        if kind == "GVL":
            end = m.end() if m else nxt
        elif m and m.start() < nxt:
            end = m.end()
        else:
            end = nxt
        spans.append((kind, at, end))
        skip_until = end
    return spans


def parse_text(text: str, platform: Platform) -> tuple[list[Block], list[Failure]]:
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("﻿")
    masked = mask(text)
    blocks: list[Block] = []
    failures: list[Failure] = []
    spans = _block_spans(masked)
    if not spans:
        failures.append(Failure(platform, "", "没有找到 FUNCTION_BLOCK、FUNCTION、TYPE、DATA_BLOCK 或 VAR_GLOBAL 块"))
    for kind, a, b in spans:
        source = text[a:b].strip("\n") + "\n"
        try:
            block = _parse_block(kind, text, masked, a, b, platform)
        except ParseError as error:
            name = re.search(r'"([^"]+)"|\b([A-Za-z_]\w*)\s*$', masked[a:a + 200].split("\n")[0])
            failures.append(Failure(platform, (name.group(1) or name.group(2)) if name else "", str(error)))
            continue
        if isinstance(block, Failure):
            failures.append(block)
            continue
        block.source = source
        if not block.title:
            # CODESYS has no TITLE: a // comment on the line before the block serves as one.
            before = text[:a].rstrip("\n").rsplit("\n", 1)[-1].strip()
            if before.startswith("//"):
                block.title = before[2:].strip()
        blocks.append(block)
    return blocks, failures


def _parse_block(kind: str, text: str, masked: str, a: int, b: int, platform: Platform) -> Block | Failure:
    head = re.compile(r"(?i)\s*(FUNCTION_BLOCK|FUNCTION|TYPE|DATA_BLOCK|ORGANIZATION_BLOCK|PROGRAM|INTERFACE|VAR_GLOBAL)\b").match(masked, a)
    assert head
    if kind in ("OB", "PROGRAM"):
        name, _ = _name_at(masked, text, head.end())
        label = "组织块" if kind == "OB" else "程序（PROGRAM）"
        return Failure(platform, name, label + "属于具体工程，不放入功能块库")
    if kind == "INTERFACE":
        name, _ = _name_at(masked, text, head.end())
        return Failure(platform, name, "接口（INTERFACE）暂不支持")
    if kind == "GVL":
        name, pos = "GVL", head.start()
        header_end = pos
    else:
        name, header_end = _name_at(masked, text, head.end())
    if not NAME_PATTERN.match(name):
        raise ParseError(f"块名“{name}”只能用字母、数字和下划线，且不能以数字开头")
    block = Block(platform, kind, name, "")  # type: ignore[arg-type]
    region = masked[header_end:b]
    upper = region.upper()

    if kind == "FC":
        m = re.match(r'\s*:\s*("?[\w.\[\]]+"?)', region)
        block.return_type = m.group(1).strip('"') if m else ""
        if block.return_type.upper() == "VOID":
            block.return_type = ""
    if kind == "DB":
        # Instance and typed DBs name their FB or UDT on a line of its own before BEGIN.
        header = strip_braces(re.split(r"(?i)\bBEGIN\b", region)[0])
        if not re.search(r"(?i)\bVAR\b|\bSTRUCT\b", header):
            names = re.findall(r'(?m)^\s*"([^"]+)"\s*$', header)
            if names:
                block.instance_of = names[-1]
    if kind == "UDT" and platform == "codesys":
        region_colon = re.match(r"\s*:", region)
        if not region_colon:
            raise ParseError("TYPE 缺少冒号")
    m = re.search(r"(?im)^\s*VERSION\s*:\s*([0-9]+(?:\.[0-9]+)*)", masked[a:b])
    block.version = m.group(1) if m else ""
    m = re.search(r"(?im)^\s*TITLE\s*=\s*(.+)$", text[a:b])
    block.title = m.group(1).strip().strip("'") if m else ""
    if re.search(r"(?im)^\s*METHOD\b", masked[a:b]):
        block.warnings.append("含有方法（METHOD），方法没有单独解析，源码按原样保存")
    if re.search(r"(?i)\b(EXTENDS|IMPLEMENTS)\b", masked[a:b].split("\n")[0]):
        block.warnings.append("使用了继承或接口（EXTENDS / IMPLEMENTS），基类需另行导入")

    struct_db = kind == "DB" and not block.instance_of and not re.search(r"(?i)\bVAR\b", re.split(r"(?i)\bBEGIN\b", region)[0])
    if kind == "UDT" or struct_db:
        s = re.search(r"(?i)\bSTRUCT\b", region)
        if not s:
            if kind == "UDT":
                block.warnings.append("不是结构类型，只保存源码")
        else:
            start = header_end + s.end()
            depth, end = 1, None
            for t in re.finditer(r"(?i)\bEND_STRUCT\b|\bSTRUCT\b", masked[start:b]):
                depth += 1 if t.group(0).upper() == "STRUCT" else -1
                if depth == 0:
                    end = start + t.start()
                    break
            if end is None:
                raise ParseError("STRUCT 没有对应的 END_STRUCT")
            block.interface = _members(text, masked, start, end, "Static" if struct_db else "Member", False)
    else:
        last_end = header_end
        for sec in _SECTION_RE.finditer(masked, header_end, b):
            if sec.start() < last_end:
                continue
            close = re.compile(r"(?i)\bEND_VAR\b").search(masked, sec.end(), b)
            if not close:
                raise ParseError(f"{sec.group(1).upper()} 没有对应的 END_VAR")
            # A VAR keyword that appears in the statement part (e.g. inside BEGIN) ends the header.
            between = masked[last_end:sec.start()]
            if last_end > header_end and re.search(r"(?i)\bBEGIN\b", between):
                break
            if last_end > header_end and platform == "codesys" and between.strip() and not re.fullmatch(r"\s*(\{[^}]*\}\s*)*", between):
                break
            modifiers = sec.group(2).upper()
            section = SECTION_NAMES[sec.group(1).upper()]
            if kind == "DB":
                section = "Static"
            elif kind == "FC" and section == "Static":
                section = "Temp"  # a function keeps nothing between calls: CODESYS VAR there is TIA VAR_TEMP
            block.interface += _members(text, masked, sec.end(), close.start(), section, "CONSTANT" in modifiers)
            last_end = close.end()
        if kind in ("FB", "FC"):
            body_start = last_end
            begin = re.compile(r"(?i)\bBEGIN\b").search(masked, last_end, b)
            if begin and platform == "tia":
                body_start = begin.end()
            end_kw = re.compile(r"(?i)\b" + _ENDS[kind] + r"\b").search(masked, body_start, b)
            block.body = text[body_start:end_kw.start() if end_kw else b].strip("\n")
            body_masked = masked[body_start:end_kw.start() if end_kw else b]
            block.quoted_refs |= set(re.findall(r'"([A-Za-z_]\w*)"\s*[.(]', body_masked))
            locals_ = {m.name.upper() for m in block.interface}
            block.refs |= {r for r in re.findall(r"\b([A-Za-z_]\w*)\s*\(", body_masked)
                           if r.upper() not in ELEMENTARY | KEYWORDS and r.upper() not in locals_}
    for member in block.interface:
        ref = type_ref(member.type)
        if ref:
            block.refs.add(ref)
            if '"' in member.type:
                block.quoted_refs.add(ref)
    if block.return_type and type_ref(block.return_type):
        block.refs.add(type_ref(block.return_type))  # type: ignore[arg-type]
    if block.instance_of:
        block.refs.add(block.instance_of)
        block.quoted_refs.add(block.instance_of)
    block.refs.discard(block.name)
    block.quoted_refs.discard(block.name)
    return block


def detect_platform(filename: str, text: str) -> Platform:
    """SCL marks local variables with # and quotes block names; ST does neither."""
    lower = filename.lower()
    if lower.endswith((".scl", ".udt", ".db", ".awl")):
        return "tia"
    if lower.endswith((".st", ".exp", ".txt")):
        if re.search(r'#\w+\s*:=|(?i:FUNCTION_BLOCK|TYPE|FUNCTION)\s+"', text):
            return "tia"
        return "codesys"
    return "tia" if re.search(r'(?i:FUNCTION_BLOCK|TYPE|FUNCTION|DATA_BLOCK)\s+"', text) else "codesys"


SECTION_ORDER = ["Input", "Output", "InOut", "Static", "Temp", "Member", "Global"]
ST_KEYWORDS = {"Input": "VAR_INPUT", "Output": "VAR_OUTPUT", "InOut": "VAR_IN_OUT", "Static": "VAR", "Temp": "VAR_TEMP", "Global": "VAR_GLOBAL"}
