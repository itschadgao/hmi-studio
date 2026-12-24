import json
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import folder_identity
from backend.project_tree import create_router
from backend.workspaces import WorkspaceCatalog


class FolderIdentityTests(TestCase):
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

    def test_only_the_window_may_ask(self):
        self.assertEqual(self.api.post("/api/project-tree/identify", json={"path": str(self.root)}).status_code, 403)

    def test_empty_folder_is_left_untouched(self):
        plain = self.folder("新客户")
        result = self.identify(plain)
        self.assertEqual((result["kind"], result["projects"]), ("plain", []))
        self.assertEqual(list(plain.iterdir()), [])

    def test_each_project_kind_and_folders_picked_inside_a_project(self):
        blank = self.folder("甲", "包装线")
        entry = self.catalog.register(blank, create=True)
        self.catalog.detach(entry["id"])
        joint = self.managed("甲", "灌装线")
        (joint / "hmi").mkdir()
        self.catalog.register(joint / "hmi", create=True)
        support = self.folder("甲", "售后")
        (support / "HMIStudio.support.json").write_text(json.dumps({"id": "a" * 32, "name": "售后"}), encoding="utf-8")
        for picked in (blank, blank / ".hmi-studio"):
            result = self.identify(picked)
            self.assertEqual((result["kind"], result["path"], result["id"]), ("hmi", str(blank), entry["id"]))
        for picked in (joint, joint / "hmi"):
            result = self.identify(picked)
            self.assertEqual((result["kind"], result["path"], result["name"]), ("managed", str(joint), "联合项目"))
        self.assertEqual(self.identify(support)["kind"], "support")
        parent = self.identify(blank.parent)
        self.assertEqual(parent["kind"], "several")
        self.assertEqual({row["name"]: row["kind"] for row in parent["projects"]},
                         {"包装线": "hmi", "联合项目": "managed", "售后": "support"})

    def test_projects_in_subfolders_are_listed(self):
        self.catalog.register(self.folder("工厂", "一车间", "输送线"), create=True)
        result = self.identify(self.folder("工厂"))
        self.assertEqual((result["kind"], [row["name"] for row in result["projects"]]), ("several", ["输送线"]))

    def test_a_copy_names_the_original_but_a_moved_project_does_not(self):
        first = self.folder("原件")
        self.catalog.register(first, create=True)
        copied = copytree(first, first.parent / "副本")
        self.assertEqual(self.identify(copied)["copyOf"], str(first))
        moved = first.rename(first.parent / "搬走")
        self.assertEqual(self.identify(moved)["copyOf"], "")

    def test_folders_that_cannot_be_used_say_why(self):
        self.assertIn("子文件夹", self.identify(self.root / "app", 409)["detail"])
        self.assertIn("磁盘根目录", self.identify(Path(self.root.anchor), 409)["detail"])
        self.assertEqual(self.identify(self.catalog.data)["id"], "local")
        self.identify(self.root / "不存在", 409)
        broken = self.folder("损坏")
        (broken / ".hmi-studio").mkdir()
        self.assertIn("损坏", self.identify(broken, 409)["detail"])

    def test_search_is_limited(self):
        base = self.folder("大目录")
        for index in range(6):
            (base / str(index)).mkdir()
        with patch.object(folder_identity, "FOLDER_LIMIT", 3):
            self.assertTrue(self.identify(base)["partial"])
        self.catalog.register(self.folder("深", "1", "2", "3", "4"), create=True)
        self.assertEqual(self.identify(self.root / "现场" / "深")["projects"], [])
