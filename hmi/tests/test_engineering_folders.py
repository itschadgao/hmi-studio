"""Visible 工程 folders: names, history, older projects and joint projects (backend/engineering_folders.py)."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import engineering_folders as folders, frameworks, plc

PID, HID = "a" * 12, "b" * 32


class FolderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name).resolve() / "包装线"
        self.store = self.project / ".hmi-studio"
        self.store.mkdir(parents=True)

    def export(self, text="one", extension=".mcp"):
        source = self.store / "exports" / "x" / ("project" + extension)
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_text(text, encoding="utf-8")
        return source

    def test_location_follows_the_project_layout(self):
        self.assertEqual(folders.root_of(self.store), self.project / "工程")
        hmi = self.project / "hmi"
        self.assertEqual(folders.root_of(hmi / ".hmi-studio"), hmi / "工程")
        (self.project / "pm").mkdir()
        (self.project / "pm" / "project.json").write_text("{}", encoding="utf-8")
        self.assertEqual(folders.root_of(hmi / ".hmi-studio"), self.project / "工程")
        self.assertEqual(folders.root_of(self.project), self.project / "工程")

    def test_names_are_readable_unique_and_follow_renames(self):
        first = folders.ensure(self.store, "PLC", PID, "主站: A/B")
        self.assertEqual(first, self.project / "工程" / "PLC" / "主站_ A_B")
        self.assertEqual({p.name for p in first.iterdir()}, {"原厂工程", "程序", "变量表"})
        (first / "原厂工程" / "line.ap20").write_text("vendor", encoding="utf-8")
        second = folders.ensure(self.store, "PLC", "c" * 12, "主站: A/B")
        self.assertEqual(second.name, "主站_ A_B 2")
        renamed = folders.ensure(self.store, "PLC", PID, "灌装站")
        self.assertEqual((renamed / "原厂工程" / "line.ap20").read_text(encoding="utf-8"), "vendor")
        self.assertFalse(first.exists())
        self.assertEqual(folders.safe_name("CON"), "_CON")
        self.assertEqual(folders.safe_name(".."), "未命名")

    def test_a_folder_in_use_keeps_its_name_until_it_is_free(self):
        first = folders.ensure(self.store, "HMI", HID, "画面")
        with patch.object(Path, "rename", side_effect=PermissionError):
            self.assertEqual(folders.ensure(self.store, "HMI", HID, "新画面"), first)
        self.assertEqual(folders.ensure(self.store, "HMI", HID, "新画面").name, "新画面")

    def test_removed_project_leaves_its_files_to_nobody(self):
        first = folders.ensure(self.store, "PLC", PID, "主站")
        folders.forget(self.store, "PLC", PID)
        self.assertTrue(first.is_dir())
        self.assertIsNone(folders.existing(self.store, "PLC", PID))
        self.assertEqual(folders.ensure(self.store, "PLC", "d" * 12, "主站").name, "主站 2")

    def test_new_export_replaces_its_own_file_and_sets_edited_ones_aside(self):
        root = self.project / "工程"
        target = folders.publish(self.store, HID, "画面", self.export("one"))
        self.assertEqual(target, root / "HMI" / "画面" / "画面.mcp")
        folders.publish(self.store, HID, "画面", self.export("two"))
        self.assertEqual([p.name for p in target.parent.iterdir()], ["画面.mcp"])
        self.assertFalse((root / "历史版本").exists())
        target.write_text("edited in the vendor tool", encoding="utf-8")
        folders.publish(self.store, HID, "画面", self.export("three"))
        self.assertEqual(target.read_text(encoding="utf-8"), "three")
        self.assertEqual([p.name for p in target.parent.iterdir()], ["画面.mcp"])
        self.assertEqual([p.read_text(encoding="utf-8") for p in (root / "历史版本" / "画面").iterdir()], ["edited in the vendor tool"])
        renamed = folders.publish(self.store, HID, "灌装画面", self.export("four"))
        self.assertEqual([p.name for p in renamed.parent.iterdir()], ["灌装画面.mcp"])

    def test_export_open_in_the_vendor_tool_is_left_alone(self):
        target = folders.publish(self.store, HID, "画面", self.export("one"))
        with patch.object(Path, "unlink", autospec=True,
                          side_effect=lambda path, missing_ok=False: (_ for _ in ()).throw(PermissionError()) if path == target else None):
            second = folders.publish(self.store, HID, "画面", self.export("two"))
        self.assertNotEqual(second, target)
        self.assertEqual((target.read_text(encoding="utf-8"), second.read_text(encoding="utf-8")), ("one", "two"))

    def test_older_output_is_copied_once_and_originals_stay(self):
        project = self.store / "plc-projects" / PID
        for path in ("frameworks/首版/01_FB.scl", "work/IO.points.json", "work/IO/IO-TIA变量表.xlsx", "work/sources/客户.xlsx",
                     "plan/实施方案.md"):
            (project / path).parent.mkdir(parents=True, exist_ok=True)
            (project / path).write_text("x", encoding="utf-8")
        folder = folders.ensure(self.store, "PLC", PID, "主站")
        files = {p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file()}
        self.assertEqual(files, {"程序/首版/01_FB.scl", "变量表/IO/IO-TIA变量表.xlsx"})
        self.assertTrue((project / "frameworks/首版/01_FB.scl").is_file())

        (self.store / "jobs").mkdir()
        for ident, finished, status in (("1" * 32, "2026-01-01", "succeeded"), ("2" * 32, "2026-02-01", "succeeded"),
                                        ("3" * 32, "2026-03-01", "failed")):
            (self.store / "jobs" / (ident + ".json")).write_text(json.dumps(
                dict(id=ident, projectId=HID, status=status, finished=finished)), encoding="utf-8")
            (self.store / "exports" / ident).mkdir(parents=True)
            (self.store / "exports" / ident / "project.mcp").write_text(finished, encoding="utf-8")
        screen = folders.ensure(self.store, "HMI", HID, "画面")
        self.assertEqual((screen / "画面.mcp").read_text(encoding="utf-8"), "2026-02-01")

    def test_damaged_index_stops_instead_of_making_duplicates(self):
        folders.ensure(self.store, "PLC", PID, "主站")
        (self.store / folders.INDEX).write_text("{", encoding="utf-8")
        with self.assertRaises(ValueError):
            folders.ensure(self.store, "PLC", PID, "主站")
        (self.store / folders.INDEX).write_text(json.dumps({"PLC:" + PID: {"name": "主站", "folder": "../../x"}}), encoding="utf-8")
        self.assertIsNone(folders.existing(self.store, "PLC", PID))


class RouteTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.saved = plc.PLC_ROOT, plc.store_root
        self.addCleanup(lambda: (setattr(plc, "PLC_ROOT", self.saved[0]), setattr(plc, "store_root", self.saved[1])))
        plc.PLC_ROOT = root / "plc"
        self.project = root / "包装线"
        plc.store_root = lambda: self.project / ".hmi-studio"
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(frameworks.router)
        self.client = TestClient(app)

    def test_generated_program_follows_a_renamed_project(self):
        pid = self.client.post("/api/plc/projects", json={"name": "主站", "platform": "tia"}).json()["id"]
        self.assertTrue((self.project / "工程" / "PLC" / "主站" / "原厂工程").is_dir())
        body = {"template": "blank", "values": {}}
        made = self.client.post(f"/api/plc/projects/{pid}/frameworks", json=body).json()
        self.assertEqual(Path(made["folder"]).parent, self.project / "工程" / "PLC" / "主站" / "程序")
        self.client.post(f"/api/plc/projects/{pid}", json={"name": "灌装站"}).raise_for_status()
        listed = self.client.get(f"/api/plc/projects/{pid}/frameworks").json()["frameworks"]
        self.assertEqual(Path(listed[0]["folder"]).parents[1].name, "灌装站")
        self.assertTrue(Path(listed[0]["folder"]).is_dir())
        self.client.delete(f"/api/plc/projects/{pid}").raise_for_status()
        self.assertTrue(Path(listed[0]["folder"]).is_dir())


if __name__ == "__main__":
    unittest.main()
