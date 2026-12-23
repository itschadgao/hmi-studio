"""Static project review over saved documents collected by the assistant."""
from __future__ import annotations

from collections import defaultdict

from pydantic import ValidationError

from . import commissioning_review, sequence_engine, vsim_validation
from .assemblies import Assembly
from .sequences import Sequence
from .vsims import Report, _DEVICE, _OUTCOME

MAX_FINDINGS = 24
MAX_FAILED_SCENARIOS = 6
LEVELS = {"error": "error", "warn": "warning"}
LOGIC = {
    "name": ("步号或变量名称无效", "按提示修改标识符或步号，再检查引用。"),
    "duplicate": ("步号或变量重复", "为重复对象分配唯一标识，核对所有引用。"),
    "initial": ("初始步缺失", "指定一个已保存的起始步。"),
    "missing": ("逻辑设置缺失", "核对转移的起点和终点，以及常驻逻辑的延时和计数次数。"),
    "unknown": ("表达式变量未定义", "在逻辑中声明正确的变量，核对用途与方向。"),
    "type": ("表达式类型不匹配", "核对作比较或布尔运算的操作数，以及动作目标类型。"),
    "syntax": ("逻辑表达式无法解析", "检查标识符、操作数、时间常量及括号，再保存逻辑。"),
    "target": ("输出目标无效", "检查目标变量、动作限定符和允许写入的方向。"),
    "conflict": ("输出被重复写入", "确认输出在扫描周期内的所有写入，每个输出只留一处，步动作统一限定符。"),
    "latched": ("保持的输出没有断开条件", "核对正常结束、复位和异常返回时的输出状态。"),
    "unreachable": ("步序存在不可达步", "检查初始步、进入路径和对应转移。"),
    "deadend": ("步序存在无出口的步", "核对这一步是否有意终止，或补充所需转移和返回路径。"),
    "shadowed": ("转移被更高优先级分支遮蔽", "核对分支优先级和恒真转移的位置。"),
    "empty": ("空条件会立即转移", "确认应立即切步，或填写实际工艺条件。"),
}
SIMULATION = {
    "parameter": ("工站配置参数无效", "按字段提示核对值、范围和单位。"),
    "reference": ("工站配置引用异常", "核对对象编号、端口方向和所引用变量。"),
    "expression": ("仿真条件无法解析", "核对公式、设备状态和逻辑变量。"),
    "sequence": ("逻辑条件无法用于仿真", "核对逻辑动作和转移条件是否使用仿真支持的表达式。"),
    "input_missing": ("转移输入缺少仿真写入来源", "核对该输入应由设备、信号源或空间探头提供。"),
}
MAX_PART_LINKS = 6
PART_CHECKS = {
    "unbound": "未绑定设备", "device": "绑定的设备缺失或类型不符", "conveyor": "未指向已绑定的输送机",
    "encoder": "未指向已绑定的运动轴", "input": "的写入信号需核对",
}


def target(kind, ident, label, step=None, *, part=None):
    return {"kind": kind, "id": ident, "label": label, **({"step": step} if step else {}),
            **({"part": part} if part else {})}


def finding(level, area, title, where, evidence, advice, *targets):
    return dict(level=level, area=area, title=title, where=where[:220], evidence=evidence[:720],
                advice=advice[:300], targets=list(targets))


def name_of(data, fallback):
    name = data.get("name") if isinstance(data, dict) else None
    return name.strip()[:100] if isinstance(name, str) and name.strip() else fallback


def evidence_lines(lines, limit=4):
    lines = list(dict.fromkeys(lines))
    return "\n".join(line[:155] for line in lines[:limit]) + (f"\n共 {len(lines)} 项" if len(lines) > limit else "")


def schema_details(error):
    for row in error.errors(include_input=False, include_context=False, include_url=False):
        path = ".".join(map(str, row["loc"]))
        text = row["msg"].removeprefix("Value error, ") if row["type"] == "value_error" else "字段值与保存格式不符"
        yield path, f"{path} · {text}" if path else text


def limited(findings, where, link, area):
    findings.sort(key=lambda row: ("error", "warning", "info").index(row["level"]))
    if len(findings) <= MAX_FINDINGS:
        return findings
    overflow = findings[MAX_FINDINGS:]
    counts = [f"{sum(row['level'] == level for row in overflow)} 项{label}"
              for level, label in (("error", "错误"), ("warning", "提醒"), ("info", "信息"))
              if any(row["level"] == level for row in overflow)]
    summary = finding(overflow[0]["level"], area, "还有其他检查结果", where,
                      "另有" + "、".join(counts) + "。", "打开来源运行其完整检查。", link)
    return [*findings[:MAX_FINDINGS], summary]


def logic_review(ident, raw):
    name = name_of(raw, ident)
    location = f"逻辑「{name}」"
    overview = target("seq", ident, name)
    try:
        saved = Sequence.model_validate(raw).dump()
        checked = sequence_engine.check(saved)["issues"]
    except ValidationError as exc:
        detail = evidence_lines(text for _, text in schema_details(exc))
        return None, set(), [finding("error", "logic", "逻辑保存数据无效", location, detail,
                                    "检查所列字段，修复或恢复逻辑保存版后重新检查。", overview)]
    except (ValueError, RecursionError):
        return None, set(), [finding("error", "logic", "逻辑检查无法完成", location, "逻辑包含无法解析的内容。",
                                    "检查动作和转移表达式后重新检查。", overview)]

    steps = {s["id"]: s for s in saved["steps"]}
    transitions = {t["id"]: t for t in saved["transitions"]}
    rules = {r["id"]: i for i, r in enumerate(saved["rules"], 1)}
    grouped = defaultdict(list)
    for row in checked:
        loc = row["where"]
        grouped[(row["level"], row["kind"], loc["kind"], loc["id"])].append(row["text"])

    findings = []
    for (level, code, kind, object_id), details in grouped.items():
        step_id = object_id if kind == "step" else transitions.get(object_id, {}).get("from")
        step = steps.get(step_id)
        label = f"第 {step['no']} 步 {step['name']}".strip() if step else ""
        place = f"转移 {object_id}" if kind == "transition" else f"变量 {object_id}" if kind == "variable" else \
            f"常驻逻辑第 {rules[object_id]} 条" if kind == "rule" else label
        if kind == "transition" and label:
            place = f"{label} / {place}"
        title, advice = LOGIC.get(code, ("逻辑检查发现问题", "打开逻辑，核对所列检查结果。"))
        jump = target("seq", ident, f"{name} · {label}", step_id) if step else overview
        findings.append(finding(LEVELS[level], "logic", title, location + (f" · {place}" if place else ""),
                                evidence_lines(details), advice, jump))
    errors = {r["text"] for r in checked if r["level"] == "error"}
    return {**saved, "updated_at": raw.get("updated_at")}, errors, limited(findings, location, overview, "logic")


def assembly_source(model, info):
    spatial = model.scene.spatial
    origin = spatial.origin if spatial else None
    tagged = info.get("assemblyId")
    tagged = tagged if isinstance(tagged, str) and vsim_validation.ID.fullmatch(tagged) else None
    if origin and tagged and origin != tagged:
        return None, (origin, tagged)
    source = origin or tagged
    return (source if source and vsim_validation.ID.fullmatch(source) else None), None


def scene_review(model, info, designs, source, conflict, scene_link, where):
    result = []
    if conflict:
        origin, tagged = conflict
        result.append(finding("warning", "simulation", "工站的 3D 场景记录不一致", where,
                              f"工站的空间检测引用场景 {origin}，场景文件标记为 {tagged}。",
                              "在工站的「搭建」核对 3D 场景后，重新应用所需场景。", scene_link))
    elif source and source not in designs:
        result.append(finding("warning", "simulation", "工站引用的 3D 场景不可用", where,
                              f"工站引用的 3D 场景 {source} 在项目中不可读取。",
                              "如需继续修改，请恢复原场景，或在工站中更换场景。", scene_link))

    nodes = info.get("nodes")
    names = None
    if isinstance(nodes, list) and all(isinstance(row, dict) and isinstance(row.get("name"), str) for row in nodes):
        names = {row["name"] for row in nodes}
    devices = {d.id.strip().casefold() for d in model.devices}
    problems = []
    used = set()
    for b in model.scene.bindings:
        if b.node in used:
            problems.append(f"节点 {b.node} 重复绑定。")
        used.add(b.node)
        if names is not None and b.node not in names:
            problems.append(f"GLB 缺少绑定节点 {b.node}。")
        if b.device and b.device.strip().casefold() not in devices:
            problems.append(f"节点 {b.node} 引用的设备 {b.device} 不存在。")
    if problems:
        result.append(finding("error", "simulation", "已应用场景存在无效绑定", where, evidence_lines(problems),
                              "核对 GLB 节点、绑定的设备与已应用版本，修正后重新应用。", scene_link))
    messages = info.get("warnings")
    warnings = [text for text in messages if isinstance(text, str)] if isinstance(messages, list) else []
    if warnings:
        result.append(finding("warning", "simulation", "GLB 场景有检查提醒", where, evidence_lines(warnings),
                              "在 3D 回放中核对场景提示及实际用途。", scene_link))
    return result


def compare_assembly(source, baseline, model, sequence, applied_issues, jump):
    layout, standalone = baseline
    checked = commissioning_review.assembly_review(layout, model.dump(), sequence, "", 0, 1)["check"]
    applied = {(i["path"], i["text"]) for i in applied_issues}
    local = {(i["part"], i["kind"], i.get("path"), i["text"]) for i in standalone["issues"]}
    devices = {d.id: d for d in model.devices}
    applied_devices = {d.id.strip().casefold() for d in model.devices}
    missing_nodes = defaultdict(set)
    for binding in model.scene.bindings:
        if binding.device and binding.device.strip().casefold() not in applied_devices:
            missing_nodes[binding.node].add(binding.device)
    spatial_targets = model.scene.spatial.targets if model.scene.spatial else []
    missing_parts = {(row.id, device) for row in spatial_targets for device in missing_nodes.get(row.node, ())}
    # Parts with the same cause share one finding, so a long conveyor is not listed segment by segment.
    kinds = {p.id: p.kind for p in layout.parts}
    grouped = defaultdict(list)
    disclosed = {"error": 0, "warn": 0}
    for row in checked["issues"]:
        part, code, path, text = row["part"], row["kind"], row.get("path"), row["text"]
        if (part, code, path, text) in local:
            continue
        disclosed[row["level"]] += 1
        if (path, text) in applied or (code == "device" and (part, row["device"]) in missing_parts):
            continue
        if code == "device":
            device = devices.get(row["device"])
            text = (f"设备 {device.name}（{device.id}）的类型 {_DEVICE[device.kind]}与部件运动方式不匹配。" if device
                    else f"部件绑定的设备 {row['device']} 在此工站中缺失。")
        track = code == "unbound" and kinds[part] in commissioning_review._TRACKS
        grouped[(row["level"], code, track, text)].append(part)

    parts = {p.id: p.name for p in layout.parts}
    where = f"3D 场景「{layout.name}」 / 工站「{jump['label']}」"
    basis = "3D 场景保存版对照工站配置\n"
    advice = "打开 3D 场景核对部件设置和工站配置，应用所需修改后复核。"
    result = []
    for (level, code, track, text), found in grouped.items():
        found = list(dict.fromkeys(found))
        names = [parts[part] for part in found]
        many = f"{len(found)} 个" if len(found) > 1 else ""
        title = f"{many}{'输送机' if track else '部件'}{PART_CHECKS.get(code, '与工站配置不一致')}"
        place = names[0] + (f" 等 {len(found)} 个部件" if many else "")
        listed = [text, *(["涉及部件 · " + "、".join(names[:12]) + ("…" if len(names) > 12 else "")] if many else [])]
        result.append(finding(LEVELS[level], "simulation", title, f"{where} · {place}",
                              basis + evidence_lines(listed), advice,
                              *(target("part", source, f"{layout.name} · {parts[part]}", part=part)
                                for part in found[:MAX_PART_LINKS]), jump))
    remaining_errors = checked["errors"] - standalone["errors"] - disclosed["error"]
    remaining_warnings = checked["warnings"] - standalone["warnings"] - disclosed["warn"]
    if remaining_errors + remaining_warnings > 0:
        result.append(finding("error" if remaining_errors else "warning", "simulation", "3D 场景另有对照结果", where,
                              f"{basis}还有 {remaining_errors + remaining_warnings} 项未展开。", advice,
                              target("part", source, layout.name), jump))
    return result


def simulation_review(ident, raw, model, sequences, sequence_errors, designs, design_checks):
    name = name_of(raw, ident)
    where = f"工站「{name}」"
    jump = target("sim", ident, name)
    scene_link = target("probe", ident, f"{name} · 3D 回放")
    seq_id = model.sequenceId
    sequence = sequences.get(seq_id)
    info = raw.get("sceneInfo")
    if not isinstance(info, dict):
        info = {}
    source, conflict = assembly_source(model, info)
    result = scene_review(model, info, designs, source, conflict, scene_link, where)
    if sequence is None and seq_id in sequences:
        return result  # The invalid sequence has its own diagnosis. Its dependants need valid inputs.

    try:
        issues = vsim_validation.check(model, sequence)["issues"]
    except (ValueError, RecursionError, AttributeError, TypeError):
        return [*result, finding("error", "simulation", "工站配置检查无法完成", where, "存在无法解析的配置。",
                                 "打开工站配置核对设备及表达式。", jump)]
    if sequence is not None and source in design_checks:
        result.extend(compare_assembly(source, design_checks[source], model, sequence, issues, jump))
    known_errors = sequence_errors.get(seq_id, set())
    devices = {d.id: d.name for d in model.devices}
    probes = {probe.id: probe.name for probe in model.scene.spatial.probes} if model.scene.spatial else {}
    grouped = defaultdict(list)
    for row in issues:
        path, code = row["path"], row["kind"]
        if code == "sequence" and row["text"] in known_errors:
            continue
        fields = path.split(".")
        device_id = fields[1] if len(fields) > 1 and fields[0] == "devices" else ""
        probe_id = fields[2] if len(fields) > 2 and fields[:2] == ["scene", "spatial"] else ""
        evidence = f"{path} · {row['text']}" if len(fields) > 1 else row["text"]
        grouped[(row["level"], code, device_id, probe_id, fields[0])].append(evidence)

    for (level, code, device_id, probe_id, group), details in grouped.items():
        title, advice = SIMULATION.get(code, ("工站配置检查发现问题", "打开工站配置核对来源。"))
        display = devices.get(device_id, device_id)
        dest = jump
        if group == "scene":
            display = probes.get(probe_id, "3D 回放")
            dest = target("probe", ident, f"{name} · {display}")
        elif group == "sequenceId" and sequence is None:
            title = "工站引用的逻辑缺失"
            details.insert(0, f"逻辑编号 {seq_id or '（空）'} 不可用。")
        result.append(finding(LEVELS[level], "simulation", title, where + (f" · {display}" if display else ""),
                              evidence_lines(details), advice, dest))
    return limited(result, where, jump, "simulation")


def malformed_simulation(ident, raw, error):
    name = name_of(raw, ident)
    where = f"工站「{name}」"
    failures = defaultdict(list)
    for path, text in schema_details(error):
        failures[path == "scene" or path.startswith("scene.")].append(text)
    return [finding("error", "simulation", "3D 场景配置格式无效" if scene else "工站配置格式无效", where,
                    evidence_lines(details), "修复所列配置字段或恢复最近保存版。",
                    target("probe" if scene else "sim", ident, f"{name} · 3D 回放" if scene else name))
            for scene, details in failures.items()]


def design_review(ident, raw):
    name = name_of(raw, ident)
    where = f"3D 场景「{name}」"
    jump = target("part", ident, name)
    try:
        layout = Assembly.model_validate(raw)
        check = commissioning_review.assembly_review(layout, None, None, "", 0, 1)["check"]
    except ValidationError as exc:
        return None, None, [finding("error", "simulation", "3D 场景保存数据无效", where,
                                    evidence_lines(text for _, text in schema_details(exc)),
                                    "检查场景保存版中的部件、安装和传动关系。", jump)]
    except (ValueError, RecursionError):
        return None, None, [finding("error", "simulation", "3D 场景保存数据无效", where, "场景字段或安装、传动引用无法校验。",
                                    "检查场景保存版中的部件、安装和传动关系。", jump)]
    parts = {p.id: p.name for p in layout.parts}
    grouped = defaultdict(list)
    for row in check["issues"]:
        grouped[(row["level"], row["part"])].append(row["text"])
    result = [finding(LEVELS[level], "simulation", "3D 场景的部件需核对", f"{where} · {parts[part]}",
                      evidence_lines(details), "打开 3D 场景核对部件设置，保存后重新检查。",
                      target("part", ident, f"{name} · {parts[part]}", part=part))
              for (level, part), details in grouped.items()]
    if check["omitted"]:
        level = "error" if check["errors"] > sum(i["level"] == "error" for i in check["issues"]) else "warning"
        result.append(finding(level, "simulation", "3D 场景另有检查结果", where,
                              f"另有 {check['omitted']} 项详细结果。", "打开 3D 场景运行完整检查。", jump))
    return layout, check, limited(result, where, jump, "simulation")


def report_review(ident, config, sequence, reports):
    name = name_of(config, ident)
    where = f"工站「{name}」 · 最近报告"
    jump = target("report", ident, name)
    retry = "在窗口重新运行所需场景并保存报告。"
    if ident not in reports:
        return [finding("info", "report", "尚无已保存仿真报告", where, "项目中没有此仿真的报告。", retry,
                        target("sim", ident, name))]
    try:
        raw = reports[ident]
        report = Report.model_validate(raw)
        version = commissioning_review.report_review(raw, config, sequence)
    except (ValueError, RecursionError):
        return [finding("error", "report", "仿真报告无法读取", where, "已保存报告缺少必需内容或格式异常。", retry, jump)]
    if version["state"] != "current":
        title = "最近仿真报告已过期" if version["state"] == "stale" else "最近仿真报告版本无法核对"
        return [finding("warning", "report", title, where, "\n".join(version["reasons"]), retry, jump)]

    steps = {step["id"]: step for step in sequence["steps"]}
    seq_id = config["sequenceId"]
    seq_name = sequence["name"]

    def links(step_id):
        if step := steps.get(step_id):
            return [jump, target("seq", seq_id, f"{seq_name} · 第 {step['no']} 步", step_id)]
        return [jump]

    failed = [scene for scene in (report.baseline, *report.scenarios) if scene is not None and not scene.passed]
    result = []
    if not report.baseline and not report.scenarios:
        result.append(finding("warning", "report", "最近报告没有运行结果", where, "报告中没有正常或故障场景结果。", retry, jump))
    for scene in failed[:MAX_FAILED_SCENARIOS]:
        step_id = next((row.step for row in scene.issues if row.level == "error" and row.step in steps), scene.step)
        disclosed_waits = [*scene.waiting, *(wait for issue in scene.issues[:3] for wait in issue.waiting or [])]
        waits = list(dict.fromkeys(name for row in disclosed_waits for name in row.variables))
        evidence = [f"{_OUTCOME[scene.outcome]}，停在第 {scene.stepNo} 步，仿真时间 {scene.t:g} ms。"]
        if step_id in steps and steps[step_id]["no"] != scene.stepNo:
            evidence.append(f"首条可定位的错误出现在第 {steps[step_id]['no']} 步。")
        if waits:
            evidence.append("等待信号 · " + "、".join(n[:64] for n in waits[:5]))
        evidence.extend(row.text for row in scene.issues[:2])
        result.append(finding("error", "report", "已保存的仿真场景未通过", f"{where} · {scene.name[:80]}",
                              evidence_lines(evidence), "先定位报告和逻辑，核对相关输入写入来源，再复测该场景。", *links(step_id)))
    if len(failed) > MAX_FAILED_SCENARIOS:
        result.append(finding("error", "report", "还有未通过的仿真场景", where,
                              f"报告共 {len(failed)} 个场景未通过。", "在报告页查看其余失败场景。", jump))

    coverage = report.coverage
    if coverage.missedSteps or coverage.missedTransitions:
        details = [f"未覆盖 {len(coverage.missedSteps)} 个步、{len(coverage.missedTransitions)} 条转移。"]
        details.extend("未覆盖步 · " + report.stepLabels.get(s, s)[:80] for s in coverage.missedSteps[:2])
        details.extend("未覆盖转移 · " + report.transitionLabels.get(t, t)[:80] for t in coverage.missedTransitions[:2])
        result.append(finding("warning", "report", "当前报告有覆盖缺口", where, evidence_lines(details, limit=5),
                              "核对未覆盖分支的适用场景，补测后更新报告。",
                              *links(next((s for s in coverage.missedSteps if s in steps), ""))))
    return result


def review(sequences: dict[str, dict], simulations: dict[str, dict], reports: dict[str, dict | None],
           designs: dict[str, dict]) -> list[dict]:
    """Return source-backed findings without loading files or executing simulations."""
    findings = []
    checked, errors, design_checks = {}, {}, {}
    for ident, raw in sorted(sequences.items()):
        checked[ident], errors[ident], issues = logic_review(ident, raw)
        findings.extend(issues)
    for ident, raw in sorted(designs.items()):
        layout, check, issues = design_review(ident, raw)
        if layout is not None and layout.id == ident:
            design_checks[ident] = layout, check
        findings.extend(issues)
    for ident, raw in sorted(simulations.items()):
        try:
            model = vsim_validation.VSim.model_validate(raw)
        except ValidationError as error:
            findings.extend(malformed_simulation(ident, raw, error))
            continue
        findings.extend(simulation_review(ident, raw, model, checked, errors, designs, design_checks))
        findings.extend(report_review(ident, {**raw, "sequenceId": model.sequenceId}, checked.get(model.sequenceId), reports))
    return findings
