import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend import weintek
from backend.storage import Store


class WeintekStarterTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = Store(self.root / "data")
        self.source = self.root / "blank.emtp"
        self.source.write_bytes(b"vendor base fixture")
        self.screen = {"width": 800, "height": 480}
        self.settings = {"name": "空调机房", "design": {"industry": "hvac", "style": "light"},
                         "screen": self.screen, "background": "#ffffff"}
        self.pages = [
            {"id": "overview", "name": "分区总览", "background": "#eaf0f5", "controls": [
                {"id": "next", "kind": "button", "x": 40, "y": 50, "w": 110, "h": 48,
                 "text": "机组明细", "action": {"kind": "navigate", "pageId": "detail"}}]},
            {"id": "detail", "name": "机组明细", "controls": []},
        ]

    def inspect(self, root, operation, backup, output, mode):
        self.assertEqual((operation, mode), ("inspect", "template"))
        self.assertEqual(backup.read_bytes(), self.source.read_bytes())
        projection = {"project": {"screen": self.screen, "pages": [{"id": "w10", "name": "主画面"}]},
                      "info": {"controls": {}, "editable_controls": 0}}
        output.write_text(json.dumps(projection), encoding="utf-8")

    def create(self, **changes):
        with patch.object(weintek, "run_worker", self.inspect):
            return weintek.import_project(self.source, self.store, "template",
                                          settings={**self.settings, **changes})["project"]

    def test_static_pages_and_navigation_survive_native_template_creation(self):
        project = self.store.load(self.create(pages=self.pages)["id"])
        folder = weintek.import_folder(self.store.root, project.id)
        self.assertEqual((folder / "original.emtp").read_bytes(), self.source.read_bytes())
        self.assertEqual(project.design.industry, "hvac")
        self.assertEqual(project.pages[0].background, "#eaf0f5")
        spec = weintek.change_spec(folder, project)
        self.assertEqual(spec["project"]["pages"][0]["controls"][0]["action"]["pageId"],
                         spec["project"]["pages"][1]["id"])
        self.assertEqual(spec["mode"], "template")

    def test_invalid_native_button_rejected_before_persisting(self):
        self.pages[0]["controls"][0]["action"] = {"kind": "none"}
        with self.assertRaisesRegex(ValueError, "页面跳转"):
            self.create(pages=self.pages)
        self.assertEqual(self.store.list(), [])
        self.assertEqual(list((self.store.root / "weintek-imports").iterdir()), [])

    def test_empty_creation_still_uses_original_main_window(self):
        blank = self.create()
        self.assertEqual([p["id"] for p in blank["pages"]], ["w10"])
        self.assertEqual(blank["pages"][0]["background"], "#ffffff")
