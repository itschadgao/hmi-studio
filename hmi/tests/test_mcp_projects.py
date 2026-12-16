import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from mcp import Client
from backend import app as module, plc, agent_history
from backend.hmi_client import HmiClient
from backend.mcp_server import build_server
from backend.samples import pump_project
from backend.storage import Store, atomic_json
from backend.workbench_context import Frame


class AgentProjectTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.store = Store(self.root)
        self.project = self.store.save(pump_project(), create=True)
        self.store.on_saved = Mock()
        self.enterContext(patch.object(module, "PROXY_TOKEN", "proxy"))
        self.enterContext(patch.object(module, "store", self.store))
        self.enterContext(patch.object(plc, "PLC_ROOT", self.root / "plc"))
        self.enterContext(patch.dict(os.environ, HMI_STUDIO_INSTANCE="instance"))
        self.frame = Frame(workspaceId="local", module="projects")
        self.enterContext(patch.object(module.workbench_router, "agent_focus", lambda: (self.frame, "")))
        headers = {"x-hmistudio-proxy":"proxy", "x-hmistudio-mcp":"1", "x-hmistudio-instance":"instance"}
        self.client = TestClient(module.app, headers=headers)
        self.addCleanup(self.client.close)
        self.endpoint = "/api/agent/projects/" + self.project.id + "/commit?workspaceId=local"
        self.history = "/api/agent/history?workspaceId=local&kind=hmi&identity=" + self.project.id
        self.patch = {"revision": 1, "edits": [{"target":"project", "fields":{"name":"Agent 模组"}}]}

    def submit(self, status=200, **settings):
        response = self.client.post(self.endpoint, json={**self.patch, "dry_run":False, **settings})
        self.assertEqual(response.status_code, status, response.text[:480])
        return response.json()

    def test_preview_revision_snapshot_no_native_callbacks_and_restore(self):
        page = self.project.pages[0]
        self.patch["edits"].append({"target":"control","page":page.id,"id":page.controls[0].id,
                                     "fields":{"name":"运行提示"}})
        self.assertFalse(self.submit(dry_run=True)["saved"])
        self.assertFalse((self.root / "plc").exists())
        result = self.submit()
        self.assertEqual(result["revision"], 2)
        self.assertEqual(self.store.load(self.project.id).pages[0].controls[0].name, "运行提示")
        self.submit(409)
        self.assertEqual(self.client.get(self.history).json()["items"][0]["id"], result["historyId"])
        read = self.client.get(self.history + "&entry=" + result["historyId"]).json()
        self.assertEqual(read["payload"]["name"], self.project.name)
        restored = self.submit(edits=None, revision=2, historyId=result["historyId"])
        self.assertEqual(restored["revision"], 3)
        self.assertNotEqual(restored["historyId"], result["historyId"])
        self.assertEqual(self.store.load(self.project.id).name, self.project.name)
        self.store.on_saved.assert_not_called()

    def test_guard_and_batch_atomicity(self):
        for field in ["dirty", "running", "busy"]:
            with self.subTest(field=field), patch.object(self.frame, field, True):
                self.submit(409)
        with patch.object(self.frame, "workspaceId", "b"*32):
            self.submit(409)
        self.submit(422, edits=self.patch["edits"] + [{"target":"page", "id":"unknown", "fields":{"name":"x"}}])
        self.submit(422, edits=[{"target":"project","fields":{"variables":[]}}])
        with patch.object(agent_history, "atomic_json", side_effect=OSError):
            self.submit(409)
        with patch.object(module, "native_status_for", return_value={"state":"connected"}):
            self.submit(409)
        atomic_json(self.root/"ai-edits"/(self.project.id+".json"), {"mode":"preview"})
        self.submit(409)
        self.assertEqual(self.store.load(self.project.id).revision, 1)

    def test_no_implicit_deletion_or_cross_workspace_restore(self):
        raw = self.project.model_dump()
        raw["pages"][0]["controls"].pop()
        self.submit(409, edits=None, project=raw)
        self.submit(404, edits=None, historyId="c"*32)
        self.assertEqual(self.client.get(self.history, headers={"x-hmistudio-mcp":"0"}).status_code,403)
        self.assertEqual(self.client.get(self.history, headers={"origin":"http://localhost"}).status_code,403)
        self.assertEqual(self.client.get(self.history+"&workspaceId=local").status_code,400)
        self.assertEqual(self.store.load(self.project.id).revision,1)

    def test_large_history_chunks(self):
        payload = {"data":"数据"*62000}
        ident = agent_history.archive("local", "hmi", self.project.id, payload)
        path = self.history + "&entry=" + ident
        data = self.client.get(path).json()
        self.assertEqual(data["parts"],2)
        self.assertEqual(json.loads(data["jsonText"] + self.client.get(path+"&part=1").json()["jsonText"]),payload)


class AgentDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_catalog_matches_real_tools_and_workflows(self):
        async with Client(build_server(HmiClient(standalone=True))) as client:
            tools = {tool.name for tool in (await client.list_tools()).tools}
            guide = (await client.call_tool("hmi_automation_guide")).structured_content
            self.assertEqual(tools, set(guide["tools"]))
            for workflow in guide["workflows"].values():
                self.assertLessEqual(set(workflow), tools)
