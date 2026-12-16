"""Unit tests for MCP server and tools."""

from __future__ import annotations

import shutil
from pathlib import Path

import anyio
import pytest

from plc_kernel.mcp_server import (
    add_terms,
    get_pending_terms,
    get_rules,
    kernel_info,
    list_points,
    name_points,
    organize,
    server,
    set_names,
    validate,
)
from plc_kernel.model import Address, Point, Workfile
from plc_kernel.workfile import save as save_workfile

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


class TestMcpServer:
    """Test MCP server tool registration and execution."""

    def test_kernel_info_function(self):
        info = kernel_info()
        assert info["name"] == "plc-kernel"
        assert info["version"] == "0.1.0"
        assert "rules_path" in info
        assert "profiles" in info

    def test_mcp_tool_registration(self):
        async def run_check():
            tools = await server.list_tools()
            tool_names = [t.name for t in tools]
            expected = [
                "kernel_info",
                "inspect_workbook",
                "suggest_mapping",
                "save_profile",
                "list_profiles",
                "load_points",
                "get_rules",
                "organize",
                "name_points",
                "validate",
                "get_pending_terms",
                "add_terms",
                "set_names",
                "list_points",
                "export_tia",
                "export_codesys",
                "export_organized",
                "get_workfile",
                "list_workfiles",
                "hide_workfile",
                "delete_workfile",
                "get_paths",
                "detect_engineering_tools",
            ]
            assert len(tool_names) == 23
            for exp in expected:
                assert exp in tool_names, f"Tool '{exp}' missing from MCP tool list"

            # Call kernel_info via server
            res = await server.call_tool("kernel_info", {})
            assert not res.is_error

            # Call inspect_workbook on nonexistent file to verify structured error return
            err_res = await server.call_tool("inspect_workbook", {"path": "nonexistent_file.xlsx"})
            assert not err_res.is_error
            text = err_res.content[0].text
            import json
            data = json.loads(text)
            assert data.get("error") is True
            assert data.get("code") == "FILE_NOT_FOUND"

        anyio.run(run_check)

    def test_mcp_t12_tools_direct(self, tmp_path: Path):
        """Test calling the T12 tool functions directly."""
        # get_rules
        rules_res = get_rules(str(FIXTURE_RULES))
        assert "naming_format" in rules_res
        assert "dictionary" in rules_res

        # add_terms
        temp_rules = tmp_path / "naming.md"
        shutil.copy2(FIXTURE_RULES, temp_rules)
        add_res = add_terms(str(temp_rules), [{"zh": "搅拌", "en": "Mixer", "abbr": "Mix"}])
        assert add_res["added"] == 1

        # Workfile tools
        wf_path = tmp_path / "work.points.json"
        p1 = Point(id="P0001", source={}, raw={}, description="1#泵运行反馈", signal="DI", address=Address("I", "X", 0, 0, "I0.0"))
        wf = Workfile(points=[p1])
        save_workfile(wf, wf_path)

        org_res = organize(str(wf_path), rules_path=str(temp_rules))
        assert org_res["success"] is True

        name_res = name_points(str(wf_path), rules_path=str(temp_rules))
        assert name_res["success"] is True
        assert name_res["auto_named_count"] == 1

        val_res = validate(str(wf_path), rules_path=str(temp_rules))
        assert "summary" in val_res

        pending = get_pending_terms(str(wf_path))
        assert isinstance(pending, list)

        pts_res = list_points(str(wf_path), signal="DI")
        assert pts_res["total"] == 1

        sn_res = set_names(str(wf_path), [{"id": "P0001", "name": "DI_Custom", "status": "confirmed"}])
        assert sn_res["success"] is True
