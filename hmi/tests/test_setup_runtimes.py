"""Setup decides from this exit code which official installer it runs."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "resolve-hmi-runtime.ps1"
BASE = Path(getattr(sys, "_base_executable", sys.executable))


@unittest.skipUnless(os.name == "nt", "Windows installer")
class SetupRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        # Hide what this computer has registered, and look only in empty default folders.
        text = SCRIPT.read_text("utf-8-sig")
        for key in ("Python", "Node.js"):
            for hive in ("HKCU", "HKLM"):
                text = text.replace(f"'{hive}:\\Software\\{key}'", f"'{hive}:\\Software\\HMIStudio.NoSuchKey'")
        text = text.replace('"$env:SystemDrive\\"', "$env:ProgramFiles")
        self.script = self.home / "resolve.ps1"
        self.script.write_text(text, "utf-8-sig")
        self.shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"

    def run_script(self, *switches, **found):
        # ProgramFiles is rebuilt by Windows for every new process, so set it inside the shell.
        empty = str(self.home)
        prepare = "".join(f"$env:{name}='{value}';" for name, value in {
            "ProgramFiles": empty, "LOCALAPPDATA": empty, "PATH": "", "HMI_STUDIO_NODE": "",
            "HMI_STUDIO_PYTHON": "", **found}.items())
        return subprocess.run([self.shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
                               f"{prepare}& '{self.script}' {' '.join(switches)}; exit $LASTEXITCODE"],
                              capture_output=True, timeout=90)

    def need(self, **found):
        return self.run_script("-Components", **found).returncode

    def test_reports_only_what_is_missing(self):
        self.assertEqual(self.need(), 23)
        python = str(BASE) if sys.version_info[:2] == (3, 14) else None
        node = shutil.which("node")
        if node:
            self.assertEqual(self.need(HMI_STUDIO_NODE=node), 22)
        if python:
            self.assertEqual(self.need(HMI_STUDIO_PYTHON=python), 21)
        if node and python:
            self.assertEqual(self.need(HMI_STUDIO_NODE=node, HMI_STUDIO_PYTHON=python), 20)

    def test_launcher_names_the_way_back_when_python_is_gone(self):
        result = self.run_script("-InterpreterOnly")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Python", result.stderr.decode("mbcs", "replace"))


if __name__ == "__main__":
    unittest.main()
