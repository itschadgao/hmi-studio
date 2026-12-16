import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.editor_context import create_router
from backend.project_delete import project_paths
from backend.samples import pump_project
from backend.storage import Store


class EditorContextTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.local, self.external = Store(root / "local"), Store(root / "external")
        self.project = self.external.save(pump_project(), create=True)
        app = FastAPI()
        app.include_router(create_router(lambda: self.external, self.external.load,
                                        {"local": self.local, "a" * 32: self.external}.__getitem__))
        self.client = TestClient(app)

    def test_context_reads_and_clears_the_active_workspace_selection(self):
        selected = self.project.pages[0].controls[0].id
        body = {"workspaceId": "a" * 32, "projectId": self.project.id,
                "pageId": self.project.pages[0].id, "revision": self.project.revision,
                "selection": [selected], "dirty": True}
        self.assertIsNone(self.client.get("/api/editor-context/latest").json())
        self.assertEqual(self.client.put("/api/editor-context/current", json=body).status_code, 200)
        self.assertEqual(self.client.get("/api/editor-context/latest").json(), body)
        failed = self.client.put("/api/editor-context/current", json={**body, "workspaceId": "local"})
        self.assertEqual(failed.status_code, 404)
        self.assertEqual(self.client.get("/api/editor-context/latest").json(), body)
        self.assertEqual(self.client.put("/api/editor-context/current", json=None).status_code, 200)
        self.assertIsNone(self.client.get("/api/editor-context/latest").json())

    def test_current_selection_writer_is_available_in_desktop_mode(self):
        app = FastAPI()
        app.include_router(create_router(lambda: self.external, self.external.load))
        client = TestClient(app)
        self.assertEqual(client.put("/api/editor-context/current", json=None).status_code, 404)
        self.assertIsNone(client.get("/api/editor-context/latest").json())

    def test_existing_intent_files_keep_their_data_format(self):
        url = f"/api/projects/{self.project.id}/intent"
        body = {"intent": {"title": "泵站", "equipment": []}, "platform": "mcgs",
                "style": "dark", "pages": ["overview"]}
        path = self.external.root / "intents" / f"{self.project.id}.json"
        self.assertIsNone(self.client.get(url).json())
        self.assertEqual(self.client.put(url, json=body).status_code, 200)
        self.assertEqual(self.client.get(url).json()["intent"], body["intent"])
        self.assertIn(path, project_paths(self.external, self.project.id))
