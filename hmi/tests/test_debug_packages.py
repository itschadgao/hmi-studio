"""Transport through PM project folders. Exercise the real config validators and isolated stores."""
import copy
import hashlib
import json
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from backend import assemblies, debug_packages as packages, plc, pm_link, vsims
from backend.storage import atomic_json
from backend.workspaces import WorkspaceCatalog
from tests.test_assemblies import MODELS, WINDOW, component
from tests.test_plc_vsims import RouteFixture, _FLYING_SAW, fake_report, glb_fixture
from tests.test_rigid import model, record
from tests.test_spatial import fixture, layout


class DebugPackageTests(RouteFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.base = Path(self.temp.name)
        self.folder = self.base / "客户" / "hmi"
        self.folder.mkdir(parents=True)
        catalog = WorkspaceCatalog(self.base / "local")
        wid = catalog.register(self.folder, None)["id"]
        store = catalog.get_store(wid)
        self.enterContext(patch.object(plc, "store_root", lambda: store.root))
        atomic_json(self.folder.parent / "pm/project.json", dict(name="产线", project_id="a"*32, components=["hmi"], schema=1))
        self.link = dict(version=1, projectId="a"*32, workspaceId=wid, linkId="b"*32,
                         workspacePath="hmi", screenIds=["d"*32], plcIds=[])
        atomic_json(self.folder / pm_link.LINK, self.link)
        self.client.app.include_router(assemblies.router)
        self.client.app.include_router(packages.create_router(catalog))
        self.path = "/api/plc/debug-packages"
        self.params = {"workspaceId": wid}
        self.vid = self._create()
        self.output = self.folder / packages.DIRECTORY

    def send(self, action, expected=200, headers=WINDOW, **changes):
        body = {"linkId": self.link["linkId"], **changes}
        if action == "export":
            body.setdefault("vsimIds", [self.vid])
        reply = self.client.post(self.path + "/" + action, params=self.params, json=body, headers=headers)
        self.assertEqual(reply.status_code, expected, reply.text)
        return reply.json()

    def export(self, **changes):
        first = self.send("export", **changes)
        data = self.send("export", review=first["review"], **changes)
        self.assertEqual(data["checksum"], hashlib.sha256((self.output / data["file"]).read_bytes()).hexdigest())
        return data

    def restore(self, result):
        first = self.send("import", file=result["file"])
        return self.send("import", file=result["file"], review=first["review"])

    def install(self, path):
        result = self.client.post("/api/plc/vsims/" + self.vid + "/scene", json={"path": str(path)}, headers=WINDOW)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_spatial_copy_relinks_all_objects_and_preserves_report(self):
        raw = (MODELS / "cylinder.glb").read_bytes()
        asset = self.client.post("/api/plc/assemblies/glb", content=raw, headers=WINDOW).json()["asset"]
        parts = [component("x", kind="custom", asset=asset), component("y", kind="custom", asset=asset)]
        design = self.client.post("/api/plc/assemblies", json={"name":"双缸", "parts":parts}, headers=WINDOW).json()
        cfg = self.install(fixture(self.base / "station.glb", dict(layout(), origin=design["id"])))
        sid = self.sid
        report = {**fake_report(sid), "configUpdatedAt":cfg["updatedAt"], "sequenceUpdatedAt":vsims._sequence(sid)["updated_at"]}
        self.client.post(f"/api/plc/vsims/{self.vid}/report", json=report).raise_for_status()
        other = self._create()
        before = {p:p.read_bytes() for p in plc.PLC_ROOT.rglob("*") if p.is_file()}
        result = self.export()
        self.assertEqual((result["models"], result["files"]), (1, 6))
        self.assertNotIn(other, str(result))
        self.assertEqual(result["items"][-1]["report"], "current")
        copy_result = self.restore(result)
        self.assertEqual(copy_result["reuse"], 1)
        self.assertTrue(all(row["copy"] for row in copy_result["items"]))
        obj = {row["kind"]:row["restoredId"] for row in copy_result["items"]}
        clone = vsims.get_vsim(obj["vsims"], include_check=True)
        self.assertEqual(clone["check"]["errors"], 0)
        self.assertEqual(clone["sequenceId"], obj["sequences"])
        self.assertEqual(clone["scene"]["spatial"]["origin"], obj["assemblies"])
        info = packages.vsim_scene.inspect_scene(vsims.vsims_dir() / obj["vsims"] / "scene.glb")
        self.assertEqual(info["spatial"]["origin"], obj["assemblies"])
        self.assertEqual(vsims.read_report(obj["vsims"])["sequenceId"], obj["sequences"])
        for path, data in before.items():
            self.assertEqual(data, path.read_bytes(), path)

    def test_no_probe_glb_reopens_assembly_and_explicit_extra_model(self):
        def saved(key):
            return self.client.post("/api/plc/assemblies", headers=WINDOW,
                                    json={"name":key, "parts":[component("rail")]}).json()["id"]
        ident, extra = saved("原装配"), saved("补充装配")
        path = glb_fixture(self.base / "unit.glb", scenes=[{"nodes":[0],"extras":{"studioAssembly":ident}}],
                           nodes=[{"name":"Rail"}])
        self.assertEqual(self.install(path)["sceneInfo"]["assemblyId"], ident)
        restored = self.restore(self.export(assemblyIds=[extra]))
        copies = {r["id"]:r["restoredId"] for r in restored["items"]}
        self.assertNotEqual(copies[extra], extra)
        self.assertEqual(vsims.get_vsim(copies[self.vid])["sceneInfo"]["assemblyId"], copies[ident])

    def test_rigid_follower_and_shared_sequence_on_clean_machine(self):
        self.config = copy.deepcopy(self.config)
        next(d for d in self.config["devices"] if d["kind"] == "gripper")["params"].pop("pickFrom")
        self.vid = self._create()
        self.install(model(self.base / "lift.glb", record()))
        second = self._create()
        self.config = self.process_config(_FLYING_SAW)
        cam = next(d["params"]["coupling"]["cam"] for d in self.config["devices"] if d["kind"] == "follower")
        cam["id"] = self.client.post("/api/plc/cams", json=cam["profile"]).json()["id"]
        follower = self._create()
        result = self.export(vsimIds=[self.vid, second, follower])
        self.assertEqual(sum(r["kind"]=="sequences" for r in result["items"]), 2)
        self.assertEqual(sum(r["kind"]=="cams" for r in result["items"]), 1)
        with patch.object(plc, "PLC_ROOT", self.base / "clean"):
            restored = self.restore(result)
            self.assertTrue(all(not item["copy"] for item in restored["items"]))
            self.assertEqual(vsims.get_vsim(self.vid)["scene"]["spatial"]["physics"]["gravity"], 9.81)
            self.assertEqual(vsims.get_vsim(follower, include_check=True)["check"]["errors"], 0)
            with zipfile.ZipFile(self.output / result["file"]) as archive:
                for row in json.loads(archive.read("manifest.json"))["files"]:
                    self.assertEqual((plc.PLC_ROOT / row["path"]).read_bytes(), archive.read(row["path"]))
            self.assertTrue((plc.PLC_ROOT / "cams" / (cam["id"] + ".json")).exists())
            again = self.restore(result)
            copy_ids = {item["id"]:item["restoredId"] for item in again["items"]}
            self.assertEqual(next(packages._cam_refs(vsims.get_vsim(copy_ids[follower])))["id"], copy_ids[cam["id"]])

    def test_missing_stale_and_changed_data_must_not_be_reported_current(self):
        first = self.send("export")
        self.assertFalse(self.output.exists())
        self.assertEqual(first["items"][-1]["report"], "missing")
        url = f"/api/plc/vsims/{self.vid}"
        self.client.post(url + "/report", json=fake_report(self.sid)).raise_for_status()
        self.send("export", 409, review=first["review"])
        self.assertEqual(self.send("export")["items"][-1]["report"], "unknown")
        self.client.post(url + "/report", json={**fake_report(self.sid),
                         "configUpdatedAt":vsims.get_vsim(self.vid)["updatedAt"],
                         "sequenceUpdatedAt":vsims._sequence(self.sid)["updated_at"]}).raise_for_status()
        self.client.post(url, json={**self.config,"name":"已修改"}).raise_for_status()
        self.assertEqual(self.send("export")["items"][-1]["report"], "stale")
        self.install(fixture(self.base / "dangling.glb", layout()))
        self.assertIn("缺少依赖", self.send("export", 422)["detail"])

    def test_integrity_and_owner_checks_prevent_partial_import(self):
        self.send("export", 403, headers={})
        self.send("export", 409, linkId="c"*32)
        self.send("import", 422, file="../../other.zip")
        self.assertEqual(self.client.get(self.path,params=self.params).status_code,403)
        self.assertEqual(self.client.post(self.path + "/reveal",params=self.params).status_code,403)
        data = self.export()
        self.send("import",403,headers={},file=data["file"])
        with zipfile.ZipFile(self.output / data["file"]) as archive:
            entries = {name:archive.read(name) for name in archive.namelist()}
        manifest = json.loads(entries["manifest.json"])
        def bad(package, index):
            name = f"调试-20261212-130000-{index:012x}.zip"
            with zipfile.ZipFile(self.output / name,"x") as z:
                for key,value in package.items():
                    z.writestr(key,value)
            return self.send("import",422,file=name)["detail"]
        with patch.object(plc,"PLC_ROOT",self.base/"another"):
            self.assertIn("不允许",bad({**entries,"../foreign.json":b"bad"},1))
            self.assertIn("不匹配",bad({**entries,"manifest.json":json.dumps({**manifest,"projectId":"c"*32})},2))
            first = manifest["files"][0]["path"]
            self.assertIn("SHA-256",bad({**entries,first:b"x"*len(entries[first])},3))
            with patch.object(packages,"MAX_TOTAL",1):
                self.assertIn("超过",self.send("import",422,file=data["file"])["detail"])
            self.assertFalse(list(plc.PLC_ROOT.iterdir()))
            dry = self.send("import",file=data["file"])
            self.assertFalse(list(plc.PLC_ROOT.iterdir()))
            (plc.PLC_ROOT / "vsims" / self.vid).mkdir(parents=True)
            self.send("import",409,file=data["file"],review=dry["review"])
            self.assertFalse((plc.PLC_ROOT / "sequences").exists())

    def test_import_failure_removes_only_new_files(self):
        result = self.export()
        with patch.object(plc, "PLC_ROOT", self.base / "blank"):
            original = packages.shutil.copyfileobj
            count = 0
            def fail(src, dest):
                nonlocal count
                count += 1
                if count == 2:
                    raise OSError("test full disk")
                return original(src,dest)
            dry = self.send("import",file=result["file"])
            with patch.object(packages.shutil,"copyfileobj",fail):
                self.send("import",422,file=result["file"],review=dry["review"])
            self.assertEqual(count,2)
            self.assertFalse([p for p in plc.PLC_ROOT.rglob("*") if p.is_file()])
