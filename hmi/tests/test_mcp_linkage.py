"""An agent may only queue linkage commands after the operator granted it, and only the window can run them."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import mcp_linkage, workbench_context
from tests.test_plc_writes import RoutedClient, with_mcp

BASE = "/api/workbench-context"
PATH = BASE + "/linkage"
WINDOW = {"x-hmistudio-window": "1"}
MCP = {"x-hmistudio-mcp": "1"}
WINDOW_ID = "a" * 32
VARIABLE = "1" * 12
STATION = "2" * 12


class LinkageClient(RoutedClient):
    def request(self, path, method="GET", body=None, timeout=None):
        return self.reply(self.client.request(method, "/api" + path, json=body, headers=MCP))


class LinkageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(mcp_linkage, "DATA_ROOT", self.root))
        app = FastAPI()
        app.include_router(workbench_context.create_router())
        self.client = self.enterContext(TestClient(app))
        self.routed = LinkageClient(self.client)
        self.pool = self.enterContext(ThreadPoolExecutor(2))

    def publish(self, workspace="local"):
        self.client.put(BASE + "/current", headers=WINDOW, json={
            "module": "projects", "workspaceId": workspace, "navigationWindow": WINDOW_ID,
            "navigationRevision": "b" * 32}).raise_for_status()

    def allow(self, allowed=True):
        reply = self.client.put(PATH + "/access", headers=WINDOW, json={"allowed": allowed})
        self.assertEqual(reply.json(), {"allowed": allowed})

    def submit(self, op="status", **fields):
        return self.client.post(PATH, headers=MCP, json={"op": op, "workspaceId": "local", **fields})

    def claim(self, window=WINDOW_ID):
        return self.client.post(PATH + "/claim", headers=WINDOW, json={"window": window}).json()["command"]

    def complete(self, ident, **fields):
        return self.client.post(f"{PATH}/{ident}/complete", headers=WINDOW, json={"window": WINDOW_ID, "ok": True, **fields})

    def answer(self, **fields):
        """Play the window for one command."""
        command = self.claim()
        self.complete(command["id"], **fields).raise_for_status()
        return command

    def test_only_the_window_grants_access_and_damaged_grants_are_refused(self):
        self.publish()
        self.assertEqual(self.client.put(PATH + "/access", headers=MCP, json={"allowed": True}).status_code, 403)
        self.assertEqual(self.client.put(PATH + "/access", headers=WINDOW, json={"allowed": 1}).status_code, 422)
        self.assertFalse(self.submit().json()["allowed"])
        self.assertEqual(self.submit("share").status_code, 403)
        self.allow()
        self.assertTrue(self.client.get(PATH + "/access", headers=WINDOW).json()["allowed"])
        (self.root / "agent-access.json").write_text("[1", encoding="utf-8")
        self.assertEqual(self.submit("start_line").status_code, 403)
        self.assertEqual(self.client.post(PATH, headers=WINDOW, json={"op": "status", "workspaceId": "local"}).status_code, 403)
        self.assertEqual(self.client.post(PATH + "/claim", headers=MCP, json={"window": WINDOW_ID}).status_code, 403)

    def test_requires_the_right_project_and_a_responding_window(self):
        self.allow()
        self.assertEqual(self.submit().status_code, 422)
        self.publish("c" * 32)
        self.assertIn("hmi_navigate_workbench", self.submit().json()["detail"])
        self.publish()
        with patch.object(mcp_linkage, "PICKUP", 0.05):
            self.assertIn("没有响应", self.submit().json()["detail"])
        with patch.object(mcp_linkage, "CLAIM_WAIT", 0):
            self.assertIsNone(self.claim())

    def test_result_returns_to_the_agent_and_codes_are_withheld(self):
        self.allow()
        self.publish()
        window = self.pool.submit(self.answer, result={"share": None})
        self.assertEqual(self.submit().json(), {"allowed": True, "share": None})
        self.assertEqual(window.result(5)["op"], "status")
        code = "LS4-" + "f" * 32
        self.pool.submit(self.answer, result={"value": code})
        leaked = self.submit("share")
        self.assertEqual(leaked.status_code, 422)
        self.assertNotIn(code, leaked.text)
        self.pool.submit(self.answer, ok=False, message="失败 " + code)
        failed = self.submit("share")
        self.assertEqual(failed.json()["detail"], "失败 [已隐藏]")
        self.assertEqual(self.complete("d" * 32).status_code, 409)

    def test_a_withdrawn_grant_stops_a_queued_command(self):
        self.allow()
        self.publish()
        with patch.object(mcp_linkage, "PICKUP", 0.5), patch.object(mcp_linkage, "CLAIM_WAIT", 0.1):
            pending = self.pool.submit(self.submit, "start_line")
            while self.submit().status_code != 422:
                pass
            self.allow(False)
            self.assertIsNone(self.claim())
            self.assertEqual(pending.result(5).status_code, 422)

    @with_mcp
    async def test_tools_translate_actions_for_the_window(self):
        self.allow()
        self.publish()
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools["hmi_linkage_status"].annotations.read_only_hint)
        cases = (
            ({"action": "pause"}, {"op": "pause"}),
            ({"action": "force", "variable_id": VARIABLE, "value": False}, {"op": "force", "id": VARIABLE, "value": False}),
            ({"action": "release", "variable_id": VARIABLE}, {"op": "force", "id": VARIABLE, "value": None}),
            ({"action": "inject_fault", "station_id": STATION, "fault_id": "jam"}, {"op": "fault", "station": STATION, "faultId": "jam"}),
            ({"action": "clear_fault", "station_id": STATION}, {"op": "fault", "station": STATION, "faultId": ""}),
            ({"action": "set_breakpoint", "variable_id": VARIABLE, "test": "gte", "value": 3},
             {"op": "breakpoint", "point": {"id": VARIABLE, "test": "gte", "value": 3}}),
            ({"action": "clear_breakpoint"}, {"op": "breakpoint", "point": None}),
        )
        for args, expected in cases:
            window = self.pool.submit(self.answer, result={})
            result = await self.mcp.call_tool("hmi_control_line", {"workspace_id": "local", **args})
            self.assertFalse(result.is_error, result.content)
            self.assertEqual(window.result(5)["control"], expected)
        for args in ({"action": "force", "variable_id": VARIABLE}, {"action": "force", "value": 1},
                     {"action": "inject_fault", "station_id": STATION}, {"action": "pause", "value": 1},
                     {"action": "set_breakpoint", "variable_id": VARIABLE, "test": "gte"}):
            self.assertTrue((await self.mcp.call_tool("hmi_control_line", {"workspace_id": "local", **args})).is_error, args)
        refused = await self.mcp.call_tool("hmi_control_line", {"workspace_id": "local", "action": "inject_fault", "station_id": STATION})
        self.assertIn("还没有配置故障", str(refused.content))


if __name__ == "__main__":
    unittest.main()
