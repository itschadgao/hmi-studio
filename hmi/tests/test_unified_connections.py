import copy
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
from backend import app as backend
from backend.models import Project
from backend.siemens import Bind, Connections
from backend.storage import Store


class PortalBridge:
    """A deterministic engineering-screen boundary with explicit readback and conflicts."""

    def __init__(self):
        self.screen = None
        self.writes = 0
        self.called = Event()

    def __call__(self, operation, pid=0, data=None):
        if operation == "instances":
            return {"instances": [{"id": 42, "instanceKey": "42-1"}]}
        if operation == "read":
            return {"screen": copy.deepcopy(self.screen)}
        assert operation == "apply" and pid == 42
        self.writes += 1
        self.called.set()
        if self.screen is not None and self.screen != data["expected"]:
            raise ValueError("native baseline changed")
        if self.screen is None:
            self.screen = {
                "name": data["screen"],
                "width": data["width"],
                "height": data["height"],
                "background": data["background"],
                "items": [],
            }
        objects = {r["name"]: r for r in self.screen["items"]}
        for change in data["changes"]:
            row = objects.setdefault(
                change["name"], {"name": change["name"], "type": change["type"], "attributes": {}}
            )
            row["attributes"].update(copy.deepcopy(change["attributes"]))
        self.screen["items"] = list(objects.values())
        if "background" in data:
            self.screen["background"] = data["background"]
        return {"screen": copy.deepcopy(self.screen), "applied": True}


class UnifiedTests(TestCase):
    def test_offline_project_is_saved_without_a_native_export_job(self):
        with TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            with patch.object(backend, "store", store), patch.object(backend, "pool") as pool:
                api = TestClient(backend.app)
                p = api.post(
                    "/api/projects",
                    json={
                        "targetPlatform": "siemens",
                        "name": "测试",
                        "pages": [{"name": "首页", "id": "p"}],
                    },
                ).json()
                self.assertEqual(api.get("/api/projects").json()[0]["targetPlatform"], "siemens")
                self.assertEqual(api.post(f"/api/projects/{p['id']}/exports").status_code, 409)
                self.assertEqual(api.get(f"/api/projects/{p['id']}/siemens").json()["state"], "disconnected")
                pool.submit.assert_not_called()

    def test_conflicting_native_edit_pauses_binding_and_keeps_local_draft(self):
        bridge = PortalBridge()
        manager = Connections(bridge)
        with TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            project = store.save(
                Project.model_validate(
                    {
                        "name": "测试",
                        "targetPlatform": "siemens",
                        "pages": [
                            {
                                "id": "p",
                                "name": "主画面",
                                "controls": [
                                    {
                                        "id": "r",
                                        "name": "矩形",
                                        "kind": "rectangle",
                                        "x": 4,
                                        "y": 5,
                                        "w": 80,
                                        "h": 30,
                                    }
                                ],
                            }
                        ],
                    }
                ),
                create=True,
            )
            bind = Bind(
                processId=42,
                instanceKey="42-1",
                tiaProject="Demo",
                projectPath="C:/Temp/Demo.ap21",
                device="Unified",
                screen="Screen_1",
                mode="create",
                pageId="p",
                expectedRevision=1,
            )
            manager.connect(store, project.id, bind)
            bridge.screen["items"][0]["attributes"]["Left"] = 99
            project.pages[0].controls[0].x = 20
            saved = store.save(project)
            manager.on_saved(store, saved)
            manager.pool.shutdown(wait=True)
            state = manager.inspect_status(store, project.id)
            self.assertEqual(state["state"], "paused")
            self.assertEqual(state["confirmedRevision"], 1)
            self.assertEqual(bridge.screen["items"][0]["attributes"]["Left"], 99)
            self.assertEqual(store.load(project.id).pages[0].controls[0].x, 20)
            manager.on_saved(store, saved)
            self.assertEqual(bridge.writes, 2)
            differences = manager.compare(store, project.id)
            self.assertEqual(differences["local"], ["矩形"])
            self.assertTrue(differences["remote"])

    def test_read_existing_screen_preserves_unknown_objects_and_old_page(self):
        bridge = PortalBridge()
        bridge.screen = {
            "name": "Screen_1",
            "width": 800,
            "height": 480,
            "background": "#ffffff",
            "items": [
                {"name": "Gauge", "type": "ThirdPartyGauge", "attributes": {}},
                {
                    "name": "Box",
                    "type": "HmiRectangle",
                    "attributes": {"Left": 1, "Top": 2, "Width": 30, "Height": 40},
                },
            ],
        }
        manager = Connections(bridge)
        with TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            p = store.save(
                Project.model_validate(
                    {"name": "测试", "targetPlatform": "siemens", "pages": [{"id": "p", "name": "离线页"}]}
                ),
                create=True,
            )
            req = Bind(
                processId=42,
                instanceKey="42-1",
                tiaProject="Demo",
                projectPath="C:/Demo.ap21",
                device="HMI",
                screen="Screen_1",
                mode="existing",
                pageId="p",
                expectedRevision=1,
            )
            added = manager.connect(store, p.id, req)["project"]
            self.assertEqual(added["pages"][0]["name"], "离线页")
            self.assertEqual(len(added["pages"][1]["controls"]), 1)
            self.assertEqual(bridge.writes, 0)
            self.assertEqual(len(bridge.screen["items"]), 2)
        manager.pool.shutdown()
