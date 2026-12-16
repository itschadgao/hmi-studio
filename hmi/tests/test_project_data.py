"""Exercise the real workspace middleware with separate temporary project and local stores."""
import concurrent.futures
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import (app as api, assemblies, cams, debug_packages, motions, pid_loops, plc, pm_link,
                     project_data, sequences, sizings, timings, vsims, workbench_context)
from backend.storage import Store, atomic_json
from backend.workspaces import WorkspaceCatalog, DIRECTORY
from tests.test_assemblies import MODELS, WINDOW, component
from tests.test_plc_cams import PROFILE
from tests.test_plc_motion import SINGLE
from tests.test_plc_pid import OVEN
from tests.test_plc_sizing import SCREW
from tests.test_plc_timing import CHART
from tests.test_plc_vsims import CONFIG, SEQ, _FLYING_SAW, fake_report
from tests.test_plc_writes import RoutedClient, with_mcp
from tests.test_spatial import fixture, layout

DATA = "project-data/"
LIBRARIES = {"sequences": SEQ, "motions": SINGLE, "timings": CHART, "sizings": SCREW, "pid-loops": OVEN, "cams": PROFILE}


class ProjectDataTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        local = Store(self.base / "本机")
        self.catalog = WorkspaceCatalog(local.root)
        for target, key, value in ((api, "store", local), (api, "workspaces", self.catalog),
                                   (plc, "PLC_ROOT", local.root / "plc"), (api, "PROXY_TOKEN", None)):
            self.enterContext(patch.object(target, key, value))
        app = FastAPI()
        app.middleware("http")(api.local_mutations)
        for service in (assemblies, cams, motions, pid_loops, sequences, sizings, timings, vsims):
            app.include_router(service.router)
        for service in (project_data, workbench_context, pm_link, debug_packages):
            app.include_router(service.create_router(self.catalog))
        self.client = self.enterContext(TestClient(app))
        self.routed = RoutedClient(self.client)
        self.root = self.base / "工厂" / "包装线"
        self.hmi = self.root / "hmi"
        self.hmi.mkdir(parents=True)
        self.a = self.catalog.register(self.hmi, None)["id"]
        self.b = self.catalog.create("灌装线", self.root.parent)["id"]
        self.project = self.hmi / DIRECTORY / "plc"
        atomic_json(self.root / "pm/project.json", dict(name="包装线", project_id="a"*32, components=["hmi"], schema=1))
        self.link = dict(version=1, projectId="a"*32, workspaceId=self.a, linkId="b"*32,
                         workspacePath="hmi", screenIds=["d"*32], plcIds=[])
        atomic_json(self.hmi / pm_link.LINK, self.link)

    def call(self, wid, endpoint, data=None, *, status=200, headers=WINDOW, method=None, **query):
        result = self.client.request(method or ("POST" if data is not None else "GET"), "/api/plc/" + endpoint,
                                     params={"workspaceId": wid, **query}, headers=headers, json=data)
        self.assertEqual(result.status_code, status, result.text[:512])
        return result.json()

    def create(self, wid):
        seq = self.call(wid, "sequences", SEQ)
        v = self.call(wid, "vsims", {**CONFIG, "sequenceId": seq["id"]})
        return seq["id"], v["id"]

    def create_follower(self, wid, cid):
        seq = json.loads((_FLYING_SAW / "sequence.json").read_text(encoding="utf-8"))
        config = json.loads((_FLYING_SAW / "vsim.json").read_text(encoding="utf-8"))
        config["sequenceId"] = self.call(wid, "sequences", seq)["id"]
        next(debug_packages._cam_refs(config))["id"] = cid
        record = self.call(wid, "vsims", config)
        return record["id"], next(debug_packages._cam_refs(record))

    def test_requests_and_parallel_reads_never_fall_back_to_local(self):
        local, _ = self.create("local")
        sid, vid = self.create(self.a)
        self.call(self.a, "sequences/" + local, status=404)
        self.call("local", "sequences/" + sid, status=404)
        self.call(self.b, "vsims/" + vid, status=404)
        self.call("f"*32, "sequences", SEQ, status=404)
        self.assertEqual(400, self.client.get(f"/api/plc/vsims?workspaceId={self.a}&workspaceId=local").status_code)
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            result = list(pool.map(lambda wid: [v["id"] for v in self.call(wid, "sequences")["sequences"]],
                                   [self.a, self.b, "local"]*5))
        self.assertEqual(result, [[sid], [], [local]]*5)
        self.call(self.a, "vsims/" + vid, method="DELETE")
        self.assertEqual(len(self.call("local", "vsims")["vsims"]), 1)
        self.assertEqual(self.call(self.a, "vsims")["vsims"], [])

    def test_all_studies_transfer_and_source_change_cancels_review(self):
        chosen = []
        for kind, doc in LIBRARIES.items():
            entity = self.call("local", kind, doc)
            chosen.append(dict(kind=kind, id=entity["id"]))
        data = dict(selected=chosen)
        self.call(self.a, DATA+"sources", headers={}, status=403)
        self.call(self.a, DATA+"transfer", data, headers={}, status=403)
        self.assertEqual(len(self.call(self.a, DATA+"sources")["items"]), len(chosen))
        first = self.call(self.a, DATA+"transfer", data)
        self.assertFalse(self.project.exists())
        self.call(self.b, DATA+"transfer", dict(data, review=first["review"]), status=409)
        self.call("local", "motions/"+chosen[1]["id"], {**SINGLE, "name":"已调整"})
        self.call(self.a, DATA+"transfer", dict(data, review=first["review"]), status=409)
        next_review = self.call(self.a, DATA+"transfer", data)
        self.call(self.a, DATA+"transfer", dict(data, review=next_review["review"]))
        for item in chosen:
            key = item["kind"] + "/" + item["id"]
            self.assertEqual(self.call(self.a, key), self.call("local", key))
            self.call(self.b, key, status=404)
            self.assertTrue((self.project / (key+".json")).is_file())
        self.call(self.a, DATA+"transfer", dict(data, review=next_review["review"]), status=409)

    def test_transfer_glb_report_and_duplicate_dependencies(self):
        sid, vid = self.create("local")
        raw = (MODELS / "cylinder.glb").read_bytes()
        asset = self.client.post("/api/plc/assemblies/glb", content=raw, headers=WINDOW).json()["asset"]
        part = component("x", kind="custom", asset=asset)
        aid = self.call("local", "assemblies", dict(name="双缸", parts=[part]))["id"]
        glb = fixture(self.base / "station.glb", dict(layout(), origin=aid))
        self.call("local", f"vsims/{vid}/scene", dict(path=str(glb)))
        self.call("local", f"vsims/{vid}/report", fake_report(sid))
        before = {p:p.read_bytes() for p in plc.PLC_ROOT.rglob("*") if p.is_file()}
        data = dict(selected=[dict(kind="vsims", id=vid), dict(kind="sequences", id=sid)])
        for repeat in (False, True):
            preview = self.call(self.a, DATA+"transfer", data)
            self.assertEqual((preview["models"], preview["files"], preview["reuse"]), (1, 6, int(repeat)))
            self.assertEqual({entry["copy"] for entry in preview["items"]}, {repeat})
            result = self.call(self.a, DATA+"transfer", dict(data, review=preview["review"]))
            mapping = {item["kind"]: item["restoredId"] for item in result["items"]}
            path = "vsims/" + mapping["vsims"]
            config = self.call(self.a, path)
            self.assertEqual(config["scene"]["spatial"]["origin"], mapping["assemblies"])
            self.assertEqual(self.call(self.a, path+"/report")["sequenceId"], mapping["sequences"])
            self.assertEqual(config["sequenceId"], mapping["sequences"])
            self.assertEqual(mapping["vsims"] != vid, repeat)
        self.assertEqual((self.project/"assemblies/assets"/(asset+".glb")).read_bytes(), raw)
        self.call(self.b, "assemblies/assets/"+asset+".glb", status=404)
        self.assertEqual(before, {p:p.read_bytes() for p in plc.PLC_ROOT.rglob("*") if p.is_file()})
        body = dict(linkId=self.link["linkId"], vsimIds=[vid])
        body["review"] = self.call(self.a, "debug-packages/export", body)["review"]
        package = self.call(self.a, "debug-packages/export", body)
        restore = dict(linkId=self.link["linkId"], file=package["file"])
        restore["review"] = self.call(self.a, "debug-packages/import", restore)["review"]
        new_id = self.call(self.a, "debug-packages/import", restore)["vsimIds"][0]
        self.call(self.a, "vsims/"+new_id)
        self.call("local", "vsims/"+new_id, status=404)

    def test_local_simulation_keeps_its_cam_snapshot_and_copies_cams_on_selection(self):
        cid = self.call("local", "cams", PROFILE)["id"]
        vid, snapshot = self.create_follower("local", cid)
        selection = [dict(kind="vsims", id=vid)]
        preview = self.call(self.a, DATA+"transfer", dict(selected=selection))
        self.assertFalse(any(item["kind"] == "cams" for item in preview["items"]))
        self.call(self.a, DATA+"transfer", dict(selected=selection, review=preview["review"]))
        self.assertEqual(self.call(self.a, "cams")["cams"], [])
        imported = self.call(self.a, "vsims/"+vid, include_check=True)
        self.assertEqual(imported["check"]["errors"], 0)
        self.assertEqual(next(debug_packages._cam_refs(imported)), snapshot)

        chosen = dict(selected=selection + [dict(kind="cams", id=cid)])
        for copied in (False, True):
            preview = self.call(self.a, DATA+"transfer", chosen)
            result = self.call(self.a, DATA+"transfer", dict(chosen, review=preview["review"]))
            mapping = {row["kind"]: row["restoredId"] for row in result["items"]}
            self.assertEqual(mapping["cams"] != cid, copied)
            imported = self.call(self.a, "vsims/"+mapping["vsims"])
            self.assertEqual(next(debug_packages._cam_refs(imported)), dict(snapshot, id=mapping["cams"]))
        self.assertEqual(self.call(self.b, "cams")["cams"], [])
        self.assertEqual(self.call("local", "cams/"+cid)["name"], PROFILE["name"])

    def test_legacy_debug_package_includes_referenced_cam_and_restores_into_the_project(self):
        cid = self.call("local", "cams", PROFILE)["id"]
        vid, snapshot = self.create_follower(self.a, cid)
        self.call(self.a, "cams/"+cid, status=404)
        body = dict(linkId=self.link["linkId"], vsimIds=[vid])
        body["review"] = self.call(self.a, "debug-packages/export", body)["review"]
        package = self.call(self.a, "debug-packages/export", body)
        restore = dict(linkId=self.link["linkId"], file=package["file"])
        first = self.call(self.a, "debug-packages/import", restore)
        self.assertFalse(next(row for row in first["items"] if row["kind"] == "cams")["copy"])
        restored = self.call(self.a, "debug-packages/import", dict(restore, review=first["review"]))
        imported = self.call(self.a, "vsims/"+restored["vsimIds"][0], include_check=True)
        self.assertEqual(imported["check"]["errors"], 0)
        self.assertEqual(next(debug_packages._cam_refs(imported)), snapshot)
        self.call(self.a, "cams/"+cid, dict(PROFILE, name="项目曲线"))
        self.assertEqual(self.call("local", "cams/"+cid)["name"], PROFILE["name"])
        self.call(self.b, "cams/"+cid, status=404)
        project_export = self.call(self.a, "debug-packages/export", dict(body, review=None))
        self.assertEqual(next(row for row in project_export["items"] if row["kind"] == "cams")["name"], "项目曲线")
        artifact = self.call(self.a, f"cams/{cid}/exports", dict(filename="Cams.csv", content="0,0"))
        self.assertTrue(Path(artifact["file"]).is_relative_to(self.project / "exports/cams"))
        self.call(self.a, "cams/"+cid, method="DELETE")
        self.assertTrue(any((self.project / "cams/.trash").glob(cid + "-*.json")))
        self.assertEqual(self.call("local", "cams/"+cid)["name"], PROFILE["name"])

    def test_plain_folder_copy_and_missing_dependency_leave_originals_in_place(self):
        _, vid = self.create(self.b)
        plain = self.catalog.get_store(self.b).root.parent
        body = dict(name="灌装二号", source=str(plain))
        review = self.call(self.b, DATA+"copy", body)
        copied = self.call(self.b, DATA+"copy", dict(body, review=review["review"]))["workspace"]
        self.assertNotEqual(copied["id"], self.b)
        self.call(copied["id"], "vsims/"+vid, method="DELETE")
        self.assertEqual(vid, self.call(self.b, "vsims/"+vid)["id"])
        sid, source = self.create("local")
        self.call("local", "sequences/"+sid, method="DELETE")
        self.call(self.a, DATA+"transfer", dict(selected=[dict(kind="vsims", id=source)]), status=422)
        self.assertFalse(self.project.exists())

    def test_project_copy_and_relocation_after_local_library_is_removed(self):
        cid = self.call(self.a, "cams", PROFILE)["id"]
        vid, snapshot = self.create_follower(self.a, cid)
        sid = self.call(self.a, "vsims/"+vid)["sequenceId"]
        atomic_json(self.hmi / pm_link.SUMMARY, {"old": True})
        atomic_json(self.root / "app" / "demo.json", {"status":"ok"})
        atomic_json(self.root / "backup" / "test.json", {"old":True})
        body = dict(name="包装线二号", source=str(self.root), projectId="a"*32)
        first = self.call(self.a, DATA+"copy", body)
        self.assertFalse(Path(first["path"]).exists())
        self.call(self.a, DATA+"copy", dict(body, name="../test"), status=422)
        self.call(self.a, DATA+"copy", dict(body, source=str(self.root.parent)), status=422)
        self.call(self.a, DATA+"copy", body, headers={}, status=403)
        self.call(self.a, "sequences/"+sid, {**SEQ, "name":"改版"})
        self.call(self.a, DATA+"copy", dict(body, review=first["review"]), status=409)
        body["review"] = self.call(self.a, DATA+"copy", body)["review"]
        copy = self.call(self.a, DATA+"copy", body)
        self.call(self.a, DATA+"copy", body, status=422)
        folder = Path(copy["path"])
        other = copy["workspace"]["id"]
        self.assertNotEqual(self.a, other)
        new_link = pm_link._resolve(self.catalog, other)[1]
        self.assertNotEqual(new_link.projectId, self.link["projectId"])
        self.assertNotEqual(new_link.linkId, self.link["linkId"])
        self.assertFalse((folder/"hmi"/pm_link.SUMMARY).exists())
        self.assertFalse((folder/"backup").exists())
        self.assertTrue((folder/"app/demo.json").exists())
        self.call(other, "sequences/"+sid, {**SEQ, "name":"二号线新步序"})
        self.call(other, "cams/"+cid, dict(PROFILE, name="二号线新凸轮"))
        self.assertEqual(self.call(self.a, "sequences/"+sid)["name"], "改版")
        self.assertEqual(self.call(self.a, "cams/"+cid)["name"], PROFILE["name"])
        restored = self.base/"另一台电脑"/"交付工程"
        shutil.copytree(folder, restored)
        fresh = WorkspaceCatalog(self.base/"新机")
        self.assertEqual(fresh.register(restored/"hmi", False)["id"], other)
        with patch.object(api, "workspaces", fresh), patch.object(plc, "PLC_ROOT", fresh.data/"plc"):
            self.assertEqual(self.call(other, "vsims/"+vid)["sequenceId"], sid)
            self.assertEqual(self.call(other, "sequences/"+sid)["name"], "二号线新步序")
            self.assertEqual(self.call(other, "cams/"+cid)["name"], "二号线新凸轮")
            self.assertEqual(next(debug_packages._cam_refs(self.call(other, "vsims/"+vid))), snapshot)
            self.assertEqual(self.call("local", "vsims")["vsims"], [])

    def test_parameters_have_independent_revisions_and_cannot_overwrite_a_newer_save(self):
        for kind in ("path", "axes", "marks", "tension"):
            url = DATA + "parameters/" + kind
            raw = dict(revision=None, fields={"speed":"300"}, rows=[])
            first = self.call(self.a, url, raw)
            self.assertIsNone(self.call(self.b, url))
            self.assertEqual(first, self.call(self.a, url))
            self.call(self.a, url, raw, status=409)
            self.call(self.a, url, dict(first, fields={"speed":"900"}))
            self.call(self.a, url, first, status=409)
            self.call(self.a, url, headers={}, status=403)
        self.call(self.a, DATA+"parameters/path", dict(raw, rows=[dict(kind="unknown")]), status=422)

    @with_mcp
    async def test_mcp_reads_and_writes_with_project_and_live_snapshot(self):
        sid, vid = self.create(self.a)
        result = await self.mcp.call_tool("plc_list_vsims", dict(workspace_id=self.a, sequence=sid))
        self.assertEqual(vid, result.structured_content["vsims"][0]["id"])
        result = await self.mcp.call_tool("plc_save_motion", dict(workspace_id=self.b, motion_data=SINGLE, dry_run=False))
        self.assertFalse(result.is_error, result.content)
        self.assertEqual(len(self.call(self.b, "motions")["motions"]), 1)
        self.assertFalse(self.call(self.a, "motions")["motions"])
        result = await self.mcp.call_tool("plc_save_cam", dict(workspace_id=self.a, profile=PROFILE, samples=5))
        self.assertFalse(result.is_error, result.content)
        self.assertTrue(result.structured_content["dry_run"])
        self.assertEqual(self.call(self.a, "cams")["cams"], [])
        result = await self.mcp.call_tool("plc_save_cam", dict(workspace_id=self.a, profile=PROFILE, dry_run=False))
        self.assertFalse(result.is_error, result.content)
        cid = result.structured_content["id"]
        result = await self.mcp.call_tool("plc_get_cam", dict(workspace_id=self.a, cam=cid, samples=5))
        self.assertFalse(result.is_error, result.content)
        self.assertEqual(len(result.structured_content["analysis"]["samples"]["rows"]), 5)
        result = await self.mcp.call_tool("plc_list_cams", dict(workspace_id=self.b))
        self.assertEqual(result.structured_content["cams"], [])
        self.assertTrue((await self.mcp.call_tool("plc_get_cam", dict(cam=cid))).is_error)
        self.client.put("/api/workbench-context/current", headers=WINDOW,
                        json=dict(module="plc-vsim", workspaceId=self.a, vsimId=vid, sequenceId=sid)).raise_for_status()
        result = await self.mcp.call_tool("plc_review_vsim", {})
        self.assertFalse(result.is_error, result.content)
        self.assertEqual(result.structured_content["vsim"]["id"], vid)
        self.assertTrue((await self.mcp.call_tool("plc_review_vsim", {"workspace_id":self.b})).is_error)
        self.assertTrue((await self.mcp.call_tool("plc_get_vsim", {"workspace_id":self.b, "vsim":vid})).is_error)
