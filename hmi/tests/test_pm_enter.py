"""Integrated window entry, including new customer workspaces and copied folders."""
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import pm_link
from backend.storage import atomic_json
from backend.workspaces import DIRECTORY, WorkspaceCatalog
from tests.test_assemblies import WINDOW


class ManagementEntryTests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.catalog = WorkspaceCatalog(self.base / "index")
        self.folder = self.base / "客户甲" / "hmi"
        self.cfg = dict(schema=1, project_id="a"*32, name="一号线", components=["plc", "hmi"])
        atomic_json(self.folder.parent / "pm/project.json", self.cfg)
        self.args = dict(path=str(self.folder), projectId="a"*32, workspaceId=None, linkId=None, create=True)
        app = FastAPI()
        app.include_router(pm_link.create_router(self.catalog))
        self.api = self.enterContext(TestClient(app))

    def enter(self, **changes):
        return self.api.post("/api/pm/enter", json={**self.args, **changes}, headers=WINDOW)

    def test_only_desktop_and_explicit_new_project(self):
        self.assertEqual(self.api.post("/api/pm/enter", json=self.args).status_code, 403)
        self.assertEqual(self.enter(create=False).status_code, 409)
        self.assertEqual(self.enter(projectId="b"*32).status_code, 409)
        self.assertEqual(self.enter(path=str(self.folder.parent)).status_code, 409)
        self.assertFalse(self.folder.exists())
        new = self.enter()
        new.raise_for_status()
        self.assertEqual(new.json()["name"], "一号线")
        workspace = new.json()["id"]
        self.assertEqual(self.catalog.manifest(self.folder), (workspace, "一号线"))
        self.assertEqual(self.enter().status_code, 409)
        self.assertEqual(self.enter(create=False, workspaceId=workspace).json(), new.json())

    def test_open_existing_with_verified_link_and_no_relocation(self):
        other = WorkspaceCatalog(self.base / "other")
        self.folder.mkdir()
        wid = other.register(self.folder, True)["id"]
        link = dict(projectId=self.args["projectId"], workspaceId=wid, linkId="b"*32,
                    version=1, workspacePath="hmi", plcIds=["e"*12], screenIds=[])
        atomic_json(self.folder / pm_link.LINK, link)
        self.assertEqual(self.enter(create=False, workspaceId=wid).status_code, 409)
        self.assertFalse(self.catalog.registrations())
        self.assertEqual(self.enter(create=False, workspaceId=wid, linkId=link["linkId"]).json()["id"], wid)
        copy = self.base / "客户乙/hmi"
        atomic_json(copy.parent / "pm/project.json", self.cfg)
        atomic_json(copy / DIRECTORY / "workspace.json", dict(id=wid, name="重复", version=1))
        self.assertEqual(self.enter(path=str(copy), create=False, workspaceId=wid).status_code, 409)
        self.assertEqual(Path(self.catalog.registrations()[wid]["path"]), self.folder)

    def test_missing_marker_with_old_evidence_and_application_root_are_blocked(self):
        atomic_json(self.folder / pm_link.SUMMARY, {"version": 1})
        self.assertEqual(self.enter().status_code, 409)
        self.assertFalse((self.folder / DIRECTORY).exists())
        dev = self.base / "开发目录"
        atomic_json(dev / "pm/project.json", self.cfg)
        (dev / "scripts").mkdir()
        (dev / "scripts/start-hmi-tauri.ps1").touch()
        self.assertEqual(self.enter(path=str(dev / "hmi")).status_code, 409)
        self.assertFalse((dev / "hmi").exists())

    def test_legacy_configuration_keeps_existing_files(self):
        import hashlib
        folder = self.base / "旧目录/hmi"
        folder.mkdir(parents=True)
        atomic_json(folder.parent / "_pm/project.json", {**self.cfg, "project_id": ""})
        before = folder / "README.md"
        before.write_text("原说明", encoding="utf-8")
        legacy = "legacy-" + hashlib.sha256(str(folder.parent).lower().encode()).hexdigest()[:20]
        self.enter(path=str(folder), projectId=legacy).raise_for_status()
        self.assertEqual(before.read_text(encoding="utf-8"), "原说明")
