import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.project_tree import create_router
from backend.storage import atomic_json
from backend.workspaces import SUPPORT_MARKER, WorkspaceCatalog


class SupportProjectsTests(unittest.TestCase):
    prefix = "/api/project-tree/support"
    headers = {"x-hmistudio-window": "1"}

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.data = self.root / "data"
        self.data.mkdir()
        self.catalog = WorkspaceCatalog(self.data)
        self.api = self.client(self.catalog)

    def client(self, catalog):
        app = FastAPI()
        app.include_router(create_router(catalog))
        client = TestClient(app)
        self.addCleanup(client.close)
        return client

    def post(self, suffix="", **body):
        return self.api.post(self.prefix + suffix, json=body, headers=self.headers)

    def group(self, **body):
        return self.api.post("/api/project-tree/folders", json=body, headers=self.headers)

    def test_desktop_authorization_required_for_every_operation(self):
        identity = "/" + "a" * 32
        for method, path, body in (
            ("GET", "", None), ("POST", "", {"name": "未授权"}),
            ("POST", "/attach", {"path": str(self.root)}), ("DELETE", identity, None),
            ("POST", identity + "/reveal", None),
        ):
            response = self.api.request(method, self.prefix + path, json=body)
            self.assertEqual(response.status_code, 403)
        self.assertEqual(list(self.data.iterdir()), [])

    def test_creation_same_name_different_locations_and_restart(self):
        name = "测试支持"
        a = self.post(name=name, parent="").json()
        group = self.group(name="测试工作区").json()
        b = self.post(name=name, parent=group["path"]).json()
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(Path(a["path"]), self.data / "support-projects" / name)
        self.assertEqual(Path(b["path"]), Path(group["path"]) / name)
        for row in (a, b):
            self.assertRegex(row["id"], r"^[a-f0-9]{32}$")
            self.assertTrue(row["available"])
            location = Path(row["path"])
            marker = location / SUPPORT_MARKER
            self.assertEqual(list(location.iterdir()), [marker])
            self.assertEqual(json.loads(marker.read_text("utf-8")), {"id": row["id"], "name": name})
            private = self.data / "support" / row["id"] / "project.json"
            expected = {"id": row["id"], "name": name, "path": str(location), "registered": True}
            self.assertEqual(json.loads(private.read_text("utf-8")), expected)
        restarted = self.client(WorkspaceCatalog(self.data))
        self.assertCountEqual(restarted.get(self.prefix, headers=self.headers).json(), [a, b])
        self.assertEqual(self.catalog.registrations(), {})

    def test_automation_link_is_local_guarded_and_separate_from_copies(self):
        support = self.post(name="华东售后").json()
        target = support["id"]
        first, second = [self.catalog.create(name)["id"] for name in ("包装线 A", "包装线 A 副本")]
        path = "/workspace/" + first
        def read(wid):
            result = self.api.get(self.prefix + "/workspace/" + wid, headers=self.headers)
            self.assertEqual(result.status_code, 200, result.text)
            return result.json()["supportId"]
        def change(wid=first, previous="", dest=target):
            return self.post(path, workspaceId=wid, supportId=dest, previous=previous)
        self.assertEqual(self.api.get(self.prefix + path).status_code, 403)
        self.assertEqual(self.api.post(self.prefix + path, json=dict(
            workspaceId=first, previous="", supportId=target)).status_code, 403)
        self.assertEqual(change(second).status_code, 409)
        self.assertEqual(change().status_code, 200)
        self.api = self.client(WorkspaceCatalog(self.data))
        self.assertEqual(read(first), target)
        self.assertEqual(read(second), "")
        self.assertEqual(read("local"), "")
        self.assertEqual(change(dest="").status_code, 409)
        self.api.delete(self.prefix + "/" + target, headers=self.headers)
        self.assertEqual(change(previous=target).status_code, 409)
        self.assertEqual(change(previous=target, dest="").status_code, 200)
        self.assertEqual(read(first), "")
        self.catalog.detach(first)
        self.assertEqual(self.api.get(self.prefix + path, headers=self.headers).status_code, 404)

    def test_detach_preserves_private_data_and_rejects_marker_copy(self):
        row = self.post(name="项目", parent=str(self.root)).json()
        location = Path(row["path"])
        private = self.data / "support" / row["id"]
        sentinel = private / "test-sentinel"
        sentinel.write_bytes(b"preserve")
        marker = location / SUPPORT_MARKER
        contents = marker.read_bytes()
        self.api.delete(self.prefix + "/" + row["id"], headers=self.headers).raise_for_status()
        self.assertFalse(json.loads((private / "project.json").read_text("utf-8"))["registered"])
        self.assertEqual(self.api.get(self.prefix, headers=self.headers).json(), [])
        self.assertEqual(marker.read_bytes(), contents)
        other = self.root / "copy"
        other.mkdir()
        (other / SUPPORT_MARKER).write_bytes(contents)
        self.assertEqual(self.post("/attach", path=str(other)).status_code, 409)
        self.assertEqual(self.post("/attach", path=str(location)).json(), row)
        self.assertEqual(self.post("/attach", path=str(location)).json(), row)
        self.assertEqual(sentinel.read_bytes(), b"preserve")
        self.assertEqual(self.api.get(self.prefix, headers=self.headers).json(), [row])

    @patch("backend.support_projects.subprocess.Popen")
    def test_unavailable_marker_never_reveals_another_folder(self, popen):
        row = self.post(name="项目", parent=str(self.root)).json()
        reveal = "/" + row["id"] + "/reveal"
        if os.name == "nt":
            self.post(reveal).raise_for_status()
            popen.assert_called_once_with(["explorer.exe", row["path"]])
            popen.reset_mock()
        marker = Path(row["path"]) / SUPPORT_MARKER
        marker.write_text(json.dumps({"id": row["id"], "name": "other"}), encoding="utf-8")
        self.assertEqual(self.post("/attach", path=row["path"]).status_code, 409)
        self.assertEqual(self.post(reveal).status_code, 404)
        self.assertEqual(self.api.get(self.prefix, headers=self.headers).json(), [dict(row, available=False)])
        popen.assert_not_called()

    def test_no_overlap_with_hmi_or_workspace_folders(self):
        row = self.post(name="项目", parent=str(self.root)).json()
        with self.assertRaisesRegex(ValueError, "技术支持项目"):
            self.catalog.register(row["path"], None)
        self.assertFalse((Path(row["path"]) / ".hmi-studio").exists())
        self.assertEqual(self.group(existing=True, parent=row["path"]).status_code, 409)
        self.assertEqual(self.post(name="子项目", parent=row["path"]).status_code, 409)
        self.assertEqual(self.post(name="项目", parent=str(self.root)).status_code, 409)
        self.assertEqual(self.post(name="子项目", parent=str(self.data / "support" / row["id"])).status_code, 409)
        self.assertEqual(self.post("/attach", path=str(self.data)).status_code, 409)
        for name in ("", "..", "a/b", r"a\b", "C:", "NUL", "LPT1.txt", "1."):
            self.assertEqual(self.post(name=name).status_code, 409)
        for parent in ("relative", str(self.data), str(self.root / "data" / ".."), r"\\invalid\folder"):
            self.assertEqual(self.post(name="x", parent=parent).status_code, 409)

    def test_no_reparse_point_traversal(self):
        alias = self.root / "alias"
        target = self.root / "destination"
        target.mkdir()
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(target), str(alias))
            self.addCleanup(alias.rmdir)
        else:
            alias.symlink_to(target, target_is_directory=True)
        self.assertEqual(self.post(name="test", parent=str(alias)).status_code, 409)
        self.assertEqual(self.post("/attach", path=str(alias)).status_code, 409)
        self.assertEqual(list(target.iterdir()), [])

    def test_failed_publication_leaves_no_registration_and_allows_retry(self):
        def fail_marker(path, value):
            if path.name == SUPPORT_MARKER:
                raise OSError("测试写入中断")
            atomic_json(path, value)

        with patch("backend.support_projects.atomic_json", side_effect=fail_marker):
            self.assertEqual(self.post(name="新建失败").status_code, 409)
        self.assertEqual(self.api.get(self.prefix, headers=self.headers).json(), [])
        self.assertEqual(list((self.data / "support").iterdir()), [])
        self.assertTrue(self.post(name="新建失败").json()["available"])
