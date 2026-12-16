import tempfile
import unittest
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from backend.ai_edits import create_router
from backend.samples import pump_project
from backend.storage import Store


class AiEditTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name))
        self.project = self.store.save(pump_project(), create=True)

        def load(ident):
            return self.store.load(ident)

        def save(ident, project):
            if load(ident).revision != project.revision:
                raise HTTPException(409, "conflict")
            return self.store.save(project)

        app = FastAPI()
        app.include_router(create_router(lambda: self.store, load, lambda project: None, save))
        self.client = TestClient(app)
        self.base = "/api/projects/" + self.project.id + "/ai-edit"

    def tearDown(self):
        self.temp.cleanup()

    def test_preview_apply_and_conflict(self):
        self.assertEqual(self.client.get(self.base).json()["mode"], "direct")
        self.client.put(self.base + "/mode", json={"mode": "preview"})
        changed = self.project.model_dump()
        changed["name"] = "changed"
        self.assertEqual(self.client.put(self.base + "/draft", json={"project": changed}).status_code, 200)
        self.assertNotEqual(self.store.load(self.project.id).name, "changed")
        self.assertEqual(
            self.client.post(
                self.base + "/apply",
                params={"proposalId": self.client.get(self.base).json()["draft"]["proposalId"]},
            ).status_code,
            200,
        )
        self.assertEqual(self.store.load(self.project.id).name, "changed")
        current = self.store.load(self.project.id)
        self.client.put(self.base + "/draft", json={"project": current.model_dump()})
        self.store.save(current)
        self.assertEqual(
            self.client.post(
                self.base + "/apply",
                params={"proposalId": self.client.get(self.base).json()["draft"]["proposalId"]},
            ).status_code,
            409,
        )
        self.assertIsNotNone(self.client.get(self.base).json()["draft"])
        self.client.delete(
            self.base + "/draft",
            params={"proposalId": self.client.get(self.base).json()["draft"]["proposalId"]},
        )
        self.assertIsNone(self.client.get(self.base).json()["draft"])

    def test_stale_proposal_cannot_replace_apply_or_discard(self):
        payload = {"project": self.project.model_dump()}
        first = self.client.put(self.base + "/draft", json=payload).json()
        self.assertEqual(self.client.put(self.base + "/draft", json=payload).status_code, 409)
        payload["proposalId"] = first["proposalId"]
        second = self.client.put(self.base + "/draft", json=payload).json()
        stale = {"proposalId": first["proposalId"]}
        self.assertEqual(self.client.post(self.base + "/apply", params=stale).status_code, 409)
        self.assertEqual(self.client.delete(self.base + "/draft", params=stale).status_code, 409)
        self.assertEqual(self.client.get(self.base).json()["draft"]["proposalId"], second["proposalId"])
        self.assertEqual(
            self.client.post(self.base + "/apply", params={"proposalId": second["proposalId"]}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(self.base + "/apply", params={"proposalId": second["proposalId"]}).status_code,
            404,
        )
