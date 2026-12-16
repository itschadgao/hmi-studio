"""Run the shipping PowerShell bridge against temporary net48 SDK-shaped assemblies."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


@unittest.skipUnless(os.name == "nt" and CSC.exists(), "Requires Windows .NET Framework compiler")
class UnifiedPowerShellTests(unittest.TestCase):
    def test_actual_bridge_discovery_read_create_and_conflict(self):
        with tempfile.TemporaryDirectory(prefix="hmi-unified-sdk-") as tmp:
            folder = Path(tmp)
            for source, name in [("base", "Base"), ("unified", "WinCCUnified")]:
                subprocess.run(
                    [
                        str(CSC),
                        "/nologo",
                        "/target:library",
                        "/r:System.Drawing.dll",
                        "/out:" + str(folder / ("Siemens.Engineering." + name + ".dll")),
                        str(ROOT / "tests/fixtures" / ("unified_mock_" + source + ".cs")),
                    ],
                    check=True,
                    capture_output=True,
                )
            log = folder / "transactions.log"
            env = dict(os.environ, HMI_FIXTURE_PID=str(os.getpid()), HMI_FIXTURE_LOG=str(log))

            def call(operation, request=None):
                args = [
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(ROOT / "bridges/siemens/openness.ps1"),
                    "-AssemblyPath",
                    str(folder / "Siemens.Engineering.Base.dll"),
                    "-Operation",
                    operation,
                    "-ProcessId",
                    str(os.getpid()),
                ]
                if request is not None:
                    path = folder / "request.json"
                    path.write_text(json.dumps(request), encoding="utf-8")
                    args += ["-RequestPath", str(path)]
                result = subprocess.run(args, env=env, capture_output=True, text=True, encoding="utf-8")
                value = json.loads(result.stdout.strip())
                return result.returncode, value

            code, instances = call("instances")
            self.assertEqual(code, 0, instances)
            key = instances["instances"][0]["instanceKey"]
            code, targets = call("targets")
            self.assertEqual(code, 0, targets)
            self.assertEqual(targets["projects"][0]["devices"][0]["name"], "Panel/Unified")
            request = dict(
                instanceKey=key,
                tiaProject="Fixture",
                projectPath="fixture.ap21",
                device="Panel/Unified",
                screen="Existing",
            )
            code, read = call("read", request)
            self.assertEqual(code, 0, read)
            self.assertEqual(read["screen"]["width"], 800)
            change = dict(
                name="Rectangle1",
                type="HmiRectangle",
                create=True,
                attributes=dict(Left=12, Top=24, Width=120, Height=60, BackColor="#123456"),
            )
            code, applied = call("apply", dict(request, expected=read["screen"], changes=[change]))
            self.assertEqual(code, 0, applied)
            self.assertTrue(applied["applied"])
            self.assertEqual(applied["screen"]["items"][0]["attributes"]["Left"], 12)
            self.assertEqual(applied["screen"]["items"][0]["attributes"]["BackColor"], "#123456")
            stale = dict(read["screen"], width=999)
            code, conflict = call("apply", dict(request, expected=stale, changes=[change]))
            self.assertNotEqual(code, 0)
            self.assertIn("changed since", conflict["error"])
            self.assertEqual(log.read_text().splitlines(), ["commit", "rollback"])
            interactions = [
                dict(
                    name="TemperatureValue",
                    type="HmiIOField",
                    create=True,
                    ioFieldType="InputOutput",
                    attributes={},
                    binding=dict(tag="Temperature", readOnly=False),
                ),
                dict(
                    name="PumpStatus",
                    type="HmiRectangle",
                    create=True,
                    attributes={},
                    binding=dict(property="Visible", tag="PumpOn", readOnly=True),
                ),
                dict(
                    name="StartPump",
                    type="HmiButton",
                    create=True,
                    attributes={},
                    buttonAction=dict(kind="set", tag="PumpOn", value=True),
                ),
            ]
            code, applied = call("apply", dict(request, expected=read["screen"], changes=interactions))
            self.assertEqual(code, 0, applied)
            items = {item["name"]: item for item in applied["screen"]["items"]}
            self.assertEqual(items["TemperatureValue"]["ioFieldType"], "InputOutput")
            self.assertEqual(items["TemperatureValue"]["binding"]["tag"], "Temperature")
            self.assertFalse(items["TemperatureValue"]["binding"]["readOnly"])
            self.assertEqual(
                items["PumpStatus"]["binding"], dict(property="Visible", tag="PumpOn", readOnly=True)
            )
            import hashlib, base64

            expected_hash = base64.b64encode(hashlib.sha256(b'Tags("PumpOn").Write(true);').digest()).decode(
                "ascii"
            )
            self.assertEqual(items["StartPump"]["buttonScript"], expected_hash)
            bad = dict(interactions[0], binding=dict(tag="UnknownTag", readOnly=False))
            code, rejected = call("apply", dict(request, expected=read["screen"], changes=[bad]))
            self.assertNotEqual(code, 0)
            self.assertIn("tag missing or ambiguous", rejected["error"])
            self.assertEqual(log.read_text().splitlines(), ["commit", "rollback", "commit", "rollback"])
