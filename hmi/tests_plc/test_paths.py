"""Tests for runtime directory resolution (T34, D22).

Covers PLC_STUDIO_DATA / PLC_STUDIO_WORK overrides in plc_kernel.paths and
their effect on get_paths, rules loading, work listing and the trash
root. Development behaviour (env unset) must stay identical to the old
project-root-relative resolution.
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

import pytest

from plc_kernel import api
from plc_kernel.paths import (
    ENV_DATA,
    ENV_WORK,
    data_root,
    get_project_root,
    profiles_dir,
    prompts_dir,
    resolve_project_path,
    resolve_rules_ref,
    rules_dir,
    work_dir,
)
from plc_kernel.trash import get_work_root


@pytest.fixture
def clean_env(monkeypatch):
    """Ensure neither runtime env var leaks in from the outer environment."""
    monkeypatch.delenv(ENV_DATA, raising=False)
    monkeypatch.delenv(ENV_WORK, raising=False)
    return monkeypatch


@pytest.fixture
def user_dirs(tmp_path: Path, clean_env):
    """Redirect DATA/WORK to temp dirs with a copied naming.md."""
    data = tmp_path / "data"
    work = tmp_path / "workfiles"
    (data / "rules").mkdir(parents=True)
    work.mkdir(parents=True)
    shutil.copy2(
        get_project_root() / "rules" / "naming.md",
        data / "rules" / "naming.md",
    )
    clean_env.setenv(ENV_DATA, str(data))
    clean_env.setenv(ENV_WORK, str(work))
    return {"data": data, "work": work}


class TestDevDefaults:
    def test_roots_follow_project_root(self, clean_env):
        root = get_project_root()
        assert data_root() == root
        assert work_dir() == root / "work"
        assert rules_dir() == root / "rules"
        assert profiles_dir() == root / "profiles"

    def test_prompts_dir_dev(self, clean_env):
        assert prompts_dir() == get_project_root() / "prompts"

    def test_resolve_relative_unchanged(self, clean_env):
        root = get_project_root()
        assert resolve_project_path("rules/naming.md") == (root / "rules" / "naming.md").resolve()
        assert resolve_project_path("work/a.points.json") == (root / "work" / "a.points.json").resolve()

    def test_resolve_absolute_and_none(self, clean_env):
        abs_p = Path(os.path.abspath(os.sep)).joinpath("x", "y.md")
        assert resolve_project_path(abs_p) == abs_p
        assert resolve_project_path(None) is None

    def test_resolve_rules_ref_default(self, clean_env):
        assert resolve_rules_ref(None) == str((get_project_root() / "rules" / "naming.md").resolve())
        assert resolve_rules_ref("") == resolve_rules_ref(None)


class TestEnvOverrides:
    def test_data_override(self, tmp_path: Path, clean_env):
        data = tmp_path / "appdata"
        clean_env.setenv(ENV_DATA, str(data))
        assert data_root() == data
        assert rules_dir() == data / "rules"
        assert profiles_dir() == data / "profiles"
        # work falls back under the data root when WORK is unset
        assert work_dir() == data / "work"

    def test_work_override_wins(self, tmp_path: Path, clean_env):
        data = tmp_path / "appdata"
        work = tmp_path / "docs-work"
        clean_env.setenv(ENV_DATA, str(data))
        clean_env.setenv(ENV_WORK, str(work))
        assert work_dir() == work
        assert rules_dir() == data / "rules"

    def test_resolve_work_prefix_follows_work(self, user_dirs):
        work = user_dirs["work"]
        assert resolve_project_path("work/a.points.json") == (work / "a.points.json").resolve()
        assert resolve_project_path("work") == work.resolve()

    def test_resolve_rules_follows_data(self, user_dirs):
        data = user_dirs["data"]
        assert resolve_project_path("rules/naming.md") == (data / "rules" / "naming.md").resolve()
        assert resolve_rules_ref(None) == str((data / "rules" / "naming.md").resolve())

    def test_get_paths_follows_env(self, user_dirs):
        res = api.get_paths()
        assert Path(res["project_root"]).resolve() == get_project_root().resolve()
        assert Path(res["data_dir"]).resolve() == user_dirs["data"].resolve()
        assert Path(res["rules_path"]).resolve() == (user_dirs["data"] / "rules" / "naming.md").resolve()
        assert Path(res["profiles_dir"]).resolve() == (user_dirs["data"] / "profiles").resolve()
        assert Path(res["work_dir"]).resolve() == user_dirs["work"].resolve()

    def test_get_rules_reads_from_data(self, user_dirs):
        res = api.get_rules()
        assert isinstance(res["dictionary"], dict)
        assert len(res["dictionary"]) > 0

    def test_list_workfiles_reads_from_work(self, user_dirs):
        res = api.list_workfiles()
        assert res["workfiles"] == []
        assert res["corrupted"] == []

    def test_trash_root_follows_env(self, user_dirs):
        assert get_work_root() == user_dirs["work"].resolve()

    def test_workfile_roundtrip_in_redirected_work(self, user_dirs):
        # Copy a real sample workfile flow: write JSON directly, read back.
        wf_path = user_dirs["work"] / "env-check.points.json"
        wf_path.write_text(
            json.dumps({
                "schema_version": 1,
                "source": {"path": "sample.xlsx"},
                "rules_path": "rules/naming.md",
                "points": [],
                "pending_terms": [],
                "history": [],
            }),
            encoding="utf-8",
        )
        res = api.get_workfile("work/env-check.points.json")
        assert res["source"]["path"] == "sample.xlsx"
        listed = api.list_workfiles()
        assert [w["filename"] for w in listed["workfiles"]] == ["env-check.points.json"]


class TestInstalledFallback:
    """Installed layout without env vars (T37): an external MCP launcher that
    passes no PLC_STUDIO_DATA/WORK must still resolve to the user's data dirs,
    never to the read-only resources anchor."""

    def _fake_anchor(self, tmp_path: Path) -> Path:
        anchor = tmp_path / "resources"
        (anchor / "rules-default").mkdir(parents=True)
        (anchor / "kernel" / "plc_kernel").mkdir(parents=True)
        return anchor

    def test_installed_anchor_uses_user_dirs(self, tmp_path: Path, clean_env, monkeypatch):
        import plc_kernel.paths as paths_mod

        anchor = self._fake_anchor(tmp_path)
        monkeypatch.setattr(paths_mod, "get_project_root", lambda: anchor)
        fake_appdata = tmp_path / "appdata"
        fake_home = tmp_path / "home"
        monkeypatch.setenv("APPDATA", str(fake_appdata))
        monkeypatch.setenv("USERPROFILE", str(fake_home))

        assert paths_mod.data_root() == fake_appdata / "PLC Studio"
        assert paths_mod.work_dir() == fake_home / "Documents" / "PLC Studio" / "work"

    def test_env_still_wins_over_installed_default(self, tmp_path: Path, clean_env, monkeypatch):
        import plc_kernel.paths as paths_mod

        anchor = self._fake_anchor(tmp_path)
        monkeypatch.setattr(paths_mod, "get_project_root", lambda: anchor)
        data = tmp_path / "custom-data"
        work = tmp_path / "custom-work"
        monkeypatch.setenv(ENV_DATA, str(data))
        monkeypatch.setenv(ENV_WORK, str(work))
        assert paths_mod.data_root() == data
        assert paths_mod.work_dir() == work

    def test_dev_anchor_unchanged(self, clean_env):
        # Real dev root has no rules-default marker: behaviour identical.
        root = get_project_root()
        assert not (root / "rules-default").is_dir()
        assert data_root() == root
        assert work_dir() == root / "work"
