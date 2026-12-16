"""Windows installer file transactions in disposable directories with a fake registry."""
import gzip
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


@unittest.skipUnless(os.name == "nt", "Windows installer")
class InstallMigrationTests(unittest.TestCase):
    def setUp(self):
        script = Path(__file__).resolve().parents[2] / "scripts" / "hmi-install.py"
        spec = importlib.util.spec_from_file_location("hmi_install", script)
        self.setup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.setup)
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = self.home / "Programs" / "HMI Studio"
        self.root.mkdir(parents=True)
        self.records, self.legacy = {}, {}
        self.stage = self.root / ".hmi-update-c1ab1ab1-1234-4321"

    def build(self, folder, version):
        for name in (*self.setup.REQUIRED, "app/desktop/old.js", "说明.txt"):
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(("MZ" + version if name == "Uninstall.exe" else version).encode())
        return self.setup.bundle(folder)

    def upgrade(self, mode="update"):
        return self.setup.install(self.root, self.stage, mode, self.legacy, lambda k,n:self.records.get((k,n),""))

    def register(self, version, result):
        slot, _, digest = result
        for field, value in (("InstallLocation", str(self.root / slot)), ("DisplayVersion", version),
                             ("InventorySHA256", digest)):
            self.records[self.setup.ACTIVE, field] = value

    def previous(self, version):
        old = self.root / version
        owned = self.build(old, version)
        del owned["Uninstall.exe"]
        self.legacy[version] = owned
        key = self.setup.UNINSTALL + "\\HMIStudio.Test." + version
        for field, value in (("InstallLocation", str(old)), ("DisplayVersion", version),
                             ("UninstallString", '"'+str(old / "Uninstall.exe")+'"')):
            self.records[key, field] = value
        self.records[self.setup.SHORTCUT, "Location"] = str(old)
        return old

    def test_legacy_to_pinned_then_same_directory(self):
        historical = self.previous("0.4.3")
        old = self.previous("0.4.5")
        (old/"personal.json").write_text("keep")
        (old/"说明.txt").write_text("custom")
        self.build(self.stage, "0.4.6")
        result = self.upgrade()
        self.assertEqual(result[:2], ("0.4.6", "0.4.5"))
        self.assertTrue((historical/"Uninstall.exe").exists())
        self.assertEqual({p.name for p in old.iterdir()}, {"personal.json","说明.txt"})
        self.assertEqual((old/"说明.txt").read_text(), "custom")
        self.register("0.4.6", result)
        pinned = self.root / result[0]
        (pinned / "personal.txt").write_text("user content")
        self.build(self.stage, "0.4.7")
        empty = "examples/演示/.hmi-studio/projects"
        (self.stage / empty).mkdir(parents=True)
        (self.stage / "app/desktop/old.js").unlink()
        next_result = self.upgrade()
        self.assertEqual(next_result[:2], ("0.4.6", ""))
        self.assertEqual((pinned/"VERSION.txt").read_text(), "0.4.7")
        self.assertEqual((pinned/"personal.txt").read_text(), "user content")
        self.assertFalse((pinned/"app/desktop/old.js").exists())
        self.assertFalse((self.root/"0.4.7").exists())
        self.assertTrue((pinned / empty).is_dir())
        self.assertFalse(list(self.root.glob(".hmi-*")))

    def test_manual_migration_repair_and_conflict(self):
        old = self.previous("0.4.4")
        self.build(self.stage, "0.4.6")
        result = self.upgrade("manual")
        self.assertEqual(result[:2], ("Current", "0.4.4"))
        self.assertFalse(old.exists())
        self.register("0.4.6",result)
        self.build(self.stage, "0.4.6")
        self.register("0.4.6", self.upgrade("manual"))
        current = self.root / "Current"
        (current / "说明.txt").write_text("custom")
        self.build(self.stage, "0.4.7")
        with self.assertRaises(ValueError):
            self.upgrade()
        self.assertEqual((current/"VERSION.txt").read_text(),"0.4.6")
        self.assertEqual((current/"说明.txt").read_text(),"custom")

    def test_stable_upgrade_rolls_back_file_failures(self):
        self.build(self.stage, "0.4.6")
        result = self.upgrade("manual")
        self.register("0.4.6",result)
        self.build(self.stage, "0.4.7")
        rename = Path.rename
        def fail(src, dst):
            if src == self.setup.filesystem_path(self.stage) / "app/desktop/old.js":
                raise PermissionError
            return rename(src,dst)
        with patch.object(Path,"rename",fail), self.assertRaises(PermissionError):
            self.upgrade()
        for file in self.setup.REQUIRED:
            self.assertTrue((self.root/"Current"/file).read_text().endswith("0.4.6"))
        self.assertFalse(list(self.root.glob(".hmi-retiring-*")))

    def test_locked_legacy_file_preserves_old_registration_and_all_files(self):
        old = self.previous("0.4.5")
        baseline = self.setup.bundle(old)
        self.build(self.stage, "0.4.7")
        receipt = self.home / "install.ini"
        rename = Path.rename
        def locked(src, dst):
            if src == self.setup.filesystem_path(old) / "Uninstall.exe":
                self.assertTrue((self.root/"0.4.7"/"VERSION.txt").is_file())
                raise PermissionError
            return rename(src, dst)
        with patch.object(Path, "rename", locked):
            result = self.setup.install(self.root, self.stage, "update", self.legacy,
                                        lambda k, n: self.records.get((k, n), ""), receipt)
        self.assertEqual(result[:2], ("0.4.7", ""))
        self.assertIn("Preserved=1", receipt.read_text())
        self.assertEqual(baseline, self.setup.bundle(old))
        self.assertFalse(list(self.root.glob(".hmi-*")))
        self.assertEqual((self.root/"0.4.7"/"VERSION.txt").read_text(), "0.4.7")

    def test_legacy_integrity_failure_only_allows_a_fresh_slot(self):
        old = self.previous("0.4.5")
        (old / "scripts/start-hmi-tauri.ps1").write_text("custom")
        self.build(self.stage, "0.4.7")
        result = self.upgrade()
        self.assertEqual(result[:2], ("0.4.7", ""))
        self.assertEqual((old / "scripts/start-hmi-tauri.ps1").read_text(), "custom")
        self.assertTrue((old / "Uninstall.exe").is_file())
        self.register("0.4.7", result)
        current = self.root/result[0]
        (current / "scripts/start-hmi-tauri.ps1").write_text("custom")
        self.build(self.stage, "0.4.8")
        with self.assertRaises(self.setup.InstallError) as raised:
            self.upgrade()
        self.assertEqual(self.setup.error_code(raised.exception), 16)
        self.assertEqual((current / "scripts/start-hmi-tauri.ps1").read_text(), "custom")

    def test_receipt_failure_restores_legacy_and_leaves_no_target(self):
        old = self.previous("0.4.5")
        before = self.setup.bundle(old)
        self.build(self.stage, "0.4.7")
        with self.assertRaises(OSError):
            self.setup.install(self.root, self.stage, "update", self.legacy,
                               lambda k, n: self.records.get((k, n), ""), self.home/"absent"/"install.ini")
        self.assertEqual(before, self.setup.bundle(old))
        self.assertFalse((self.root/"0.4.7").exists())
        self.assertTrue((self.stage / "VERSION.txt").exists())
        self.assertFalse(list(self.root.glob(".hmi-retiring-*")))

    def test_refuses_an_existing_target_and_reports_specific_causes(self):
        old = self.previous("0.4.5")
        self.build(self.stage, "0.4.7")
        (self.root/"0.4.7").mkdir()
        with self.assertRaises(self.setup.InstallError) as raised:
            self.upgrade()
        self.assertEqual(self.setup.error_code(raised.exception), 4)
        self.assertEqual(self.setup.error_code(PermissionError()), 14)
        self.assertEqual(self.setup.error_code(OSError(28, "full")), 15)
        self.assertEqual((old / "VERSION.txt").read_text(), "0.4.5")

    def test_unregistered_or_ambiguous_legacy_directories_are_preserved(self):
        a,b = self.previous("0.4.3"), self.previous("0.4.4")
        del self.records[self.setup.SHORTCUT, "Location"]
        self.build(self.stage,"0.4.6")
        result = self.upgrade("manual")
        self.assertEqual(result[:2], ("Current",""))
        self.assertTrue((a/"VERSION.txt").exists() and (b/"VERSION.txt").exists())

    def test_cannot_replace_unrelated_directory_or_downgrade_or_forge_paths(self):
        (self.root/"Current").mkdir()
        self.build(self.stage, "0.4.6")
        with self.assertRaises(ValueError):
            self.upgrade("manual")
        self.previous("0.4.7")
        with self.assertRaises(ValueError):
            self.upgrade()
        for name in ("../outside", "C:/Users", "/outside", "nested/../target", "a\\b", "bad:stream"):
            with self.assertRaises(ValueError):
                self.setup.validate_paths(self.root,[name])

    def test_long_program_paths_survive_legacy_and_fixed_slot_upgrades(self):
        old = self.previous("0.4.5")
        rel = ("hmi/vendor/" + "资料目录0123456789/" * 18 + "example.json")
        self.assertGreater(len(str(old/rel)), 260)
        def add_long(folder, content):
            file = self.setup.filesystem_path(folder)/rel
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content)
            return file
        legacy = add_long(old, b"v1")
        self.legacy["0.4.5"][rel] = self.setup.sha(legacy)
        original = Path.lstat
        def limited(file, *args, **kwargs):
            if len(str(file)) >= 260 and not str(file).startswith("\\\\?\\"):
                raise FileNotFoundError("Win32 path length limit")
            return original(file, *args, **kwargs)
        for version in ("0.4.7", "0.4.8"):
            self.build(self.stage, version)
            add_long(self.stage, version.encode())
            with patch.object(Path, "lstat", limited):
                result = self.upgrade()
            self.register(version, result)
            installed = self.root / result[0]
            self.assertEqual(result[0], "0.4.7")
            self.assertIn(rel, json.loads((installed / self.setup.INDEX).read_bytes())["files"])
            self.assertEqual((self.setup.filesystem_path(installed)/rel).read_bytes(), version.encode())
            self.assertFalse(legacy.exists())
            self.assertFalse(list(self.root.glob(".hmi-*")))
        (self.setup.filesystem_path(installed)/rel).unlink()
        self.setup.prune(self.setup.filesystem_path(installed), [rel])

    def test_legacy_inventory_includes_each_original_release(self):
        with gzip.open(self.setup.BASE/"hmi-legacy-files.json.gz","rt",encoding="utf-8") as stream:
            versions=json.load(stream)
        for n in range(6):
            files=versions[f"0.4.{n}"]
            self.assertNotIn("Uninstall.exe",files)
            self.assertTrue(set(self.setup.REQUIRED).difference({"Uninstall.exe"}).issubset(files))
            self.assertTrue(all(len(digest)==64 for digest in files.values()))
