"""Window snapshots and MCP read-only commissioning review."""
import unittest
from unittest.mock import patch

from backend import assemblies, workbench_context
from tests.test_assemblies import URL, WINDOW, component
from tests.test_plc_vsims import RouteFixture, fake_report
from tests.test_plc_writes import with_mcp

BASE = "/api/workbench-context"
MOTOR = component("servo", kind="servo", name="伺服", stroke=720)
SLIDE = component("slide", kind="slide", name="直线模组", joint="translate", source="servo", ratio=-10)


def probe(ident, **params):
    fields = dict(kind="photo", target="slide", items=False, axis="X", offset=[0, 0, 0],
                  range=240, width=30, height=30, delay=20, normallyClosed=False, input="X_FeedAtPick",
                  analog="", replace=False, count=2048, measure="position")
    return component(ident, name=ident, kind="sensor", joint="fixed", probe={**fields, **params})


class WorkbenchTests(RouteFixture, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        super().setUp()
        self.client.app.include_router(assemblies.router)
        self.client.app.include_router(workbench_context.create_router())
        self.vid = self._create()
        self.body = {"module": "plc-vsim", "workspaceId": "local", "tab": "assembly", "vsimId": self.vid,
                     "sequenceId": self.sid, "selectedPartId": "slide", "dirty": True,
                     "layout": {"name": "传动调试", "parts": [MOTOR, SLIDE]}}

    def publish(self, **fields):
        res = self.client.put(BASE + "/current", json={**self.body, **fields}, headers=WINDOW)
        self.assertEqual(res.status_code, 200, res.text)

    async def call(self, name, **params):
        result = await self.mcp.call_tool(name, params)
        self.assertFalse(result.is_error, result.content)
        return result.structured_content

    def test_project_simulation_inventory_suggests_only_scoped_tools(self):
        for wid in ("local", "a" * 32, "unassigned"):
            data = dict(module="projects", workspaceId=wid, managementOpen=True, projectPage="simulation")
            self.client.put(BASE + "/current", headers=WINDOW, json=data).raise_for_status()
            context = self.client.get(BASE + "/latest").json()
            self.assertEqual(context["workspaceId"], wid)
            self.assertEqual(context["next"][:2], [] if wid == "unassigned" else ["plc_list_vsims", "plc_list_assemblies"])

    def test_window_only_and_expiry(self):
        url = BASE + "/current"
        self.assertFalse(self.client.get(BASE + "/latest").json()["bound"])
        self.assertEqual(self.client.put(url, json=self.body).status_code, 403)
        for change in ({"path": "unexpected"}, {"tab": "3d"}, {"vsimId": "../outside"},
                       {"layout": {"name": "cycle", "parts": [dict(MOTOR, source="servo")]}}):
            self.assertEqual(self.client.put(url, headers=WINDOW, json={**self.body, **change}).status_code, 422)
        self.publish()
        with patch.object(workbench_context, "TTL", -1):
            expired = self.client.get(BASE + "/latest").json()
            self.assertFalse(expired["bound"])
            self.assertTrue(expired["stale"])
            self.assertNotIn("selectedPart", expired)
            self.assertEqual(self.client.get(BASE + "/assembly").status_code, 404)
            self.assertEqual(self.client.get(BASE + "/review").status_code, 404)
            self.assertEqual(self.client.get(BASE + "/review?vsim=" + self.vid).status_code, 200)
        self.publish()
        self.client.put(url, headers=WINDOW, json={"module": "tools", "workspaceId": "local", "tab": "scale"}).raise_for_status()
        self.assertNotIn("assembly", self.client.get(BASE + "/latest").json())
        self.assertEqual(self.client.get(BASE + "/assembly").status_code, 404)

    @with_mcp
    async def test_window_draft_distinct_from_saved_and_transmission(self):
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        for name in ("plc_list_assemblies", "plc_get_assembly", "hmi_get_workbench_context", "plc_review_vsim"):
            self.assertTrue(tools[name].annotations.read_only_hint)
        prompt = await self.mcp.get_prompt("plc_commissioning_review", {})
        self.assertIn("plc_get_assembly", prompt.messages[0].content.text)
        saved = self.client.post(URL, json=self.body["layout"], headers=WINDOW).json()
        support = component("support", parent="servo", joint="fixed")
        self.publish(layout={**saved, "parts": [MOTOR, support, dict(SLIDE, parent="support", ratio=15)]})
        context = await self.call("hmi_get_workbench_context")
        self.assertNotIn("layout", context)
        self.assertEqual(context["selectedPart"]["source"], "servo")
        self.assertFalse(context["assembly"]["saved"])
        listed = await self.call("plc_list_assemblies")
        self.assertEqual((listed["total"], listed["assemblies"][0]["stations"]), (1, []))
        draft = await self.call("plc_get_assembly", part="slide")
        self.assertEqual(draft["source"], "window")
        self.assertEqual(draft["parts"][0]["mountChain"], ["support", "servo"])
        self.assertEqual(draft["parts"][0]["amount"], 30)
        self.assertEqual(draft["check"]["issues"][0]["kind"], "rotating_mount")
        self.assertEqual((await self.call("plc_get_assembly", limit=1))["nextOffset"], 1)
        original = await self.call("plc_get_assembly", assembly=saved["id"], part="slide")
        self.assertEqual(original["parts"][0]["amount"], -20)
        self.assertFalse(original["check"]["issues"])
        for params in ({"assembly": "../bad"}, {"part": "none"}, {"offset": -1}, {"limit": 65}):
            self.assertTrue((await self.mcp.call_tool("plc_get_assembly", params)).is_error)
        self.assertTrue(all(method == "GET" for _, method in self.routed.calls))

    def test_input_type_duplicate_device_and_target(self):
        self.publish(layout={"name": "检测", "parts": [MOTOR, SLIDE, probe("one"),
                     probe("two", input="x_feedatpick", replace=True), probe("three", kind="encoder", analog="Y_FeedRun", input=""),
                     probe("four", target="", items=True, input="")]})
        data = self.client.get(BASE + "/assembly").json()
        self.assertTrue(data["sequenceCheck"])
        errors = {(i["part"], i["kind"]) for i in data["check"]["issues"]}
        self.assertTrue({("one", "input"), ("two", "input"), ("three", "input"), ("three", "encoder"),
                         ("four", "target"), ("four", "conveyor")} <= errors)
        self.publish(layout={"name": "替代", "parts": [MOTOR, SLIDE, probe("one", replace=True)]})
        self.assertEqual(self.client.get(BASE + "/assembly?part=one").json()["check"]["errors"], 0)

    @with_mcp
    async def test_review_step_feedback_and_report_revisions(self):
        self.publish()
        first = await self.call("plc_review_vsim")
        self.assertEqual(first["report"]["state"], "missing")
        self.assertTrue(first["window"]["dirty"])
        self.assertEqual(first["sequence"]["stepId"], "s10")
        inputs = [i for row in first["sequence"]["outgoing"] for i in row["inputs"]]
        self.assertEqual(next(i for i in inputs if i["name"] == "X_FeedAtPick")["writers"][0]["device"], "Feed")
        url = "/api/plc/vsims/" + self.vid
        report = fake_report(self.sid)
        self.client.post(url + "/report", json=report).raise_for_status()
        unknown = (await self.call("plc_review_vsim"))["report"]
        self.assertEqual(unknown["state"], "unknown")
        self.assertEqual(unknown["failedCount"], 0)
        self.assertEqual(unknown["faults"][0]["outcome"], "alarm")
        report["scenarios"][0]["passed"] = False
        report.update(configUpdatedAt=first["vsim"]["updatedAt"], sequenceUpdatedAt=first["sequence"]["updated_at"])
        self.client.post(url + "/report", json=report).raise_for_status()
        current = await self.call("plc_review_vsim", vsim=self.vid)
        self.assertEqual(current["report"]["state"], "current")
        self.assertEqual(current["sequence"]["stepId"], "s30")
        self.assertEqual(current["report"]["faults"][0]["issues"][0]["kind"], "timeout")
        self.assertEqual(current["report"]["coverage"]["missedSteps"]["ids"], ["s900"])
        self.assertEqual((await self.call("plc_review_vsim", step="s10"))["sequence"]["stepId"], "s10")
        self.client.post(url, json={**self.config, "name": "新版"}).raise_for_status()
        stale = await self.call("plc_review_vsim")
        self.assertEqual(stale["report"]["state"], "stale")
        self.assertEqual(stale["sequence"]["stepId"], "s10")
        self.assertTrue((await self.mcp.call_tool("plc_review_vsim", {"step": "missing"})).is_error)
        self.assertTrue((await self.mcp.call_tool("plc_review_vsim", {"vsim": "../bad"})).is_error)
