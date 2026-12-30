"""Standalone assemblies, content-addressed meshes and the GLB bridge to virtual commissioning."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import assemblies, engineering_links, plc, vsim_scene, vsims
from backend.storage import atomic_json
from tests.test_plc_vsims import glb_fixture

MODELS = Path(__file__).resolve().parents[2] / "app/desktop/src/plc/vsim/assembly/models"
URL = "/api/plc/assemblies"
WINDOW = {"x-hmistudio-window": "1"}


def component(ident, **values):
    data = dict(id=ident, name="转台", kind="turntable", parent="", asset="", position=[0, 0, 0],
                rotation=[0, 0, 0], size=[310, 100, 310], scale=1, color="#afccee", joint="rotate",
                axis="Y", pivot=[0, 72, 0], moving="Drive", stroke=90, source="", ratio=1, duration=2,
                delay=0, curve="quintic", device="", zone=False)
    return {**data, **values}


class AssemblyTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.enterContext(patch.object(plc, "PLC_ROOT", self.home))
        app = FastAPI()
        app.include_router(assemblies.router)
        app.include_router(vsims.router)

        @app.middleware("http")
        async def isolated_workspace(request, call_next):
            scope = self.home / "other" if request.query_params.get("workspaceId") == "a" * 32 else None
            with plc.automation_scope(scope):
                return await call_next(request)

        self.client = self.enterContext(TestClient(app))

    def post(self, data):
        return self.client.post(URL, json=data, headers=WINDOW)

    def remove(self, doc, headers=WINDOW, detach=False, **kwargs):
        return self.client.request("DELETE", URL + "/" + doc["id"], json={"revision": doc["revision"], "detach": detach},
                                   headers=headers, **kwargs)

    def test_versions_and_copies(self):
        data = {"name": "工位甲", "parts": [component("a"), component("b", parent="a")]}
        self.assertEqual(self.client.post(URL, json=data).status_code, 403)
        first = self.post(data).json()
        self.assertEqual(self.client.get(URL + "/" + first['id']).json(), first)
        other = self.post({**data, "name": "工位乙"}).json()
        self.assertNotEqual(first["id"], other["id"])
        self.assertEqual(self.post({**first, "name": "新名称"}).status_code, 200)
        self.assertEqual(self.post(first).status_code, 409)
        self.assertEqual(len(self.client.get(URL).json()["items"]), 2)
        self.assertEqual(self.client.get(URL + "/" + first["id"]).json()['name'], "新名称")

    def test_rejects_invalid_graphs_and_dimensions(self):
        for parts in (
            [component("a"), component("a")],
            [component("a", parent="b"), component("b", parent="a")],
            [component("a", source="b"), component("b", source="a")],
            [component("a", joint="fixed"), component("b", source="a")],
            [component("a"), component("b", source="a", ratio=1e6)],
            [component("a", parent="ghost")],
            [component("a", duration=0)], [component("a", size=[0, 0, 0])],
            [component("a", kind="custom", asset="b"*64)],
            [component("a", scale=-1)], [component("a", isolate="invalid")],
        ):
            with self.subTest(part=parts[0]):
                self.assertEqual(self.post({"name": "case", "parts": parts}).status_code, 422)
        self.assertEqual(self.client.get(URL).json()["items"], [])

    def test_delete_requires_window_and_current_revision_and_keeps_meshes(self):
        glb = (MODELS / "cylinder.glb").read_bytes()
        key = self.client.post(URL + "/glb", content=glb, headers=WINDOW).json()["asset"]
        data = {"name": "原装配", "parts": [component("a", kind="custom", asset=key)]}
        first = self.post(data).json()
        updated = self.post({**first, "name": "复核后的装配"}).json()
        other = self.post(data).json()
        self.assertEqual(self.remove(updated, headers={"x-hmistudio-window": "0", "x-hmistudio-mcp": "1"}).status_code, 403)
        self.assertEqual(self.remove(first).status_code, 409)
        self.assertEqual(self.remove(updated, params={"workspaceId": "a" * 32}).status_code, 404)
        with plc.automation_scope(self.home / "other"):
            foreign = assemblies.root() / (updated["id"] + ".json")
            atomic_json(foreign, {**updated, "name": "同编号其他项目", "revision": "other"})
        self.assertEqual(self.remove(updated, params={"workspaceId": "a" * 32}).status_code, 409)
        self.assertEqual(self.remove(updated).json(), {"deleted": updated["id"]})
        self.assertEqual(self.remove(updated).status_code, 404)
        self.assertEqual(self.client.get(URL + "/" + updated["id"]).status_code, 404)
        self.assertEqual([row["id"] for row in self.client.get(URL).json()["items"]], [other["id"]])
        self.assertEqual(self.client.get(URL + "/assets/" + key + ".glb").content, glb)
        self.assertEqual(json.loads(foreign.read_bytes())["name"], "同编号其他项目")
        archived, = (assemblies.root() / ".trash").glob("*.json")
        self.assertEqual(json.loads(archived.read_bytes()), updated)

    def test_protects_applied_non_spatial_glb_and_rejects_late_apply(self):
        doc = self.post({"name": "送料装配", "parts": [component("a")]}).json()
        path = glb_fixture(self.home / "tagged.glb", scenes=[{"nodes": [0], "extras": {"studioAssembly": doc["id"]}}],
                           nodes=[{"name": "Rail"}])
        sim = "c" * 12
        folder = vsims.vsims_dir() / sim
        record = {"name": "送料仿真", "devices": [], "scene": {}, "updatedAt": "before"}
        atomic_json(folder / "vsim.json", record)
        source = {"path": str(path), "assemblyId": doc["id"]}
        route = f"/api/plc/vsims/{sim}/scene"
        self.assertEqual(self.client.post(route, json=source, headers=WINDOW).status_code, 200)
        report = folder / "report.json"
        atomic_json(report, {"retained": True})
        before = {name: (folder / name).read_bytes() for name in ("vsim.json", "scene.glb", "report.json")}
        blocked = self.remove(doc)
        self.assertEqual(blocked.status_code, 409)
        self.assertIn("送料仿真", blocked.json()["detail"])
        self.assertEqual({name: (folder / name).read_bytes() for name in before}, before)
        neutral = glb_fixture(self.home / "neutral.glb")
        self.assertEqual(self.client.post(route, json={"path": str(neutral)}, headers=WINDOW).status_code, 200)
        self.assertEqual(self.remove(doc).status_code, 200)
        self.assertEqual(self.client.post(route, json=source, headers=WINDOW).status_code, 409)
        self.assertEqual((folder / "scene.glb").read_bytes(), neutral.read_bytes())
        self.assertEqual(report.read_bytes(), before["report.json"])

    def test_delete_takes_the_scene_out_of_its_stations_when_confirmed(self):
        doc = self.post({"name": "送料场景", "parts": [component("a")]}).json()
        path = glb_fixture(self.home / "tagged.glb", scenes=[{"nodes": [0], "extras": {"studioAssembly": doc["id"]}}],
                           nodes=[{"name": "Rail"}])
        folder = vsims.vsims_dir() / ("c" * 12)
        atomic_json(folder / "vsim.json", {"name": "送料工站", "sequenceId": "", "devices": [], "scene": {}, "updatedAt": "before"})
        self.assertEqual(self.client.post(f"/api/plc/vsims/{folder.name}/scene", json={"path": str(path), "assemblyId": doc["id"]},
                                          headers=WINDOW).status_code, 200)
        glb = (folder / "scene.glb").read_bytes()
        self.assertEqual(self.remove(doc).status_code, 409)
        self.assertEqual(self.remove(doc, detach=True).status_code, 200)
        self.assertFalse((folder / "scene.glb").exists())
        record = json.loads((folder / "vsim.json").read_bytes())
        self.assertEqual((record["name"], record["scene"]), ("送料工站", {"bindings": []}))
        row, = vsims.list_vsims(None)["vsims"]
        self.assertEqual((row["hasScene"], row["assemblyId"]), (False, ""))
        archived, = (vsims.vsims_dir() / ".trash").glob("*.glb")
        self.assertEqual(archived.read_bytes(), glb)
        self.assertEqual(self.client.get(URL).json()["items"], [])

    def test_protects_legacy_spatial_origin_and_component_references(self):
        doc = self.post({"name": "有工程关联的装配", "parts": [component("a")]}).json()
        config = vsims.vsims_dir() / ("b" * 12) / "vsim.json"
        atomic_json(config, {"name": "历史格式仿真", "scene": {"spatial": {"origin": doc["id"]}}})
        self.assertEqual(self.remove(doc).status_code, 409)
        atomic_json(config, {"name": "无关联仿真", "scene": {}})
        part = {"id": engineering_links.digest("part", doc["id"], "a"), "stamp": "c" * 24, "label": "转台"}
        links = self.home / "engineering-links.json"
        atomic_json(links, {"version": 1, "links": [{"a": part, "b": {**part, "id": "d" * 24}}]})
        self.assertIn("工程关联", self.remove(doc).json()["detail"])
        atomic_json(links, {"version": 1, "links": []})
        registry = self.home / "device-registry.json"
        device = {"id": "a" * 12, "code": "LA", "name": "转台台账", "category": "转台", "updatedAt": "now",
                  "bindings": [{**part, "kind": "part"}]}
        atomic_json(registry, {"version": 1, "devices": [device]})
        self.assertIn("转台台账", self.remove(doc).json()["detail"])
        atomic_json(registry, {"version": 1, "devices": [{**device, "bindings": []}]})
        self.assertEqual(self.remove(doc).status_code, 200)

    def test_millimetres_per_revolution_in_a_transmission_chain(self):
        # 3600 degrees = ten turns. 90000 mm per turn stays under the 1e6 mm document limit.
        parts = [component("a", stroke=3600), component("b", source="a", joint="translate", ratio=90000)]
        self.assertEqual(self.post({"name": "导程折算", "parts": parts}).status_code, 200)
        parts[1]["ratio"] = 110000
        self.assertEqual(self.post({"name": "导程超限", "parts": parts}).status_code, 422)

    def test_only_valid_binary_assets_are_saved_and_reusable(self):
        glb = (MODELS / "cylinder.glb").read_bytes()
        url = URL + "/glb"
        self.assertEqual(self.client.post(url, content=glb).status_code, 403)
        self.assertEqual(self.client.post(url, content=b"bad", headers=WINDOW).status_code, 422)
        with patch.object(assemblies, "LIMIT", 8):
            self.assertEqual(self.client.post(url, content=glb, headers=WINDOW).status_code, 413)
        key = self.client.post(url, content=glb, headers=WINDOW).json()["asset"]
        self.assertEqual(self.client.post(url, content=glb, headers=WINDOW).json()["asset"], key)
        self.assertEqual(len(list((assemblies.root() / "assets").iterdir())), 1)
        self.assertEqual(self.client.get(URL + "/assets/" + key + ".glb").content, glb)
        parts = [component("x", kind="custom", asset=key, excluded=["Drive"]),
                 component("y", kind="custom", asset=key, parent="x", isolate="Drive")]
        saved = self.post({"name": "缸体和杆", "parts": parts})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["parts"][1]["isolate"], "Drive")

    def test_export_keeps_prior_files_and_confines_filename(self):
        data = (MODELS / "inverter.glb").read_bytes()
        for _ in range(2):
            r = self.client.post(URL + "/glb", params={"exportName": "../test:folder/变频器"},
                                 content=data, headers=WINDOW)
            self.assertEqual(r.status_code, 200, r.text)
            path = Path(r.json()["file"])
            self.assertEqual(path.parent, self.home / "exports" / "assemblies")
            self.assertEqual(path.read_bytes(), data)
        self.assertEqual(len(list(path.parent.glob("*.glb"))), 2)

    def test_dedicated_probe_models_preserve_old_mounts_and_channels(self):
        def sensor(ident, name, kind):
            probe = dict(kind=kind, target="rail", items=False, axis="X", offset=[31, 43, 7],
                         range=240, width=30, height=30, delay=20, normallyClosed=False, input="",
                         analog="Position", replace=False, count=2048, measure="position")
            return component(ident, kind="sensor", name=name, joint="fixed", position=[1, 2, 3],
                             size=[56, 68, 43], probe=probe)

        parts = [component("rail"), sensor("a", "到位", "photo"), sensor("b", "光电传感器 2", "laser"),
                 sensor("c", "送料反馈", "encoder"), sensor("d", "接近检测", "proximity"),
                 sensor("e", "光电传感器 3", "limit"), sensor("f", "外观检测", "vision"),
                 sensor("g", "光电传感器", "weight")]
        created = self.post({"name": "旧版检测站", "parts": parts})
        self.assertEqual(created.status_code, 200, created.text)
        doc = created.json()
        self.assertEqual([p["kind"] for p in doc["parts"]], ["turntable", "sensor", "laser", "encoder",
                                                                   "proximity", "limit", "vision", "scale"])
        self.assertEqual(doc["parts"][5]["name"], "滚轮行程开关 3")
        self.assertEqual(doc["parts"][7]["name"], "称重平台")
        self.assertEqual(doc["parts"][7]["size"], [450, 59, 350])
        self.assertEqual(doc["parts"][2]["name"], "激光测距仪 2")
        self.assertEqual(doc["parts"][3]["name"], "送料反馈")
        self.assertEqual(doc["parts"][3]["size"], [81, 85, 76])
        for before, after in zip(parts[1:], doc["parts"][1:]):
            self.assertEqual(before["probe"], after["probe"])
            self.assertEqual(before["position"], after["position"])
        self.assertEqual(self.client.get(URL + "/" + doc["id"]).json(), doc)
        self.assertEqual(self.post(doc).status_code, 200)
        custom = {**parts[2], "asset": "a" * 64, "kind": "custom"}
        self.assertEqual(assemblies.Component.model_validate(custom).kind, "custom")

    def test_default_catalog_is_self_contained(self):
        models = list(MODELS.glob("*.glb"))
        self.assertEqual(len(models), 101)
        self.assertEqual({path.stem for path in models},
                         set(assemblies.Component.model_fields["kind"].annotation.__args__) - {"box", "round", "profile", "custom"})
        for extension in ("glb", "png"):
            self.assertEqual(len({f.with_suffix("." + extension).read_bytes() for f in models}), len(models))
        for file in models:
            with self.subTest(file=file.name):
                info = vsim_scene.inspect_scene(file)
                self.assertGreater(info['triangles'], 0)
                self.assertFalse(info['warnings'])
                self.assertTrue(file.with_suffix(".png").is_file())
