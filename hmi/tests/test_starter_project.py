"""The sample project appears on the first launch, in the current user's data directory, and only once."""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import app as api, starter_project
from backend.storage import Store
from backend.workspaces import WorkspaceCatalog


@unittest.skipUnless(starter_project.identity(), "完整示例项目未随当前副本提供")
class StarterProjectTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("HMI_STUDIO_PM_PREVIEW", None)
        os.environ.pop("HMI_STUDIO_STARTER", None)
        home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.catalog = WorkspaceCatalog(home / "另一台电脑 用户" / "HMIStudio")
        self.catalog.data.mkdir(parents=True)
        self.sample = starter_project.identity()

    def rows(self):
        return [row for row in self.catalog.list() if row["id"] == self.sample]

    def support(self):
        return next((self.catalog.data / "support").glob("*/project.json"))

    def test_first_launch_adds_both_projects_inside_the_data_directory(self):
        starter_project.seed_once(self.catalog)
        row, = self.rows()
        self.assertTrue(row["available"])
        self.assertTrue(Path(row["path"]).is_relative_to(self.catalog.data))
        support = json.loads(self.support().read_text(encoding="utf-8"))
        self.assertTrue(support["registered"])
        self.assertTrue((Path(support["path"]) / "HMIStudio.support.json").is_file())
        self.assertEqual([], list(self.catalog.data.rglob(".starter-*")))
        source = str(starter_project.EXAMPLE.parents[1])
        for file in self.catalog.data.rglob("*.json"):
            text = file.read_text(encoding="utf-8")
            self.assertNotIn("{{", text, file)
            self.assertNotIn(json.dumps(source)[1:-1], text, file)

    def test_removed_sample_stays_removed_until_added_again_with_its_changes(self):
        starter_project.seed_once(self.catalog)
        folder = Path(self.rows()[0]["path"])
        (folder / "我的修改.txt").write_text("保留", encoding="utf-8")
        record = self.support()
        record.write_text(json.dumps({**json.loads(record.read_text(encoding="utf-8")), "registered": False}), encoding="utf-8")
        self.catalog.detach(self.sample)
        starter_project.seed_once(self.catalog)
        self.assertEqual([], self.rows())
        self.assertEqual(str(folder), starter_project.ensure(self.catalog)["path"])
        self.assertTrue((folder / "我的修改.txt").is_file())
        self.assertTrue(json.loads(record.read_text(encoding="utf-8"))["registered"])

    def test_existing_folder_with_the_same_name_is_never_touched(self):
        mine = self.catalog.data / "workspaces" / "智能包装线"
        mine.mkdir(parents=True)
        (mine / "notes.txt").write_text("用户文件", encoding="utf-8")
        starter_project.seed_once(self.catalog)
        self.assertEqual(["notes.txt"], [item.name for item in mine.iterdir()])
        self.assertEqual("智能包装线 示例", Path(self.rows()[0]["path"]).name)

    def test_deleted_folder_can_be_added_again(self):
        starter_project.seed_once(self.catalog)
        shutil.rmtree(self.rows()[0]["path"])
        self.assertTrue(starter_project.ensure(self.catalog)["available"])

    def test_previews_and_failures_do_not_add_or_stop_anything(self):
        os.environ["HMI_STUDIO_PM_PREVIEW"] = "1"
        starter_project.seed_once(self.catalog)
        self.assertEqual([], list(self.catalog.data.iterdir()))
        del os.environ["HMI_STUDIO_PM_PREVIEW"]
        with patch.object(starter_project, "_add_workspace", side_effect=OSError("磁盘已满")), patch("sys.stderr"):
            starter_project.seed_once(self.catalog)
        self.assertFalse((self.catalog.data / starter_project.MARKER).exists())
        starter_project.seed_once(self.catalog)
        self.assertEqual(1, len(self.rows()))

    def test_window_can_add_the_sample_and_recognise_it(self):
        self.enterContext(patch.object(api, "workspaces", self.catalog))
        self.enterContext(patch.object(api, "store", Store(self.catalog.data)))
        self.enterContext(patch.object(api, "PROXY_TOKEN", None))
        client = TestClient(api.app)
        self.assertEqual(self.sample, client.post("/api/workspaces/starter").json()["id"])
        rows = client.get("/api/workspaces").json()
        self.assertEqual([self.sample], [row["id"] for row in rows if row.get("starter")])


if __name__ == "__main__":
    unittest.main()
