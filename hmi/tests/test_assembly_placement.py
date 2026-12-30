"""The assembly MCP and desktop must agree on model-local placement at zero pose."""
import math
from unittest import IsolatedAsyncioTestCase, TestCase

from tests.test_mcp_scene import SceneFixture, with_mcp


class PlacementTests(SceneFixture, TestCase):
    def models(self):
        return {row["kind"]: row for row in self.request("GET", "/models").raise_for_status().json()["models"]
                if row["source"] == "builtin"}

    def test_scaled_rotated_moving_frame_preserves_offsets_and_shape(self):
        models = self.models()
        self.assertEqual(models["slide"]["anchorsMm"]["movingTop"], [-148, 64.875, 0])
        self.assertEqual(models["conveyor"]["anchorsMm"]["surface"], [0, 174, 0])
        self.assertEqual(models["roller"]["anchorsMm"]["surface"], [0, 182, 0])
        self.assertEqual(models["servo"]["anchorsMm"]["shaftEnd"], [101.5, 44, 0])
        slide = dict(models["slide"]["partTemplate"], rotation=[0, 90, 0], scale=2)
        child = dict(models["carton"]["partTemplate"], kind="box", parent="slide", size=[20, 40, 25])
        rules = [{"partId": "carton", "anchor": "bottom", "targetId": "slide", "targetAnchor": "movingTop",
                  "offsetMm": [12, 0, 5]},
                 {"partId": "slide", "anchor": "origin", "offsetMm": [100, 300, -80]}]
        body = {"name": "旋转滑台", "parts": [child, slide], "placements": rules}
        reply = self.request("POST", "/assemblies", body).raise_for_status().json()
        self.assertFalse(self.workspaces["local"].exists())
        child_row, parent_row = reply["placementReport"]["parts"]
        self.assertEqual(parent_row["jointMm"], [100, 394, 216])
        self.assertEqual(parent_row["movingTopMm"], [100, 429.75, 216])
        self.assertEqual(child_row["alignedAtMm"], [105, 429.75, 204])
        self.assertEqual(child_row["worldOriginMm"], child_row["alignedAtMm"])
        self.assertEqual(reply["assembly"]["parts"][0]["position"], [12, 35.75, 5])
        self.assertEqual(reply["placementReport"]["warningCount"], 0)
        saved = self.request("POST", "/assemblies", {**body, "dry_run": False}).raise_for_status().json()["assembly"]
        self.assertNotIn("placements", saved)
        readback = self.request("GET", "/assemblies/" + saved["id"]).raise_for_status().json()
        self.assertEqual(saved, readback["assembly"])
        self.assertEqual(readback["placementReport"]["parts"][0]["worldOriginMm"], [105, 429.75, 204])
        self.assertEqual(readback["placementReport"]["parts"][0]["worldBoundsMm"], child_row["worldBoundsMm"])

    def test_pipework_meets_at_ports_and_turns_to_face(self):
        models = self.models()
        self.assertEqual([p["id"] for p in models["pump"]["ports"]], ["in", "out"])
        self.assertNotIn("ports", models["servo"])
        part = lambda kind, ident, **more: dict(models[kind]["partTemplate"], id=ident, **more)
        parts = [part("pump", "pump", rotation=[0, 40, 0]), part("elbow", "e1"), part("pipeline", "p1"), part("elbow", "e2", scale=.8)]
        join = lambda a, own, b, other: {"partId": a, "anchor": "port:" + own, "targetId": b, "targetAnchor": "port:" + other, "face": True}
        rules = [join("e1", "a", "pump", "out"), join("p1", "b", "e1", "b"), join("e2", "a", "p1", "a")]
        reply = self.request("POST", "/assemblies", {"name": "管路", "parts": parts, "placements": rules}).raise_for_status().json()
        rows = {row["id"]: row["portsMm"] for row in reply["placementReport"]["parts"]}
        for a, own, b, other in (("e1", "a", "pump", "out"), ("p1", "b", "e1", "b"), ("e2", "a", "p1", "a")):
            for x, y in zip(rows[a][own], rows[b][other]):
                self.assertAlmostEqual(x, y, places=2)
        # The straight pipe leaves the elbow instead of running back through it.
        away = [math.dist(rows["pump"]["out"], rows["p1"][end]) for end in "ab"]
        self.assertGreater(away[0], away[1])
        # Parts that meet at their ports are not reported as overlapping, also once only the positions are left.
        saved = self.request("POST", "/assemblies", {"name": "管路", "parts": reply["assembly"]["parts"]}).raise_for_status().json()
        for report in (reply["placementReport"], saved["placementReport"]):
            pairs = {frozenset((row["part"], row["other"])) for row in report["connections"]}
            self.assertEqual(pairs, {frozenset(pair) for pair in (("pump", "e1"), ("e1", "p1"), ("p1", "e2"))})
            self.assertEqual({frozenset((w["part"], w["target"])) for w in report["warnings"] if w["kind"] == "portSize"},
                             {frozenset(("pump", "e1")), frozenset(("p1", "e2"))})
            self.assertFalse([w for w in report["warnings"] if w["kind"] == "possibleOverlap"
                              and frozenset((w["part"], w["other"])) in pairs])
        # Moved apart along the pipe, the connection is gone.
        loose = [dict(p, position=[v + 5 for v in p["position"]]) if p["id"] == "e2" else p for p in reply["assembly"]["parts"]]
        report = self.request("POST", "/assemblies", {"name": "管路", "parts": loose}).raise_for_status().json()["placementReport"]
        self.assertEqual(len(report["connections"]), 2)
        for bad in ({"anchor": "port:x"}, {"targetAnchor": "top"}):
            failed = self.request("POST", "/assemblies", {"name": "管路", "parts": parts, "placements": [{**rules[0], **bad}]})
            self.assertEqual(failed.status_code, 422, failed.text)

    def test_rejects_invalid_rules_before_creating_files(self):
        example = self.example()
        child = dict(example["parts"][0], id="child", parent="slide")
        valid = {"partId": "slide", "anchor": "origin"}
        for rules in ([valid, valid], [{**valid, "targetId": "child"}], [{**valid, "targetId": "slide"}],
                      [{**valid, "targetId": "missing"}], [{**valid, "partId": "unknown"}],
                      [{**valid, "anchor": "probe"}], [{**valid, "targetAnchor": "top"}],
                      [{**valid, "offsetMm": [1, 0]}], [{**valid, "anchor": "bottom", "offsetMm": [0, 0, 1e9]}],
                      [{**valid, "offset": [1, 2, 3]}]):
            with self.subTest(rules=rules):
                data = {**example, "parts": [*example["parts"], child], "placements": rules, "dry_run": False}
                self.assertEqual(self.request("POST", "/assemblies", data).status_code, 422)
        self.assertFalse(self.workspaces["local"].exists())

    def test_warnings_for_overlap_and_below_floor_preserve_authored_positions(self):
        template = self.models()["servo"]["partTemplate"]
        first = dict(template, position=[50, -10, 20])
        data = {"name": "原稿", "parts": [first, {**first, "id": "second"}]}
        result = self.request("POST", "/assemblies", data).raise_for_status().json()
        self.assertEqual(result["assembly"]["parts"][0]["position"], first["position"])
        self.assertEqual([row["kind"] for row in result["placementReport"]["warnings"]],
                         ["belowFloor", "belowFloor", "possibleOverlap"])
        self.assertEqual(result["placementReport"]["parts"][0]["worldBoundsMm"]["min"], [-28, -6, -20])
        parts = [dict(template, id="servo_"+str(i)) for i in range(128)]
        report = self.request("POST", "/assemblies", {**data, "parts": parts}).json()["placementReport"]
        self.assertEqual((report["warningCount"], len(report["warnings"]), report["omitted"]), (8128, 32, 8096))

    def test_rotation_and_drive_are_not_inferred_from_placement(self):
        models = self.models()
        first = dict(models["slide"]["partTemplate"], parent="servo", source="servo")
        result = self.request("POST", "/assemblies", {"name": "旋转安装", "parts": [first, models["servo"]["partTemplate"]]})
        self.assertIn("rotatingMount", [w["kind"] for w in result.json()["placementReport"]["warnings"]])
        first = dict(first, parent="", source="")
        part = dict(models["sensor"]["partTemplate"], scale=2, rotation=[0, 0, 90])
        result = self.request("POST", "/assemblies", {"name": "光电定位", "parts": [first, part],
            "placements": [{"partId": "sensor", "anchor": "probe", "targetId": "slide", "targetAnchor": "movingTop"}]})
        self.assertEqual(result.json()["placementReport"]["parts"][1]["probeMm"], [-148, 64.875, 0])
        self.assertEqual(result.json()["assembly"]["parts"][1]["parent"], "")
        self.assertEqual(result.json()["placementReport"]["warnings"][0]["kind"], "mount")


class PlacementMcpTests(SceneFixture, IsolatedAsyncioTestCase):
    @with_mcp
    async def test_real_mcp_replays_schema_example_and_aligns_shaft_ends(self):
        schema = await self.mcp.call_tool("plc_get_scene_schema", {"workspace_id": "local"})
        example = schema.structured_content["placementExample"]
        reply = await self.mcp.call_tool("plc_create_assembly", {"workspace_id": "local", **example})
        self.assertFalse(reply.is_error, str(reply.content)[:400])
        data = reply.structured_content
        self.assertTrue(data["dry_run"])
        self.assertEqual(data["assembly"]["parts"][1]["position"], [372.5, 97, 0])
        slide, servo = data["placementReport"]["parts"]
        self.assertEqual(slide["shaftEndMm"], [251, 141, 0])
        self.assertEqual(servo["shaftEndMm"], [271, 141, 0])
        self.assertEqual(data["placementReport"]["warningCount"], 0)
        self.assertFalse(self.workspaces["local"].exists())
