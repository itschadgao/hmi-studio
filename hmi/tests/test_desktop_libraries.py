"""System Python reuse with an isolated cache, without installing anything."""
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import patch

from backend import desktop_libraries as libs


@skipUnless(os.name == "nt", "Windows library paths")
class DesktopLibraryTests(TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.home)))
        requirements = self.home / "requirements.txt"
        requirements.write_text("mcp==2.3.0\nopenpyxl>=3.1\n", encoding="utf-8")
        self.enterContext(patch.object(libs, "REQUIREMENTS", requirements))
        self.enterContext(patch.object(libs, "BUNDLED", self.home / "bundled"))
        self.enterContext(patch.object(libs, "_compatible_python", return_value=True))
        libs.BUNDLED.mkdir()
        self.cache = self.home / "HMIStudio-Libraries"

    def test_existing_cache_and_other_compatible_releases_are_considered(self):
        old = self.cache / "0.4.5" / libs.ABI
        shared = self.cache / libs.ABI / (libs._requirements_id() + "-" + "a"*16)
        alternate = self.cache / libs.ABI / ("1"*16 + "-" + "2"*16)
        for p in old, shared, alternate, self.cache/"0.4.5"/"unsupported", self.cache/libs.ABI/"bad.partial":
            p.mkdir(parents=True)
        self.assertEqual(list(libs._cached_libraries()),[shared, alternate, old])
        with patch.object(libs,"_probe", side_effect=lambda folder:folder == old), patch.object(libs,"_activate") as activate:
            libs.load_desktop_libraries()
            activate.assert_called_once_with(old)
        self.assertTrue(old.exists())

    def test_existing_interpreter_libraries_do_not_create_a_cache(self):
        with patch.object(libs,"_probe", side_effect=lambda folder:folder is None), patch.object(sys, "argv", ["libs","--check"]):
            self.assertEqual(libs._main(),0)
        self.assertFalse(self.cache.exists())

    def test_must_match_abi_and_required_versions(self):
        folder = self.cache / "0.4.5" / libs.ABI
        for name,version in [("mcp","2.3.0"),("openpyxl","3.1.1")]:
            dist = folder / f"{name}-{version}.dist-info"
            dist.mkdir(parents=True)
            (dist/"METADATA").write_text(f"Name: {name}\nVersion: {version}\n", encoding="utf-8")
        self.assertTrue(libs._requirements_match(folder))
        libs.REQUIREMENTS.write_text("mcp==2.3.1\n", encoding="utf-8")
        self.assertFalse(libs._requirements_match(folder))
        with patch.object(libs,"ABI","cp999"):
            self.assertEqual(list(libs._cached_libraries()),[])
