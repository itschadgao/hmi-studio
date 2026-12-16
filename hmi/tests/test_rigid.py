"""Validation and persistence of rigid-body assemblies, including old scenes and failed replacement."""
import copy
from pathlib import Path
from unittest import TestCase

from backend.assemblies import Assembly
from backend.spatial import SpatialScene
from tests.test_assemblies import component
from tests.test_plc_vsims import RouteFixture, glb_fixture
from tests.test_spatial import link


def material():
    return dict(shape="box", friction=.55, bounce=.2, velocity=[0, 0, 0])


def record():
    body = dict(**material(), id="load", name="工件", node="Load", mass=.35, mode="dynamic",
                min=[-.01, 0, -.01], max=[.01, .04, .01])
    grip = dict(id="jaw", name="夹具", node="Tool", device="Grip", finger="Finger",
                offset=[0, .01, 0], reach=[.03, .02, .04])
    return dict(origin="rigid-lift", probes=[], targets=[],
                links=[link("Load"), link("Tool"), link("Finger", "Tool")],
                physics=dict(floor=True, gravity=9.81, bodies=[body], grips=[grip]))


def model(path, data):
    nodes = [dict(name="Load", translation=[.1, .28, .03]), dict(name="Tool", children=[2]),
             dict(name="Finger", extras=dict(hmi_role="finger_l", hmi_device="Grip", hmi_stroke=.006))]
    return glb_fixture(path, scene=0, scenes=[dict(nodes=[0, 1], extras=dict(studioSpatial=data))], nodes=nodes)


class RigidDataTests(TestCase):
    def test_invalid_physics_never_reaches_the_solver(self):
        for changes in (dict(mass=0), dict(min=[.02, 0, 0]), dict(bounce=1.01), dict(friction=-1),
                        dict(velocity=[0, 60000, 0]), dict(node="Finger"), dict(node="Missing")):
            with self.subTest(changes=changes):
                data = record()
                data["physics"]["bodies"][0].update(changes)
                with self.assertRaises(ValueError):
                    SpatialScene.model_validate(data)
        data = record()
        data["physics"]["bodies"] *= 2
        with self.assertRaises(ValueError):
            SpatialScene.model_validate(data)
        data = record()
        data["physics"]["grips"][0]["finger"] = "Load"
        with self.assertRaises(ValueError):
            SpatialScene.model_validate(data)

    def test_assembly_cannot_drive_free_bodies_twice(self):
        rigid = dict(**material(), mode="dynamic", offset=[0, 10, 0], reach=[10, 10, 10], hold=.3)
        base = component("a", rigid=rigid, joint="fixed")
        valid = dict(name="试验", parts=[base], physics=dict(gravity=4.905, floor=True))
        self.assertEqual(Assembly.model_validate(valid).physics.gravity, 4.905)
        for extra in (dict(joint="translate"), dict(device="Motor"), dict(mass=0)):
            with self.assertRaises(ValueError):
                Assembly.model_validate({**valid, "parts": [{**base, **extra}]})
        with self.assertRaises(ValueError):
            Assembly.model_validate({**valid, "parts": [base, component("b", parent="a", rigid={**rigid, "mode": "surface"})]})
        with self.assertRaises(ValueError):
            Assembly.model_validate({**valid, "physics": dict(gravity=-1, floor=True)})


class RigidRoutes(RouteFixture, TestCase):
    def setUp(self):
        super().setUp()
        self.config = copy.deepcopy(self.config)
        self.path = Path(self.temp.name) / "physics.glb"

    def test_legacy_pick_point_and_spatial_capture_are_mutually_exclusive(self):
        url = "/api/plc/vsims/" + self._create()
        response = self.client.post(url + "/scene", json={"path": str(model(self.path, record()))})
        self.assertEqual(response.status_code, 422)
        self.assertIn("空间夹持", response.text)
        self.assertIsNone(self.client.get(url).json()["scene"]["file"])

    def test_round_trip_writes_real_node_positions_and_rejects_bad_replacement(self):
        next(d for d in self.config["devices"] if d["kind"] == "gripper")["params"].pop("pickFrom")
        url = "/api/plc/vsims/" + self._create()
        data = record()

        def install():
            return self.client.post(url + "/scene", json={"path": str(model(self.path, data))})

        response = install()
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        spatial = saved["scene"]["spatial"]
        self.assertEqual(spatial["links"][0]["position"], [.1, .28, .03])
        self.assertEqual(spatial["physics"], data["physics"])
        unbound = copy.deepcopy(saved)
        unbound["scene"]["bindings"].clear()
        self.assertEqual(self.client.post(url, json=unbound).status_code, 422)
        data["physics"]["gravity"] = 4.905
        changed = install().json()
        self.assertNotEqual(changed["updatedAt"], saved["updatedAt"])
        previous = self.client.get(url + "/scene.glb").content
        data["physics"]["bodies"][0]["mass"] = 0
        self.assertEqual(install().status_code, 422)
        self.assertEqual(self.client.get(url + "/scene.glb").content, previous)
        self.assertEqual(self.client.get(url).json()["scene"]["spatial"]["physics"]["gravity"], 4.905)
