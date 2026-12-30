"""Agent-authored assemblies and commissioning copies through the saved-scene routes."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import get_args
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import assemblies, mcp_scene, plc, sequences, vsims
from tests.test_plc_vsims import CONFIG, SEQ
from tests.test_plc_writes import RoutedClient, with_mcp
from tests.test_spatial import fixture, layout

_WORKSPACE = "b" * 32
_SAMPLE = Path(__file__).resolve().parents[1] / "plc_defaults" / "vsim" / "labeling"
_MODELS = Path(__file__).resolve().parents[2] / "app" / "desktop" / "src" / "plc" / "vsim" / "assembly" / "models"


class SceneFixture:
    def setUp(self):
        temporary = self.enterContext(TemporaryDirectory())
        self.home = Path(temporary)
        self.workspaces = {"local": self.home / "local", _WORKSPACE: self.home / "other"}
        self.enterContext(patch.object(plc, "PLC_ROOT", self.workspaces["local"] / "plc"))
        app = FastAPI()
        for router in (mcp_scene.router, assemblies.router, sequences.router, vsims.router):
            app.include_router(router)

        @app.middleware("http")
        async def scope(request, call_next):
            wid = request.query_params.get("workspaceId", "local")
            with plc.automation_scope(self.workspaces.get(wid) if wid != "local" else None):
                return await call_next(request)

        self.client = self.enterContext(TestClient(app))
        self.routed = RoutedClient(self.client)

    def request(self, method, route, data=None, workspace="local"):
        return self.client.request(method, mcp_scene.BASE + route, params={"workspaceId": workspace}, json=data)

    def example(self):
        return self.request("GET", "/schema").raise_for_status().json()["example"]

    def source_vsim(self):
        config = json.loads((_SAMPLE / "vsim.json").read_text(encoding="utf-8"))
        sequence = json.loads((_SAMPLE / "sequence.json").read_text(encoding="utf-8"))
        sid = self.client.post("/api/plc/sequences", json=sequence).raise_for_status().json()["id"]
        response = self.client.post("/api/plc/vsims?sample=labeling", json={**config, "sequenceId": sid})
        return response.raise_for_status().json()


class SceneRouteTests(SceneFixture, TestCase):
    def test_catalog_schema_and_preview_are_read_only(self):
        self.assertEqual(self.client.get(mcp_scene.BASE + "/models").status_code, 422)
        self.assertEqual(self.request("GET", "/models", workspace="../local").status_code, 422)
        items = self.request("GET", "/models").raise_for_status().json()["models"]
        self.assertEqual(sum(item["source"] == "builtin" for item in items), 101)
        self.assertIn({"kind": "box", "source": "primitive", "name": "长方体"}, items)
        self.assertTrue(next(item for item in items if item["kind"] == "custom")["assetRequired"])
        self.assertEqual({item["kind"] for item in items}, set(get_args(assemblies.Component.model_fields["kind"].annotation)))
        self.assertEqual({item["model"] for item in items if item["source"] == "builtin"}, {path.name for path in _MODELS.glob("*.glb")})
        templates = [item["partTemplate"] for item in items if item["source"] == "builtin"]
        combined = self.request("POST", "/assemblies", {"name": "设备陈列", "parts": templates}).raise_for_status().json()
        self.assertEqual([part["kind"] for part in combined["assembly"]["parts"]], [part["kind"] for part in templates])
        result = self.request("POST", "/assemblies", self.example(), _WORKSPACE).raise_for_status().json()
        self.assertEqual(result["workspaceId"], _WORKSPACE)
        self.assertTrue(result["dry_run"])
        self.assertEqual(result["assembly"]["id"], "")
        self.assertEqual(result["assembly"]["parts"][0]["kind"], "slide")
        self.assertFalse(result["modelSuggestions"])
        self.assertFalse(self.workspaces[_WORKSPACE].exists())
        self.assertFalse(self.workspaces["local"].exists())

    def test_catalog_searches_names_aliases_and_purposes(self):
        for query, category, expected in (
            (" ＶＦＤ ", "", "inverter"), ("无杆气缸", "气动与抓取", "rodless"),
            ("SHAFT position", "measurement", "encoder"), ("滚筒输送机", "handling", "roller"),
            ("水泵", "水处理与环保", "pump"), ("电芯", "锂电与光伏", "batterycell"),
            ("电子秤", "", "scale"), ("belt-conveyor", "", "conveyor"),
        ):
            with self.subTest(query=query):
                result = self.client.get(mcp_scene.BASE + "/models", params={
                    "query": query, "category": category, "workspaceId": _WORKSPACE,
                }).raise_for_status().json()
                self.assertEqual(result["workspaceId"], _WORKSPACE)
                self.assertEqual(result["models"][0]["kind"], expected)
                self.assertGreater(result["builtinCount"], 0)
        result = self.client.get(mcp_scene.BASE + "/models", params={
            "query": "未知部件 QMK7755", "workspaceId": "local",
        }).raise_for_status().json()
        self.assertEqual(result["models"], [])
        by_kind = {row["kind"]: row["partTemplate"] for row in self.request("GET", "/models").json()["models"]
                   if row["source"] == "builtin"}
        slide = by_kind["slide"]
        self.assertEqual((slide["size"], slide["joint"], slide["axis"], slide["pivot"], slide["moving"], slide["stroke"]),
                         ([470, 65, 98], "translate", "X", [-148, 47, 0], "Drive", 296))
        roller = by_kind["roller"]
        self.assertEqual((roller["joint"], roller["axis"], roller["stroke"]), ("rotate", "-Z", 360))
        self.assertEqual(by_kind["scale"]["probe"]["offset"], [0, 58, 0])
        self.assertEqual(by_kind["limit"]["probe"]["range"], 15)
        self.assertFalse(self.workspaces[_WORKSPACE].exists())

    def test_model_suggestions_keep_primitive_and_custom_choices(self):
        seed = {**self.example()["parts"][0], "kind": "box", "joint": "fixed", "moving": ""}
        shapes = [{**seed, "id": "base", "name": "无杆气缸机架"},
                  {**seed, "id": "shaft", "name": "Rodless cylinder housing 2"},
                  {**seed, "id": "unknown", "name": "异形安装架"},
                  {**seed, "id": "ambiguous", "name": "输送机"}]
        model = (_MODELS / "rodless.glb").read_bytes()
        asset = self.client.post("/api/plc/assemblies/glb", params={"workspaceId": _WORKSPACE},
                                 headers={"x-hmistudio-window": "1"}, content=model).raise_for_status().json()["asset"]
        custom = {**seed, "id": "custom", "name": "伺服电机", "kind": "custom", "asset": asset}
        preview = {"name": "多种部件", "parts": [*shapes, custom]}
        result = self.request("POST", "/assemblies", preview, _WORKSPACE).raise_for_status().json()
        suggestion, = result["modelSuggestions"]
        self.assertEqual((suggestion["kind"], suggestion["partIds"]), ("rodless", ["base", "shaft"]))
        self.assertEqual(suggestion["partTemplate"]["moving"], "Drive")
        self.assertEqual([part["kind"] for part in result["assembly"]["parts"]], ["box"] * 4 + ["custom"])
        self.assertEqual(result["assembly"]["parts"][-1]["asset"], asset)
        self.assertEqual(self.request("POST", "/assemblies", preview).status_code, 422)
        saved = self.request("POST", "/assemblies", {**preview, "dry_run": False}, _WORKSPACE).raise_for_status().json()
        self.assertEqual(saved["modelSuggestions"], result["modelSuggestions"])
        self.assertEqual(saved["assembly"]["parts"], result["assembly"]["parts"])
        copy = {"name": "原装配副本", "sourceId": saved["assembly"]["id"]}
        copied = self.request("POST", "/assemblies", copy, _WORKSPACE).raise_for_status().json()
        self.assertEqual(copied["modelSuggestions"], [])
        self.assertEqual(copied["assembly"]["parts"], saved["assembly"]["parts"])
        replacement = {"name": "库件复用", "parts": [suggestion["partTemplate"], *shapes[2:], custom]}
        verified = self.request("POST", "/assemblies", replacement, _WORKSPACE).raise_for_status().json()
        self.assertEqual(verified["assembly"]["parts"][0]["kind"], "rodless")
        self.assertEqual(verified["modelSuggestions"], [])
        device = {"name": "动力滚筒输送机", "parts": [{**shapes[0], "name": "机座"}, {**shapes[1], "name": "驱动辊"}]}
        guessed = self.request("POST", "/assemblies", device).raise_for_status().json()["modelSuggestions"]
        self.assertEqual([(r["kind"], r["partIds"]) for r in guessed], [("roller", ["base", "shaft"])])

    def test_assembly_copy_and_invalid_or_cross_project_sources(self):
        example = self.example()
        data = {**example, "dry_run": False}
        first = self.request("POST", "/assemblies", data, _WORKSPACE).raise_for_status().json()["assembly"]
        source = self.workspaces[_WORKSPACE] / "plc" / "assemblies" / (first["id"] + ".json")
        pristine = source.read_bytes()
        copy = {"name": "装配副本", "sourceId": first["id"], "sourceRevision": first["revision"], "dry_run": False, "anotherScene": True}
        self.assertEqual(self.request("POST", "/assemblies", copy).status_code, 404)
        self.assertEqual(self.request("POST", "/assemblies", {**copy, "sourceRevision": "changed"}, _WORKSPACE).status_code, 409)
        with patch.object(assemblies.secrets, "token_hex", side_effect=[first["id"], "9" * 12]):
            result = self.request("POST", "/assemblies", copy, _WORKSPACE).raise_for_status().json()
        second = result["assembly"]
        self.assertEqual(second["id"], "9" * 12)
        self.assertEqual(second["parts"], first["parts"])
        self.assertEqual(source.read_bytes(), pristine)
        self.assertEqual(self.request("GET", "/assemblies/" + first["id"], workspace=_WORKSPACE).json()["assembly"], first)
        cyclic = {**data, "parts": [{**example["parts"][0], "parent": example["parts"][0]["id"]}]}
        missing = {**data, "parts": [{**example["parts"][0], "kind": "custom", "asset": "a" * 64}]}
        for invalid in (cyclic, missing, {**data, "id": first["id"]}, {**data, "dry_run": "false"}):
            self.assertEqual(self.request("POST", "/assemblies", invalid, _WORKSPACE).status_code, 422)
        self.assertEqual(self.client.post("/api/plc/assemblies", json=example).status_code, 403)
        self.assertEqual(self.request("DELETE", "/assemblies/" + first["id"], workspace=_WORKSPACE).status_code, 405)
        self.assertEqual(len(list(source.parent.iterdir())), 2)

    def test_simulation_copy_keeps_scene_but_does_not_copy_report(self):
        first = self.source_vsim()
        root = self.workspaces["local"] / "plc" / "vsims"
        source = root / first["id"]
        scene = (source / "scene.glb").read_bytes()
        config = (source / "vsim.json").read_bytes()
        (source / "report.json").write_text("{}", encoding="utf-8")
        options = {"name": "离线优化草案", "sourceId": first["id"], "config": {"description": "检查贴标位置"}}
        preview = self.request("POST", "/vsims", options).raise_for_status().json()
        self.assertTrue(preview["dry_run"])
        self.assertEqual(preview["check"]["errors"], 0)
        self.assertGreater(preview["scene"]["nodeCount"], 0)
        self.assertEqual(preview["source"]["sceneRevision"], first["sceneInfo"]["revision"])
        self.assertEqual(list(root.iterdir()), [source])
        body = {**options, "dry_run": False, "sourceUpdatedAt": first["updatedAt"], "camera": None,
                "sourceSceneRevision": first["sceneInfo"]["revision"], "bindings": first["scene"]["bindings"]}
        saved = self.request("POST", "/vsims", body).raise_for_status().json()
        self.assertFalse(saved["dry_run"])
        second = saved["vsim"]["id"]
        self.assertNotEqual(second, first["id"])
        get = self.client.get(f"/api/plc/vsims/{second}?include_check=true").raise_for_status().json()
        self.assertEqual(get["description"], "检查贴标位置")
        self.assertEqual(get["scene"]["bindings"], first["scene"]["bindings"])
        self.assertNotIn("camera", get["scene"])
        self.assertEqual(get["check"]["errors"], 0)
        self.assertEqual((root / second / "scene.glb").read_bytes(), scene)
        self.assertFalse((root / second / "report.json").exists())
        self.assertEqual((source / "scene.glb").read_bytes(), scene)
        self.assertEqual((source / "vsim.json").read_bytes(), config)

    def test_a_second_scene_is_refused_unless_it_is_for_another_station(self):
        data = {**self.example(), "dry_run": False}
        first = self.request("POST", "/assemblies", data).raise_for_status().json()
        self.assertNotIn("existingScenes", first)
        preview = self.request("POST", "/assemblies", self.example()).raise_for_status().json()
        self.assertEqual([row["id"] for row in preview["existingScenes"]], [first["assembly"]["id"]])
        self.assertIn("plc_update_assembly", preview["next"])
        refused = self.request("POST", "/assemblies", data)
        self.assertEqual(refused.status_code, 409)
        for text in (first["assembly"]["id"], "没有工站使用", "plc_update_assembly", "another_scene"):
            self.assertIn(text, refused.json()["detail"])
        self.assertEqual(len(assemblies.list_assemblies()["items"]), 1)
        second = self.request("POST", "/assemblies", {**data, "anotherScene": True}).raise_for_status().json()
        self.assertNotIn("next", second)
        self.assertEqual(len(assemblies.list_assemblies()["items"]), 2)
        # Another project has scenes of its own.
        self.request("POST", "/assemblies", data, _WORKSPACE).raise_for_status()

    def test_assembly_update_keeps_its_id_and_the_previous_version(self):
        first = self.request("POST", "/assemblies", {**self.example(), "dry_run": False}).raise_for_status().json()["assembly"]
        route = "/assemblies/" + first["id"]
        folder = self.workspaces["local"] / "plc" / "assemblies"
        pristine = (folder / (first["id"] + ".json")).read_bytes()
        extra = {**first["parts"][0], "id": "second"}
        body = {"revision": first["revision"], "name": "改名", "parts": [*first["parts"], extra]}
        preview = self.request("POST", route, body).raise_for_status().json()
        self.assertEqual((preview["saved"], preview["changes"]), (False, {"added": ["second"], "removed": [], "changed": []}))
        self.assertEqual((folder / (first["id"] + ".json")).read_bytes(), pristine)
        self.assertEqual(self.request("POST", route, {**body, "revision": "stale"}).status_code, 409)
        self.assertEqual(self.request("POST", route, body, _WORKSPACE).status_code, 404)
        self.assertEqual(self.request("POST", "/assemblies/" + "0" * 12, body).status_code, 404)

        with patch.object(mcp_scene, "_stations_using", return_value=[{"id": "a" * 12, "name": "工站"}]):
            saved = self.request("POST", route, {**body, "dry_run": False}).raise_for_status().json()
        self.assertEqual((saved["assembly"]["id"], saved["assembly"]["name"], len(saved["assembly"]["parts"])),
                         (first["id"], "改名", len(first["parts"]) + 1))
        self.assertIn("hmi_apply_assembly", saved["next"])
        self.assertEqual(len(list(folder.glob("*.json"))), 1)

        # Unchanged content does not create a version.
        revision = saved["assembly"]["revision"]
        same = self.request("POST", route, {"revision": revision, "dry_run": False}).raise_for_status().json()
        self.assertEqual((same["saved"], same["assembly"]["revision"]), (False, revision))
        moved = self.request("POST", route, {"revision": revision, "placements": [
            {"partId": "second", "anchor": "origin", "offsetMm": [500, 0, 0]}]}).raise_for_status().json()
        self.assertEqual(moved["changes"], {"added": [], "removed": [], "changed": ["second"]})

        back = {"revision": revision, "historyId": saved["historyId"], "dry_run": False}
        self.assertEqual(self.request("POST", route, {**back, "name": "同时改名"}).status_code, 422)
        restored = self.request("POST", route, back).raise_for_status().json()
        self.assertEqual((restored["assembly"]["name"], restored["assembly"]["parts"]), (first["name"], first["parts"]))
        self.assertEqual(restored["changes"]["removed"], ["second"])

    def test_bad_scene_reference_or_failed_copy_cannot_create_a_plan(self):
        first = self.source_vsim()
        root = self.workspaces["local"] / "plc" / "vsims"
        body = {"name": "候选方案", "sourceId": first["id"], "dry_run": False}
        binding = first["scene"]["bindings"][0]
        for malformed in ({"path": "C:/scene.glb"}, {"config": {"scene": {"file": "scene.glb"}}},
                          {"bindings": [{**binding, "node": "missing_node"}]},
                          {"bindings": [{**binding, "device": "missing_device"}]}):
            self.assertEqual(self.request("POST", "/vsims", {**body, **malformed}).status_code, 422)
        self.assertEqual(self.request("POST", "/vsims", {**body, "sourceSceneRevision": "changed"}).status_code, 409)
        self.assertEqual(self.request("POST", "/vsims", body, _WORKSPACE).status_code, 404)
        self.assertFalse(self.workspaces[_WORKSPACE].exists())
        with patch.object(vsims, "_write", side_effect=OSError("disk full")):
            self.assertEqual(self.request("POST", "/vsims", body).status_code, 422)
        self.assertEqual([entry.name for entry in root.iterdir()], [first["id"]])
        old = f'/api/plc/vsims/{first["id"]}/scene'
        self.assertEqual(self.client.post(old, headers={"x-hmistudio-window": "0"}, json={"path": "C:/test.glb"}).status_code, 403)

    def test_spatial_sensors_in_copy_still_use_geometry_and_io_validation(self):
        sid = self.client.post("/api/plc/sequences", json=SEQ).raise_for_status().json()["id"]
        first = self.client.post("/api/plc/vsims", json={**CONFIG, "sequenceId": sid}).raise_for_status().json()["id"]
        glb = fixture(self.home / "spatial.glb", layout(), x=.21)
        source = self.client.post(f"/api/plc/vsims/{first}/scene", headers={"x-hmistudio-window": "1"},
                                  json={"path": str(glb)}).raise_for_status().json()
        new = self.request("POST", "/vsims", {"name": "光电副本", "sourceId": first, "dry_run": False})
        ident = new.raise_for_status().json()["vsim"]["id"]
        copied = self.client.get(f"/api/plc/vsims/{ident}?include_check=true").raise_for_status().json()
        self.assertEqual(copied["scene"]["spatial"], source["scene"]["spatial"])
        self.assertEqual(copied["scene"]["spatial"]["links"][0]["position"], [.21, .1, .05])
        self.assertEqual(copied["check"]["errors"], 0)


class SceneMcpTests(SceneFixture, IsolatedAsyncioTestCase):
    @with_mcp
    async def test_registered_tools_use_explicit_workspace_and_preview_first(self):
        tools = {tool.name: tool for tool in (await self.mcp.list_tools()).tools}
        for name in ("plc_list_assembly_models", "plc_get_scene_schema", "plc_read_assembly"):
            self.assertTrue(tools[name].annotations.read_only_hint)
        for name in ("plc_create_assembly", "plc_update_assembly", "plc_create_vsim_with_scene"):
            self.assertFalse(tools[name].annotations.read_only_hint)
            self.assertIn("workspace_id", tools[name].input_schema["required"])
        guide = await self.mcp.call_tool("hmi_automation_guide", {"topic": "scene"})
        self.assertIn("1. `plc_list_assemblies`", guide.structured_content["guide"])
        search = await self.mcp.call_tool("plc_list_assembly_models", {
            "workspace_id": "local", "query": "suction cup", "category": "pneumatic",
        })
        self.assertFalse(search.is_error, search.content)
        part = search.structured_content["models"][0]["partTemplate"]
        self.assertEqual(part["kind"], "vacuum")
        ready = await self.mcp.call_tool("plc_create_assembly", {"workspace_id": "local", "name": "吸具工站", "parts": [part]})
        self.assertFalse(ready.is_error, ready.content)
        self.assertEqual(ready.structured_content["assembly"]["parts"][0]["axis"], "-Y")
        tool = await self.mcp.call_tool("plc_create_assembly", {"workspace_id": "local", **self.example()})
        self.assertFalse(tool.is_error, tool.content)
        self.assertTrue(tool.structured_content["dry_run"])
        self.assertFalse(self.workspaces["local"].exists())
        self.assertIn(("/plc/agent-scene/assemblies?workspaceId=local", "POST"), self.routed.calls)
        made = await self.mcp.call_tool("plc_create_assembly", {"workspace_id": "local", **self.example(), "dry_run": False})
        made = made.structured_content["assembly"]
        again = await self.mcp.call_tool("plc_create_assembly", {"workspace_id": "local", **self.example(), "dry_run": False})
        self.assertTrue(again.is_error)
        self.assertIn(made["id"], str(again.content))
        tool = await self.mcp.call_tool("plc_update_assembly", {
            "workspace_id": "local", "assembly": made["id"], "revision": made["revision"], "name": "改名", "dry_run": False})
        self.assertFalse(tool.is_error, tool.content)
        self.assertEqual((tool.structured_content["assembly"]["id"], tool.structured_content["assembly"]["name"]), (made["id"], "改名"))
        first = self.source_vsim()
        tool = await self.mcp.call_tool("plc_create_vsim_with_scene", {
            "workspace_id": "local", "source_id": first["id"], "name": "场景复测", "dry_run": False,
            "source_scene_revision": first["sceneInfo"]["revision"],
        })
        self.assertFalse(tool.is_error, tool.content)
        self.assertNotEqual(tool.structured_content["vsim"]["id"], first["id"])
        self.assertIn(("/plc/agent-scene/vsims?workspaceId=local", "POST"), self.routed.calls)
