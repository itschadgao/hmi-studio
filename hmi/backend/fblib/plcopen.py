"""PLCopen XML (TC6 2.0) as exported and imported by CODESYS.

Imports become ST text first, so the library keeps one source format per platform and the
same parser reads every CODESYS block. Exports are rendered back from that ST text.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from datetime import datetime
from xml.sax.saxutils import escape, quoteattr

from .parse import ELEMENTARY, Block, Failure, Member, parse_text

NS = "http://www.plcopen.org/xml/tc6_0200"
XHTML = "http://www.w3.org/1999/xhtml"
GLOBALVARS = "http://www.3s-software.com/plcopenxml/globalvars"
METHOD = "http://www.3s-software.com/plcopenxml/method"
SECTIONS = {"inputVars": "VAR_INPUT", "outputVars": "VAR_OUTPUT", "inOutVars": "VAR_IN_OUT", "localVars": "VAR", "tempVars": "VAR_TEMP"}
POU_KINDS = {"functionBlock": "FUNCTION_BLOCK", "function": "FUNCTION"}
XML_ELEMENTARY = {"BOOL", "BYTE", "WORD", "DWORD", "LWORD", "SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT",
                  "REAL", "LREAL", "TIME", "LTIME", "DATE", "TOD", "DT", "TIME_OF_DAY", "DATE_AND_TIME", "CHAR", "WCHAR"}


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _strip_namespaces(root: ET.Element) -> None:
    for el in root.iter():
        el.tag = _local(el.tag)


def _text(el: ET.Element | None) -> str:
    return "".join(el.itertext()).strip() if el is not None else ""


def _doc(el: ET.Element) -> str:
    doc = el.find("documentation")
    return re.sub(r"\s+", " ", _text(doc)) if doc is not None else ""


def type_text(type_el: ET.Element | None) -> str:
    if type_el is None or len(type_el) == 0:
        return ""
    t = type_el[0]
    tag = t.tag
    if tag == "derived":
        return t.get("name", "")
    if tag in ("string", "wstring"):
        length = t.get("length")
        return tag.upper() + (f"({length})" if length else "")
    if tag == "array":
        dims = ", ".join(f"{d.get('lower')}..{d.get('upper')}" for d in t.findall("dimension"))
        return f"ARRAY[{dims}] OF {type_text(t.find('baseType'))}"
    if tag == "pointer":
        return "POINTER TO " + type_text(t.find("baseType"))
    if tag == "struct":
        return "STRUCT"
    return tag.upper()


def _initial(var: ET.Element, warnings: list[str]) -> str:
    init = var.find("initialValue")
    if init is None:
        return ""
    simple = init.find("simpleValue")
    if simple is not None:
        return simple.get("value", "")
    warnings.append(f"{var.get('name')} 的数组或结构初始值没有导入")
    return ""


def _declarations(container: ET.Element, keyword: str, warnings: list[str]) -> list[str]:
    lines = [keyword + (" CONSTANT" if container.get("constant") == "true" else "") + (" RETAIN" if container.get("retain") == "true" else "")]
    for var in container.findall("variable"):
        decl = f"\t{var.get('name')} : {type_text(var.find('type'))}"
        init = _initial(var, warnings)
        if init:
            decl += f" := {init}"
        decl += ";"
        doc = _doc(var)
        if doc:
            decl += " // " + doc
        lines.append(decl)
    lines.append("END_VAR")
    return lines


def _pou_text(pou: ET.Element) -> tuple[str | None, str, list[str]]:
    """Render one POU as ST; returns (text, error, warnings)."""
    warnings: list[str] = []
    name = pou.get("name", "")
    kind = POU_KINDS.get(pou.get("pouType", ""))
    if kind is None:
        return None, "程序（PROGRAM）属于具体工程，不放入功能块库" if pou.get("pouType") == "program" else f"不支持的 POU 类型 {pou.get('pouType')}", warnings
    interface = pou.find("interface")
    header = f"{kind} {name}"
    lines: list[str] = []
    if interface is not None:
        ret = interface.find("returnType")
        if kind == "FUNCTION" and ret is not None:
            header += " : " + type_text(ret)
        for child in interface:
            if child.tag in SECTIONS:
                lines += _declarations(child, SECTIONS[child.tag], warnings)
            elif child.tag in ("externalVars", "globalVars", "accessVars"):
                warnings.append(f"{child.tag} 段没有导入")
    body = pou.find("body")
    st = body.find("ST") if body is not None else None
    if body is not None and st is None:
        langs = [c.tag for c in body if c.tag != "documentation"]
        if langs and langs[0] != "addData":
            return None, f"{langs[0]} 图形语言块不能作为文本导入", warnings
        if any(d.get("name", "").endswith("/cfc") for d in body.iter("data")):
            return None, "CFC 图形语言块不能作为文本导入", warnings
    code = _text(st.find("xhtml") if st is not None and st.find("xhtml") is not None else st)
    if any(d.get("name") == METHOD for d in pou.iter("data")):
        warnings.append("含有方法（METHOD），方法没有导入")
    title = _doc(pou)
    text = ([f"// {title}"] if title else []) + [header] + lines + ["", code, "END_" + kind.replace(" ", "_"), ""]
    return "\n".join(text), "", warnings


def _datatype_text(dt: ET.Element) -> tuple[str | None, str, list[str]]:
    warnings: list[str] = []
    base = dt.find("baseType")
    struct = base.find("struct") if base is not None else None
    if struct is None:
        return None, "只支持结构类型（STRUCT）", warnings
    lines = [f"TYPE {dt.get('name')} :", "STRUCT"]
    for var in struct.findall("variable"):
        decl = f"\t{var.get('name')} : {type_text(var.find('type'))}"
        init = _initial(var, warnings)
        if init:
            decl += f" := {init}"
        decl += ";"
        doc = _doc(var)
        if doc:
            decl += " // " + doc
        lines.append(decl)
    lines += ["END_STRUCT", "END_TYPE", ""]
    title = _doc(dt)
    return "\n".join(([f"// {title}"] if title else []) + lines), "", warnings


def parse_plcopen(xml_text: str) -> tuple[list[Block], list[Failure]]:
    try:
        root = ET.fromstring(xml_text.lstrip("﻿").encode("utf-8"))
    except ET.ParseError as error:
        return [], [Failure("codesys", "", f"XML 格式错误：{error}")]
    _strip_namespaces(root)
    if root.tag != "project":
        return [], [Failure("codesys", "", "不是 PLCopen XML 文件")]
    blocks: list[Block] = []
    failures: list[Failure] = []

    def add(name: str, rendered: tuple[str | None, str, list[str]], kind_name: str = "") -> None:
        text, error, warnings = rendered
        if text is None:
            failures.append(Failure("codesys", name, error))
            return
        parsed, problems = parse_text(text, "codesys")
        failures.extend(problems)
        for block in parsed:
            if kind_name:
                block.name = kind_name
            block.warnings += warnings
            blocks.append(block)

    for dt in root.iter("dataType"):
        add(dt.get("name", ""), _datatype_text(dt))
    for pou in root.iter("pou"):
        add(pou.get("name", ""), _pou_text(pou))
    for gv in root.iter("globalVars"):
        if gv.get("name") is None:
            continue
        warnings: list[str] = []
        text = "\n".join(_declarations(gv, "VAR_GLOBAL", warnings)) + "\n"
        add(gv.get("name", ""), (text, "", warnings), gv.get("name", ""))
    if not blocks and not failures:
        failures.append(Failure("codesys", "", "文件中没有 POU、数据类型或全局变量"))
    return blocks, failures


# ---------------------------------------------------------------- export


def _type_xml(text: str) -> str:
    t = text.strip().strip('"')
    m = re.match(r"(?is)^array\s*\[(.*?)\]\s*of\s+(.+)$", t)
    if m:
        dims = "".join(f'<dimension lower="{a.strip()}" upper="{b.strip()}" />'
                       for a, b in (d.split("..") for d in m.group(1).split(",")))
        return f"<array>{dims}<baseType>{_type_xml(m.group(2))}</baseType></array>"
    m = re.match(r"(?i)^pointer\s+to\s+(.+)$", t)
    if m:
        return f"<pointer><baseType>{_type_xml(m.group(1))}</baseType></pointer>"
    m = re.match(r"(?i)^(w?string)\s*(?:[\[(]\s*(\d+)\s*[\])])?$", t)
    if m:
        tag = m.group(1).lower()
        return f'<{tag} length="{m.group(2)}" />' if m.group(2) else f"<{tag} />"
    upper = t.upper()
    if upper in XML_ELEMENTARY:
        return f"<{upper} />"
    return f"<derived name={quoteattr(t)} />"


def _var_xml(member: Member, indent: str) -> str:
    out = f"{indent}<variable name={quoteattr(member.name)}><type>{_type_xml(member.type)}</type>"
    if member.default:
        out += f"<initialValue><simpleValue value={quoteattr(member.default)} /></initialValue>"
    if member.comment:
        out += f'<documentation><xhtml xmlns="{XHTML}">{escape(member.comment)}</xhtml></documentation>'
    return out + "</variable>"


def _vars_xml(members: list[Member], indent: str) -> str:
    tags = {"Input": "inputVars", "Output": "outputVars", "InOut": "inOutVars", "Static": "localVars", "Temp": "tempVars"}
    out = []
    for section, tag in tags.items():
        for constant in (False, True):
            group = [m for m in members if m.section == section and m.constant == constant]
            if group:
                attr = ' constant="true"' if constant else ""
                out.append(f"{indent}<{tag}{attr}>\n" + "\n".join(_var_xml(m, indent + "  ") for m in group) + f"\n{indent}</{tag}>")
    return "\n".join(out)


def render_plcopen(blocks: list[Block], name: str) -> str:
    """One PLCopen XML file with data types, POUs and global variable lists, in the given order."""
    now = datetime.now().replace(microsecond=0).isoformat()
    types, pous, gvls = [], [], []
    for block in blocks:
        doc = f'\n      <documentation><xhtml xmlns="{XHTML}">{escape(block.title)}</xhtml></documentation>' if block.title else ""
        if block.kind == "UDT":
            members = "\n".join(_var_xml(m, "            ") for m in block.interface)
            types.append(f'    <dataType name={quoteattr(block.name)}>\n      <baseType>\n        <struct>\n{members}\n        </struct>\n      </baseType>{doc}\n    </dataType>')
        elif block.kind in ("FB", "FC"):
            pou_type = "functionBlock" if block.kind == "FB" else "function"
            ret = f"\n        <returnType>{_type_xml(block.return_type)}</returnType>" if block.kind == "FC" and block.return_type else ""
            body = escape(block.body.strip("\n"))
            pous.append(
                f'    <pou name={quoteattr(block.name)} pouType="{pou_type}">\n      <interface>{ret}\n{_vars_xml(block.interface, "        ")}\n      </interface>\n'
                f'      <body>\n        <ST>\n          <xhtml xmlns="{XHTML}">{body}</xhtml>\n        </ST>\n      </body>{doc}\n    </pou>')
        elif block.kind == "GVL":
            members = "\n".join(_var_xml(m, "        ") for m in block.interface)
            gvls.append(f'      <globalVars name={quoteattr(block.name)}>\n{members}\n      </globalVars>')
    add_data = ""
    if gvls:
        add_data = (f'\n  <addData>\n    <data name="{GLOBALVARS}" handleUnknown="implementation">\n'
                    + "\n".join(gvls) + "\n    </data>\n  </addData>")
    scaling = '<scaling x="1" y="1" />'
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        f'<project xmlns="{NS}">\n'
        f'  <fileHeader companyName="HMI Studio" productName="HMI Studio" productVersion="1.0" creationDateTime="{now}" />\n'
        f'  <contentHeader name={quoteattr(name)} modificationDateTime="{now}">\n'
        f'    <coordinateInfo><fbd>{scaling}</fbd><ld>{scaling}</ld><sfc>{scaling}</sfc></coordinateInfo>\n'
        '  </contentHeader>\n'
        '  <types>\n'
        '    <dataTypes>\n' + "\n".join(types) + '\n    </dataTypes>\n'
        '    <pous>\n' + "\n".join(pous) + '\n    </pous>\n'
        '  </types>\n'
        '  <instances>\n    <configurations />\n  </instances>'
        f'{add_data}\n'
        '</project>\n'
    )


__all__ = ["parse_plcopen", "render_plcopen", "ELEMENTARY"]
