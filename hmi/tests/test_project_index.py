import json
import os
from pathlib import Path
from shutil import copytree, move, rmtree
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import folder_identity
from backend.project_tree import create_router
from backend.workspaces import WorkspaceCatalog


class ProjectIndexTests(TestCase):
    headers = {"x-hmistudio-window": "1"}

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.catalog = WorkspaceCatalog(self.root / "app" / "data")
        self.catalog.data.mkdir(parents=True, exist_ok=True)
        app = FastAPI()
        app.include_router(create_router(self.catalog))
        self.api = TestClient(app)
        self.addCleanup(self.api.close)

    def folder(self, *parts):
        path = self.root.joinpath("现场", *parts)
        path.mkdir(parents=True, exist_ok=True)
        return path

    def managed(self, *parts, name="联合项目"):
        path = self.folder(*parts)
        (path / "pm").mkdir()
        (path / "pm" / "project.json").write_text(json.dumps({"name": name, "project_id": "p1"}), encoding="utf-8")
        return path

    def identify(self, path, status=200):
        response = self.api.post("/api/project-tree/identify", json={"path": str(path)}, headers=self.headers)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def call(self, method, path, status=200, **body):
        response = self.api.post("/api/project-tree/" + method, json={"path": str(path), **body}, headers=self.headers)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def line(self, *parts):
        return self.catalog.register(self.folder(*parts), create=True)

    def names(self, index):
        return [row["name"] for row in json.loads(index.read_text(encoding="utf-8"))["projects"]]

    def test_index_is_portable_and_follows_the_folder(self):
        self.line("甲厂", "一车间", "输送线")
        self.managed("甲厂", "灌装线")
        folder = self.folder("甲厂")
        self.assertEqual(self.call("index", folder)["written"], [])
        index = folder / "甲厂.hmistudio"
        self.assertEqual(self.call("index", folder, create=True)["written"], [str(index)])
        text = index.read_text(encoding="utf-8")
        self.assertNotIn(str(self.root)[:3], text)
        self.assertIn("一车间/输送线", text)
        self.line("甲厂", "一车间", "码垛站")
        self.assertEqual(self.call("index", folder / "一车间", create=True)["written"], [str(index)])
        self.assertEqual(len(self.names(index)), 3)
        rmtree(folder / "灌装线")
        self.call("index", folder)
        self.assertEqual(self.names(index), ["码垛站", "输送线"])
        stamp = index.stat().st_mtime_ns
        self.call("index", folder)
        self.assertEqual(index.stat().st_mtime_ns, stamp)
        moved = self.root / "别处"
        copytree(folder, moved)
        self.assertEqual({row["path"] for row in self.identify(moved / index.name)["projects"]},
                         {str(moved / "一车间" / name) for name in ("输送线", "码垛站")})

    def test_folder_wins_over_an_outdated_or_damaged_index(self):
        self.line("乙厂", "甲线")
        folder = self.folder("乙厂")
        self.call("index", folder, create=True)
        index = folder / "乙厂.hmistudio"
        self.line("乙厂", "乙线")
        move(folder / "甲线", self.root / "搬走")
        result = self.identify(index)
        self.assertEqual(([row["name"] for row in result["projects"]], result["missing"]), (["乙线"], ["甲线"]))
        self.assertEqual(result["name"], "乙厂")
        for damaged in ("", "[]", '{"projects": 3}', '{"projects": [{"path": "../../x"}, {"path": "C:/Windows"}, 5]}'):
            index.write_text(damaged, encoding="utf-8")
            self.assertEqual([row["name"] for row in self.identify(index)["projects"]], ["乙线"])
        self.call("index", folder)
        self.assertEqual(self.names(index), ["乙线"])
        renamed = index.rename(folder / "我的产线.hmistudio")
        self.assertEqual(self.call("index", folder, create=True)["written"], [str(renamed)])
        newer = json.dumps({"app": "HMI Studio", "version": 2, "projects": []})
        renamed.write_text(newer, encoding="utf-8")
        self.identify(renamed, 409)
        self.call("index", folder)
        self.assertEqual(renamed.read_text(encoding="utf-8"), newer)

    def test_projects_beyond_the_search_limit_stay_listed(self):
        for name in ("一", "二", "三"):
            self.line("大厂", name)
        folder = self.folder("大厂")
        self.call("index", folder, create=True)
        with patch.object(folder_identity, "FOLDER_LIMIT", 1):
            self.assertEqual(len(self.identify(folder / "大厂.hmistudio")["projects"]), 3)
            self.call("index", folder)
        self.assertEqual(len(self.names(folder / "大厂.hmistudio")), 3)

    def test_no_index_appears_in_shared_or_private_places(self):
        self.line("Desktop", "线体")
        inner = self.line("丙厂", "线体")
        private = self.catalog.create("示例")
        for folder in (self.folder("Desktop"), inner["path"], self.catalog.data / "workspaces", self.root):
            self.call("index", folder, create=True)
        self.call("index", private["path"], create=True)
        # Only the projects and the folder made for one of them have an index.
        self.assertEqual({str(path.parent) for path in self.root.rglob("*.hmistudio")}, {inner["path"], str(Path(inner["path"]).parent), private["path"]})
        self.assertEqual(self.identify(Path(private["path"]) / "示例.hmistudio")["id"], private["id"])

    def test_every_project_has_an_index_of_its_own(self):
        first = self.line("戊厂", "线体")
        home = Path(first["path"])
        self.assertEqual(self.call("index", home, own=True)["written"], [str(home / "线体.hmistudio")])
        self.assertFalse((home.parent / "戊厂.hmistudio").exists())
        self.assertEqual(len(self.call("index", home, create=True)["written"]), 2)
        self.assertEqual(self.names(home.parent / "戊厂.hmistudio"), ["线体"])
        # A copied folder brings the index along. It still opens the folder that it lies in.
        moved = self.root / "带走"
        copytree(home, moved)
        result = self.identify(moved / "线体.hmistudio")
        self.assertEqual((result["path"], result["copyOf"]), (str(moved), first["path"]))

    def test_double_click_only_queues_and_the_window_takes_it_once(self):
        self.line("丁厂", "线体")
        self.call("index", self.folder("丁厂"), create=True)
        index = self.folder("丁厂") / "丁厂.hmistudio"
        url = "/api/project-tree/open"
        with patch.dict(os.environ, {"HMI_STUDIO_INSTANCE": "one"}):
            self.assertEqual(self.api.post(url, json={"path": str(index)}).status_code, 403)
            headers = {"x-hmistudio-instance": "one"}
            self.assertEqual(self.api.post(url, json={"path": str(index.parent)}, headers=headers).status_code, 409)
            self.assertEqual(self.api.post(url, json={"path": str(index)}, headers=headers).json(), {"queued": True})
        self.assertEqual(self.api.get(url).status_code, 403)
        self.assertEqual(self.api.get(url, headers=self.headers).json(), {"path": str(index)})
        self.assertEqual(self.api.get(url, headers=self.headers).json(), {"path": ""})
        self.assertEqual(self.api.post("/api/project-tree/index", json={"path": str(index.parent)}).status_code, 403)
