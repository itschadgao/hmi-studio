"""Unit tests for workfile read and write."""

from pathlib import Path
import pytest

from plc_kernel.errors import KernelError
from plc_kernel.model import (
    Address,
    HistoryItem,
    Issue,
    PendingTerm,
    Point,
    PointToken,
    SourceInfo,
    Workfile,
)
from plc_kernel.workfile import load, save


class TestWorkfileRoundtrip:
    """Test saving and loading workfile (*.points.json)."""

    def test_roundtrip(self, tmp_path: Path):
        file_path = tmp_path / "test.points.json"

        point1 = Point(
            id="P0001",
            source={"sheet": "DI", "row": 4},
            raw={"序号": "1", "地址": "I0.0", "描述": "1#搅拌电机运行"},
            description="1#搅拌电机运行",
            signal="DI",
            address=Address(area="I", width="X", byte=0, bit=0, raw="I0.0"),
            data_type="Bool",
            spare=False,
            tokens=[
                PointToken(text="1#", kind="number", en="1"),
                PointToken(text="搅拌", kind="term", en="Mix"),
                PointToken(text="电机", kind="term", en="Mtr"),
                PointToken(text="运行", kind="term", en="Run"),
            ],
            name="Mtr1_Mix_Run",
            name_status="auto",
            issues=[],
        )

        wf = Workfile(
            schema_version=1,
            source=SourceInfo(
                path="samples/io/sample.xlsx",
                sheet_names=["DI", "DO"],
                profile="CustomerA",
            ),
            mapping={"sheets": [{"name": "DI", "columns": {"address": "B", "description": "C"}}]},
            rules_path="rules/naming.md",
            points=[point1],
            pending_terms=[PendingTerm(term="搅拌", count=1, examples=["1#搅拌电机运行"])],
            history=[
                HistoryItem(time="2026-09-28T10:00:00Z", action="load", summary="Loaded 1 point")
            ],
        )

        # Save to disk
        save(wf, file_path)
        assert file_path.is_file()

        # Load from disk
        loaded_wf = load(file_path)
        assert loaded_wf.schema_version == 1
        assert loaded_wf.source.path == "samples/io/sample.xlsx"
        assert loaded_wf.source.sheet_names == ["DI", "DO"]
        assert loaded_wf.source.profile == "CustomerA"
        assert len(loaded_wf.points) == 1

        p = loaded_wf.points[0]
        assert p.id == "P0001"
        assert p.description == "1#搅拌电机运行"
        assert p.signal == "DI"
        assert p.address is not None
        assert p.address.area == "I"
        assert p.address.byte == 0
        assert p.address.bit == 0
        assert len(p.tokens) == 4
        assert p.name == "Mtr1_Mix_Run"

        assert len(loaded_wf.pending_terms) == 1
        assert loaded_wf.pending_terms[0].term == "搅拌"

        assert len(loaded_wf.history) == 1
        assert loaded_wf.history[0].action == "load"

    def test_overwrite_protection(self, tmp_path: Path):
        file_path = tmp_path / "protected.points.json"
        wf = Workfile()
        save(wf, file_path)

        # Overwrite=False by default should raise FILE_EXISTS
        with pytest.raises(KernelError) as exc_info:
            save(wf, file_path, overwrite=False)
        assert exc_info.value.code == "FILE_EXISTS"

        # Overwrite=True should succeed
        save(wf, file_path, overwrite=True)

    def test_schema_version_validation(self, tmp_path: Path):
        file_path = tmp_path / "bad_schema.points.json"
        file_path.write_text('{"schema_version": 99, "points": []}', encoding="utf-8")

        with pytest.raises(KernelError) as exc_info:
            load(file_path)
        assert exc_info.value.code == "BAD_SCHEMA_VERSION"

    def test_file_not_found(self, tmp_path: Path):
        non_existent = tmp_path / "missing.points.json"
        with pytest.raises(KernelError) as exc_info:
            load(non_existent)
        assert exc_info.value.code == "FILE_NOT_FOUND"

    def test_invalid_json(self, tmp_path: Path):
        bad_json = tmp_path / "bad.json"
        bad_json.write_text("{not json}", encoding="utf-8")
        with pytest.raises(KernelError) as exc_info:
            load(bad_json)
        assert exc_info.value.code == "INVALID_JSON"
