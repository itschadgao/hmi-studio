import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.project_tree import create_router
from backend.workspaces import WorkspaceCatalog


class ProjectTreeTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.base = Path(sandbox.name)
        self.data = self.base / "data"
        self.data.mkdir()
        self.catalog = WorkspaceCatalog(self.data)
        app = FastAPI()
        app.include_router(create_router(self.catalog))
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.prefix = "/api/project-tree"
        self.header = {"x-hmistudio-window": "1"}

    def post(self, method, **body):
        return self.api.post(self.prefix + method, json=body, headers=self.header)

    def test_workspace_grouping_keeps_project_in_place(self):
        original = self.base / "old"
        original.mkdir()
        source = original / "README.md"
        source.write_bytes(b"original")
        factory = self.post("/folders", parent=str(self.base), name="工厂").json()
        self.assertEqual(self.base / "工厂", Path(factory["path"]))
        self.assertEqual([], list(Path(factory["path"]).iterdir()))
        self.assertEqual(409, self.post("/folders", parent=str(self.base), name="工厂").status_code)
        self.assertEqual(409, self.post("/assign", group="unknown", project="one").status_code)
        self.assertEqual(200, self.post("/assign", group=factory["id"], project="one").status_code)
        tree = self.api.get(self.prefix, headers=self.header).json()
        self.assertEqual({"one": factory["id"]}, tree["assignments"])
        self.assertEqual(b"original", source.read_bytes())
        self.assertEqual({}, self.post("/assign", group="", project="one").json()["assignments"])
        self.assertEqual(2, len(list((self.data / "backup").glob("*/*.json"))))
        self.post("/assign", group=factory["id"], project="one")
        marker = Path(factory["path"]) / "保留.md"
        marker.write_bytes(b"preserve")
        result = self.api.delete(self.prefix + "/folders/" + factory["id"], headers=self.header).json()
        self.assertEqual([], result["groups"])
        self.assertEqual({}, result["assignments"])
        self.assertEqual(b"preserve", marker.read_bytes())

    def test_group_boundary_and_window(self):
        self.assertEqual(403, self.api.get(self.prefix).status_code)
        self.assertEqual(403, self.api.post(self.prefix + "/folders", json={"name": "example"}).status_code)
        for name in ("..", "a/b", "a\\b", "NUL", "x.", ""):
            self.assertEqual(409, self.post("/folders", name=name).status_code)
        self.assertEqual(409, self.post("/folders", existing=True, parent=str(self.data)).status_code)
        folder = self.base / "厂区"
        folder.mkdir()
        self.assertEqual(200, self.post("/folders", existing=True, parent=str(folder)).status_code)
        self.assertFalse((folder / ".hmi-studio").exists())
        registered = self.base / "已有项目"
        registered.mkdir()
        self.catalog.register(registered, True)
        self.assertEqual(409, self.post("/folders", existing=True, parent=str(registered)).status_code)

    @patch("backend.project_tree.vsims.list_vsims")
    def test_simulation_membership_is_explicit_and_scoped(self, simulations):
        first, second = "a" * 12, "b" * 12
        simulations.return_value = {"vsims": [{"id": first}, {"id": second}]}
        with patch("backend.project_tree._summary_ids", return_value=[first]):
            self.assertEqual([first], self.api.get(self.prefix + "/simulations", headers=self.header).json()["ids"])
            self.assertEqual([first, second], self.post("/simulations", ids=[second], append=True).json()["ids"])
        self.assertEqual(409, self.post("/simulations", ids=["0" * 12]).status_code)
        self.assertEqual(409, self.post("/simulations", ids=["../"]).status_code)
        row = self.catalog.create("B", str(self.base))
        url = "/simulations?workspaceId=" + row["id"]
        self.assertEqual([], self.api.get(self.prefix + url, headers=self.header).json()["ids"])
        self.assertEqual([second], self.post(url, ids=[second, second]).json()["ids"])
        self.assertEqual([], self.post("/simulations", ids=[]).json()["ids"])
        self.assertEqual([second], self.api.get(self.prefix + url, headers=self.header).json()["ids"])
        self.catalog.detach(row["id"])
        self.assertEqual(409, self.post(url, ids=[first]).status_code)

    def test_broken_index_is_not_overwritten(self):
        path = self.data / "project-tree.json"
        path.write_text(json.dumps({"version": 2}), encoding="utf8")
        self.assertEqual(409, self.post("/folders", name="test").status_code)
        self.assertEqual({"version": 2}, json.loads(path.read_text(encoding="utf8")))
        self.assertFalse((self.data / "workspace-folders" / "test").exists())
