"""Review saved commissioning data without reading the project filesystem."""
import copy
import unittest
from unittest.mock import patch

from backend import assistant_checks
from tests.test_assemblies import component
from tests.test_plc_vsims import CONFIG, SEQ, fake_report
from tests.test_spatial import layout


SEQ_ID = "a" * 12
SIM_ID = "b" * 12
DESIGN_ID = "c" * 12
SEQ_VERSION = "2026-12-13T10:01:02.001+08:00"
SIM_VERSION = "2026-12-13T10:02:03.001"


class AssistantChecksTests(unittest.TestCase):
    def setUp(self):
        self.seq = {**copy.deepcopy(SEQ), "id": SEQ_ID, "updated_at": SEQ_VERSION}
        self.sim = {**copy.deepcopy(CONFIG), "id": SIM_ID, "sequenceId": SEQ_ID, "updatedAt": SIM_VERSION}

    def ready_report(self):
        return dict(fake_report(SEQ_ID), configUpdatedAt=SIM_VERSION, sequenceUpdatedAt=SEQ_VERSION)

    def test_logic_findings_keep_step_context_and_avoid_duplicating_the_sequence_in_simulation(self):
        first = self.seq["steps"][0]
        first["actions"].append(dict(target="UndefinedOutput", qualifier="N"))
        self.seq["transitions"][0]["condition"] = "UndefinedInput AND TRUE"
        self.seq["transitions"][1]["condition"] = "22"
        self.seq["steps"].append(dict(id="orphan", no=777, name="独立步"))
        self.sim["devices"][0]["run"] = "BadStart"

        rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {}, {})
        expression = next(r for r in rows if "UndefinedInput" in r["evidence"])
        self.assertEqual(expression["title"], "表达式变量未定义")
        self.assertEqual(expression["level"], "error")
        self.assertEqual(expression["targets"][0]["step"], self.seq["transitions"][0]["from"])
        self.assertEqual(sum("UndefinedInput" in r["evidence"] for r in rows), 1)
        self.assertTrue(any("UndefinedOutput" in r["evidence"] and r["targets"][0].get("step") == first["id"] for r in rows))
        self.assertTrue(any(r["title"] == "表达式类型不匹配" for r in rows))
        self.assertTrue(any(r["title"] == "步序存在不可达步" and "777" in r["where"] for r in rows))
        bad_port = next(r for r in rows if "BadStart" in r["evidence"])
        self.assertEqual(bad_port["area"], "simulation")
        self.assertEqual(bad_port["targets"][0]["id"], SIM_ID)

    def test_current_scene_checks_ports_probes_and_saved_assembly_without_running(self):
        spatial = layout()
        spatial["origin"] = "photo-stop"
        spatial["probes"][0]["input"] = "Y_XExt"
        self.sim["scene"] = dict(file="scene.glb", spatial=spatial, bindings=[dict(
            node="MissingNode", device="MissingDevice", role="rod", motion="translate", axis="X", stroke=10)])
        self.sim["sceneInfo"] = dict(nodes=[dict(name="Eye"), dict(name="Axis"), dict(name="Flag")], warnings=[])
        design = dict(id=DESIGN_ID, name="上料装配", parts=[component("rot", name="转盘"), component(
            "slide", name="进料滑台", kind="slide", joint="translate", parent="rot", source="rot")])
        snapshot = copy.deepcopy([self.seq, self.sim, design])

        with patch("pathlib.Path.open", side_effect=AssertionError("review must use only its inputs")):
            rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {}, {DESIGN_ID: design})
        self.assertEqual([self.seq, self.sim, design], snapshot)
        binding = next(r for r in rows if r["title"] == "已应用场景存在无效绑定")
        self.assertIn("MissingNode", binding["evidence"])
        self.assertIn("MissingDevice", binding["evidence"])
        self.assertEqual((binding["targets"][0]["kind"], binding["targets"][0]["id"]), ("probe", SIM_ID))
        probe = next(r for r in rows if "须为 Bool 输入" in r["evidence"])
        self.assertIn("前进光电", probe["where"])
        self.assertEqual(probe["targets"][0]["kind"], "probe")
        slide = next(r for r in rows if "底座也会跟随" in r["evidence"])
        self.assertIn("进料滑台", slide["where"])
        self.assertEqual((slide["targets"][0]["kind"], slide["targets"][0]["id"]), ("part", DESIGN_ID))
        self.assertEqual(slide["targets"][0]["part"], "slide")
        self.assertFalse(any(r["title"] == "工站引用的 3D 场景不可用" for r in rows))

    def source_assembly(self):
        spatial = layout()
        spatial["origin"] = DESIGN_ID
        probe = {key: value for key, value in spatial["probes"][0].items() if key not in ("id", "name", "node")}
        probe["replace"] = False
        source = dict(id=DESIGN_ID, name="取放源装配", parts=[
            component("flag", name="缺设备滑台", kind="slide", joint="translate", device="MissingDrive"),
            component("fixed", name="类型不匹配部件", kind="box", joint="fixed", moving="", device="CylX"),
            component("unbound", name="未绑定滑台", kind="slide", joint="translate", device=""),
            component("eye", name="前进光电", kind="sensor", joint="fixed", moving="", probe=probe),
            component("mount", name="转盘", device="CylX"),
            component("slide", name="随转滑台", kind="slide", joint="translate", parent="mount", source="mount"),
        ])
        return source, spatial

    def test_explicit_assembly_reference_checks_saved_parts_against_the_simulation(self):
        source, spatial = self.source_assembly()
        self.sim.update(scene=dict(file="scene.glb", spatial=spatial), sceneInfo=dict(assemblyId=DESIGN_ID))
        rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {}, {DESIGN_ID: source})
        paired = {r["targets"][0]["part"]: r for r in rows if "3D 场景保存版对照工站配置" in r["evidence"]}
        self.assertEqual(set(paired), {"flag", "fixed", "unbound", "eye"})
        self.assertIn("MissingDrive 在此工站中缺失", paired["flag"]["evidence"])
        self.assertIn("与部件运动方式不匹配", paired["fixed"]["evidence"])
        self.assertIn("独立关节未绑定设备", paired["unbound"]["evidence"])
        self.assertIn("X_XExt”已有写入来源", paired["eye"]["evidence"])
        self.assertEqual(paired["unbound"]["level"], "warning")
        self.assertEqual(paired["eye"]["level"], "error")
        self.assertEqual(sum("底座也会跟随" in row["evidence"] for row in rows), 1)
        for row in paired.values():
            part_target, simulation_target = row["targets"]
            self.assertEqual((part_target["kind"], part_target["id"]), ("part", DESIGN_ID))
            self.assertEqual((simulation_target["kind"], simulation_target["id"]), ("sim", SIM_ID))

    def test_conveyor_segments_with_one_cause_share_a_finding(self):
        source, spatial = self.source_assembly()
        source["parts"] = [component(f"belt{i}", name=f"皮带段{i}", kind="conveyor", joint="fixed", moving="", device="")
                           for i in range(1, 9)]
        self.sim.update(scene=dict(file="scene.glb", spatial=spatial), sceneInfo=dict(assemblyId=DESIGN_ID))
        rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {}, {DESIGN_ID: source})
        belts = [r for r in rows if "输送机未绑定设备" in r["title"]]
        self.assertEqual([r["title"] for r in belts], ["8 个输送机未绑定设备"])
        self.assertIn("皮带段1 等 8 个部件", belts[0]["where"])
        self.assertIn("皮带段8", belts[0]["evidence"])
        self.assertEqual([t.get("part") for t in belts[0]["targets"]], [f"belt{i}" for i in range(1, 7)] + [None])
        self.assertEqual(belts[0]["targets"][-1]["kind"], "sim")

    def test_glb_tag_is_sufficient_and_ambiguous_or_unmarked_source_is_ignored(self):
        source, spatial = self.source_assembly()
        self.sim.update(scene=dict(file="scene.glb"), sceneInfo=dict(assemblyId=DESIGN_ID))
        sequences, designs = {SEQ_ID: self.seq}, {DESIGN_ID: source}
        tag_only = assistant_checks.review(sequences, {SIM_ID: self.sim}, {}, designs)
        self.assertTrue(any("3D 场景保存版对照工站配置" in row["evidence"] for row in tag_only))
        self.sim.update(scene=dict(file="scene.glb", spatial=spatial), sceneInfo=dict(assemblyId="e" * 12))
        conflict = assistant_checks.review(sequences, {SIM_ID: self.sim}, {}, designs)
        self.assertTrue(any(r["title"] == "工站的 3D 场景记录不一致" for r in conflict))
        self.assertFalse(any("3D 场景保存版对照工站配置" in row["evidence"] for row in conflict))

        self.sim.update(name=source["name"], scene=dict(file="scene.glb"), sceneInfo={})
        no_reference = assistant_checks.review(sequences, {SIM_ID: self.sim}, {}, designs)
        self.assertFalse(any("3D 场景保存版对照工站配置" in row["evidence"] for row in no_reference))

    def test_applied_scene_problems_are_not_repeated_in_the_source_assembly_comparison(self):
        source, spatial = self.source_assembly()
        spatial["probes"][0]["replace"] = False
        self.sim["scene"] = dict(file="scene.glb", spatial=spatial, bindings=[dict(
            node="Flag", device="MissingDrive", role="body", motion="translate", axis="X", stroke=0)])
        rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {}, {DESIGN_ID: source})
        self.assertEqual(sum("X_XExt”已有写入来源" in row["evidence"] for row in rows), 1)
        self.assertEqual(sum("MissingDrive" in row["evidence"] for row in rows), 1)
        self.assertTrue(any("独立关节未绑定设备" in row["evidence"] and "3D 场景保存版对照工站配置" in row["evidence"] for row in rows))

    def test_current_failed_report_links_to_the_step_and_lists_waiting_signals(self):
        report = self.ready_report()
        report["baseline"].update(outcome="deadlock", passed=False, t=1240, step="s30", stepNo=30, waiting=[
            dict(transition="t2", condition="X_GripClosed", variables=["X_GripClosed"]),
        ])
        rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, {SIM_ID: report}, {})
        current = [r for r in rows if r["area"] == "report"]
        failures = [r for r in current if r["level"] == "error"]
        self.assertEqual(len(failures), 1)  # The injected alarm met its expectation.
        self.assertIn("1240 ms", failures[0]["evidence"])
        self.assertIn("X_GripClosed", failures[0]["evidence"])
        self.assertEqual(failures[0]["targets"][0]["kind"], "report")
        self.assertEqual(failures[0]["targets"][1]["step"], "s30")
        coverage = next(r for r in current if r["title"] == "当前报告有覆盖缺口")
        self.assertIn("未覆盖 1 个步、1 条转移", coverage["evidence"])
        self.assertEqual(coverage["targets"][1]["step"], "s900")

    def test_missing_damaged_unknown_and_stale_reports_are_not_current_findings(self):
        current = self.ready_report()
        current["baseline"].update(outcome="deadlock", passed=False)
        cases = [({}, "尚无已保存仿真报告"), ({SIM_ID: None}, "仿真报告无法读取"),
                 ({SIM_ID: {"baseline": []}}, "仿真报告无法读取"),
                 ({SIM_ID: dict(current, configUpdatedAt=None)}, "最近仿真报告版本无法核对"),
                 ({SIM_ID: dict(current, configUpdatedAt="earlier")}, "最近仿真报告已过期"),
                 ({SIM_ID: dict(current, sequenceId="d" * 12)}, "最近仿真报告已过期")]
        for reports, title in cases:
            with self.subTest(title=title, reports=tuple(reports)):
                rows = assistant_checks.review({SEQ_ID: self.seq}, {SIM_ID: self.sim}, reports, {})
                self.assertEqual([r["title"] for r in rows if r["area"] == "report"], [title])

    def test_damaged_sources_are_isolated_from_other_saved_projects(self):
        broken = "d" * 12
        missing = "e" * 12
        config = "f" * 12
        invalid_scene = layout()
        invalid_scene["probes"][0].update(kind="encoder", target="vanished")
        rows = assistant_checks.review({SEQ_ID: self.seq, broken: {"steps": 42}},
                                      {SIM_ID: self.sim, broken: {"sequenceId": ["bad"]},
                                       missing: dict(self.sim, name="空工位", sequenceId=missing),
                                       config: dict(self.sim, name="无有效探头场景", scene=dict(spatial=invalid_scene))},
                                      {SIM_ID: self.ready_report()}, {DESIGN_ID: []})
        titles = {r["title"] for r in rows}
        self.assertTrue({"逻辑保存数据无效", "工站配置格式无效", "工站引用的逻辑缺失",
                         "3D 场景保存数据无效", "当前报告有覆盖缺口"} <= titles)
        self.assertFalse(any(r["title"] == "最近仿真报告已过期" for r in rows))
        probe = next(r for r in rows if r["title"] == "3D 场景配置格式无效")
        self.assertIn("前进光电 缺少检测目标", probe["evidence"])
        self.assertEqual((probe["targets"][0]["kind"], probe["targets"][0]["id"]), ("probe", config))
