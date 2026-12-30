"""Tests for export modules (TIA, CODESYS, Organized) conforming to KERNEL-SPEC Section 11."""

from __future__ import annotations

import json
from pathlib import Path
import xml.etree.ElementTree as ET

import openpyxl
import pytest

from plc_kernel.address import parse_address
from plc_kernel.cli import main as cli_main
from plc_kernel.errors import KernelError
from plc_kernel.export import export_codesys, export_organized, export_tia
from plc_kernel.export.tia import TIA_HEADERS
from plc_kernel.mcp_server import (
    export_codesys as mcp_export_codesys,
    export_organized as mcp_export_organized,
    export_tia as mcp_export_tia,
)
from plc_kernel.model import Address, PendingTerm, Point, SourceInfo, Workfile
from plc_kernel.rules.parser import DictTerm, NamingRules, SignalRule
from plc_kernel.workfile import save as save_workfile


@pytest.fixture
def clean_rules() -> NamingRules:
    """Fixture providing clean naming rules without validation issues."""
    return NamingRules(
        naming_format={
            "case_style": "PascalCase",
            "separator": "_",
            "max_length": 32,
            "number_position": "设备后",
            "spare_format": "Spare_{地址}",
        },
        signals={
            "DI": SignalRule("DI", "DI_", "", "Bool", "BOOL"),
            "DO": SignalRule("DO", "DO_", "", "Bool", "BOOL"),
            "AI": SignalRule("AI", "AI_", "", "Int", "INT"),
            "AO": SignalRule("AO", "AO_", "", "Int", "INT"),
        },
        export_settings={
            "tia_table_name": "IO_{signal}",
            "codesys_gvl_name": "GVL_IO",
            "codesys_write_at": True,
        },
    )


@pytest.fixture
def valid_workfile() -> Workfile:
    """Fixture providing valid points ready for export."""
    p1 = Point(
        id="P0001",
        source={"sheet": "IO", "row": 2},
        raw={"序号": 1, "描述": "1#泵运行反馈", "地址": "I0.0"},
        description="1#泵运行反馈",
        signal="DI",
        address=Address(area="I", width="X", byte=0, bit=0, raw="I0.0"),
        data_type="Bool",
        name="DI_Pmp1_Run_Fb",
        name_status="auto",
    )
    p2 = Point(
        id="P0002",
        source={"sheet": "IO", "row": 3},
        raw={"序号": 2, "描述": "1#泵启停控制", "地址": "Q0.0"},
        description="1#泵启停控制",
        signal="DO",
        address=Address(area="Q", width="X", byte=0, bit=0, raw="Q0.0"),
        data_type="Bool",
        name="DO_Pmp1_StartStop",
        name_status="auto",
    )
    p3 = Point(
        id="P0003",
        source={"sheet": "IO", "row": 4},
        raw={"序号": 3, "描述": "1#罐液位检测", "地址": "IW64"},
        description="1#罐液位检测",
        signal="AI",
        address=Address(area="I", width="W", byte=64, bit=None, raw="IW64"),
        data_type="Int",
        name="AI_Tank1_Lvl",
        name_status="auto",
    )
    return Workfile(
        schema_version=1,
        source=SourceInfo(path="test.xlsx", sheet_names=["IO"]),
        points=[p1, p2, p3],
        pending_terms=[
            PendingTerm(term="液位检测", count=1, examples=["1#罐液位检测"])
        ],
    )


def test_export_tia(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Test exporting to Siemens TIA Portal V20 PLC Tags xlsx."""
    out_file = tmp_path / "tia_tags.xlsx"
    res = export_tia(valid_workfile, out_file, rules=clean_rules)

    assert res["success"] is True
    assert res["format"] == "tia"
    assert res["points_count"] == 3
    assert out_file.is_file()

    # Read back with openpyxl
    wb = openpyxl.load_workbook(out_file)
    assert "PLC Tags" in wb.sheetnames
    ws = wb["PLC Tags"]

    # Verify Header
    headers = [cell.value for cell in ws[1]]
    assert headers == TIA_HEADERS

    # Verify Rows
    rows = list(ws.iter_rows(min_row=2, values_only=True))
    assert len(rows) == 3

    # Row 1 (DI)
    assert rows[0][0] == "DI_Pmp1_Run_Fb"  # Name
    assert rows[0][1] == "IO_DI"           # Path (with {signal} replaced)
    assert rows[0][2] == "Bool"            # Data Type
    assert rows[0][3] == "%I0.0"           # Logical Address
    assert rows[0][4] == "1#泵运行反馈"     # Comment
    assert rows[0][5] is True              # Hmi Visible
    assert rows[0][6] is True              # Hmi Accessible
    assert rows[0][7] is True              # Hmi Writeable

    # Row 3 (AI)
    assert rows[2][0] == "AI_Tank1_Lvl"
    assert rows[2][1] == "IO_AI"
    assert rows[2][2] == "Int"
    assert rows[2][3] == "%IW64"


def test_export_codesys(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Test exporting to CODESYS 3.5.18 GVL (.st and .xml)."""
    # Add an unaligned point: byte offset 71 for Word is unaligned in CODESYS
    unaligned_p = Point(
        id="P0004",
        source={"sheet": "IO", "row": 5},
        raw={"序号": 4, "描述": "未对齐模拟量", "地址": "IW71"},
        description="未对齐模拟量",
        signal="AI",
        address=Address(area="I", width="W", byte=71, bit=None, raw="IW71"),
        data_type="Int",
        name="AI_Unaligned",
        name_status="auto",
    )
    valid_workfile.points.append(unaligned_p)

    res = export_codesys(valid_workfile, tmp_path, rules=clean_rules)

    assert res["success"] is True
    assert res["format"] == "codesys"
    assert res["gvl_name"] == "GVL_IO"
    assert len(res["unaligned_points"]) == 1
    assert res["unaligned_points"][0]["id"] == "P0004"

    st_file = tmp_path / "GVL_IO.st"
    xml_file = tmp_path / "GVL_IO.xml"
    assert st_file.is_file()
    assert xml_file.is_file()

    # 1. Verify ST text content
    st_text = st_file.read_text(encoding="utf-8")
    assert st_text.startswith("VAR_GLOBAL")
    assert "END_VAR" in st_text
    assert "DI_Pmp1_Run_Fb AT %IX0.0 : BOOL; (* 1#泵运行反馈 *)" in st_text
    assert "DO_Pmp1_StartStop AT %QX0.0 : BOOL; (* 1#泵启停控制 *)" in st_text
    # CODESYS word addressing: byte 64 -> word 32 (%IW32)
    assert "AI_Tank1_Lvl AT %IW32 : INT; (* 1#罐液位检测 *)" in st_text
    # Unaligned point: no AT clause
    assert "AI_Unaligned : INT; (* 未对齐模拟量 *)" in st_text

    # 2. Verify PLCopenXML
    tree = ET.parse(xml_file)
    root = tree.getroot()
    ns = {"tc6": "http://www.plcopen.org/xml/tc6_0200", "xhtml": "http://www.w3.org/1999/xhtml"}

    # Check configuration is empty and globalVars is in addData
    config = root.find(".//tc6:instances/tc6:configurations", ns)
    assert config is not None
    assert len(list(config)) == 0

    # ProjectStructure is now under project-level addData after globalvars
    assert root.find(".//tc6:contentHeader/tc6:addData", ns) is None

    gv_data = root.find("./tc6:addData/tc6:data[@name='http://www.3s-software.com/plcopenxml/globalvars']", ns)
    assert gv_data is not None

    ps_obj = root.find("./tc6:addData/tc6:data[@name='http://www.3s-software.com/plcopenxml/projectstructure']/tc6:ProjectStructure/tc6:Object", ns)
    assert ps_obj is not None
    assert ps_obj.attrib.get("Name") == "GVL_IO"
    assert "ObjectId" in ps_obj.attrib

    gvl_elem = root.find(".//tc6:globalVars", ns)
    assert gvl_elem is not None
    assert gvl_elem.attrib.get("name") == "GVL_IO"

    vars_elems = gvl_elem.findall("tc6:variable", ns)
    assert len(vars_elems) == 4

    var_map = {v.attrib["name"]: v for v in vars_elems}

    # Check aligned point
    di_var = var_map["DI_Pmp1_Run_Fb"]
    assert di_var.attrib.get("address") == "%IX0.0"
    type_bool = di_var.find("tc6:type/tc6:BOOL", ns)
    assert type_bool is not None
    doc_xhtml = di_var.find("tc6:documentation/xhtml:xhtml", ns)
    assert doc_xhtml is not None and doc_xhtml.text == "1#泵运行反馈"

    # Verify raw XML has unprefixed <xhtml xmlns="http://www.w3.org/1999/xhtml">
    raw_xml = xml_file.read_text(encoding="utf-8")
    assert '<xhtml xmlns="http://www.w3.org/1999/xhtml">' in raw_xml
    assert "xhtml:xhtml" not in raw_xml

    # Check AI point word address
    ai_var = var_map["AI_Tank1_Lvl"]
    assert ai_var.attrib.get("address") == "%IW32"

    # Check unaligned point: address attribute should not be present
    unaligned_var = var_map["AI_Unaligned"]
    assert "address" not in unaligned_var.attrib


def test_export_codesys_without_at(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Test CODESYS export when codesys_write_at is False."""
    clean_rules.export_settings["codesys_write_at"] = False
    export_codesys(valid_workfile, tmp_path, rules=clean_rules)

    st_file = tmp_path / "GVL_IO.st"
    st_text = st_file.read_text(encoding="utf-8")
    assert "AT %" not in st_text
    assert "DI_Pmp1_Run_Fb : BOOL; (* 1#泵运行反馈 *)" in st_text


def test_export_organized(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Test exporting organized point table for human review."""
    out_file = tmp_path / "organized.xlsx"
    res = export_organized(valid_workfile, out_file, rules=clean_rules)

    assert res["success"] is True
    assert res["format"] == "organized"
    assert res["points_count"] == 3
    assert res["pending_terms_count"] == 1
    assert out_file.is_file()

    wb = openpyxl.load_workbook(out_file)
    assert "整理后点表" in wb.sheetnames
    assert "待翻译词" in wb.sheetnames

    # Check Sheet 1
    ws1 = wb["整理后点表"]
    assert ws1.freeze_panes == "A2"
    headers1 = [c.value for c in ws1[1]]
    assert headers1 == ["序号", "原始描述", "信号", "博途地址", "CODESYS 地址", "规范名称", "状态", "问题"]

    row1 = [c.value for c in ws1[2]]
    assert row1[0] == 1
    assert row1[1] == "1#泵运行反馈"
    assert row1[2] == "DI"
    assert row1[3] == "%I0.0"
    assert row1[4] == "%IX0.0"
    assert row1[5] == "DI_Pmp1_Run_Fb"

    # Check Sheet 2
    ws2 = wb["待翻译词"]
    assert ws2.freeze_panes == "A2"
    headers2 = [c.value for c in ws2[1]]
    assert headers2 == ["未识别词", "出现次数", "示例描述"]
    row_term = [c.value for c in ws2[2]]
    assert row_term[0] == "液位检测"
    assert row_term[1] == 1


def test_validation_blocks_export_unless_force(tmp_path: Path, clean_rules: NamingRules):
    """Verify that export is rejected when validation errors exist, unless force=True."""
    # Workfile with duplicate address error
    p1 = Point(
        id="P0001",
        source={"sheet": "IO", "row": 2},
        raw={"描述": "点位1", "地址": "I0.0"},
        description="点位1",
        signal="DI",
        address=Address(area="I", width="X", byte=0, bit=0, raw="I0.0"),
        data_type="Bool",
        name="DI_Pt1",
        name_status="auto",
    )
    p2 = Point(
        id="P0002",
        source={"sheet": "IO", "row": 3},
        raw={"描述": "点位2", "地址": "I0.0"},
        description="点位2",
        signal="DI",
        address=Address(area="I", width="X", byte=0, bit=0, raw="I0.0"),
        data_type="Bool",
        name="DI_Pt2",
        name_status="auto",
    )
    bad_wf = Workfile(
        schema_version=1,
        source=SourceInfo(path="bad.xlsx"),
        points=[p1, p2],
    )

    out_tia = tmp_path / "tia.xlsx"
    out_cds = tmp_path / "cds"
    out_org = tmp_path / "org.xlsx"

    # Default force=False should raise KernelError
    with pytest.raises(KernelError) as exc_info:
        export_tia(bad_wf, out_tia, rules=clean_rules, force=False)
    assert exc_info.value.code == "VALIDATION_ERROR"
    assert exc_info.value.message.startswith("点表有 ")
    assert "force=true" in exc_info.value.message

    with pytest.raises(KernelError) as exc_info:
        export_codesys(bad_wf, out_cds, rules=clean_rules, force=False)
    assert exc_info.value.code == "VALIDATION_ERROR"

    with pytest.raises(KernelError) as exc_info:
        export_organized(bad_wf, out_org, rules=clean_rules, force=False)
    assert exc_info.value.code == "VALIDATION_ERROR"

    # With force=True, all exports succeed
    res_tia = export_tia(bad_wf, out_tia, rules=clean_rules, force=True)
    assert res_tia["success"] is True

    res_cds = export_codesys(bad_wf, out_cds, rules=clean_rules, force=True)
    assert res_cds["success"] is True

    res_org = export_organized(bad_wf, out_org, rules=clean_rules, force=True)
    assert res_org["success"] is True


def test_file_exists_blocks_export_unless_overwrite(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Verify that existing file blocks export unless overwrite=True."""
    out_file = tmp_path / "existing.xlsx"
    out_file.write_text("dummy", encoding="utf-8")

    # overwrite=False raises FILE_EXISTS
    with pytest.raises(KernelError) as exc_info:
        export_tia(valid_workfile, out_file, rules=clean_rules, overwrite=False)
    assert exc_info.value.code == "FILE_EXISTS"

    # overwrite=True succeeds
    res = export_tia(valid_workfile, out_file, rules=clean_rules, overwrite=True)
    assert res["success"] is True


def test_cli_export_commands(tmp_path: Path, valid_workfile: Workfile, clean_rules: NamingRules):
    """Test CLI commands: plck export_tia, plck export_codesys, plck export_organized."""
    wf_path = tmp_path / "test.points.json"
    save_workfile(valid_workfile, wf_path)

    rules_file = tmp_path / "naming.md"
    rules_file.write_text("""## 命名格式
| 项 | 值 |
|---|---|
| 大小写风格 | PascalCase |

## 信号类型
| 信号 | 前缀 | 后缀 | 博途数据类型 | CODESYS 数据类型 |
|---|---|---|---|---|
| DI | DI_ | | Bool | BOOL |
| DO | DO_ | | Bool | BOOL |
| AI | AI_ | | Int | INT |
| AO | AO_ | | Int | INT |

## 缩写词典
| 中文 | 英文 | 缩写 | 类别 | 备注 |
|---|---|---|---|---|
| 泵 | Pump | Pmp | 设备 | |

## 导出设置
| 项 | 值 |
|---|---|
| 博途变量表名 | IO_{signal} |
| CODESYS GVL 名 | GVL_CLI |
| CODESYS 写 AT 地址 | 是 |
""", encoding="utf-8")

    # 1. plck export_tia
    tia_out = tmp_path / "cli_tia.xlsx"
    code = cli_main(["export_tia", str(wf_path), str(tia_out), "--rules", str(rules_file)])
    assert code == 0
    assert tia_out.is_file()

    # 2. plck export_codesys
    cds_out = tmp_path / "cds_cli"
    code = cli_main(["export_codesys", str(wf_path), str(cds_out), "--rules", str(rules_file)])
    assert code == 0
    assert (cds_out / "GVL_CLI.st").is_file()
    assert (cds_out / "GVL_CLI.xml").is_file()

    # 3. plck export_organized
    org_out = tmp_path / "cli_org.xlsx"
    code = cli_main(["export_organized", str(wf_path), str(org_out), "--rules", str(rules_file)])
    assert code == 0
    assert org_out.is_file()


def test_mcp_export_tools(tmp_path: Path, valid_workfile: Workfile):
    """Test MCP export tools."""
    wf_path = tmp_path / "mcp.points.json"
    save_workfile(valid_workfile, wf_path)

    tia_out = tmp_path / "mcp_tia.xlsx"
    res_tia = mcp_export_tia(str(wf_path), str(tia_out), force=True)
    assert res_tia["success"] is True
    assert tia_out.is_file()

    cds_out = tmp_path / "mcp_cds"
    res_cds = mcp_export_codesys(str(wf_path), str(cds_out), force=True)
    assert res_cds["success"] is True
    assert (cds_out / "GVL_IO.st").is_file()

    org_out = tmp_path / "mcp_org.xlsx"
    res_org = mcp_export_organized(str(wf_path), str(org_out), force=True)
    assert res_org["success"] is True
    assert org_out.is_file()


def test_forced_export_names_are_unique_and_problems_are_listed(tmp_path: Path, clean_rules: NamingRules):
    def point(ident, name, signal, address):
        return Point(id=ident, source={"sheet": "IO", "row": 1}, raw={}, description=ident, signal=signal,
                     address=address, name=name, name_status="auto" if name else "pending")

    bit = Address(area="I", width="X", byte=0, bit=0, raw="I0.0")
    workfile = Workfile(schema_version=1, source=SourceInfo(path="bad.xlsx"), points=[
        point("P0001", "DI_Run", "DI", bit),
        point("P0002", "di_run", "DI", bit),
        point("P0003", "DI_Run_2", "DI", Address(area="I", width="X", byte=0, bit=1, raw="I0.1")),
        point("P0004", None, "DI", Address(area="I", width="X", byte=0, bit=2, raw="I0.2")),
        point("P0005", "AI_Odd", "AI", Address(area="I", width="W", byte=65, raw="IW65")),
        point("P0006", "AI_Bit", "AI", Address(area="I", width="X", byte=1, bit=0, raw="I1.0")),
        point("P0007", "AI_None", "AI", None),
        point("P0008", "AI_Press", "AI", Address(area="I", width="W", byte=64, raw="IW64")),
    ])
    result = export_codesys(workfile, tmp_path, rules=clean_rules, force=True)
    text = Path(result["st_file"]).read_text(encoding="utf-8")
    names = [line.split()[0] for line in text.splitlines()[1:-1]]
    assert names == ["DI_Run", "di_run_3", "DI_Run_2", "P0004", "AI_Odd", "AI_Bit", "AI_None", "AI_Press"]
    # CODESYS numbers %IW by word, so byte 64 is word 32.
    assert "AI_Press AT %IW32 : INT" in text
    assert "AI_Bit : INT" in text
    listed = {row["kind"]: [p["id"] for p in row["points"]] for row in result["warnings"]}
    assert listed == {"renamed": ["P0002"], "unnamed": ["P0004"], "unaligned": ["P0005"],
                      "mismatched": ["P0006"], "unaddressed": ["P0007"]}

    result = export_tia(workfile, tmp_path / "tia.xlsx", rules=clean_rules, force=True)
    rows = list(openpyxl.load_workbook(result["out_file"]).active.values)[1:]
    assert [row[0] for row in rows] == names
    assert {row["kind"] for row in result["warnings"]} == {"renamed", "unnamed", "mismatched", "unaddressed"}
