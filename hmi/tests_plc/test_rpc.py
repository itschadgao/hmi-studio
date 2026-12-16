"""Tests for plck rpc subprocess execution conforming to KERNEL-SPEC 12.1 and T15."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from plc_kernel.paths import get_project_root


def run_rpc(request_data: Any, raw_stdin: str | None = None) -> tuple[int, dict[str, Any], str]:
    """Helper to run python -m plc_kernel.cli rpc via subprocess."""
    stdin_str = raw_stdin if raw_stdin is not None else json.dumps(request_data, ensure_ascii=False)

    proc = subprocess.run(
        [sys.executable, "-m", "plc_kernel.cli", "rpc"],
        input=stdin_str,
        text=True,
        capture_output=True,
        encoding="utf-8",
        cwd=str(Path(__file__).resolve().parents[1]),
    )

    stdout_str = proc.stdout.strip()
    assert stdout_str, f"RPC stdout was empty. stderr was: {proc.stderr}"

    # Verify stdout contains EXACTLY one JSON object line
    lines = stdout_str.split("\n")
    assert len(lines) == 1, f"Expected exactly one line in stdout, got {len(lines)}: {lines}"

    parsed = json.loads(lines[0])
    return proc.returncode, parsed, proc.stderr


class TestRpcSubprocess:
    """Test `plck rpc` execution via subprocess."""

    def test_rpc_success_kernel_info(self):
        """Test calling kernel_info successfully."""
        req = {"method": "kernel_info", "params": {}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is True
        result = resp["result"]
        assert result["name"] == "plc-kernel"
        assert result["version"] == "0.1.0"
        assert "rules_path" in result
        assert "profiles" in result
        assert "project_root" in result

    def test_rpc_success_get_paths(self):
        """Test get_paths returns valid absolute paths and supports Chinese paths."""
        req = {"method": "get_paths", "params": {}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is True
        result = resp["result"]
        assert "project_root" in result
        assert "rules_path" in result
        assert "profiles_dir" in result
        assert "work_dir" in result

        # Check project root matches and handles unicode characters properly
        root = get_project_root()
        assert Path(result["project_root"]).resolve() == root.resolve()
        assert Path(result["rules_path"]).is_file()

    def test_rpc_unknown_method(self):
        """Test calling an unknown method returns METHOD_NOT_FOUND with code 0."""
        req = {"method": "totally_nonexistent_method", "params": {}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is False
        error = resp["error"]
        assert error["code"] == "METHOD_NOT_FOUND"
        assert "available_methods" in error.get("detail", {})

    def test_rpc_invalid_params_missing_arg(self):
        """Test calling a method without required parameters returns INVALID_PARAMS with code 0."""
        # inspect_workbook requires 'path'
        req = {"method": "inspect_workbook", "params": {}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is False
        error = resp["error"]
        assert error["code"] == "INVALID_PARAMS"
        assert "path" in error["message"].lower()

    def test_rpc_invalid_params_type(self):
        """Test passing non-dict params returns INVALID_PARAMS."""
        req = {"method": "kernel_info", "params": [1, 2, 3]}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is False
        assert resp["error"]["code"] == "INVALID_PARAMS"

    def test_rpc_kernel_error(self):
        """Test kernel-level business error (e.g. FILE_NOT_FOUND) returns structured error with code 0."""
        req = {"method": "inspect_workbook", "params": {"path": "non_existent_sample.xlsx"}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is False
        error = resp["error"]
        assert error["code"] == "FILE_NOT_FOUND"
        assert "not found" in error["message"].lower()

    def test_rpc_invalid_json_string(self):
        """Test malformed JSON string input returns INVALID_JSON with code 0."""
        code, resp, stderr = run_rpc(None, raw_stdin="{invalid-json-payload")

        assert code == 0
        assert resp["ok"] is False
        assert resp["error"]["code"] == "INVALID_JSON"

    def test_rpc_empty_input(self):
        """Test empty stdin returns INVALID_REQUEST with code 0."""
        code, resp, stderr = run_rpc(None, raw_stdin="   \n")

        assert code == 0
        assert resp["ok"] is False
        assert resp["error"]["code"] == "INVALID_REQUEST"

    def test_rpc_non_dict_request(self):
        """Test JSON array request returns INVALID_REQUEST with code 0."""
        code, resp, stderr = run_rpc(None, raw_stdin='["not", "a", "dict"]')

        assert code == 0
        assert resp["ok"] is False
        assert resp["error"]["code"] == "INVALID_REQUEST"

    def test_rpc_list_and_get_workfiles(self):
        """Test list_workfiles and get_workfile via RPC subprocess."""
        # 1. list_workfiles
        req_list = {"method": "list_workfiles", "params": {}}
        code, resp, stderr = run_rpc(req_list)

        assert code == 0
        assert resp["ok"] is True
        result = resp["result"]
        assert "workfiles" in result
        assert "corrupted" in result
        assert isinstance(result["workfiles"], list)

        if result["workfiles"]:
            target_wf_path = result["workfiles"][0]["path"]
            # 2. get_workfile
            req_get = {"method": "get_workfile", "params": {"workfile": target_wf_path}}
            code2, resp2, stderr2 = run_rpc(req_get)

            assert code2 == 0
            assert resp2["ok"] is True
            wf_data = resp2["result"]
            assert "schema_version" in wf_data
            assert "points" in wf_data
            assert isinstance(wf_data["points"], list)

    def test_rpc_inspect_and_suggest_chinese_path(self):
        """Test point table with Chinese filename and path over RPC."""
        sample_path = "samples/io/sample-A-单表合并标题.xlsx"
        req = {"method": "inspect_workbook", "params": {"path": sample_path}}
        code, resp, stderr = run_rpc(req)

        assert code == 0
        assert resp["ok"] is True
        assert "sheets" in resp["result"]
        sheets = resp["result"]["sheets"]
        assert len(sheets) >= 1
        assert sheets[0]["name"] == "IO清单"
