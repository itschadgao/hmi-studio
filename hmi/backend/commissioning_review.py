"""Read-only diagnostics for the assembly editor and saved commissioning runs."""
from __future__ import annotations

from . import sequence_engine, vsim_validation as validation
from .assemblies import CATALOG, Assembly, Component, drive_amount


def _pick(data, *keys):
    return {key: data[key] for key in keys if key in data}


def _chain(nodes, part, field):
    path = [part]
    while target := getattr(path[-1], field):
        path.append(nodes[target])
    return path


# Models that carry workpieces, see conveyorTrack in assembly/engine.ts.
_TRACKS = {kind for kind, model in CATALOG["models"].items() if "trackMm" in model}


def _compatible(part: Component, kind: str | None) -> bool:
    # Same mapping as assembly/engine.ts compatible().
    if part.joint == "fixed":
        return kind in ("sensor", "signal", "doser", "labeler") or (kind == "conveyor" and part.kind in _TRACKS)
    return kind in ("axis", "follower", "cylinder", "conveyor") or (kind == "gripper" and part.kind == "gripper")


def assembly_review(layout: Assembly, config: dict | None, sequence: dict | None, part_id: str, offset: int, limit: int):
    """Only validated assemblies reach this point. Work in local mm and degrees, as in the inspector."""
    nodes = {p.id: p for p in layout.parts}
    paths = {p.id: _chain(nodes, p, "source") for p in layout.parts}
    variables = {v["name"].lower(): v for v in sequence["variables"]} if sequence else None
    devices = {d["id"]: d["kind"] for d in (config or {}).get("devices", [])}
    model = validation.structure(config)[0] if config else None
    writers = {name.strip().lower() for d in (model.devices if model else [])
               for _, name, direction, _ in validation.device_ports(d) if name and direction == "write"}
    inputs, rows, issues = set(), [], []
    for p in layout.parts:
        path = paths[p.id]
        driver = path[-1]
        amount = drive_amount(path)
        parents = _chain(nodes, p, "parent")[1:]
        sources = [item.id for item in path[1:]]
        row = {"id": p.id, "name": p.name, "kind": p.kind, "parent": p.parent, "source": p.source,
               "joint": p.joint, "axis": p.axis, "device": driver.device,
               "positionMm": p.position, "rotationDeg": p.rotation}
        if p.rigid:
            row["rigid"] = p.rigid.mode
        if p.joint != "fixed":
            row.update(driver=driver.id, amount=amount, unit="mm" if p.joint == "translate" else "°")
            if p.source:
                row["ratio"] = p.ratio
                row["ratioUnit"] = "mm/转" if p.joint == "translate" and path[1].joint == "rotate" else "倍率"
        if part_id == p.id:
            row.update(mountChain=[q.id for q in parents], sourceChain=sources, pivotMm=p.pivot, sizeMm=p.size,
                       moving=p.moving, scale=p.scale, driverStroke=driver.stroke, duration=driver.duration,
                       delay=driver.delay, curve=driver.curve)

        def issue(kind, text, level="error", **extra):
            issues.append({"level": level, "part": p.id, "kind": kind, "text": text, **extra})

        if p.joint == "translate" and p.source:
            mount = next((q for q in parents if q.joint == "rotate" and q.id in sources), None)
            if mount:
                issue("rotating_mount", f"底座也会跟随「{mount.name}」旋转。如只需直线运动，保留传动来源，把「安装到」改为世界坐标或固定机架。",
                      "warn", mount=mount.id)
        if p.joint != "fixed" and not amount:
            issue("zero_travel", "联动量为零，请核对驱动行程和传动倍率。", "warn")
        if config and p.device and not _compatible(p, devices.get(p.device)):
            issue("device", "绑定设备缺失或类型不匹配。", device=p.device)
        if config and p.kind in _TRACKS and not p.source and not p.device:
            issue("unbound", "输送机未绑定设备，运行时看不到带上的工件。首尾相接的多段可绑定同一个输送带设备。", "warn")
        elif config and p.joint != "fixed" and not p.source and not p.device:
            issue("unbound", "独立关节未绑定设备，可试动，不能由当前仿真驱动。", "warn")
        if sensor := p.probe:
            row["probe"] = sensor.model_dump()
            target = nodes.get(sensor.target)
            if not sensor.target or (sensor.target == "*" and not any(not q.probe for q in nodes.values())):
                issue("target", "缺少检测目标。")
            elif target and target.probe:
                issue("target", "请将检测目标设为可检测的部件。")
            if sensor.kind == "encoder" and (not target or target.joint == "fixed"
                    or not paths[target.id][-1].device or not drive_amount(paths[target.id])):
                issue("encoder", "编码器须选择已绑定设备、联动量非零的运动轴。")
            if sensor.items and (not target or target.kind not in _TRACKS or target.source or not target.device
                    or (config and devices.get(target.device) != "conveyor")):
                issue("conveyor", "工件检测须选择已绑定设备的独立输送机。")
            if not sensor.input and not sensor.analog:
                issue("no_input", "传感器没有写入逻辑输入。", "warn")
            for key, text in validation.probe_input_issues(p.id, sensor, variables, writers, inputs):
                issue("input", text, path=key)
        if not part_id or part_id == p.id:
            rows.append(row)
    if part_id:
        issues = [item for item in issues if item["part"] == part_id]
    end = offset + limit
    return {"total": len(layout.parts), "parts": rows[offset:end], "nextOffset": end if end < len(rows) else None,
            "deviceCheck": bool(model), "sequenceCheck": bool(sequence),
            "check": {**validation.result(issues), "issues": issues[:32], "omitted": max(0, len(issues) - 32)}}


def report_review(report, config, sequence):
    if not report:
        return {"state": "missing", "note": "没有已保存报告，请在窗口运行仿真。"}
    reasons = []
    if report["sequenceId"] != config["sequenceId"]:
        reasons.append("关联逻辑已更换")
    for field, revision, label in (("configUpdatedAt", config.get("updatedAt"), "仿真配置"),
                                   ("sequenceUpdatedAt", (sequence or {}).get("updated_at"), "逻辑")):
        if report.get(field) and revision and report[field] != revision:
            reasons.append(label + "版本已变化")
    state = "stale" if reasons else "current"
    if not (report.get("sequenceUpdatedAt") and report.get("configUpdatedAt") and
            config.get("updatedAt") and (sequence or {}).get("updated_at")):
        reasons.append("缺少可核对的版本信息")
        if state == "current":
            state = "unknown"
    scenarios = ([report["baseline"]] if report.get("baseline") else []) + report.get("scenarios", [])
    failed = [s for s in scenarios if not s["passed"]]
    faults = report.get("scenarios", [])
    # An expected alarm passes the test. Keep its outcome and waiting inputs visible.
    ordered = sorted(faults, key=lambda s: (s["passed"], s["outcome"] == "passed"))

    def detail(row):
        issues = row.get("issues", [])
        waits = row.get("waiting", [])
        return {**_pick(row, "id", "name", "passed", "outcome", "step", "stepNo", "t", "cycles", "injected", "stop"),
                "issueCount": len(issues), "issues": [_pick(i, "level", "kind", "text", "step", "t", "device", "part")
                                                       for i in issues[:3]],
                "waiting": [{**_pick(w, "transition", "condition"), "variables": w["variables"][:12]} for w in waits[:3]]}
    coverage = report["coverage"]
    return {**_pick(report, "savedAt", "sequenceId", "configUpdatedAt", "sequenceUpdatedAt", "traceDropped"),
            "state": state, "reasons": reasons, "scenarioCount": len(scenarios), "failedCount": len(failed),
            "baseline": detail(report["baseline"]) if report.get("baseline") else None,
            "faults": [detail(s) for s in ordered[:5]], "omittedFaults": max(0, len(faults) - 5),
            "coverage": {k: {"count": len(coverage[k]), "ids": coverage[k][:20]} for k in ("missedSteps", "missedTransitions")},
            "timing": _pick(report.get("timing") or {}, "cycle", "hourly", "bottlenecks")}


def _summary(check):
    return {**_pick(check, "errors", "warnings"), "issues": check["issues"][:16],
            "omitted": max(0, len(check["issues"]) - 16)}


def review(config, sequence, report, step_id, selected_device=""):
    """Connect step conditions to their feedback sources without running the simulation."""
    model, check = validation.structure(config)
    if model:
        check = validation.check(model, sequence)
    scene = config.get("scene", {})
    spatial = scene.get("spatial") or {}
    probes = spatial.get("probes", [])
    bindings = [b for b in scene.get("bindings", []) if b.get("motion") in ("translate", "rotate")]
    if selected_device:
        bindings.sort(key=lambda b: b["device"].lower() != selected_device.lower())
    targets = {t["id"]: t["name"] for t in spatial.get("targets", [])}
    feedback = {}
    for d in model.devices if model else []:
        for field, name, direction, _ in validation.device_ports(d):
            if name and direction == "write":
                feedback.setdefault(name.lower(), []).append({"device": d.id, "field": field})
    for p in probes:
        for field in ("input", "analog"):
            if name := p.get(field):
                feedback.setdefault(name.lower(), []).append({"probe": p["id"], "field": field, "replace": p["replace"]})
    saved_report = report_review(report, config, sequence)
    result = {"basis": "已保存的仿真、逻辑与最近报告，未执行仿真。装配编辑稿未应用时不参与本次校验。",
              "vsim": _pick(config, "id", "name", "sequenceId", "updatedAt", "scanMs"), "check": _summary(check),
              "scene": {"origin": spatial.get("origin"), "bindings": len(scene.get("bindings", [])),
                        "motionBindings": [_pick(b, "node", "device", "role", "motion", "axis", "stroke", "scale")
                                           for b in bindings[:16]], "omittedMotionBindings": max(0, len(bindings) - 16),
                        "warnings": (config.get("sceneInfo") or {}).get("warnings", [])[:8],
                        "sensors": [{**_pick(p, "id", "name", "kind", "target", "input", "analog", "items", "replace"),
                                     "targetName": targets.get(p["target"])} for p in probes]},
              "sequence": None, "report": saved_report}
    if not sequence:
        return result
    seq_check = sequence_engine.check(sequence)
    steps = {s["id"]: s for s in sequence["steps"]}
    failed = [s for s in [saved_report.get("baseline"), *saved_report.get("faults", [])] if s and not s["passed"]]
    focus = step_id or (failed[0]["step"] if saved_report["state"] == "current" and failed else sequence["initial"])
    transitions = [t for t in sequence["transitions"] if t["from"] == focus]
    variables = {v["name"].lower(): v for v in sequence["variables"]}
    outgoing = []
    for t in transitions[:12]:
        refs = list(dict.fromkeys(name.lower() for name in sequence_engine.identifiers(t["condition"])))
        outgoing.append({**_pick(t, "id", "to", "condition"),
                         "inputs": [{"name": variables[name]["name"], "writers": feedback.get(name, [])}
                                    for name in refs if variables.get(name, {}).get("dir") == "input"][:16]})
    order = {r["id"]: i for i, r in enumerate(sequence.get("rules", []), 1)}
    rules = [{"no": order[r["id"]], **_pick(r, "output", "mode", "on", "off", "time", "limit")} for r in sequence.get("rules", [])]
    result["sequence"] = {**_pick(sequence, "id", "name", "updated_at", "initial"), "stepCount": len(steps),
                          "check": _summary(seq_check), "stepId": focus, "step": steps.get(focus),
                          "rules": rules[:24], "ruleCount": len(rules),
                          "outgoing": outgoing, "transitionCount": len(transitions)}
    return result
