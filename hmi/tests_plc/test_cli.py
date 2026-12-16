"""Unit tests for plck CLI."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from plc_kernel.cli import main
from plc_kernel.model import Address, Point, Workfile
from plc_kernel.workfile import save as save_workfile

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


class TestCli:
    """Test plck CLI commands."""

    def test_info(self, capsys):
        ret = main(["info"])
        assert ret == 0
        captured = capsys.readouterr()
        data = json.loads(captured.out)
        assert data["name"] == "plc-kernel"
        assert data["version"] == "0.1.0"
        assert "rules_path" in data

    def test_address(self, capsys):
        ret = main(["address", "%IX0.0"])
        assert ret == 0
        captured = capsys.readouterr()
        data = json.loads(captured.out)
        assert data["parsed"] is True
        assert data["address"]["byte"] == 0
        assert data["address"]["bit"] == 0
        assert data["tia"] == "%I0.0"
        assert data["codesys"] == "%IX0.0"
        assert data["signal"] == "DI"

    def test_address_invalid(self, capsys):
        ret = main(["address", "xyz_not_an_address"])
        assert ret == 1
        captured = capsys.readouterr()
        data = json.loads(captured.err)
        assert data["error"] is True
        assert data["code"] == "INVALID_ADDRESS"

    def test_get_rules(self, capsys):
        ret = main(["get-rules", str(FIXTURE_RULES)])
        assert ret == 0
        captured = capsys.readouterr()
        data = json.loads(captured.out)
        assert "naming_format" in data
        assert "signals" in data
        assert "dictionary" in data
        assert "ai_notes" in data

    def test_add_terms(self, tmp_path: Path, capsys):
        temp_rules = tmp_path / "naming.md"
        shutil.copy2(FIXTURE_RULES, temp_rules)

        terms_json = json.dumps([{"zh": "搅拌", "en": "Mixer", "abbr": "Mix", "category": "设备"}])
        ret = main(["add-terms", str(temp_rules), terms_json])
        assert ret == 0
        captured = capsys.readouterr()
        data = json.loads(captured.out)
        assert data["added"] == 1

    def test_workfile_pipeline_cli(self, tmp_path: Path, capsys):
        """Test organize -> name -> validate -> list-points -> set-names CLI chain."""
        wf_path = tmp_path / "test.points.json"
        p1 = Point(id="P0001", source={}, raw={}, description="1#泵运行反馈", signal="DI", address=Address("I", "X", 0, 0, "I0.0"))
        p2 = Point(id="P0002", source={}, raw={}, description="未知测试设备", signal="DI", address=Address("I", "X", 0, 1, "I0.1"))
        wf = Workfile(points=[p1, p2])
        save_workfile(wf, wf_path)

        # 1. organize
        ret = main(["organize", str(wf_path), "--rules", str(FIXTURE_RULES)])
        assert ret == 0
        capsys.readouterr()

        # 2. name
        ret = main(["name", str(wf_path), "--rules", str(FIXTURE_RULES)])
        assert ret == 0
        capsys.readouterr()

        # 3. pending-terms
        ret = main(["pending-terms", str(wf_path)])
        assert ret == 0
        captured = capsys.readouterr()
        pending = json.loads(captured.out)
        assert len(pending) > 0

        # 4. validate
        ret = main(["validate", str(wf_path), "--rules", str(FIXTURE_RULES)])
        assert ret == 0
        captured = capsys.readouterr()
        val = json.loads(captured.out)
        assert "summary" in val

        # 5. set-names
        set_arg = json.dumps([{"id": "P0002", "name": "DI_CustomDevice", "status": "confirmed"}])
        ret = main(["set-names", str(wf_path), set_arg])
        assert ret == 0
        capsys.readouterr()

        # 6. list-points
        ret = main(["list-points", str(wf_path), "--signal", "DI"])
        assert ret == 0
        captured = capsys.readouterr()
        res = json.loads(captured.out)
        assert res["total"] == 2
