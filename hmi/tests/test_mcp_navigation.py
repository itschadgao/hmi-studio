"""MCP navigation only dispatches bounded commands to a matching live window."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import mcp_navigation, workbench_context
from backend.workspaces import WorkspaceCatalog
from tests.test_plc_writes import RoutedClient, with_mcp

BASE = "/api/workbench-context"
PATH = BASE + "/navigation"
WINDOW = {"x-hmistudio-window": "1"}
MCP = {"x-hmistudio-mcp": "1"}
WINDOW_ID = "a" * 32
REVISION = "b" * 32


class NavigationClient(RoutedClient):
    def request(self, path, method="GET", body=None):
        return self.reply(self.client.request(method, "/api" + path, json=body, headers=MCP))


class NavigationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.catalog = WorkspaceCatalog(self.root / "catalog")
        self.app = FastAPI()
        self.router = workbench_context.create_router(self.catalog)
        self.app.include_router(self.router)
        self.waiting = threading.Event()

        async def observe(scope, receive, send):
            request_read = False

            async def monitored_receive():
                nonlocal request_read
                if request_read and scope["type"] == "http" and scope["path"] == PATH + "/claim":
                    self.waiting.set()
                message = await receive()
                if message["type"] == "http.request" and not message.get("more_body"):
                    request_read = True
                return message

            await self.app(scope, monitored_receive, send)

        self.client = self.enterContext(TestClient(observe))
        self.routed = NavigationClient(self.client)

    def publish(self, **updates):
        self.client.put(BASE + "/current", headers=WINDOW, json={
            "module": "projects", "workspaceId": "local", "navigationWindow": WINDOW_ID,
            "navigationRevision": REVISION, **updates,
        }).raise_for_status()

    def submit(self, **updates):
        return self.client.post(PATH, headers=MCP, json={"target": "variables", **updates})

    def claim(self, window=WINDOW_ID):
        return self.client.post(PATH + "/claim", headers=WINDOW, json={"window": window}).json()["command"]

    def status(self, ident):
        return self.client.get(PATH + "/" + ident, headers=MCP).json()

    def complete(self, ident, code="opened", window=WINDOW_ID):
        return self.client.post(f"{PATH}/{ident}/complete", headers=WINDOW, json={"window": window, "code": code})

    def test_agent_writes_release_the_waiting_window(self):
        def claim(**body):
            return self.client.post(PATH + "/claim", headers=WINDOW, json={"window": WINDOW_ID, **body}).json()
        self.router.agent_wrote()
        self.assertEqual(claim(seen=0), {"command": None, "writes": 1})
        with patch.object(mcp_navigation, "CLAIM_WAIT", .05):
            self.assertEqual(claim(seen=1), {"command": None, "writes": 1})

    def test_navigation_requires_authorized_roles_and_rejects_unstable_context(self):
        self.assertEqual(self.submit().json()["code"], "no_window")
        self.assertEqual(self.client.post(PATH, headers=WINDOW, json={"target": "variables"}).status_code, 403)
        self.assertEqual(self.client.post(PATH + "/claim", headers=MCP, json={"window": WINDOW_ID}).status_code, 403)
        for fields, reason in (
            ({"dirty": True}, "dirty"), ({"running": True}, "running"), ({"busy": True}, "busy"),
            ({"busy": True, "dialogOpen": True}, "dialog"),
            ({"module": "editor", "dirty": True}, "dirty"), ({"module": "plc-cam"}, "unsafe_view"),
            ({"workspaceId": "unassigned"}, "unavailable_workspace"),
        ):
            self.publish(**fields)
            self.assertEqual(self.submit().json()["code"], reason)
        self.publish()
        self.assertNotIn("navigationWindow", self.client.get(BASE + "/latest").json())
        self.assertEqual(self.submit(target="command").status_code, 422)
        self.assertEqual(self.submit(target="hmi", objectId="a" * 12).status_code, 422)
        self.assertEqual(self.submit(target="plc", objectId="../project").status_code, 422)
        self.assertEqual(self.submit(target="devices", objectId="a" * 12).status_code, 422)
        self.assertEqual(self.submit(workspaceId="f" * 32).json()["code"], "unavailable_workspace")
        self.assertEqual(self.submit(path="D:/outside").status_code, 422)

    def test_a_clean_canvas_or_plc_page_can_be_left(self):
        for fields in ({"module": "editor", "hmiProjectId": "e" * 32}, {"plcDetailOpen": True, "plcProjectId": "e" * 12}):
            with self.subTest(fields=fields):
                self.publish(**fields)
                command = self.submit(target="overview").json()
                self.assertEqual(command["status"], "queued")
                self.assertEqual(self.claim()["id"], command["id"])
                self.complete(command["id"]).raise_for_status()

    def test_claim_is_one_shot_and_bound_to_window_revision_and_deadline(self):
        self.publish()
        first = self.submit().json()
        self.assertEqual(self.submit().status_code, 409)
        self.assertIsNone(self.claim(window="c" * 32))
        claimed = self.claim()
        self.assertEqual((claimed["id"], claimed["revision"], claimed["status"]), (first["id"], REVISION, "claimed"))
        self.assertIsNone(self.claim())
        self.assertEqual(self.complete(first["id"], window="c" * 32).status_code, 409)
        self.assertEqual(self.client.get(PATH + "/" + first["id"], headers=WINDOW).status_code, 403)
        self.complete(first["id"]).raise_for_status()
        self.assertEqual(self.complete(first["id"]).status_code, 409)
        self.assertEqual(self.status(first["id"])["status"], "opened")

        moved = self.submit().json()
        self.publish(navigationRevision="d" * 32)
        self.assertIsNone(self.claim())
        self.assertEqual(self.status(moved["id"])["code"], "context_changed")
        with patch.object(mcp_navigation, "COMMAND_TTL", -1), patch.object(mcp_navigation, "CLAIM_WAIT", 0):
            expired = self.submit().json()
            self.assertIsNone(self.claim())
            self.assertEqual(self.status(expired["id"])["status"], "expired")

    def test_places_inside_an_object_are_checked_and_delivered(self):
        self.publish()
        for target, ident, place in (("hmi", "0" * 32, "page-1"), ("plc", "0" * 12, "io.points.json"), ("plc", "0" * 12, "#devices"),
                                     ("sequence", "0" * 12, "s10"), ("simulation", "0" * 12, "report")):
            with self.subTest(place=place):
                command = self.submit(target=target, objectId=ident, place=place).json()
                self.assertEqual(command["status"], "queued", command)
                self.assertEqual(self.claim()["place"], place)
                self.complete(command["id"], "unavailable_place").raise_for_status()
                self.assertEqual(self.status(command["id"])["code"], "unavailable_place")
        for target, ident, place in (("plc", "0" * 12, "../x.points.json"), ("simulation", "0" * 12, "secret"), ("overview", None, "page-1")):
            with self.subTest(place=place):
                self.assertEqual(self.submit(target=target, objectId=ident, place=place).status_code, 422)

    def test_waiting_window_receives_submitted_command(self):
        self.publish()
        with ThreadPoolExecutor(1) as executor, patch.object(mcp_navigation, "CLAIM_WAIT", 3):
            attempt = executor.submit(self.claim)
            self.assertTrue(self.waiting.wait(2))
            item = self.submit().json()
            self.assertEqual(attempt.result(timeout=4)["id"], item["id"])

    @with_mcp
    async def test_sdk_reaches_registered_destination_and_reads_its_receipt(self):
        self.publish()
        target = self.root / "destination"
        target.mkdir()
        workspace = self.catalog.register(target, True)
        workspace_id = workspace["id"]
        result = await self.mcp.call_tool("hmi_navigate_workbench", {
            "target": "hmi", "workspace_id": workspace_id, "object_id": "0" * 32,
        })
        self.assertFalse(result.is_error, result.content)
        ticket = result.structured_content
        self.assertEqual(ticket["status"], "queued")
        self.assertEqual(self.claim()["workspaceId"], workspace_id)
        self.complete(ticket["id"], "unavailable_object").raise_for_status()
        result = await self.mcp.call_tool("hmi_get_workbench_navigation", {"navigation_id": ticket["id"]})
        self.assertFalse(result.is_error, result.content)
        self.assertEqual(result.structured_content["code"], "unavailable_object")
