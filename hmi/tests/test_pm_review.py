"""PM selection and window must agree before any global commissioning evidence is read."""
import json
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import assemblies, io_checks, plc, pm_link, pm_review, sequences, vsims, workbench_context
from backend.storage import atomic_json
from backend.workspaces import WorkspaceCatalog
from tests import test_pm_link
from tests.test_assemblies import WINDOW, component
from tests.test_plc_insight import SAMPLE_A
from tests.test_plc_vsims import CONFIG, SEQ, fake_report
from tests.test_plc_writes import RoutedClient, with_mcp


class ProjectReview(unittest.IsolatedAsyncioTestCase):
    export = test_pm_link.CustomerWorkspaceTests.export

    def setUp(self):
        test_pm_link.CustomerWorkspaceTests.setUp(self)
        self.enterContext(plc.automation_scope(self.store.root))
        app = FastAPI()
        app.include_router(workbench_context.create_router(WorkspaceCatalog(self.root.parent / "local")))
        self.api = self.enterContext(TestClient(app))
        self.routed = RoutedClient(self.api)
        self.seq = sequences.create_sequence(sequences.Sequence.model_validate(SEQ))
        self.v = vsims.create_vsim({**CONFIG, "sequenceId": self.seq["id"]})
        self.vid = self.v["id"]

    def bind(self, **changes):
        self.api.put("/api/workbench-context/current", headers=WINDOW,
                     json={"workspaceId": self.workspace, "module": "projects", **changes}).raise_for_status()

    def args(self):
        return dict(targetWorkspace=self.workspace, projectId=self.identity["projectId"], linkId=self.link["linkId"],
                    scopeHash=pm_review.scope_hash(self.directory, pm_link.Link(**self.link),
                                                   self.summary.read_bytes() if self.summary.exists() else b""))

    def review(self, **changes):
        r = self.api.get("/api/workbench-context/pm-review", params={**self.args(), **changes})
        r.raise_for_status()
        return r.json()

    def test_gates_and_expiration_do_not_touch_other_customers(self):
        with patch.object(pm_link, "_resolve", side_effect=AssertionError):
            self.assertEqual(self.review()["status"], "unbound")
            self.bind(workspaceId="d"*32, vsimId=self.vid)
            self.assertNotIn(self.vid, str(self.review()))
            self.assertEqual(self.review()["status"], "mismatch")
            with patch.object(workbench_context, "TTL", -1):
                self.assertEqual(self.review()["status"], "unbound")
        self.bind()
        with patch.object(pm_link, "_sources", side_effect=AssertionError):
            for key in ["projectId", "linkId", "scopeHash"]:
                self.assertEqual(self.review(**{key: "c"*len(self.args()[key])})["status"], "changed")

    def test_io_samples_screen_refs_and_no_implicit_global_selection(self):
        self.bind(vsimId=self.vid)
        screen = self.store.root / "projects" / (self.screen.id + ".json")
        atomic_json(screen, {**json.loads(screen.read_bytes()), "plcProjects": [self.pid, "d"*12]})
        with patch.object(vsims, "get_vsim", side_effect=AssertionError):
            result = self.review()
        self.assertEqual(result["summaryState"], "absent")
        self.assertEqual(result["simulations"], [])
        self.assertEqual(result["screens"][0]["plcIds"], [self.pid])
        self.assertEqual(result["screens"][0]["outside"], 1)
        self.assertNotIn("d"*12, str(result))
        path = "/api/plc/projects/" + self.pid
        payload = self.client.post(path + "/sources", params={"name": SAMPLE_A.name}, content=SAMPLE_A.read_bytes()).json()
        work = self.client.post(path + "/workfiles", json={k: payload[k] for k in ("source","mapping")}).json()["workfile"]
        self.export().raise_for_status()
        points = [p for p in io_checks.rows(self.pid, work) if not p["spare"]]
        records = [io_checks.Record(key=p["key"], status=s) for p, s in zip(points, ["pass", "fail", "skip"])]
        io_checks.save_checks(self.pid, io_checks.ChecksBody(workfile=work, records=records))
        r = self.review()
        self.assertEqual(r["summaryState"], "stale")
        item = r["plcs"][0]
        self.assertEqual([item[k] for k in ("total", "fail", "skip", "open", "spare")], [65, 1, 1, 62, 2])
        self.assertEqual(item["samples"]["fail"][0]["address"], points[1]["address"])

    def test_expected_alarm_coverage_and_new_sequence_version(self):
        report = {**fake_report(self.seq["id"]), "configUpdatedAt": self.v["updatedAt"], "sequenceUpdatedAt": self.seq["updated_at"]}
        vsims.write_report(self.vid, vsims.Report.model_validate(report))
        self.export(vsimIds=[self.vid]).raise_for_status()
        self.bind(module="plc-vsim", vsimId=self.vid, sequenceId=self.seq["id"], stepId="s10", dirty=True)
        first = self.summary.read_bytes()
        r = self.review()
        self.assertEqual(r["summaryState"], "current")
        sim = r["simulations"][0]
        self.assertEqual((sim["state"], sim["expectedAlarms"], sim["failed"], sim["missedSteps"]), ("current", 1, 0, 1))
        self.assertTrue(sim["window"]["dirty"])
        self.assertTrue(sim["outgoing"])
        atomic_json(sequences.sequences_dir() / (self.seq["id"] + ".json"), {**self.seq, "updated_at": "new"})
        r = self.review()
        self.assertEqual(r["summaryState"], "stale")
        self.assertEqual(r["simulations"][0]["state"], "stale")
        self.assertTrue(r["simulations"][0]["retest"])
        self.assertEqual(first, self.summary.read_bytes())

    def test_report_missing_versions_and_failed_alarm(self):
        self.bind()
        report = fake_report(self.seq["id"])
        report["scenarios"][0]["passed"] = False
        vsims.write_report(self.vid, vsims.Report.model_validate(report))
        self.export(vsimIds=[self.vid]).raise_for_status()
        sim = self.review()["simulations"][0]
        self.assertEqual((sim["state"], sim["expectedAlarms"], sim["failed"], sim["retest"]), ("unknown", 0, 1, True))

    def test_relinked_sequence_and_invalid_summary(self):
        self.export(vsimIds=[self.vid]).raise_for_status()
        self.bind()
        before = self.args()
        atomic_json(vsims.vsims_dir() / self.vid / "vsim.json", {**self.v, "sequenceId": "f"*12})
        with patch.object(vsims, "_sequence", side_effect=AssertionError):
            self.assertEqual(self.review()["simulations"][0]["state"], "relinked")
        atomic_json(self.summary, {**json.loads(self.summary.read_bytes()), "projectId": "c"*32})
        with patch.object(vsims, "get_vsim", side_effect=AssertionError):
            self.assertEqual(self.review()["status"], "changed")
            self.assertEqual(self.review(**before)["status"], "changed")

    def test_only_review_selected_design_keep_draft_distinct(self):
        aid = "c"*12
        doc = dict(id=aid, revision="v1", name="转台", parts=[component("turn")])
        path = assemblies.root() / (aid + ".json")
        atomic_json(path, doc)
        with patch.object(pm_link, "assembly_id", return_value=aid):
            self.export(vsimIds=[self.vid]).raise_for_status()
            self.bind(module="plc-vsim", tab="assembly", vsimId=self.vid, sequenceId=self.seq["id"],
                      dirty=True, layout={**doc, "parts": []})
            atomic_json(path, {**doc, "revision": "v2"})
            design = self.review()["simulations"][0]["assembly"]
            self.assertEqual((design["state"], design["parts"], design["window"]["parts"]), ("changed", 1, 0))
        with patch.object(pm_link, "assembly_id", return_value="e"*12), patch.object(assemblies, "read", side_effect=AssertionError):
            self.assertEqual(self.review()["simulations"][0]["assembly"]["state"], "unverified")

    def test_evidence_change_during_read_discards_results(self):
        self.bind()
        with patch.object(pm_link, "_sources", side_effect=[{}, {"new": "hash"}]):
            r = self.review()
            self.assertEqual(r["status"], "changed")
            self.assertNotIn("plcs", r)

    @with_mcp
    async def test_mcp_selection_and_step(self):
        self.bind()
        self.export(vsimIds=[self.vid]).raise_for_status()
        args = dict(project_id=self.meta["project_id"], workspace_id=self.workspace,
                    link_id=self.link["linkId"], scope_hash=self.args()["scopeHash"])
        name = "hmi_review_pm_project"
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools[name].annotations.read_only_hint)
        for extra in (dict(step="s10"), dict(vsim="a"*12), dict(scope_hash=""), dict(vsim=self.vid, step="absent")):
            self.assertTrue((await self.mcp.call_tool(name, {**args, **extra})).is_error)
        result = await self.mcp.call_tool(name, dict(**args, vsim=self.vid, step="s10"))
        self.assertFalse(result.is_error, result.content)
        sim = result.structured_content["simulations"][0]
        self.assertEqual(sim["detail"]["sequence"]["stepId"], "s10")
        self.assertEqual(sim["state"], "missing")
        self.assertTrue(all(method == "GET" for _, method in self.routed.calls))
