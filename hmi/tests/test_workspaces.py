from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import agent_guide, app as api
from backend.samples import pump_project
from backend.storage import Store
from backend.workspaces import WorkspaceCatalog


class WorkspaceTests(TestCase):
    def test_open_folder_uses_one_entry_point_for_new_and_existing_workspaces(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / "工程文件夹"
            folder.mkdir()
            (folder / "notes.txt").write_text("保留现有文件", encoding="utf-8")
            local = Store(root / "local")
            with patch.object(api, "store", local), patch.object(api, "workspaces", WorkspaceCatalog(local.root)):
                client = TestClient(api.app)
                first = client.post("/api/workspaces/attach", json={"path": str(folder)})
                self.assertEqual(first.status_code, 200)
                second = client.post("/api/workspaces/attach", json={"path": str(folder)})
                self.assertEqual(second.json(), first.json())
                self.assertEqual((folder / "notes.txt").read_text(encoding="utf-8"), "保留现有文件")

    def test_projects_and_project_sessions_are_workspace_scoped(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            local = Store(root / "local")
            catalog = WorkspaceCatalog(local.root)
            first, second = root / "项目甲", root / "项目乙"
            first.mkdir()
            second.mkdir()
            with patch.object(api, "store", local), patch.object(api, "workspaces", catalog):
                client = TestClient(api.app)
                a = client.post("/api/workspaces", json={"path": str(first)}).json()["id"]
                b = client.post("/api/workspaces", json={"path": str(second)}).json()["id"]
                payload = pump_project().model_dump()
                payload["design"] = {"deviceModel": "触摸屏", "industry": "water", "style": "dark"}
                saved = client.post("/api/projects", params={"workspaceId": a}, json=payload)
                self.assertEqual(saved.status_code, 200)
                project = saved.json()
                self.assertEqual(project["design"]["style"], "dark")
                self.assertEqual(client.get("/api/projects", params={"workspaceId": b}).json(), [])
                self.assertEqual(client.get(f"/api/projects/{project['id']}", params={"workspaceId": b}).status_code, 404)
                self.assertTrue((first / ".hmi-studio" / "projects" / f"{project['id']}.json").is_file())

    def test_relocating_workspace_retains_identity_and_projects(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = root / "first"
            first.mkdir()
            catalog = WorkspaceCatalog(root / "local")
            entry = catalog.register(first, create=True)
            original = catalog.get_store(entry["id"]).save(pump_project(), create=True)
            relocated = root / "relocated"
            first.rename(relocated)
            self.assertFalse(catalog.list()[1]["available"])
            with self.assertRaises(FileNotFoundError):
                catalog.get_store(entry["id"])
            reopened = catalog.register(relocated, create=False, expected_id=entry["id"])
            self.assertEqual(reopened["id"], entry["id"])
            self.assertEqual(catalog.get_store(entry["id"]).load(original.id), original)

    def test_copied_workspace_can_get_an_independent_identity(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "plant"
            original.mkdir()
            catalog = WorkspaceCatalog(root / "data")
            registered = catalog.register(original, create=True)
            project = catalog.get_store(registered["id"]).save(pump_project(), create=True)
            copied = copytree(original, root / "copy")
            with self.assertRaisesRegex(ValueError, "已在另一目录登记"):
                catalog.register(copied, create=False)
            new = catalog.reidentify(copied)
            self.assertNotEqual(new["id"], registered["id"])
            self.assertEqual(catalog.get_store(new["id"]).load(project.id), project)
            self.assertEqual(catalog.inspect(original)["id"], registered["id"])

    def test_new_workspace_gets_its_own_named_folder(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            local = Store(root / "local")
            catalog = WorkspaceCatalog(local.root)
            with patch.object(api, "store", local), patch.object(api, "workspaces", catalog):
                client = TestClient(api.app)
                created = client.post("/api/workspaces/new", json={"name": "一号泵站"})
                self.assertEqual(created.status_code, 200)
                entry = created.json()
                self.assertEqual(entry["name"], "一号泵站")
                self.assertEqual(Path(entry["path"]), (local.root / "workspaces" / "一号泵站").resolve())
                self.assertEqual(catalog.get_store(entry["id"]).list(), [])
                guide = Path(entry["path"]) / "AGENTS.md"
                self.assertTrue(guide.read_text(encoding="utf-8").startswith("# 一号泵站\n"))
                self.assertIn("hmi_automation_guide", guide.read_text(encoding="utf-8"))
                guide.write_text("我的规则", encoding="utf-8")
                agent_guide.write_project_file(guide.parent, "一号泵站")
                self.assertEqual(guide.read_text(encoding="utf-8"), "我的规则")
                again = client.post("/api/workspaces/new", json={"name": "一号泵站"})
                self.assertEqual(again.status_code, 422)
                self.assertIn("已存在", again.json()["detail"])
                for bad in ("a/b", "名称?", " ", "末尾."):
                    self.assertEqual(client.post("/api/workspaces/new", json={"name": bad}).status_code, 422, bad)
                elsewhere = root / "现场"
                elsewhere.mkdir()
                chosen = client.post("/api/workspaces/new", json={"name": "二号泵站", "parent": str(elsewhere)})
                self.assertEqual(Path(chosen.json()["path"]), (elsewhere / "二号泵站").resolve())
