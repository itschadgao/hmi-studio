"""Shared customer folder, read-only overview and guarded PM requests."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import plc, samples, sequences, vsims, pm_link
from backend.storage import atomic_json
from backend.workspaces import WorkspaceCatalog
from tests.test_assemblies import WINDOW
from tests.test_plc_insight import SAMPLE_A
from tests.test_plc_vsims import CONFIG, SEQ, fake_report


class CustomerWorkspaceTests(unittest.TestCase):
    def setUp(self):
        area = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict("os.environ", HMI_STUDIO_INSTANCE="trial"))
        self.root = Path(area) / "客户一"
        self.directory = self.root / "hmi"
        self.directory.mkdir(parents=True)
        index = WorkspaceCatalog(Path(area) / "local")
        self.workspace = index.register(self.directory, None)["id"]
        self.store = index.get_store(self.workspace)
        self.enterContext(patch.object(plc, "PLC_ROOT", index.data / "plc"))
        self.enterContext(patch.object(plc, "store_root", lambda: self.store.root))
        self.enterContext(patch.object(plc, "_configured", None))
        app = FastAPI()
        app.include_router(plc.router)
        app.include_router(pm_link.create_router(index))
        self.client = self.enterContext(TestClient(app))
        self.pid = self.client.post("/api/plc/projects", json={"name": "送料", "platform": "tia"}).json()["id"]
        self.screen = self.store.save(samples.pump_project(), create=True)
        self.meta = dict(project_id="a"*32, name="输送线", schema=1, components=["hmi","plc"])
        atomic_json(self.root / "pm/project.json", self.meta)
        self.identity = dict(workspaceId=self.workspace, projectId=self.meta["project_id"], linkId="b"*32)
        self.link = dict(**self.identity, version=1, workspacePath="hmi", plcIds=[self.pid], screenIds=[self.screen.id])
        self.file = self.directory / pm_link.LINK
        atomic_json(self.file, self.link)
        self.summary = self.directory / pm_link.SUMMARY
        self.url = "/api/pm/summary?workspaceId=" + self.workspace

    def export(self, **changes):
        return self.client.post(self.url, json={"linkId": self.link["linkId"], "vsimIds": [], "confirmed": True, **changes}, headers=WINDOW)

    def test_snapshot_minimum_data_explicit_simulations_and_backup(self):
        base = "/api/plc/projects/" + self.pid
        source = self.client.post(base + "/sources", params={"name": SAMPLE_A.name}, content=SAMPLE_A.read_bytes()).json()
        self.client.post(base + "/workfiles", json={k: source[k] for k in ("source", "mapping")}).raise_for_status()
        seq = sequences.create_sequence(sequences.Sequence.model_validate(SEQ))
        vsim = vsims.create_vsim({**CONFIG, "sequenceId": seq["id"]})
        other = vsims.create_vsim({**CONFIG, "sequenceId": seq["id"], "name": "其他客户"})
        preview = self.client.get(self.url, headers=WINDOW).json()
        self.assertEqual(preview["plcs"][0]["id"], self.pid)
        self.assertEqual(len(preview["simulations"]), 2)
        self.export(vsimIds=[vsim["id"]]).raise_for_status()
        first = self.summary.read_bytes()
        data = json.loads(first)
        self.assertEqual(data["simulations"][0]["state"], "missing")
        self.assertTrue(data["simulations"][0]["retest"])
        self.assertEqual(data["plcs"][0]["open"], 65)
        self.assertNotIn(other["id"], str(data))
        self.assertNotIn(str(self.directory), str(data))
        self.assertNotIn("pages", data["screens"][0])
        report = vsims.Report.model_validate({**fake_report(seq["id"]), "configUpdatedAt": vsim["updatedAt"],
                                              "sequenceUpdatedAt": seq["updated_at"]})
        vsims.write_report(vsim["id"], report)
        self.export(vsimIds=[vsim["id"]]).raise_for_status()
        new = json.loads(self.summary.read_bytes())
        self.assertFalse(new["simulations"][0]["retest"])
        self.assertEqual(next(self.root.glob("backup/*/hmi/HMIStudio.summary.json")).read_bytes(), first)

    def test_no_client_writes_no_unconfirmed_export_or_wrong_project(self):
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.assertEqual(self.client.post(self.url, json={"linkId": "b"*32, "vsimIds": [], "confirmed": True}).status_code, 403)
        self.assertEqual(self.export(confirmed=False).status_code, 422)
        self.assertEqual(self.export(linkId="e"*32).status_code, 409)
        self.assertEqual(self.export(vsimIds=["../invalid"]).status_code, 422)
        atomic_json(self.root / "pm/project.json", {**self.meta, "project_id": "e"*32})
        self.assertEqual(self.export().status_code, 409)
        self.assertFalse(self.summary.exists())

    def test_acceptance_revalidates_and_cancel_does_not_register(self):
        body = dict(**self.identity, path=str(self.directory))
        headers = {"x-hmistudio-instance": "trial"}
        url = "/api/pm/open"
        self.assertEqual(self.client.post(url, json=body).status_code, 403)
        for field, value in (("workspaceId", "9"*32), ("linkId", "d"*32), ("path", str(self.root))):
            self.assertIn(self.client.post(url, json={**body, field: value}, headers=headers).status_code, (404,409))
        self.assertEqual(self.client.get("/api/pm/pending").status_code, 403)
        self.assertIsNone(self.client.get("/api/pm/pending", headers=WINDOW).json())
        for action in ("cancel", "accept", "expired", "relinked"):
            self.client.post(url, json=body, headers=headers).raise_for_status()
            token = self.client.get("/api/pm/pending", headers=WINDOW).json()["token"]
            decide = "/api/pm/decision/" + token + "?accept=" + ("false" if action == "cancel" else "true")
            self.assertEqual(self.client.post(decide).status_code, 403)
            if action == "expired":
                with patch.object(pm_link.time, "monotonic", return_value=10**12):
                    self.assertEqual(self.client.post(decide, headers=WINDOW).status_code, 409)
                continue
            if action == "relinked":
                atomic_json(self.file, {**self.link, "linkId": "f"*32})
                self.assertEqual(self.client.post(decide, headers=WINDOW).status_code, 409)
                continue
            result = self.client.post(decide, headers=WINDOW)
            self.assertEqual(result.json(), None if action == "cancel" else {"workspaceId": self.workspace})
            self.assertEqual(self.client.post(decide, headers=WINDOW).status_code, 409)
