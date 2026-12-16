"""Device registry behavior through the workspace middleware and API routes."""
import copy
import json
import shutil
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import app as api, device_registry, engineering_links, models, motions, plc, samples, sequences, sizings, vsims
from backend.storage import Store, atomic_json
from backend.workspaces import WorkspaceCatalog
from tests.test_assemblies import WINDOW, component
from tests.test_plc_motion import SINGLE
from tests.test_plc_sizing import SCREW
from tests.test_plc_vsims import CONFIG, SEQ
from tests.test_plc_writes import RoutedClient, with_mcp


class DeviceRegistryTests(unittest.IsolatedAsyncioTestCase):
    url = "/api/plc/device-registry"

    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        catalog = WorkspaceCatalog(home / "local")
        self.enterContext(patch.object(api, "workspaces", catalog))
        self.enterContext(patch.object(api, "store", Store(catalog.data)))
        self.enterContext(patch.object(api, "PROXY_TOKEN", None))
        self.enterContext(patch.object(plc, "PLC_ROOT", catalog.data / "plc"))
        self.first, self.other = [catalog.create(name, home)["id"] for name in ("输送一线", "输送二线")]
        self.root = catalog.get_store(self.first).root
        self.other_root = catalog.get_store(self.other).root
        self.path = self.root / "plc" / "device-registry.json"
        plc_id = "c" * 12
        folder = self.root / "plc-projects" / plc_id
        atomic_json(folder / "project.json", dict(id=plc_id, name="主控柜 PLC"))
        atomic_json(folder / "work" / "现场.points.json", dict(points=[dict(
            id="x1", name="X_XExt", signal="DI", data_type="Bool", description="到位",
            address=dict(area="I", byte=0, bit=0, width="X", raw="I0.0"))]))
        atomic_json(folder / "plan" / "设备清单.json", dict(devices=[dict(
            name="推杆", type="motor_dol", description="现场描述", cabinet="柜 A", points=["x1"])]))
        screen = samples.pump_project()
        screen.plcProjects = [plc_id]
        screen.variables.append(models.Variable(id="eye", name="X_XExt", type="switch", initial=0.0, address="%IX0.0"))
        catalog.get_store(self.first).save(screen, create=True)
        with plc.automation_scope(self.root):
            sequence = copy.deepcopy(SEQ)
            next(v for v in sequence["variables"] if v["name"] == "X_XExt")["address"] = "%I0.0"
            seq = sequences.create_sequence(sequences.Sequence.model_validate(sequence))
            self.sim = vsims.create_vsim({**CONFIG, "sequenceId": seq["id"]})
            self.sim_file = vsims.vsims_dir() / self.sim["id"] / "vsim.json"
            aid = "a" * 12
            atomic_json(self.root / "plc" / "assemblies" / (aid + ".json"), dict(
                id=aid, name="送料装配", parts=[component("drive", kind="servo")], revision="r1"))
            self.selected_motor = next(m for m in SCREW["motors"] if m["id"] == SCREW["selected"])
            sizings.create_sizing(sizings.Sizing.model_validate(SCREW))
            motions.create_motion(motions.Motion.model_validate(SINGLE))
        server = FastAPI()
        server.middleware("http")(api.local_mutations)
        server.include_router(engineering_links.router)
        server.include_router(device_registry.router)
        self.client = self.enterContext(TestClient(server))
        self.routed = RoutedClient(self.client)

    def get(self, workspace=None):
        response = self.client.get(self.url, params={"workspaceId": workspace or self.first}, headers=WINDOW)
        self.assertEqual(response.status_code, 200, response.text[:400])
        return response.json()

    def post(self, revision, body=None, *, ident="", workspace=None, headers=WINDOW):
        change = dict(action="save" if body is not None else "remove", revision=revision, id=ident)
        if body is not None:
            change["device"] = {"category": "测试设备", **body}
        return self.client.post(self.url, params={"workspaceId": workspace or self.first}, headers=headers, json=change)

    def save(self, body, *, ident="", workspace=None):
        response = self.post(self.get(workspace)["revision"], body, ident=ident, workspace=workspace)
        self.assertEqual(response.status_code, 200, response.text[:400])
        return response.json()["id"]

    def query(self, **params):
        options = {"workspaceId": self.first, **params}
        return self.client.get(self.url + "/query", params=options)

    @staticmethod
    def find(data, kind, name=None):
        return next(row for row in data["objects"] if row["kind"] == kind and (name is None or row["name"] == name))

    @staticmethod
    def binding(source, role=""):
        return {"id": source["id"], "stamp": source["stamp"], "role": role}

    def test_saved_sources_suggest_real_parameters_and_never_edit_original_files(self):
        data = self.get()
        self.assertEqual(data["devices"], [])
        self.assertFalse(self.path.exists())
        equip = self.find(data, "equipment")
        sim = self.find(data, "sim", self.sim["devices"][0]["name"])
        axis = self.find(data, "axis")
        servo = self.find(data, "servo")
        self.assertEqual(equip["suggestion"]["location"], "柜 A")
        self.assertTrue(sim["suggestion"]["parameters"])
        self.assertTrue(axis["suggestion"]["parameters"])
        self.assertEqual(servo["suggestion"]["model"], self.selected_motor["name"])
        self.assertIn(dict(name="额定功率", value=str(self.selected_motor["ratedPower"]), unit="W"),
                      servo["suggestion"]["parameters"])
        self.assertIn(dict(name="转子惯量", value=str(self.selected_motor["inertia"]), unit="kg·cm²"),
                      servo["suggestion"]["parameters"])
        self.assertNotIn("brand", servo["suggestion"])

        # T071 confirmed relations are available for choosing references.
        hmi, io = self.find(data, "hmi", "X_XExt"), self.find(data, "io")
        result = self.client.get("/api/plc/connections", params={"workspaceId": self.first}, headers=WINDOW).json()
        saved = self.client.post("/api/plc/connections", params={"workspaceId": self.first}, headers=WINDOW, json=dict(
            action="confirm", revision=result["revision"], source=hmi["id"], target=io["id"]))
        self.assertEqual(saved.status_code, 200, saved.text)
        refreshed = self.get()
        self.assertNotEqual(data["revision"], refreshed["revision"])
        self.assertIn(dict(id=hmi["id"], mode="manual", reason="人工确认"), self.find(refreshed, "io")["links"])

        originals = {p: p.read_bytes() for p in self.root.rglob("*.json")}
        body = dict(servo["suggestion"], code="  D-01  ", model="确认型号", bindings=[self.binding(servo), self.binding(io)])
        ident = self.save(body)
        stored = self.get()["devices"][0]
        self.assertEqual((ident, "D-01", "确认型号"), (stored["id"], stored["code"], stored["model"]))
        self.assertEqual(["ok", "ok"], [b["state"] for b in stored["bindings"]])
        for path, value in originals.items():
            self.assertEqual(path.read_bytes(), value, path)

    def test_changed_and_missing_sources_require_explicit_review(self):
        data = self.get()
        cylinder = next(row for row in self.sim["devices"] if row["kind"] == "cylinder")
        sim = self.find(data, "sim", cylinder["name"])
        body = dict(code="A-01", name="推进设备", parameters=[dict(name="手工行程", value="150", unit="mm")],
                    bindings=[self.binding(sim, "推进")])
        ident = self.save(body)
        saved_version = self.get()["revision"]
        modified = json.loads(self.sim_file.read_bytes())
        target = next(d for d in modified["devices"] if d["id"] == cylinder["id"])
        target["params"]["stroke"] += 10
        atomic_json(self.sim_file, modified)
        self.assertEqual(self.post(saved_version, body, ident=ident).status_code, 409)
        changed = self.get()
        current = self.find(changed, "sim", cylinder["name"])
        self.assertEqual(current["id"], sim["id"])
        self.assertNotEqual(current["stamp"], sim["stamp"])
        self.assertEqual(changed["devices"][0]["bindings"][0]["state"], "changed")
        self.assertEqual(changed["devices"][0]["parameters"], body["parameters"])

        fabricated = dict(body, bindings=[dict(self.binding(sim), stamp="0" * 24)])
        self.assertEqual(self.post(changed["revision"], fabricated, ident=ident).status_code, 422)
        self.assertEqual(self.post(changed["revision"], body).status_code, 422)
        self.save(dict(body, notes="保留旧签名"), ident=ident)
        self.assertEqual(self.get()["devices"][0]["bindings"][0]["stamp"], sim["stamp"])
        body["bindings"] = [self.binding(current, "推进")]
        self.save(body, ident=ident)
        self.assertEqual(self.get()["devices"][0]["bindings"][0]["state"], "ok")

        self.sim_file.unlink()
        missing = self.get()["devices"][0]["bindings"][0]
        self.assertEqual(missing["state"], "missing")
        self.assertIn(cylinder["name"], missing["label"])
        self.save(dict(body, notes="待恢复"), ident=ident)
        self.assertEqual(self.get()["devices"][0]["bindings"][0]["state"], "missing")
        self.save(dict(body, bindings=[]), ident=ident)
        self.assertEqual(self.get()["devices"][0]["issues"], [])

    def test_validates_unique_devices_and_bindings_and_reports_address_conflicts(self):
        data = self.get()
        references = [self.binding(self.find(data, kind)) for kind in ("io", "hmi", "seq")]
        exclusive = self.binding(self.find(data, "equipment"))
        first = dict(code="VLV-01", name="一次阀", protocol="Modbus TCP", network="主 线", address="10.1.0.1",
                     bindings=[*references, exclusive])
        self.save(first)
        revision = self.get()["revision"]
        self.assertEqual(self.post(revision, dict(first, code="VLV-02", category="  ")).status_code, 422)
        self.assertEqual(self.post(revision, dict(first, code=" vlv-01 ", bindings=[])).status_code, 422)
        self.assertEqual(self.post(revision, dict(first, code="VLV-02")).status_code, 422)
        self.assertEqual(self.post(revision, dict(first, code="VLV-02", bindings=[references[0]] * 2)).status_code, 422)
        self.assertEqual(self.post(revision, dict(first, code="VLV-02", parameters=[dict(name=" Torque "), dict(name="torque")])).status_code, 422)
        self.save(dict(code="VLV-02", name="二次阀", protocol="  mODBUSTCP ", network="主线", address=" 10.1.0.1 ", bindings=references))
        self.save(dict(code="VLV-03", name="手动阀", protocol="Modbus TCP", network="", address="10.1.0.1"))
        self.save(dict(code="VLV-04", name="备用阀", protocol="Modbus TCP", network="备用", address="10.1.0.1"))
        warning = {d["code"]: d["issues"] for d in self.get()["devices"]}
        self.assertIn("VLV-02", warning["VLV-01"][0])
        self.assertIn("VLV-01", warning["VLV-02"][0])
        self.assertEqual(warning["VLV-03"], [])
        self.assertEqual(warning["VLV-04"], [])

        rows = self.query(query="主控柜 PLC", limit=1).json()
        self.assertEqual((rows["total"], rows["nextOffset"]), (2, 1))
        self.assertEqual(rows["items"][0]["code"], "VLV-01")
        rows = self.query(query="主控柜 PLC", limit=1, offset=1).json()
        self.assertIsNone(rows["nextOffset"])
        self.assertEqual(rows["items"][0]["code"], "VLV-02")
        info = self.query(device=rows["items"][0]["id"]).json()["device"]
        self.assertEqual(["ok"] * len(references), [b["state"] for b in info["bindings"]])
        self.assertEqual(self.query(limit=65).status_code, 422)

    def test_permissions_concurrency_projects_and_corrupt_registry(self):
        revision = self.get()["revision"]
        self.assertEqual(self.client.get(self.url, params={"workspaceId": self.first}).status_code, 403)
        self.assertEqual(self.post(revision, dict(code="A", name="设备"), headers={}).status_code, 403)
        self.assertFalse(self.path.exists())
        with ThreadPoolExecutor(max_workers=2) as executor:
            writes = [executor.submit(self.post, revision, dict(code=code, name="设备")) for code in ("A", "B")]
        self.assertEqual(sorted(task.result().status_code for task in writes), [200, 409])
        original = self.get()
        ident = original["devices"][0]["id"]
        self.assertEqual(self.query(workspaceId=self.other, device=ident).status_code, 404)
        self.assertEqual(self.query(workspaceId="f" * 32).status_code, 404)
        self.assertEqual(self.post(original["revision"], dict(code="C", name="设备"), workspace=self.other).status_code, 409)
        shutil.copytree(self.root / "plc", self.other_root / "plc")
        duplicate = self.get(self.other)
        self.assertEqual(duplicate["devices"][0]["id"], ident)
        self.assertNotEqual(duplicate["revision"], original["revision"])
        self.assertEqual(self.post(duplicate["revision"], ident=ident, workspace=self.other).status_code, 200)
        self.assertEqual(self.get()["devices"], original["devices"])

        copied_path = self.other_root / "plc" / self.path.name
        revision = self.get(self.other)["revision"]
        copied_path.write_bytes(b'{"version":1,"devices":null}')
        self.assertEqual(self.query(workspaceId=self.other).status_code, 409)
        self.assertEqual(self.post(revision, dict(code="new", name="设备"), workspace=self.other).status_code, 409)
        self.assertEqual(copied_path.read_bytes(), b'{"version":1,"devices":null}')

    @with_mcp
    async def test_mcp_reads_explicit_project_registry_and_full_device_detail(self):
        tool = "hmi_project_devices"
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools[tool].annotations.read_only_hint)
        self.assertIn("workspace_id", tools[tool].input_schema["required"])
        equipment = self.find(self.get(), "equipment")
        parameters = [dict(name="频率", value="50", unit="Hz")]
        ident = self.save(dict(code="M-01", name="主电机", model="试制型号", parameters=parameters,
                               bindings=[self.binding(equipment, "驱动")]))
        self.save(dict(code="M-02", name="副电机"))
        before = self.path.read_bytes()

        first = await self.mcp.call_tool(tool, dict(workspace_id=self.first, query="电机", limit=1))
        self.assertFalse(first.is_error, first.content)
        self.assertEqual(first.structured_content["workspaceId"], self.first)
        self.assertEqual(first.structured_content["total"], 2)
        self.assertEqual(first.structured_content["items"][0]["id"], ident)
        second = await self.mcp.call_tool(tool, dict(workspace_id=self.first, query="电机",
                                                    limit=1, offset=first.structured_content["nextOffset"]))
        self.assertEqual(second.structured_content["items"][0]["code"], "M-02")
        self.assertIsNone(second.structured_content["nextOffset"])

        detail = await self.mcp.call_tool(tool, dict(workspace_id=self.first, device=ident))
        self.assertFalse(detail.is_error, detail.content)
        self.assertEqual(detail.structured_content["device"]["parameters"], parameters)
        self.assertEqual(detail.structured_content["device"]["bindings"][0]["role"], "驱动")
        self.assertEqual(detail.structured_content["device"]["bindings"][0]["state"], "ok")
        for args in ({}, dict(workspace_id=self.other, device=ident), dict(workspace_id="f" * 32),
                     dict(workspace_id=self.first, limit=65), dict(workspace_id=self.first, offset=-1)):
            with self.subTest(args=args):
                self.assertTrue((await self.mcp.call_tool(tool, args)).is_error)
        empty = await self.mcp.call_tool(tool, dict(workspace_id=self.other))
        self.assertEqual(empty.structured_content["items"], [])
        self.assertTrue(all(method == "GET" for _, method in self.routed.calls))
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.other_root / "plc" / self.path.name).exists())
