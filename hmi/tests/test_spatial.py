"""Spatial metadata round-trip, IO ownership and scene replacement."""
import copy
import unittest
from pathlib import Path

from backend import vsim_scene
from backend.spatial import SpatialScene
from tests.test_plc_vsims import RouteFixture, glb_fixture


def link(node, parent=""):
    return dict(node=node, parent=parent, position=[0, 0, 0], rotation=[0, 0, 0, 1], scale=[1, 1, 1])


def layout():
    return dict(origin="1234567890ab", links=[link("Eye"), link("Axis"), link("Flag", "Axis")],
                probes=[dict(kind="photo", id="eye", name="前进光电", node="Eye", target="flag", items=False,
                             axis="X", offset=[22, 52, 0], range=250, width=100, height=100, delay=20,
                             normallyClosed=False, input="X_XExt", analog="", replace=True, count=1000, measure="position")],
                targets=[dict(node="Flag", id="flag", name="检测块", mass=.35, min=[-.02, 0, -.02],
                              max=[.02, .04, .02], motion="fixed")])


def fixture(path, spatial, x=.15, role="rod"):
    return glb_fixture(path, scene=0, scenes=[dict(nodes=[0, 1], extras=dict(studioSpatial=spatial))],
                       nodes=[dict(name="Eye", translation=[x, .1, .05]),
                              dict(name="Axis", children=[2], extras=dict(hmi_device="CylX", hmi_role=role, hmi_stroke=.296)),
                              dict(name="Flag", translation=[0, .01, 0])])


class SpatialTests(RouteFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.url = "/api/plc/vsims/" + self._create()
        self.path = Path(self.temp.name) / "spatial.glb"

    def install(self, data, **kwargs):
        fixture(self.path, data, **kwargs)
        return self.client.post(self.url + "/scene", json={"path": str(self.path)})

    def test_pose_comes_from_glb_and_survives_configuration_saves(self):
        res = self.install(layout())
        self.assertEqual(res.status_code, 200, res.text)
        saved = res.json()
        spatial = saved["scene"]["spatial"]
        self.assertEqual(spatial["links"][0]["position"], [.15, .1, .05])
        self.assertEqual(spatial["links"][2]["position"], [0, .01, 0])
        self.assertEqual(spatial["origin"], "1234567890ab")
        for window in ("0", "1"):
            body = copy.deepcopy(saved)
            body["scene"].pop("spatial")
            kept = self.client.post(self.url, json=body, headers={"x-hmistudio-window": window}).json()
            self.assertEqual(kept["scene"]["spatial"], spatial)
            self.assertEqual(kept["updatedAt"], saved["updatedAt"])
        moved = self.install(layout(), x=.21).json()
        self.assertNotEqual(moved["updatedAt"], saved["updatedAt"])
        self.assertEqual(moved["scene"]["spatial"]["links"][0]["position"][0], .21)
        plain = glb_fixture(self.path, nodes=[dict(name="Box")])
        cleared = self.client.post(self.url + "/scene", json={"path": str(plain)}).json()
        self.assertNotIn("spatial", cleared["scene"])
        self.assertNotEqual(cleared["updatedAt"], moved["updatedAt"])

    def test_invalid_wiring_does_not_replace_current_asset(self):
        saved = self.install(layout()).json()
        original = self.client.get(self.url + "/scene.glb").content
        for changes in (dict(input="Y_XExt"), dict(analog="X_GripOpen"), dict(input="Unknown"), dict(replace=False)):
            data = layout()
            data["probes"][0].update(changes)
            self.assertEqual(self.install(data).status_code, 422, changes)
        duplicate = layout()
        duplicate["probes"].append({**duplicate["probes"][0], "id": "eye2", "input": "x_xext"})
        self.assertEqual(self.install(duplicate).status_code, 422)
        self.assertEqual(self.client.get(self.url + "/scene.glb").content, original)
        self.assertEqual(self.client.get(self.url).json()["updatedAt"], saved["updatedAt"])

    def test_encoder_requires_a_live_compatible_drive(self):
        data = layout()
        data["probes"][0].update(kind="encoder", input="")
        data["targets"][0].update(node="Axis", motion="translate")
        self.assertEqual(self.install(data, role="body").status_code, 422)
        self.assertEqual(self.install(data).status_code, 200)
        data["targets"][0].update(motion="rotate")
        self.assertEqual(self.install(data).status_code, 422)

    def test_invalid_ranges_missing_mounts_and_changed_hierarchy_are_rejected(self):
        for changes in (dict(target="absent"), dict(range=0), dict(delay=60001), dict(count=0),
                        dict(kind="unknown"), dict(items=True), dict(kind="encoder")):
            data = layout()
            data["probes"][0].update(changes)
            with self.assertRaises(ValueError):
                SpatialScene.model_validate(data)
        bad = layout()
        bad["links"][2]["parent"] = "Eye"
        with self.assertRaisesRegex(ValueError, "父子关系"):
            vsim_scene.inspect_scene(fixture(self.path, bad))
        bad["links"][2]["parent"] = "nonexistent"
        with self.assertRaisesRegex(ValueError, "坐标链"):
            SpatialScene.model_validate(bad)
        bad = layout()
        bad["targets"][0].update(mass=-1)
        with self.assertRaises(ValueError):
            SpatialScene.model_validate(bad)

    def test_conveyor_requires_both_path_nodes(self):
        data = layout()
        data["targets"][0]["belt"] = dict(node="Axis", device="Feed", surface=.174, span=.528, side=.04)
        data["probes"][0]["items"] = True
        paths = [dict(node=f"flag_path_00{i}", device="Feed", axis="X", role="path", stroke=0, motion="translate")
                 for i in range(2)]
        body = {**self.config, "scene": {"spatial": data, "bindings": paths}}
        checks = "/api/plc/vsims/check"
        self.assertEqual(self.client.post(checks, json=body).json()["check"]["errors"], 0)
        paths.pop()
        self.assertGreater(self.client.post(checks, json=body).json()["check"]["errors"], 0)
        # One section of a longer belt keeps its own numbers and its share of the length.
        paths[:] = [dict(node=f"flag_path_00{i}", device="Feed", axis="X", role="path", stroke=0, motion="translate")
                    for i in (2, 3)]
        data["targets"][0]["belt"].update(start=.5, end=1)
        self.assertEqual(self.client.post(checks, json=body).json()["check"]["errors"], 0)
        data["targets"][0]["belt"].update(start=.5, end=.5)
        with self.assertRaisesRegex(ValueError, "分段范围"):
            SpatialScene.model_validate(data)

    def test_review_treats_a_fixed_belt_section_as_a_conveyor(self):
        from backend.assemblies import Assembly
        from backend.commissioning_review import assembly_review
        from backend.mcp_scene import _part_template
        part = {**_part_template("conveyor"), "joint": "fixed", "moving": "", "stroke": 0}
        config = {"devices": [{"id": "Feed", "kind": "conveyor"}]}
        def kinds(device):
            layout = Assembly.model_validate({"name": "皮带", "parts": [{**part, "device": device}]})
            return [issue["kind"] for issue in assembly_review(layout, config, None, "", 0, 10)["check"]["issues"]]
        self.assertEqual(kinds("Feed"), [])
        self.assertEqual(kinds(""), ["unbound"])
