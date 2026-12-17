"""The complete packaging line sample must stay loadable after its files are copied elsewhere."""
import importlib.util
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import app as api, plc
from backend.storage import Store
from backend.workspaces import WorkspaceCatalog
from tests.test_assemblies import WINDOW

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "examples" / "完整示例项目"


@unittest.skipUnless((EXAMPLE / "templates").is_dir(), "完整示例项目未随当前副本提供")
class CompleteExampleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("complete_example", EXAMPLE / "prepare-example.py")
        cls.example = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.example)

    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def test_copied_workspace_loads_without_stale_references(self):
        target = self.home / "客户 A" / "智能包装线"
        manifest = self.example.copy_workspace(target, target, self.home / "rules")
        data = self.home / "data"
        self.example.write_json(data / "workspaces.json", {manifest["id"]: {"name": manifest["name"], "path": str(target)}})
        catalog = WorkspaceCatalog(data)
        self.enterContext(patch.object(api, "workspaces", catalog))
        self.enterContext(patch.object(api, "store", Store(catalog.data)))
        self.enterContext(patch.object(api, "PROXY_TOKEN", None))
        self.enterContext(patch.object(plc, "PLC_ROOT", catalog.data / "plc"))
        client = TestClient(api.app)

        def get(path):
            result = client.get("/api" + path, params={"workspaceId": manifest["id"]}, headers=WINDOW)
            self.assertEqual(200, result.status_code, path + result.text)
            return result.json()

        self.assertEqual(1, len(get("/projects")))
        for path, key in (("/plc/line", "warnings"), ("/plc/project-variables", "warnings"),
                          ("/plc/device-registry", "warnings"), ("/plc/connections", "warnings")):
            self.assertEqual([], get(path).get(key, []), path)
        self.assertEqual(15, len(get("/plc/device-registry")["devices"]))
        # These findings are part of the demonstration. Anything else means a reference went stale.
        self.assertEqual({"IO 打点未通过", "已保存的仿真场景未通过", "IO 打点尚未完成", "步序存在无出口的步"},
                         {row["title"] for row in get("/plc/engineering-assistant")["findings"]})
        for config in get("/plc/vsims")["vsims"]:
            self.assertTrue((target / ".hmi-studio" / "plc" / "vsims" / config["id"] / "report.json").is_file())
        self.assertNotIn("{{", (next(target.glob(".hmi-studio/plc-projects/*/project.json"))).read_text(encoding="utf-8"))

    def test_support_tickets_follow_the_linked_workspace(self):
        manifest = json.loads((EXAMPLE / "templates/workspace/.hmi-studio/workspace.json").read_text(encoding="utf-8"))
        packs = self.home / "packs"
        packs.mkdir()
        with patch.object(self.example, "pack_folder", lambda: packs):
            self.example.copy_support(self.home, self.home, manifest["id"])
        link = json.loads((self.home / "support-links" / (manifest["id"] + ".json")).read_text(encoding="utf-8"))
        with closing(sqlite3.connect(self.home / "support" / link["supportId"] / "userdata.db")) as store:
            slots = json.loads(store.execute("SELECT value FROM settings WHERE key = 'pack.slots'").fetchone()[0])
            tickets = store.execute("SELECT COUNT(*) FROM device_ticket_sources").fetchone()[0]
        self.assertEqual(4, tickets)
        for slot in slots["slots"].values():
            self.assertTrue(slot["path"].startswith(str(packs)), slot)

    def test_installed_copy_does_not_register_missing_packs(self):
        with patch.object(self.example, "SOURCE", self.home / "installed"):
            self.example.copy_support(self.home, self.home, "a" * 32)
        with closing(sqlite3.connect(next((self.home / "support").glob("*/userdata.db")))) as store:
            self.assertEqual([], store.execute("SELECT key FROM settings WHERE key LIKE 'pack.%'").fetchall())
            self.assertEqual(4, store.execute("SELECT COUNT(*) FROM device_ticket_sources").fetchone()[0])
