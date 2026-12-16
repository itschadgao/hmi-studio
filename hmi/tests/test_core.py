import json
from pathlib import Path
import tempfile
import unittest
from pydantic import ValidationError
from backend.models import Project
from backend.compiler import compile_project
from backend.samples import pump_project
from backend.storage import Store, Conflict, valid_id
from backend.adapters import verify_vendor
from backend.native_compat import normalize_created_buttons
import sys

def native_engine():
    path=Path(__file__).resolve().parents[1]/"vendor/mcgs-engineering/assets/pro-3.5-cli/scripts"
    sys.path.insert(0,str(path))
    import mcgs_file
    return mcgs_file

class CoreTests(unittest.TestCase):
    def test_scene_compiles_to_independent_native_records(self):
        scene=pump_project();native=compile_project(scene)
        self.assertEqual(len(native["pages"]),2)
        self.assertEqual(len(native["variables"]),4)
        self.assertEqual(sum(len(p["controls"]) for p in native["pages"]),26)
        records=native["pages"][0]["controls"]
        visible=[c for c in records if "visible_when" in c]
        self.assertEqual({c["visible_when"] for c in visible},{"水泵运行=0","水泵运行=1"})
        scripts=[c.get("release_source","") for c in records]
        self.assertIn("水泵运行=1",scripts)
        self.assertIn("水泵运行=0",scripts)
        self.assertIn("!SetWindow(参数页,1)\r\n!SetWindow(监控页,3)",scripts)
        self.assertFalse(any("!OpenSubWnd" in s for s in scripts))
        self.assertNotIn("pictures",native)
    def test_binding_must_exist(self):
        d=pump_project().model_dump();d["variables"]=[]
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_status_requires_switch(self):
        d=pump_project().model_dump();d["variables"][2]["type"]="string"
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_switch_assignment_is_checked(self):
        d=pump_project().model_dump();button=next(c for c in d["pages"][0]["controls"] if c["action"]["kind"]=="set");button["action"]["value"]=2
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_navigation_must_have_target(self):
        d=pump_project().model_dump();d["pages"]=d["pages"][:1]
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_names_cannot_inject_scripts(self):
        d=pump_project().model_dump();d["pages"][0]["name"]="首页)\r\n水泵运行=1"
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_canvas_bounds_and_unknown_fields(self):
        d=pump_project().model_dump();d["pages"][0]["controls"][0]["x"]=1
        with self.assertRaises(ValidationError):Project.model_validate(d)
        d=pump_project().model_dump();d["run_script"]="anything"
        with self.assertRaises(ValidationError):Project.model_validate(d)
    def test_empty_ids_cannot_escape_data_root(self):
        for value in ("../../foo","", "123","a"*32+"/../"):
            with self.assertRaises(ValueError):valid_id(value)
    def test_store_rejects_stale_revision_without_overwriting(self):
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp));p=store.save(pump_project(),create=True);stale=p.model_copy(deep=True)
            p.name="新名称";saved=store.save(p)
            with self.assertRaises(Conflict):store.save(stale)
            self.assertEqual(store.load(saved.id).name,"新名称")
            self.assertEqual(saved.revision,2)
    def test_pinned_upstream_integrity(self):
        self.assertEqual(verify_vendor(),"f37d646bd3ed14dda8a0863162cbb452d2ea944a")
    def test_resolution_is_written_to_panel_window_and_project_background(self):
        engine = native_engine()
        from backend.mcgs_projection import inspect_project
        from backend.native_compat import page_resolution, panel_resolution, set_created_resolution

        project = Project.model_validate({
            "name": "分辨率验证",
            "screen": {"width": 1024, "height": 600},
            "pages": [{"id": "p1", "name": "主画面", "controls": [
                {"id": "c1", "kind": "label", "name": "高分辨率", "x": 850, "y": 510, "w": 160, "h": 60, "text": "边缘控件"}
            ]}],
        })
        spec = compile_project(project)
        self.assertEqual(spec["pages"][0]["controls"][0]["bounds"], [0, 0, 1024, 600])
        data = engine.create_data(spec)
        set_created_resolution(data, engine, 1024, 600)
        self.assertEqual(panel_resolution(data, engine), (1024, 600))
        raw = engine.f.archive(data["WndUser"]["rows"][0]["lbObjects"])
        header, records, trailer = engine.f.window(raw)
        self.assertEqual(page_resolution(trailer), (1024, 600))
        self.assertEqual(engine.f.pack_window(header, records, trailer), raw)
        loaded = inspect_project(engine, data)["project"]
        self.assertEqual(loaded["screen"], project.screen.model_dump())
        self.assertEqual(loaded["pages"][0]["controls"][-1]["x"], 850)
    def test_new_button_image_gates_are_disabled_without_changing_actions_or_styles(self):
        engine=native_engine()
        from mcs_button_control import ButtonArchive
        from control_factory import record
        data=engine.create_data(compile_project(pump_project()))
        def buttons():
            result=[]
            for row in data["WndUser"]["rows"]:
                _,records,_=engine.f.window(engine.f.archive(row["lbObjects"]))
                result += [ButtonArchive.parse(record(k,p)) for k,p in records if k==0x5027]
            return result
        before=buttons();count=normalize_created_buttons(data,engine);after=buttons()
        self.assertEqual(count,4)
        for a,b in zip(before,after):
            self.assertEqual(a.summary(),b.summary())
            self.assertEqual(a.metadata.properties.words[1:16],b.metadata.properties.words[1:16])
            self.assertEqual(a.picture,b.picture)
            self.assertEqual(b.metadata.properties.words[0],0)
            self.assertEqual(b.caption_words[0]&1,0)
            self.assertEqual(b.metadata.properties.words[16],0)
    def test_image_normalizer_rejects_a_named_picture_instead_of_discarding_it(self):
        engine=native_engine()
        from mcs_button_control import ButtonArchive
        from control_factory import record
        from mcs_window_archive import write_cstring
        data=engine.create_data(compile_project(pump_project()))
        row=data["WndUser"]["rows"][0]
        head,records,tail=engine.f.window(engine.f.archive(row["lbObjects"]))
        for i,(kind,payload) in enumerate(records):
            if kind==0x5027:
                b=ButtonArchive.parse(record(kind,payload));b.picture=(128).to_bytes(4,"little")+write_cstring("保留图片")
                records[i]=(kind,b.to_bytes());break
        row["lbObjects"]=engine.f.wrap_like(row["lbObjects"],engine.f.pack_window(head,records,tail))
        with self.assertRaises(ValueError):normalize_created_buttons(data,engine)

if __name__=="__main__":unittest.main()
