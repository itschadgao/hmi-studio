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

    def test_groups_of_older_versions_are_ignored_but_kept(self):
        path = self.data / "project-tree.json"
        old = {"version": 1, "groups": [{"id": "a" * 32, "name": "工厂", "path": str(self.base / "工厂")}],
               "assignments": {"one": "a" * 32}, "simulations": {}}
        path.write_text(json.dumps(old), encoding="utf-8")
        self.assertEqual(200, self.post("/simulations", ids=[]).status_code)
        kept = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual((old["groups"], old["assignments"]), (kept["groups"], kept["assignments"]))
        for method, body in (("/folders", {"name": "工厂"}), ("/assign", {"project": "one", "group": ""})):
            self.assertIn(self.post(method, **body).status_code, (404, 405))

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
        self.assertEqual(409, self.post("/simulations", ids=[]).status_code)
        self.assertEqual({"version": 2}, json.loads(path.read_text(encoding="utf8")))
