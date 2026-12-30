"""CODESYS 3.5.18 GVL export (ST text and PLCopenXML)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union
import uuid
import xml.etree.ElementTree as ET

from ..address import SMART_AREAS, to_codesys
from ..model import HistoryItem, Workfile
from ..rules.parser import NamingRules
from .common import check_file_overwrite, export_names, export_warning, resolve_rules, validate_before_export

STANDARD_PLC_TYPES = {
    "BOOL", "BYTE", "WORD", "DWORD", "LWORD",
    "SINT", "INT", "DINT", "LINT",
    "USINT", "UINT", "UDINT", "ULINT",
    "REAL", "LREAL", "TIME", "STRING", "WSTRING",
}


def _escape_st_comment(text: str) -> str:
    """Escape comment text for IEC structured text (* ... *)."""
    if not text:
        return ""
    # Avoid premature comment termination
    return text.replace("*)", "* )")


def export_codesys(
    workfile: Workfile,
    out_dir_or_file: Union[str, Path],
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export workfile points to CODESYS 3.5.18 GVL files:
    1. <GVL名>.st: Structured text VAR_GLOBAL ... END_VAR
    2. <GVL名>.xml: PLCopenXML standard TC6 0200

    Args:
        workfile: Loaded Workfile object.
        out_dir_or_file: Directory or specific GVL file path (*.st / *.xml).
        rules: Optional rules object/path/dict. Defaults to workfile rules.
        force: If True, proceed even if validation reports errors.
        overwrite: If True, overwrite existing files.

    Returns:
        dict with export summary, generated file paths, and unaligned points.
    """
    target = Path(out_dir_or_file)
    rules_obj = resolve_rules(workfile, rules)
    val_res = validate_before_export(workfile, rules_obj, force=force)

    # Determine GVL name and output directory
    default_gvl_name = rules_obj.export_settings.get("codesys_gvl_name") or "GVL_IO"
    if target.suffix.lower() in (".st", ".xml"):
        gvl_name = target.stem
        out_dir = target.parent
    else:
        gvl_name = default_gvl_name
        out_dir = target

    st_path = out_dir / f"{gvl_name}.st"
    xml_path = out_dir / f"{gvl_name}.xml"

    check_file_overwrite(st_path, overwrite=overwrite)
    check_file_overwrite(xml_path, overwrite=overwrite)

    write_at = rules_obj.export_settings.get("codesys_write_at", True)

    unaligned_points: list[dict[str, Any]] = []
    points_data: list[dict[str, Any]] = []
    names, warnings = export_names(workfile.points)
    unaligned, mismatched, unaddressed, smart_only = [], [], [], []

    # Process all points
    for point, name_val in zip(workfile.points, names):
        sig = (point.signal or "").upper()

        # Determine CODESYS data type
        data_type = ""
        if sig in rules_obj.signals:
            data_type = rules_obj.signals[sig].codesys_type
        if not data_type:
            data_type = "BOOL" if sig in ("DI", "DO") else "INT"
        data_type = data_type.upper()

        # Determine Address & AT statement
        at_address: Optional[str] = None
        if write_at and not point.address:
            unaddressed.append((point, name_val))
        elif write_at:
            cds_addr = to_codesys(point.address)
            if cds_addr and (point.address.width == "X") != (data_type == "BOOL"):
                # "AT %IX1.0 : INT" does not compile.
                mismatched.append((point, name_val))
            elif point.address.area in SMART_AREAS:
                smart_only.append((point, name_val))
            elif cds_addr:
                at_address = cds_addr
            else:
                # Address alignment failure or unconvertible
                unaligned.append((point, name_val))
                unaligned_points.append({
                    "id": point.id,
                    "name": name_val,
                    "address": point.address.to_dict(),
                    "reason": "Word or DWord address not aligned to 2 or 4 byte boundary in CODESYS",
                })

        points_data.append({
            "point": point,
            "name": name_val,
            "data_type": data_type,
            "at_address": at_address,
            "description": point.description or "",
        })

    for kind, text, rows in (
        ("smart_only", "使用 S7-200 SMART 的 V、AIW 或 AQW 地址，CODESYS 没有这些地址区，已留空", smart_only),
        ("unaligned", "的字或双字地址没有按 2 或 4 字节对齐，变量没有写入物理地址", unaligned),
        ("mismatched", "的地址与数据类型不符，变量没有写入物理地址", mismatched),
        ("unaddressed", "缺少地址，变量没有写入物理地址", unaddressed),
    ):
        if rows:
            warnings.append(export_warning(kind, text, rows))

    # ==========================================
    # 1. Generate <GVL名>.st
    # ==========================================
    st_lines: list[str] = ["VAR_GLOBAL"]
    for item in points_data:
        name = item["name"]
        dt = item["data_type"]
        addr = item["at_address"]
        desc = _escape_st_comment(item["description"])

        cmt = f" (* {desc} *)" if desc else ""
        if addr:
            line = f"    {name} AT {addr} : {dt};{cmt}"
        else:
            line = f"    {name} : {dt};{cmt}"
        st_lines.append(line)

    st_lines.append("END_VAR\n")
    st_path.write_text("\n".join(st_lines), encoding="utf-8")

    # ==========================================
    # 2. Generate <GVL名>.xml (PLCopenXML TC6 0200)
    # ==========================================
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    ns_tc6 = "http://www.plcopen.org/xml/tc6_0200"

    ET.register_namespace("", ns_tc6)

    root = ET.Element(f"{{{ns_tc6}}}project")

    # fileHeader
    ET.SubElement(
        root,
        f"{{{ns_tc6}}}fileHeader",
        companyName="",
        productName="PLC Studio",
        productVersion="1.0",
        creationDateTime=now_iso,
    )

    # contentHeader
    content_header = ET.SubElement(
        root,
        f"{{{ns_tc6}}}contentHeader",
        name=gvl_name,
        modificationDateTime=now_iso,
    )
    coord_info = ET.SubElement(content_header, f"{{{ns_tc6}}}coordinateInfo")
    for elem_name in ("fbd", "ld", "sfc"):
        elem = ET.SubElement(coord_info, f"{{{ns_tc6}}}{elem_name}")
        ET.SubElement(elem, f"{{{ns_tc6}}}scaling", x="1", y="1")

    # types
    types_elem = ET.SubElement(root, f"{{{ns_tc6}}}types")
    ET.SubElement(types_elem, f"{{{ns_tc6}}}dataTypes")
    ET.SubElement(types_elem, f"{{{ns_tc6}}}pous")

    # instances -> configurations (empty)
    instances = ET.SubElement(root, f"{{{ns_tc6}}}instances")
    ET.SubElement(instances, f"{{{ns_tc6}}}configurations")

    # root addData -> globalvars
    root_add_data = ET.SubElement(root, f"{{{ns_tc6}}}addData")
    gv_data = ET.SubElement(
        root_add_data,
        f"{{{ns_tc6}}}data",
        name="http://www.3s-software.com/plcopenxml/globalvars",
        handleUnknown="implementation",
    )
    global_vars = ET.SubElement(gv_data, f"{{{ns_tc6}}}globalVars", name=gvl_name)

    for item in points_data:
        var_attribs = {"name": item["name"]}
        if item["at_address"]:
            var_attribs["address"] = item["at_address"]

        var_elem = ET.SubElement(global_vars, f"{{{ns_tc6}}}variable", **var_attribs)

        # Type element
        type_elem = ET.SubElement(var_elem, f"{{{ns_tc6}}}type")
        dt_upper = item["data_type"]
        if dt_upper in STANDARD_PLC_TYPES:
            ET.SubElement(type_elem, f"{{{ns_tc6}}}{dt_upper}")
        else:
            ET.SubElement(type_elem, f"{{{ns_tc6}}}derived", name=dt_upper)

        # Documentation element (unprefixed <xhtml xmlns="http://www.w3.org/1999/xhtml">)
        if item["description"]:
            doc_elem = ET.SubElement(var_elem, f"{{{ns_tc6}}}documentation")
            xhtml_p = ET.SubElement(doc_elem, "xhtml", attrib={"xmlns": "http://www.w3.org/1999/xhtml"})
            xhtml_p.text = item["description"]

    # root addData -> projectstructure (after globalvars data)
    ps_data = ET.SubElement(
        root_add_data,
        f"{{{ns_tc6}}}data",
        name="http://www.3s-software.com/plcopenxml/projectstructure",
        handleUnknown="discard",
    )
    ps_elem = ET.SubElement(ps_data, "ProjectStructure")
    ET.SubElement(ps_elem, "Object", Name=gvl_name, ObjectId=str(uuid.uuid4()))

    # Pretty indent XML tree
    ET.indent(root, space="  ")
    tree = ET.ElementTree(root)
    tree.write(xml_path, encoding="utf-8", xml_declaration=True)

    # Append history to workfile
    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="export_codesys",
            summary=(
                f"导出 CODESYS 3.5.18 GVL ({gvl_name})：共 {len(workfile.points)} 个变量，"
                f"ST: {st_path.name}, XML: {xml_path.name}"
                + (f"，{len(unaligned_points)} 个未对齐点跳过 AT" if unaligned_points else "")
            ),
        )
    )

    return {
        "success": True,
        "format": "codesys",
        "gvl_name": gvl_name,
        "st_file": str(st_path.resolve()),
        "xml_file": str(xml_path.resolve()),
        "points_count": len(workfile.points),
        "unaligned_points": unaligned_points,
        "warnings": warnings,
        "validation_summary": val_res.get("summary", {}),
        "uncalibrated": True,
        "notes": [
            "Exported according to CODESYS 3.5.18 standalone GVL PLCopenXML format (addData/globalvars & projectstructure).",
            "Uncalibrated against user reference files (samples/reference/ is empty).",
        ],
    }
