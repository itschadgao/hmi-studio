"""Deleting a project folder: only what is registered, only to the recycle bin, and nothing half done."""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import folder_removal as removal
from backend.project_tree import create_router
from backend.workspaces import WorkspaceCatalog

GB = 1 << 30


class FolderRemovalTests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.catalog = WorkspaceCatalog(self.base / "data")
        self.catalog.data.mkdir()
        self.bin = []

        def recycler(paths):
            self.bin.append([str(path) for path in paths])
            for path in paths:
                shutil.rmtree(path)
        self.recycler = recycler
        app = FastAPI()
        app.include_router(create_router(self.catalog))
        self.api = self.enterContext(TestClient(app))

    def workspace(self, *parts):
        folder = self.base.joinpath(*parts)
        folder.mkdir(parents=True)
        (folder / "说明.txt").write_text("内容", encoding="utf-8")
        return self.catalog.register(str(folder), True)

    def support(self, *parts):
        folder = self.base.joinpath(*parts)
        folder.mkdir(parents=True)
        identity = uuid4().hex
        private = self.catalog.data / "support" / identity
        private.mkdir(parents=True)
        (private / "tickets").write_text("工单", encoding="utf-8")
        (private / "project.json").write_text(json.dumps(
            {"id": identity, "name": folder.name, "path": str(folder), "registered": True}), encoding="utf-8")
        return identity, folder, private

    def group(self, folder):
        return self.api.post("/api/project-tree/folders", json={"parent": str(folder), "existing": True},
                             headers={"x-hmistudio-window": "1"}).json()

    def groups(self):
        source = self.catalog.data / "project-tree.json"
        rows = json.loads(source.read_text(encoding="utf-8"))["groups"] if source.is_file() else []
        return [type("Group", (), row) for row in rows]

    def body(self, kind, identity, path, project=""):
        return removal.Removal(kind=kind, id=identity, path=str(path), projectId=project)

    def look(self, *args):
        return removal.inspect(self.catalog, self.groups(), self.body(*args), lambda path: GB)

    def run_removal(self, *args, measure=lambda path: GB):
        removal.recycle(self.catalog, self.groups(), self.body(*args), self.recycler, measure)

    def test_project_is_described_then_recycled_as_one_folder(self):
        row = self.workspace("客户", "装配线")
        self.workspace("客户", "其他")
        view = self.look("project", row["id"], row["path"])
        self.assertEqual(("", [".hmi-studio\\", "说明.txt"]), (view["blocked"], view["entries"]))
        self.assertEqual(2, view["files"])
        self.run_removal("project", row["id"], row["path"])
        self.assertEqual([[row["path"]]], self.bin)
        self.assertTrue((self.base / "客户" / "其他" / "说明.txt").is_file())

    def test_request_must_match_the_registration_on_screen(self):
        row, other = self.workspace("甲"), self.workspace("乙")
        for args in (("project", row["id"], other["path"]), ("project", uuid4().hex, row["path"]),
                     ("project", "", row["path"]), ("support", row["id"], row["path"]),
                     ("group", row["id"], row["path"]), ("project", row["id"], self.base)):
            with self.subTest(args), self.assertRaises((OSError, ValueError)):
                self.run_removal(*args)
            self.assertTrue(self.look(*args)["blocked"])
        marker = Path(other["path"]) / ".hmi-studio" / "workspace.json"
        marker.write_text(json.dumps({"id": uuid4().hex, "name": "换过", "version": 1}), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.run_removal("project", other["id"], other["path"])
        self.assertEqual([], self.bin)

    def test_joint_project_needs_the_same_management_identity(self):
        row = self.workspace("联合", "hmi")
        root = self.base / "联合"
        (root / "pm").mkdir()
        (root / "pm" / "project.json").write_text(json.dumps({"schema": 1, "project_id": "east"}), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.run_removal("project", row["id"], root, "west")
        self.run_removal("project", row["id"], root, "east")
        self.assertEqual([[str(root)]], self.bin)

    def test_support_project_takes_its_tickets_along(self):
        identity, folder, private = self.support("售后")
        self.assertTrue(self.look("support", identity, folder)["tickets"])
        self.run_removal("support", identity, folder)
        self.assertEqual([[str(folder), str(private)]], self.bin)

    def test_workspace_folder_includes_its_projects_but_a_project_never_hides_another(self):
        line = self.workspace("工厂", "线体")
        _, _, private = self.support("工厂", "售后")
        outside = self.workspace("别处")
        group = self.group(self.base / "工厂")
        inner = self.workspace("工厂", "线体", "内嵌")
        with self.assertRaisesRegex(ValueError, "内嵌"):
            self.run_removal("project", line["id"], line["path"])
        self.run_removal("group", group["id"], group["path"])
        self.assertEqual([[group["path"], str(private)]], self.bin)
        self.assertTrue(Path(outside["path"]).is_dir())
        self.assertIn(inner["id"], self.catalog.registrations())

    def test_system_personal_and_application_folders_are_refused(self):
        data = self.catalog.data
        for folder in (Path(self.base.anchor), data, self.base, data / "plc", data / "workspaces", Path.home(),
                       Path.home() / "Documents", removal.RESOURCE_ROOT.parent, removal.RESOURCE_ROOT):
            if folder == Path.home() / "Documents" and not folder.is_dir():
                continue
            folder.mkdir(parents=True, exist_ok=True)
            with self.subTest(folder), self.assertRaises(ValueError):
                removal._guard(folder, data)
        own = data / "workspaces" / "示例"
        own.mkdir()
        removal._guard(own, data)

    def test_anything_the_bin_cannot_hold_is_refused(self):
        row = self.workspace("大项目")
        for capacity in (0, 10):
            with self.assertRaisesRegex(ValueError, "回收站"):
                self.run_removal("project", row["id"], row["path"], measure=lambda path, c=capacity: c)
        with patch.object(removal, "PATH_LIMIT", 20), self.assertRaisesRegex(ValueError, "路径过长"):
            self.run_removal("project", row["id"], row["path"])
        self.assertEqual([], self.bin)

    @unittest.skipUnless(os.name == "nt", "Windows 文件占用")
    def test_open_file_or_running_export_stops_before_anything_moves(self):
        row = self.workspace("占用")
        folder = Path(row["path"])
        with (folder / "说明.txt").open("rb"), self.assertRaisesRegex(OSError, "未删除任何内容"):
            self.run_removal("project", row["id"], folder)
        job = folder / ".hmi-studio" / "jobs" / "x.json"
        job.parent.mkdir()
        job.write_text('{"status": "running"}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "正在导出"):
            self.run_removal("project", row["id"], folder)
        self.assertEqual([], self.bin)

    @unittest.skipUnless(os.name == "nt", "Windows 回收站")
    def test_bin_capacity_is_known_for_the_system_drive(self):
        self.assertIsInstance(removal.bin_capacity(Path(os.environ["SystemRoot"])), int)

    def test_only_the_window_may_ask(self):
        row = self.workspace("窗口")
        body = {"kind": "project", "id": row["id"], "path": row["path"]}
        for route in ("", "/inspect"):
            self.assertEqual(403, self.api.post("/api/project-tree/removal" + route, json=body).status_code)
        answer = self.api.post("/api/project-tree/removal/inspect", json=body, headers={"x-hmistudio-window": "1"})
        self.assertEqual(200, answer.status_code)
        self.assertTrue(Path(row["path"]).is_dir())


if __name__ == "__main__":
    unittest.main()
