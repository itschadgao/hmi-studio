"""Tests for T30 recycle-bin helpers, workfile hide/delete."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from plc_kernel import api
from plc_kernel.errors import KernelError
from plc_kernel.trash import move_to_trash


def _write(path: Path, content: str = "x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


def _write_workfile(path: Path) -> Path:
    payload = {
        "schema_version": 1,
        "source": {"path": "samples/io/sample-A.xlsx", "sheet_names": ["S1"]},
        "mapping": {},
        "rules_path": "rules/naming.md",
        "points": [],
        "pending_terms": [],
        "history": [],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


class TestMoveToTrash:
    def test_move_preserves_relative_paths(self, tmp_path: Path):
        work = tmp_path / "work"
        _write(work / "a.points.json", "aaa")
        _write(work / "sub" / "b.points.json", "bbb")
        res = move_to_trash(["a.points.json", "sub/b.points.json"], work_dir=str(work))
        assert res["success"] is True
        assert res["moved"] == ["a.points.json", "sub/b.points.json"]
        assert not (work / "a.points.json").exists()
        assert not (work / "sub" / "b.points.json").exists()
        trash_dir = Path(res["trash_dir"])
        # trash_dir is project-relative display when under project root; resolve manually here
        dest_root = work / ".trash"
        found = list(dest_root.glob("*/a.points.json"))
        assert len(found) == 1 and found[0].read_text(encoding="utf-8") == "aaa"
        found_b = list(dest_root.glob("*/sub/b.points.json"))
        assert len(found_b) == 1 and found_b[0].read_text(encoding="utf-8") == "bbb"
        assert trash_dir  # non-empty display path

    def test_reject_parent_traversal_and_move_nothing(self, tmp_path: Path):
        work = tmp_path / "work"
        keep = _write(work / "keep.points.json", "keep")
        with pytest.raises(KernelError) as exc:
            move_to_trash(["keep.points.json", "../rules/naming.md"], work_dir=str(work))
        assert exc.value.code == "PATH_NOT_ALLOWED"
        assert keep.is_file()  # all-or-nothing: valid target untouched

    def test_reject_absolute_path(self, tmp_path: Path):
        work = tmp_path / "work"
        keep = _write(work / "keep.points.json", "keep")
        with pytest.raises(KernelError) as exc:
            move_to_trash([str(keep)], work_dir=str(work))
        assert exc.value.code == "PATH_NOT_ALLOWED"
        assert keep.is_file()

    def test_reject_trash_internals(self, tmp_path: Path):
        work = tmp_path / "work"
        (work / ".trash" / "old").mkdir(parents=True)
        _write(work / ".recent-hidden.json", '{"hidden": []}')
        for bad in (".trash", ".trash/old", ".recent-hidden.json"):
            with pytest.raises(KernelError) as exc:
                move_to_trash([bad], work_dir=str(work))
            assert exc.value.code == "PATH_NOT_ALLOWED"

    def test_missing_target_errors(self, tmp_path: Path):
        work = tmp_path / "work"
        work.mkdir(parents=True)
        with pytest.raises(KernelError) as exc:
            move_to_trash(["nope.points.json"], work_dir=str(work))
        assert exc.value.code == "FILE_NOT_FOUND"


class TestHideWorkfile:
    def test_hide_unhide_and_list_filtering(self, tmp_path: Path):
        work = tmp_path / "work"
        _write_workfile(work / "a.points.json")
        _write_workfile(work / "b.points.json")

        res = api.hide_workfile("a", work_dir=str(work))
        assert res == {"success": True, "name": "a.points.json", "hidden": True, "hidden_count": 1}

        visible = api.list_workfiles(work_dir=str(work))
        assert [w["filename"] for w in visible["workfiles"]] == ["b.points.json"]
        assert visible["hidden_count"] == 1

        shown = api.list_workfiles(work_dir=str(work), include_hidden=True)
        assert sorted(w["filename"] for w in shown["workfiles"]) == ["a.points.json", "b.points.json"]

        res2 = api.hide_workfile("a.points.json", hidden=False, work_dir=str(work))
        assert res2["hidden"] is False
        visible2 = api.list_workfiles(work_dir=str(work))
        assert sorted(w["filename"] for w in visible2["workfiles"]) == ["a.points.json", "b.points.json"]

    def test_hide_missing_workfile(self, tmp_path: Path):
        work = tmp_path / "work"
        work.mkdir(parents=True)
        with pytest.raises(KernelError) as exc:
            api.hide_workfile("ghost", work_dir=str(work))
        assert exc.value.code == "FILE_NOT_FOUND"


class TestDeleteWorkfile:
    def test_delete_moves_file_and_export_dir(self, tmp_path: Path):
        work = tmp_path / "work"
        _write_workfile(work / "job.points.json")
        _write(work / "job" / "GVL_IO.st", "st")
        res = api.delete_workfile("job", work_dir=str(work))
        assert res["success"] is True
        assert res["name"] == "job.points.json"
        assert sorted(res["moved"]) == ["job", "job.points.json"]
        assert not (work / "job.points.json").exists()
        assert not (work / "job").exists()
        trash_root = work / ".trash"
        assert list(trash_root.glob("*/job.points.json"))
        assert list(trash_root.glob("*/job/GVL_IO.st"))

    def test_delete_clears_hidden_entry(self, tmp_path: Path):
        work = tmp_path / "work"
        _write_workfile(work / "job.points.json")
        api.hide_workfile("job", work_dir=str(work))
        api.delete_workfile("job.points.json", work_dir=str(work))
        assert api.list_workfiles(work_dir=str(work), include_hidden=True)["workfiles"] == []

    def test_delete_missing(self, tmp_path: Path):
        work = tmp_path / "work"
        work.mkdir(parents=True)
        with pytest.raises(KernelError) as exc:
            api.delete_workfile("ghost", work_dir=str(work))
        assert exc.value.code == "FILE_NOT_FOUND"

    def test_delete_rejects_traversal_name(self, tmp_path: Path):
        work = tmp_path / "work"
        work.mkdir(parents=True)
        with pytest.raises(KernelError):
            api.delete_workfile("../rules/naming.md", work_dir=str(work))


