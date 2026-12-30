"""S7-200 SMART: its own address areas and the symbol table for STEP 7-Micro/WIN SMART."""
import openpyxl
import pytest

from plc_kernel.address import infer_signal, parse_address, to_codesys, to_s7_200_smart, to_tia
from plc_kernel.export import export_codesys, export_organized, export_s7_200_smart, export_tia
from plc_kernel.model import Point, SourceInfo, Workfile
from plc_kernel.validate import validate


def point(pid, signal, address, name, text=""):
    return Point(id=pid, source={}, raw={}, address=parse_address(address), signal=signal, name=name, description=text, name_status="manual")


def table(*points):
    return Workfile(source=SourceInfo(path="io.xlsx"), points=list(points))


@pytest.mark.parametrize("text, area, width, byte, bit, signal", [
    ("AIW16", "AI", "W", 16, None, "AI"), ("aqw 32", "AQ", "W", 32, None, "AO"),
    ("VW100", "V", "W", 100, None, None), ("V10.3", "V", "X", 10, 3, None), ("VD200", "V", "D", 200, None, None),
])
def test_addresses(text, area, width, byte, bit, signal):
    address = parse_address(text)
    assert (address.area, address.width, address.byte, address.bit) == (area, width, byte, bit)
    assert infer_signal(address) == signal
    assert to_s7_200_smart(address) == text.replace(" ", "").upper()
    assert to_tia(address) == "" and to_codesys(address) is None


def test_other_addresses_keep_their_meaning():
    assert parse_address("AW16").area == "Q"  # German mnemonic
    assert parse_address("AI16") is None and parse_address("V10.8") is None
    assert to_s7_200_smart(parse_address("%I0.0")) == "I0.0"


def codes(wf):
    validate(wf)
    return {p.id: {i.code for i in p.issues} for p in wf.points}


def test_validation_knows_the_areas():
    found = codes(table(
        point("P1", "AI", "AIW16", "AI_Level"), point("P2", "AO", "AQW16", "AO_Speed"), point("P3", "DI", "V10.0", "DI_Remote"),
        point("P4", "AI", "AIW41", "AI_Odd"), point("P5", "DO", "AIW50", "DO_Wrong"), point("P6", "AI", "VW101", "AI_Mapped")))
    assert not found["P1"] and not found["P2"] and not found["P3"] and not found["P6"]
    assert "ADDR_INVALID" in found["P4"]
    assert "SIGNAL_MISMATCH" in found["P5"]


def test_symbol_table(tmp_path):
    wf = table(point("P1", "DI", "I0.0", "DI_Start", "=启动"), point("P2", "AI", "AIW16", "AI_Level", "液位"),
               point("P3", "AI", "IW64", "AI_WrongArea"), point("P4", "DO", "Q0.0", "DO_ANameThatIsFarTooLong"))
    result = export_s7_200_smart(wf, tmp_path / "s.xlsx", force=True)
    sheet = openpyxl.load_workbook(result["out_file"]).active
    assert [c.value for c in sheet[1]] == ["符号", "地址", "注释"]
    assert [c.value for c in sheet[2]] == ["DI_Start", "I0.0", "=启动"] and sheet["C2"].data_type == "s"
    assert sheet["B3"].value == "AIW16"
    assert {w["kind"]: [p["id"] for p in w["points"]] for w in result["warnings"]} == {"analog_area": ["P3"], "name_length": ["P4"]}


def test_other_exports_leave_smart_addresses_out(tmp_path):
    wf = table(point("P1", "DI", "I0.0", "DI_Start"), point("P2", "AI", "AIW16", "AI_Level"))
    tia = export_tia(wf, tmp_path / "t.xlsx", force=True)
    assert [w["kind"] for w in tia["warnings"]] == ["smart_only"]
    assert not openpyxl.load_workbook(tmp_path / "t.xlsx").active["D3"].value
    codesys = export_codesys(wf, tmp_path / "c", force=True)
    assert "smart_only" in [w["kind"] for w in codesys["warnings"]]
    export_organized(wf, tmp_path / "o.xlsx", force=True)
    sheet = openpyxl.load_workbook(tmp_path / "o.xlsx").worksheets[0]
    assert sheet["D1"].value == "S7-200 SMART 地址" and [sheet["D2"].value, sheet["D3"].value] == ["I0.0", "AIW16"]
