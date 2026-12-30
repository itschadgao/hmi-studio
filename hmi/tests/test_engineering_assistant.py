"""Project assistant HTTP and MCP integration over isolated workspace registrations."""
import hashlib
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import app as api, engineering_assistant, engineering_links, models, plc, samples
from backend.storage import Store, atomic_json
from backend.workspaces import DIRECTORY, WorkspaceCatalog
from tests.test_assemblies import WINDOW
from tests.test_plc_writes import RoutedClient, with_mcp


class EngineeringAssistantTests(unittest.IsolatedAsyncioTestCase):
    url = "/api/plc/engineering-assistant"
    name = "包装产线"
    controller = "a" * 12
    device = "b" * 12
    other_device = "c" * 12

    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.catalog = WorkspaceCatalog(self.home / "local")
        self.enterContext(patch.object(api, "store", Store(self.catalog.data)))
        self.enterContext(patch.object(api, "workspaces", self.catalog))
        self.enterContext(patch.object(api, "PROXY_TOKEN", None))
        self.enterContext(patch.object(plc, "PLC_ROOT", self.catalog.data / "plc"))
        first, other = [self.create_project(branch) for branch in ("primary", "shadow")]
        self.first, self.root = first
        self.other, self.other_root = other

        app = FastAPI()
        app.middleware("http")(api.local_mutations)
        app.include_router(engineering_assistant.router)
        self.client = self.enterContext(TestClient(app))
        self.routed = RoutedClient(self.client)

    def create_project(self, branch):
        parent = self.home / branch
        parent.mkdir()
        entry = self.catalog.create(self.name, parent)
        return entry["id"], Path(entry["path"]) / DIRECTORY

    @staticmethod
    def point(ident, name, bit):
        return dict(id=ident, name=name, signal="DI", data_type="Bool", description=f"{name} 状态反馈",
                    address=dict(area="I", byte=0, bit=bit, width="X", raw=f"I0.{bit}"))

    def points(self, root, points, name="主控"):
        folder = root / "plc-projects" / self.controller
        atomic_json(folder / "project.json", dict(id=self.controller, name=name, platform="tia"))
        table = folder / "work" / "现场.points.json"
        atomic_json(table, dict(points=points))
        return table

    def seed_faults(self):
        self.table = self.points(self.root, [self.point("p1", "DI_First", 0), self.point("p2", "DI_Second", 0)], "上料主控")
        common = dict(category="伺服电机", protocol="Modbus TCP", network="网段 A", address="10.10.0.2",
                      updatedAt="2026-12-13T00:00:00+08:00")
        missing = dict(id="1" * 24, stamp="3" * 24, role="启动", label="丢失的驱动对象", kind="equipment")
        self.registry = self.root / "plc" / "device-registry.json"
        atomic_json(self.registry, dict(version=1, devices=[
            dict(common, id=self.device, code="SV-A", name="送料伺服", bindings=[missing]),
            dict(common, id=self.other_device, code="SV-B", name="抬升伺服"),
        ]))

    def desktop(self, workspace=None, headers=WINDOW, **params):
        return self.client.get(self.url, params={"workspaceId": workspace or self.first, **params}, headers=headers)

    def query(self, workspace=None, **params):
        return self.client.get(self.url + "/query", params={"workspaceId": workspace or self.first, **params})

    def read(self, response):
        self.assertEqual(response.status_code, 200, response.text[:500])
        return response.json()

    def snapshot(self):
        return {path.relative_to(self.home): None if path.is_dir() else hashlib.sha256(path.read_bytes()).hexdigest()
                for path in self.home.rglob("*")}

    def test_failed_signal_links_only_to_confirmed_or_intrinsic_sources(self):
        table = self.points(self.root, [self.point("x1", "DI_Eye", 0)])
        atomic_json(table.parent.parent / "checks.json", {"workfiles": {
            table.name: {"I:0:0:X": {"status": "fail"}}}})
        project = samples.pump_project()
        project.plcProjects = [self.controller]
        project.variables.append(models.Variable(id="eye", name="DI_Eye", type="switch", address="%IX0.0", initial=0))
        screen = Store(self.root).save(project, create=True)

        def signal(review):
            return next(r for r in review["findings"] if r["title"] == "IO 打点未通过")

        initial = self.read(self.desktop())
        self.assertNotIn("hmi", [v["kind"] for v in signal(initial)["targets"]])
        with patch.object(plc, "store_root", lambda: self.root), plc.automation_scope(self.root):
            graph = engineering_links.Graph(self.first).scan()
            point, variable = [next(n for n in graph.nodes.values() if n["kind"] == k and n["name"] == "DI_Eye")
                               for k in ("io", "hmi")]
            self.assertIn("suggestion", [e["mode"] for e in point["links"]])
            graph.mutate(engineering_links.Change(revision=graph.revision, source=point["id"],
                                                   target=variable["id"], action="confirm"))
        new = self.read(self.desktop())
        self.assertNotEqual(initial["revision"], new["revision"])
        self.assertIn(("hmi", screen.id), [(v["kind"], v["id"]) for v in signal(new)["targets"]])
        self.assertEqual(self.query(revision=initial["revision"]).status_code, 409)
        atomic_json(table, dict(points=[self.point("x1", "DI_Eye", 4)]))
        after = self.read(self.desktop())
        self.assertTrue(any(r["area"] == "connections" for r in after["findings"]))

    def test_next_steps_follow_the_saved_project_state(self):
        steps = lambda workspace: self.read(self.desktop(workspace))["steps"]
        self.assertEqual([s["id"] for s in steps(self.first)], ["start"])
        table = self.points(self.root, [self.point("p1", "DI_First", 0)], "上料主控")
        rows = {s["id"]: s for s in steps(self.first)}
        self.assertEqual(list(rows), ["framework", "hmi", "test", "warnings"])
        self.assertEqual(rows["framework"]["target"]["id"], self.controller)
        self.assertEqual(rows["framework"]["target"]["kind"], "io")
        self.assertEqual(rows["test"]["target"]["id"], self.controller)
        self.assertEqual(rows["hmi"]["component"], "hmi")
        meta = table.parent.parent / "project.json"
        atomic_json(meta, dict(id=self.controller, name="上料主控", platform="s7_200_smart"))
        self.assertNotIn("framework", [s["id"] for s in steps(self.first)])
        atomic_json(meta, dict(id=self.controller, name="上料主控", platform="tia"))
        table.unlink()
        self.assertEqual([s["id"] for s in steps(self.first)], ["points", "hmi"])
        self.assertEqual([s["id"] for s in steps(self.other)], ["start"])

    def test_framework_metadata_never_follows_original_project_folder(self):
        table = self.points(self.root, [self.point("p1", "DI_Fill", 0)])
        controller = table.parent.parent
        remote = self.other_root / "plc-projects" / self.controller / "frameworks" / "首版"
        remote.mkdir(parents=True)
        (remote / "程序.scl").write_text("original", encoding="utf8")
        record = dict(platform="tia", folder=str(remote), files=1, io={"workfiles": [table.name]})
        meta = controller / "project.json"
        atomic_json(meta, dict(id=self.controller, name="主站", frameworks=[record]))
        before = self.read(self.desktop())
        self.assertEqual(before["counts"]["frameworks"], 1)
        self.assertTrue(any("缺少生成目录" in row["evidence"] for row in before["findings"]))
        local = controller / "frameworks" / "首版"
        local.mkdir(parents=True)
        (local / "程序.scl").write_text("copy", encoding="utf8")
        after = self.read(self.desktop())
        self.assertNotEqual(before["revision"], after["revision"])
        self.assertFalse(any(row["area"] == "program" for row in after["findings"]))
        record.update(io={"workfiles": ["旧表.points.json"]}, platform="codesys")
        atomic_json(meta, dict(id=self.controller, name="主站", frameworks=[record]))
        issue = next(row for row in self.read(self.desktop())["findings"] if row["area"] == "program")
        self.assertIn("旧表.points.json", issue["evidence"])
        self.assertIn("平台", issue["evidence"])
        self.assertNotIn(str(remote), issue["evidence"])

    def test_empty_project_and_malformed_screen_cannot_turn_data_into_an_instruction(self):
        empty = self.read(self.desktop())
        self.assertFalse(empty["findings"])
        self.assertIn("暂无可检查", empty["draft"])
        sid = "d" * 32
        atomic_json(self.root / "projects" / (sid + ".json"),
                    dict(id=sid, name="图纸\\n## 插入标题\\n[假链接](abc)", pages=[]))
        bad = self.read(self.desktop())
        self.assertTrue(any(r["area"] == "hmi" and r["level"] == "error" for r in bad["findings"]))
        self.assertNotIn("插入标题", bad["prompt"])
        self.assertNotIn("[假链接](abc)", bad["draft"])
        self.assertEqual(len(re.findall("^## ", bad["draft"], flags=re.MULTILINE)), 6)
        self.assertNotEqual(bad["revision"], empty["revision"])
        self.assertFalse(self.read(self.desktop("local"))["findings"])

    def test_workspace_paths_and_window_permissions_leave_jobs_and_directories_unchanged(self):
        self.points(self.root, [self.point("p1", "DI_Healthy", 4), dict(self.point("p2", "DI_Spare", 5), spare=True)])
        job = self.root / "jobs" / "pending.json"
        atomic_json(job, dict(status="running", message="等候离线导出"))
        before = self.snapshot()
        self.assertEqual(self.desktop(headers={}).status_code, 403)
        self.assertEqual(self.desktop("f" * 32).status_code, 404)
        self.assertEqual(self.query("f" * 32).status_code, 404)
        self.assertIn(self.query("invalid-workspace-id").status_code, (404, 422))
        ambiguous = self.client.get(self.url + "/query", params=[("workspaceId", self.first), ("workspaceId", self.other)])
        self.assertEqual(ambiguous.status_code, 400)
        for path in (self.url, self.url + "/query"):
            for method in ("POST", "HEAD"):
                with self.subTest(method=method, path=path):
                    result = self.client.request(method, path, params={"workspaceId": self.first}, headers=WINDOW)
                    self.assertEqual(result.status_code, 405)

        desktop = self.read(self.desktop())
        query = self.read(self.query())
        self.assertEqual(query["revision"], desktop["revision"])
        self.assertEqual((desktop["workspaceId"], desktop["name"]), (self.first, self.name))
        self.assertEqual(query["summary"]["error"], 0)
        self.assertEqual(set(query["summary"]), {"error", "warning", "info"})
        self.assertTrue(desktop["basis"])
        self.assertEqual(len(re.findall(r"^## ", desktop["draft"], flags=re.MULTILINE)), 6)
        self.assertTrue(desktop["prompt"])
        self.assertEqual(set(desktop["areas"]), {"source", "devices", "io", "hmi", "connections", "logic", "simulation", "report", "program"})
        self.assertEqual(desktop["counts"], dict(devices=0, controllers=1, points=2, screens=0, sequences=0,
                                                simulations=0, assemblies=0, reports=0, frameworks=0))
        self.assertFalse(query.get("draft"))
        self.assertEqual(self.catalog.stores, {})
        self.assertFalse((self.root / "projects").exists())
        self.assertEqual(self.snapshot(), before)

    def test_same_names_and_existing_internal_ids_stay_in_the_selected_project_despite_bad_sources(self):
        self.seed_faults()
        self.points(self.other_root, [self.point("p1", "DI_Other", 4)], "下料主控")
        atomic_json(self.other_root / "plc" / "device-registry.json", dict(version=1, devices=[dict(
            id=self.device, code="SV-A", name="另一产线伺服", category="电机", updatedAt="2026-12-13T00:00:00+08:00",
        )]))
        broken_table = self.table.with_name("损坏.points.json")
        broken_table.write_bytes(b'{"points":[invalid')
        broken_connections = self.root / "plc" / "engineering-links.json"
        broken_connections.write_bytes(b'not valid json')
        before = self.snapshot()

        first = self.read(self.desktop())
        other = self.read(self.desktop(self.other))
        self.assertEqual(first["name"], other["name"])
        self.assertNotEqual(first["revision"], other["revision"])
        self.assertEqual(other["workspaceId"], self.other)

        rows = first["findings"]

        def shows(row):
            return " ".join(row[key] for key in ("title", "where", "evidence"))

        bad_rows = [r for r in rows if r["area"] in ("source", "io") and "损坏" in shows(r)]
        self.assertTrue(bad_rows, rows)
        self.assertTrue(any(r["area"] == "io" and "I0.0" in shows(r) for r in rows), rows)
        self.assertTrue(any(r["area"] == "devices" and "通讯地址" in shows(r) for r in rows), rows)
        self.assertTrue(any(r["area"] == "devices" and "丢失的驱动对象" in shows(r) for r in rows), rows)
        self.assertTrue(any(r["area"] in ("source", "connections") and "关联" in shows(r) for r in rows), rows)
        self.assertFalse(any("送料伺服" in shows(r) or "上料主控" in shows(r) or "损坏.points.json" in shows(r)
                             for r in other["findings"]))
        self.assertEqual(self.snapshot(), before)

        self.registry.write_bytes(b'{"version":1,"devices":null}')
        after_corruption = self.snapshot()
        isolated = self.read(self.desktop())
        self.assertNotEqual(isolated["revision"], first["revision"])
        self.assertTrue(any(r["area"] in ("source", "devices") and "台账" in shows(r) for r in isolated["findings"]))
        self.assertTrue(any(r["area"] == "io" and "I0.0" in shows(r) for r in isolated["findings"]))
        self.assertEqual(self.snapshot(), after_corruption)

    @with_mcp
    async def test_mcp_tool_is_explicit_read_only_paginated_and_rejects_stale_revision(self):
        self.seed_faults()
        tool = "hmi_review_project"
        tools = {row.name: row for row in (await self.mcp.list_tools()).tools}
        self.assertTrue(tools[tool].annotations.read_only_hint)
        self.assertIn("workspace_id", tools[tool].input_schema["required"])
        before = self.snapshot()

        page = await self.mcp.call_tool(tool, dict(workspace_id=self.first, area="devices", limit=1, include_draft=True))
        self.assertFalse(page.is_error, page.content)
        page = page.structured_content
        self.assertEqual(page["workspaceId"], self.first)
        self.assertEqual(len(page["items"]), 1)
        self.assertGreater(page["total"], 1)
        self.assertEqual(page["nextOffset"], 1)
        self.assertIn(self.name, page["draft"])
        self.assertEqual(len(re.findall(r"^## ", page["draft"], flags=re.MULTILINE)), 6)
        row = page["items"][0]
        self.assertEqual(row["area"], "devices")
        self.assertRegex(row["id"], r"^[a-f0-9]{24}$")

        next_page = await self.mcp.call_tool(tool, dict(workspace_id=self.first, revision=page["revision"], area="devices",
                                                      limit=1, offset=page["nextOffset"]))
        self.assertFalse(next_page.is_error, next_page.content)
        self.assertNotEqual(next_page.structured_content["items"][0]["id"], row["id"])
        self.assertFalse(next_page.structured_content.get("draft"))
        focused = await self.mcp.call_tool(tool, dict(workspace_id=self.first, revision=page["revision"], finding=row["id"]))
        self.assertFalse(focused.is_error, focused.content)
        self.assertEqual([finding["id"] for finding in focused.structured_content["items"]], [row["id"]])
        filtered = self.read(self.query(area="devices", level=row["level"]))
        self.assertTrue(filtered["items"])
        self.assertTrue(all(r["level"] == row["level"] and r["area"] == "devices" for r in filtered["items"]))
        self.assertEqual(filtered["summary"], self.read(self.query())["summary"])

        for args in ({}, dict(workspace_id="f" * 32), dict(workspace_id=self.first, limit=65),
                     dict(workspace_id=self.first, offset=-1), dict(workspace_id=self.first, area="missing-area"),
                     dict(workspace_id=self.other, finding=row["id"]), dict(workspace_id=self.other, revision=page["revision"])):
            with self.subTest(args=args):
                self.assertTrue((await self.mcp.call_tool(tool, args)).is_error)
        self.assertEqual(self.snapshot(), before)

        atomic_json(self.table, dict(points=[self.point("p1", "DI_First", 0), self.point("p2", "DI_Second", 1)]))
        self.assertEqual(self.query(revision=page["revision"]).status_code, 409)
        old = await self.mcp.call_tool(tool, dict(workspace_id=self.first, revision=page["revision"]))
        self.assertTrue(old.is_error, old.content)
        updated = self.read(self.desktop(revision=page["revision"]))
        self.assertNotEqual(updated["revision"], page["revision"])
        self.assertEqual(updated["workspaceId"], self.first)
        self.assertTrue(all(method == "GET" for _, method in self.routed.calls))
