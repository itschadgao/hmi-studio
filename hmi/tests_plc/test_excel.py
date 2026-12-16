"""Comprehensive tests for Excel/CSV reader, inspection, mapping, profiles, loader, CLI, and MCP."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from plc_kernel.address import to_codesys, to_tia
from plc_kernel.cli import create_parser, main as cli_main
from plc_kernel.errors import KernelError
from plc_kernel.excel import (
    col_index_to_letter,
    col_letter_to_index,
    inspect_workbook,
    list_profiles,
    load_points,
    load_profile,
    read_workbook_grids,
    save_profile,
    suggest_mapping,
)
from plc_kernel.mcp_server import server

SAMPLES_DIR = Path(__file__).resolve().parent.parent / "plc_defaults" / "samples" / "io"
SAMPLE_A = SAMPLES_DIR / "sample-A-单表合并标题.xlsx"
SAMPLE_B = SAMPLES_DIR / "sample-B-分表德文地址.xlsx"
SAMPLE_C = SAMPLES_DIR / "sample-C-CODESYS地址旧变量名.xlsx"
SAMPLE_D = SAMPLES_DIR / "sample-D-拆列GBK.csv"


class TestColumnIndexConversion:
    """Test column letter <-> 0-based index conversion."""

    def test_letter_to_index(self) -> None:
        assert col_letter_to_index("A") == 0
        assert col_letter_to_index("B") == 1
        assert col_letter_to_index("Z") == 25
        assert col_letter_to_index("AA") == 26
        assert col_letter_to_index("AB") == 27
        assert col_letter_to_index("  c  ") == 2

    def test_index_to_letter(self) -> None:
        assert col_index_to_letter(0) == "A"
        assert col_index_to_letter(1) == "B"
        assert col_index_to_letter(25) == "Z"
        assert col_index_to_letter(26) == "AA"
        assert col_index_to_letter(27) == "AB"


class TestSampleA:
    """Sample A: single sheet, merged title, header row 3, Siemens addresses, 2 spares, 1 duplicate."""

    def test_inspect(self) -> None:
        insp = inspect_workbook(SAMPLE_A)
        assert len(insp["sheets"]) == 1
        sheet = insp["sheets"][0]
        assert sheet["name"] == "IO清单"
        assert sheet["rows"] == 70
        assert sheet["cols"] == 8
        assert "A1:H1" in sheet["merged_ranges"]

        # Header candidate must be row 3
        best_cand = sheet["header_candidates"][0]
        assert best_cand["row"] == 3
        assert best_cand["data_start_row"] == 4
        assert any("合并的标题行" in note for note in sheet["notes"])

        # Column guesses
        guesses = {g["col"]: g for g in sheet["column_guesses"]}
        assert guesses["A"]["role"] == "index"
        assert guesses["E"]["role"] == "address"
        assert guesses["E"]["confidence"] >= 0.9
        assert guesses["F"]["role"] == "description"
        assert guesses["G"]["role"] == "signal"
        assert guesses["H"]["role"] == "comment"

    def test_suggest_mapping(self) -> None:
        mapping = suggest_mapping(SAMPLE_A)
        assert len(mapping["sheets"]) == 1
        s_map = mapping["sheets"][0]
        assert s_map["header_row"] == 3
        assert s_map["data_start_row"] == 4
        assert s_map["columns"]["address"] == "E"
        assert s_map["columns"]["description"] == "F"
        assert s_map["columns"]["signal"] == "G"

    def test_load_points(self, tmp_path: Path) -> None:
        out_file = tmp_path / "sample_a.points.json"
        wf = load_points(SAMPLE_A, out_workfile=out_file)

        # Total points: 67 rows in sheet
        assert len(wf.points) == 67
        assert out_file.is_file()

        # 2 spare points
        spares = [p for p in wf.points if p.spare]
        assert len(spares) == 2
        for sp in spares:
            assert "备用" in sp.description

        # Exactly 1 duplicate address (I0.1) flagged on 2 points
        dup_points = [p for p in wf.points if any(i.code == "ADDR_DUPLICATE" for i in p.issues)]
        assert len(dup_points) == 2
        for dp in dup_points:
            assert dp.address is not None
            assert dp.address.byte == 0 and dp.address.bit == 1

        # Non-spare points: 65 (64 valid + 1 duplicate)
        non_spares = [p for p in wf.points if not p.spare]
        assert len(non_spares) == 65


class TestSampleB:
    """Sample B: multi-sheet (DI/DO/AI/AO), two-row headers, German mnemonics, signal from sheet/address."""

    def test_inspect(self) -> None:
        insp = inspect_workbook(SAMPLE_B)
        sheet_names = [s["name"] for s in insp["sheets"]]
        assert sheet_names == ["DI", "DO", "AI", "AO"]

        for sheet in insp["sheets"]:
            assert any("两行表头" in note for note in sheet["notes"])
            best_cand = sheet["header_candidates"][0]
            assert best_cand.get("is_two_row") is True
            assert best_cand["data_start_row"] == 3

            guesses = {g["col"]: g for g in sheet["column_guesses"]}
            assert guesses["A"]["role"] == "address"
            assert guesses["B"]["role"] == "description"
            # C and D are analog parameters, role must be unknown (confidence < 0.6)
            assert guesses["C"]["role"] == "unknown"
            assert guesses["C"]["confidence"] < 0.6
            assert guesses["D"]["role"] == "unknown"
            assert guesses["D"]["confidence"] < 0.6

    def test_suggest_mapping(self) -> None:
        mapping = suggest_mapping(SAMPLE_B)
        assert len(mapping["sheets"]) == 4
        expected_signals = {"DI": "DI", "DO": "DO", "AI": "AI", "AO": "AO"}
        for s_map in mapping["sheets"]:
            assert s_map["columns"]["address"] == "A"
            assert s_map["columns"]["description"] == "B"
            assert s_map["default_signal"] == expected_signals[s_map["name"]]
            assert s_map["data_start_row"] == 3

    def test_load_points(self) -> None:
        wf = load_points(SAMPLE_B)
        # 30 DI + 22 DO + 8 AI + 4 AO = 64 total points
        assert len(wf.points) == 64

        signal_counts: dict[str, int] = {}
        for p in wf.points:
            signal_counts[p.signal] = signal_counts.get(p.signal, 0) + 1
            # German addresses parsed correctly
            assert p.address is not None
            assert not any(i.level == "error" for i in p.issues)

        assert signal_counts == {"DI": 30, "DO": 22, "AI": 8, "AO": 4}


class TestSampleC:
    """Sample C: CODESYS addresses (%IX0.0, %IW32 -> byte 64), old tag name, data_type BOOL/INT."""

    def test_inspect(self) -> None:
        insp = inspect_workbook(SAMPLE_C)
        assert len(insp["sheets"]) == 1
        sheet = insp["sheets"][0]
        assert sheet["name"] == "Sheet1"
        assert sheet["rows"] == 65
        assert sheet["cols"] == 5

        best_cand = sheet["header_candidates"][0]
        assert best_cand["row"] == 1
        assert best_cand["data_start_row"] == 2

        guesses = {g["col"]: g for g in sheet["column_guesses"]}
        assert guesses["A"]["role"] == "index"
        assert guesses["B"]["role"] == "address"
        assert guesses["C"]["role"] == "name"  # Old tag
        assert guesses["D"]["role"] == "description"  # 注释
        assert guesses["E"]["role"] == "data_type"  # Type

    def test_suggest_mapping(self) -> None:
        mapping = suggest_mapping(SAMPLE_C)
        s_map = mapping["sheets"][0]
        assert s_map["header_row"] == 1
        assert s_map["data_start_row"] == 2
        assert s_map["columns"]["address"] == "B"
        assert s_map["columns"]["name"] == "C"
        assert s_map["columns"]["description"] == "D"
        assert s_map["columns"]["data_type"] == "E"
        assert s_map["address_style"] == "codesys"

    def test_load_points(self) -> None:
        wf = load_points(SAMPLE_C)
        assert len(wf.points) == 64

        # Verify CODESYS word addressing conversion: %IW32 -> byte 64
        analog_p = next(p for p in wf.points if p.address and p.address.raw == "%IW32")
        assert analog_p.address.area == "I"
        assert analog_p.address.width == "W"
        assert analog_p.address.byte == 64
        assert analog_p.data_type == "INT"
        assert to_codesys(analog_p.address) == "%IW32"
        assert to_tia(analog_p.address) == "%IW64"

        # Old tag recognized in raw but point.name not directly adopted
        assert analog_p.name is None
        assert analog_p.raw.get("Old Tag") == "iTag053"


class TestSampleD:
    """Sample D: GBK CSV, split byte & bit columns, Chinese signal types."""

    def test_inspect(self) -> None:
        insp = inspect_workbook(SAMPLE_D)
        assert insp.get("encoding") == "gbk"
        assert len(insp["sheets"]) == 1
        sheet = insp["sheets"][0]
        assert sheet["rows"] == 65
        assert sheet["cols"] == 4

        best_cand = sheet["header_candidates"][0]
        assert best_cand["row"] == 1
        assert best_cand["data_start_row"] == 2

        guesses = {g["col"]: g for g in sheet["column_guesses"]}
        assert guesses["A"]["role"] == "signal"
        assert guesses["B"]["role"] == "byte"
        assert guesses["C"]["role"] == "bit"
        assert guesses["D"]["role"] == "description"

    def test_suggest_mapping(self) -> None:
        mapping = suggest_mapping(SAMPLE_D)
        s_map = mapping["sheets"][0]
        assert s_map["columns"]["signal"] == "A"
        assert s_map["columns"]["byte"] == "B"
        assert s_map["columns"]["bit"] == "C"
        assert s_map["columns"]["description"] == "D"
        assert s_map["columns"]["address"] is None

    def test_load_points(self) -> None:
        wf = load_points(SAMPLE_D)
        assert len(wf.points) == 64

        # First point: 输入, 0, 0 -> I0.0
        p1 = wf.points[0]
        assert p1.signal == "DI"
        assert p1.address is not None
        assert p1.address.area == "I"
        assert p1.address.width == "X"
        assert p1.address.byte == 0
        assert p1.address.bit == 0
        assert p1.description == "1#泵就绪"

        # Fourth point: 输出, 0, 0 -> Q0.0
        p4 = wf.points[3]
        assert p4.signal == "DO"
        assert p4.address is not None
        assert p4.address.area == "Q"
        assert p4.address.width == "X"
        assert p4.address.byte == 0
        assert p4.address.bit == 0
        assert p4.description == "1#泵启动"

        # Analog point: 模拟量输入, 68, empty -> IW68
        ai_pt = next(p for p in wf.points if p.description == "2#罐液位")
        assert ai_pt.signal == "AI"
        assert ai_pt.address is not None
        assert ai_pt.address.area == "I"
        assert ai_pt.address.width == "W"
        assert ai_pt.address.byte == 68

        # Analog output point: 模拟量输出, 64, empty -> QW64
        ao_pt = next(p for p in wf.points if p.description == "1#泵频率给定")
        assert ao_pt.signal == "AO"
        assert ao_pt.address is not None
        assert ao_pt.address.area == "Q"
        assert ao_pt.address.width == "W"
        assert ao_pt.address.byte == 64


class TestProfiles:
    """Test saving, loading, and listing mapping profiles in a temporary directory."""

    def test_profile_crud(self, tmp_path: Path) -> None:
        test_mapping = {
            "sheets": [
                {
                    "name": "CustomSheet",
                    "header_row": 2,
                    "data_start_row": 3,
                    "columns": {"address": "A", "description": "B"},
                }
            ]
        }
        # Save profile
        p_path = save_profile("customer_x", test_mapping, profiles_dir=tmp_path)
        assert p_path.is_file()
        assert p_path.name == "customer_x.json"

        # List profiles
        profs = list_profiles(profiles_dir=tmp_path)
        assert profs == ["customer_x"]

        # Load profile
        loaded = load_profile("customer_x", profiles_dir=tmp_path)
        assert loaded == test_mapping

        # Load nonexistent profile
        with pytest.raises(KernelError) as exc_info:
            load_profile("nonexistent", profiles_dir=tmp_path)
        assert exc_info.value.code == "PROFILE_NOT_FOUND"


class TestCliCommands:
    """Test CLI commands: inspect, suggest-mapping, load."""

    def test_cli_inspect(self, capsys: pytest.CaptureFixture) -> None:
        ret = cli_main(["inspect", str(SAMPLE_B)])
        assert ret == 0
        out, _ = capsys.readouterr()
        data = json.loads(out)
        assert "sheets" in data
        assert len(data["sheets"]) == 4

    def test_cli_suggest_mapping(self, capsys: pytest.CaptureFixture) -> None:
        ret = cli_main(["suggest-mapping", str(SAMPLE_C)])
        assert ret == 0
        out, _ = capsys.readouterr()
        data = json.loads(out)
        assert "sheets" in data
        assert data["sheets"][0]["columns"]["address"] == "B"

    def test_cli_load_to_file(self, tmp_path: Path, capsys: pytest.CaptureFixture) -> None:
        out_target = tmp_path / "cli_out.points.json"
        ret = cli_main(["load", str(SAMPLE_A), "--out", str(out_target)])
        assert ret == 0
        out, _ = capsys.readouterr()
        data = json.loads(out)
        assert data["success"] is True
        assert data["points_count"] == 67
        assert out_target.is_file()


class TestMcpTools:
    """Test MCP tool registration and execution."""

    def test_mcp_tools_registered(self) -> None:
        import anyio

        async def run_check() -> None:
            tools = await server.list_tools()
            registered = [t.name for t in tools]
            expected_tools = [
                "kernel_info",
                "inspect_workbook",
                "suggest_mapping",
                "save_profile",
                "list_profiles",
                "load_points",
            ]
            for tool_name in expected_tools:
                assert tool_name in registered

        anyio.run(run_check)

    def test_mcp_inspect_and_load(self) -> None:
        from plc_kernel.mcp_server import inspect_workbook as mcp_inspect
        from plc_kernel.mcp_server import load_points as mcp_load

        res = mcp_inspect(str(SAMPLE_D))
        assert res.get("encoding") == "gbk"

        wf_dict = mcp_load(str(SAMPLE_D))
        assert wf_dict["points_count"] == 64


class TestErrorAndEdgeCases:
    """Test error handling and edge cases."""

    def test_file_not_found(self) -> None:
        with pytest.raises(KernelError) as exc:
            inspect_workbook("nonexistent_file.xlsx")
        assert exc.value.code == "FILE_NOT_FOUND"

        with pytest.raises(KernelError) as exc:
            load_points("nonexistent_file.xlsx")
        assert exc.value.code == "FILE_NOT_FOUND"

    def test_unsupported_format(self, tmp_path: Path) -> None:
        unsupported = tmp_path / "dummy.docx"
        unsupported.write_text("hello", encoding="utf-8")
        with pytest.raises(KernelError) as exc:
            inspect_workbook(unsupported)
        assert exc.value.code == "UNSUPPORTED_FORMAT"
