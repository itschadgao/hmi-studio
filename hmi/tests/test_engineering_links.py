"""Exercise the desktop and MCP surfaces against isolated copies with identical object ids."""
import copy
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import app as api, engineering_links as links, models, motions, plc, samples, sequences, sizings, vsims
from backend.storage import atomic_json, Store
from backend.workspaces import WorkspaceCatalog
from tests.test_assemblies import WINDOW, component
from tests.test_plc_motion import SINGLE
from tests.test_plc_sizing import SCREW
from tests.test_plc_vsims import CONFIG, SEQ
from tests.test_plc_writes import RoutedClient, with_mcp
from tests.test_spatial import fixture, layout


class ConnectionTests(unittest.IsolatedAsyncioTestCase):
    url = "/api/plc/connections"

    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        catalog = WorkspaceCatalog(home/"local")
        self.enterContext(patch.object(api, "store", Store(catalog.data)))
        self.enterContext(patch.object(api, "workspaces", catalog))
        self.enterContext(patch.object(api, "PROXY_TOKEN", None))
        self.enterContext(patch.object(plc, "PLC_ROOT", catalog.data/"plc"))
        self.a, self.b = (catalog.create(name, home)["id"] for name in ("包装线", "灌装线"))
        self.store = catalog.get_store(self.a)
        self.root = self.store.root
        self.other = catalog.get_store(self.b).root
        self.file = self.root / "plc/engineering-links.json"
        self.pid = "c"*12
        self.table = self.root/"plc-projects"/self.pid/"work/现场.points.json"
        self.point = dict(id="x1", name="DI_X", signal="DI", data_type="Bool", description="到位",
                          address=dict(area="I", byte=0, bit=0, width="X", raw="I0.0"))
        atomic_json(self.table.parent.parent/"project.json", dict(id=self.pid, name="主控"))
        atomic_json(self.table, dict(points=[self.point]))
        atomic_json(self.table.parent.parent/"plan/设备清单.json", dict(devices=[dict(name="推杆", points=["x1"])]))
        project = samples.pump_project()
        project.plcProjects = [self.pid]
        project.variables.append(models.Variable(id="eye", name="X_XExt", type="switch", initial=0.0, address="%IX0.0"))
        project.pages[0].controls.append(models.Control(id="p1", name="到位灯", binding="X_XExt",
                                                        x=5, y=5, w=20, h=20, kind="status"))
        self.screen = self.store.save(project, create=True)
        with plc.automation_scope(self.root):
            doc = copy.deepcopy(SEQ)
            next(v for v in doc["variables"] if v["name"] == "X_XExt")["address"] = "%I0.0"
            doc["variables"].append(dict(name="Lamp", type="Bool", dir="output"))
            doc["rules"] = [dict(id="r1", output="Lamp", mode="latch", on="X_XExt", off="NOT X_XExt")]
            self.seq = sequences.create_sequence(sequences.Sequence.model_validate(doc))
            self.config = vsims.create_vsim({**CONFIG, "sequenceId":self.seq["id"]})
            aid = "a"*12
            self.parts = [component("servo", kind="servo", name="送料伺服"),
                          component("flag", kind="slide", name="滑台", device="CylX", joint="translate"),
                          component("eye", kind="sensor", name="光电外壳", joint="fixed", moving="")]
            atomic_json(self.root/"plc/assemblies"/(aid+".json"), dict(id=aid, name="上料", parts=self.parts, revision="r1"))
            scene = fixture(home/"input.glb", dict(layout(), origin=aid))
            vsims._install_scene(vsims.vsims_dir()/self.config["id"], scene, self.config)
            sizings.create_sizing(sizings.Sizing.model_validate(SCREW))
            motions.create_motion(motions.Motion.model_validate(SINGLE))
        server = FastAPI()
        server.middleware("http")(api.local_mutations)
        server.include_router(links.router)
        self.client = self.enterContext(TestClient(server))
        self.routed = RoutedClient(self.client)

    def graph(self, wid=None):
        result = self.client.get(self.url, params={"workspaceId":wid or self.a}, headers=WINDOW)
        result.raise_for_status()
        data = result.json()
        self.assertFalse(data["issues"], data["issues"])
        return data

    def row(self, data, kind, name=None):
        return next(n for n in data["nodes"] if n["kind"] == kind and (name is None or n["name"] == name))

    def change(self, graph, a, b, action="confirm", status=200, wid=None):
        response = self.client.post(self.url, params={"workspaceId":wid or self.a}, headers=WINDOW,
                                    json=dict(revision=graph["revision"], source=a["id"], target=b["id"], action=action))
        self.assertEqual(status, response.status_code, response.text[:250])

    def test_trace_uses_component_references_and_suggestions_without_editing_sources(self):
        before = {p:p.read_bytes() for p in self.root.rglob("*.json")}
        data = self.graph()
        self.assertEqual(set(links.KINDS), {n["kind"] for n in data["nodes"]})
        point, hmi, seq = self.row(data, "io"), self.row(data, "hmi", "X_XExt"), self.row(data, "seq", "X_XExt")
        self.assertIn("到位灯", str(hmi["uses"]))
        self.assertIn("转移", str(seq["uses"]))
        self.assertIn("常驻逻辑 · 第 1 条断开条件", seq["uses"])
        self.assertEqual(["常驻逻辑 · 第 1 条输出"], self.row(data, "seq", "Lamp")["uses"])
        self.assertIn("替代", str(seq["links"]))
        self.assertEqual({hmi["id"], seq["id"]}, {e["id"] for e in point["links"] if e["mode"]=="suggestion"})
        self.assertIn(self.row(data, "equipment")["id"], str(point["links"]))
        self.assertIn(self.row(data, "probe")["id"], str(seq["links"]))
        self.assertFalse(self.file.exists())
        self.change(data, point, hmi)
        self.change(data, point, seq, status=409)
        self.change(self.graph(), point, seq)
        for path, raw in before.items():
            self.assertEqual(path.read_bytes(), raw)
        updated = self.graph()
        self.assertEqual(2, sum(e["mode"]=="manual" for e in self.row(updated, "io")["links"]))
        self.change(updated, seq, point, "remove")
        self.assertEqual(1, len(json.loads(self.file.read_text(encoding="utf8"))["links"]))

    def test_wrong_direction_wrong_project_and_incompatible_motor_are_rejected(self):
        data = self.graph()
        servo, point = self.row(data, "servo"), self.row(data, "io")
        self.change(data, point, self.row(data, "seq", "Y_XExt"), status=422)
        self.change(data, servo, self.row(data, "part", "光电外壳"), status=422)
        self.change(data, point, self.row(data, "hmi", "X_XExt"), wid=self.b, status=409)
        targets = self.client.get(self.url, params=dict(workspaceId=self.a, source=servo["id"]), headers=WINDOW).json()
        part = self.row(data, "part", "送料伺服")
        self.assertIn(part["id"], targets["ids"])
        self.assertIn(self.row(data, "axis")["id"], targets["ids"])
        self.change(data, servo, part)
        self.assertEqual(self.graph(self.b)["nodes"], [])
        self.assertFalse((self.other/"plc/engineering-links.json").exists())

    def test_changed_renamed_and_deleted_sources_never_retarget_silently(self):
        data = self.graph()
        a, b = self.row(data, "io"), self.row(data, "seq", "X_XExt")
        self.change(data, a, b)
        stale = self.graph()
        atomic_json(self.table, dict(points=[{**self.point, "name":"另一个点"}]))
        self.change(stale, a, b, "remove", 409)
        changed = self.graph()
        self.assertTrue(changed["broken"][0]["canConfirm"])
        self.change(changed, a, b)
        self.assertFalse(self.graph()["broken"])
        atomic_json(self.table, dict(points=[]))
        missing = self.graph()
        self.assertFalse(missing["broken"][0]["canConfirm"])
        self.change(missing, a, b, status=422)
        self.change(missing, a, b, "remove")
        self.assertFalse(self.graph()["broken"])

    def test_ambiguous_controller_addresses_require_explicit_selection(self):
        second = "e"*12
        folder = self.root/"plc-projects"/second
        atomic_json(folder/"project.json", dict(id=second, name="从站"))
        atomic_json(folder/"work/副表.points.json", dict(points=[self.point]))
        data = self.graph()
        var = self.row(data, "seq", "X_XExt")
        screen = self.row(data, "hmi", "X_XExt")
        points = [x for x in data["nodes"] if x["kind"] == "io"]
        self.assertIn("多个点表", str(var["issues"]))
        self.assertNotIn(points[1]["id"], str(screen["links"]))
        self.change(data, screen, points[1], status=422)
        self.change(data, var, points[0])
        self.change(self.graph(), var, points[1], status=422)
        atomic_json(self.table, dict(points=[self.point, dict(self.point, id="x2")]))
        self.assertTrue(self.graph()["broken"])

    def test_project_copy_keeps_links_but_revisions_and_changes_are_isolated(self):
        data = self.graph()
        a, b = self.row(data, "servo"), self.row(data, "axis")
        self.change(data, a, b)
        shutil.copytree(self.root/"plc", self.other/"plc")
        original = self.graph()
        other = self.graph(self.b)
        self.assertNotEqual(original["revision"], other["revision"])
        self.assertIn("manual", str(self.row(other, "axis")["links"]))
        self.change(other, a, b, "remove", wid=self.b)
        self.assertIn("manual", str(self.row(self.graph(), "axis")["links"]))

    def test_window_permissions_and_corrupt_links(self):
        params = {"workspaceId":self.a}
        self.assertEqual(403, self.client.get(self.url, params=params).status_code)
        self.assertEqual(403, self.client.post(self.url, params=params, json=dict(
            revision="0"*24, action="confirm", source="1"*24, target="2"*24)).status_code)
        self.file.write_bytes(b'bad')
        self.assertEqual(409, self.client.get(self.url, params=params, headers=WINDOW).status_code)
        self.assertEqual(b'bad', self.file.read_bytes())

    @with_mcp
    async def test_mcp_trace_is_scoped_bounded_and_read_only(self):
        name = "hmi_trace_connections"
        tools = {t.name:t for t in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools[name].annotations.read_only_hint)
        result = await self.mcp.call_tool(name, dict(workspace_id=self.a, query="X_XExt", limit=1))
        self.assertFalse(result.is_error, result.content)
        self.assertEqual(result.structured_content["nextOffset"], 1)
        key = result.structured_content["items"][0]["id"]
        result = await self.mcp.call_tool(name, dict(workspace_id=self.a, focus=key))
        self.assertTrue(result.structured_content["items"])
        for params in [dict(workspace_id=self.b, focus=key), dict(workspace_id=self.a, limit=100),
                       dict(workspace_id="unassigned")]:
            self.assertTrue((await self.mcp.call_tool(name, params)).is_error)
        self.assertFalse(self.file.exists())
