"""Timing chart scheduling for agents: a port of analyze() in app/desktop/src/plc/timing/engine.ts.

Forward pass for start / end times, backward pass for slack and the critical path, then loop, missing
reference, interference zone, overlap and target cycle diagnosis. The desktop keeps its own copy for drawing
and code generation; tests run both on hmi/tests/fixtures/timing_cases.json.
"""
from __future__ import annotations

from typing import Any

EPS = 0.5


def _round(value: float) -> int:
    return int(round(value))


def action_name(chart: dict[str, Any], aid: str) -> str:
    action = next((a for a in chart["actions"] if a["id"] == aid), None)
    if action is None:
        return aid
    mech = next((m for m in chart["mechanisms"] if m["id"] == action["mechanism"]), None)
    return (mech["name"] + " " if mech else "") + (action.get("label") or aid)


def _find_loop(actions: list[dict[str, Any]], deps) -> list[str] | None:
    by_id = {a["id"]: a for a in actions}
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(aid: str) -> list[str] | None:
        state[aid] = 1
        stack.append(aid)
        for dep in deps(by_id[aid]):
            if state.get(dep["action"]) == 1:
                return stack[stack.index(dep["action"]):]
            if dep["action"] not in state:
                loop = visit(dep["action"])
                if loop:
                    return loop
        stack.pop()
        state[aid] = 2
        return None

    for action in actions:
        if action["id"] not in state:
            loop = visit(action["id"])
            if loop:
                return loop
    return None


def analyze(chart: dict[str, Any]) -> dict[str, Any]:
    actions = chart["actions"]
    by_id = {a["id"]: a for a in actions}
    mech_ids = {m["id"] for m in chart["mechanisms"]}
    issues: list[dict[str, Any]] = []
    name = lambda aid: action_name(chart, aid)  # noqa: E731
    for a in actions:
        if a["mechanism"] not in mech_ids:
            issues.append({"level": "error", "kind": "missing", "text": f"“{name(a['id'])}”所属的机构不存在", "actions": [a["id"]]})
        for d in a["deps"]:
            if d["action"] == a["id"]:
                issues.append({"level": "error", "kind": "loop", "text": f"“{name(a['id'])}”把自己作为前置条件", "actions": [a["id"]]})
            elif d["action"] not in by_id:
                issues.append({"level": "error", "kind": "missing", "text": f"“{name(a['id'])}”的前置动作不存在", "actions": [a["id"]]})

    def deps(a: dict[str, Any]) -> list[dict[str, Any]]:
        return [d for d in a["deps"] if d["action"] != a["id"] and d["action"] in by_id]

    indegree = {a["id"]: len(deps(a)) for a in actions}
    successors: dict[str, list[dict[str, Any]]] = {a["id"]: [] for a in actions}
    for a in actions:
        for d in deps(a):
            successors[d["action"]].append(a)
    queue = [a["id"] for a in actions if indegree[a["id"]] == 0]
    order: list[str] = []
    while queue:
        aid = queue.pop(0)
        order.append(aid)
        for s in successors[aid]:
            indegree[s["id"]] -= 1
            if indegree[s["id"]] == 0:
                queue.append(s["id"])
    if len(order) < len(actions):
        loop = _find_loop(actions, deps) or [a["id"] for a in actions if a["id"] not in order]
        path = " → ".join(name(x) for x in loop) + " → " + name(loop[0])
        issues.append({"level": "error", "kind": "loop", "text": f"前置条件形成循环等待（死锁）：{path}", "actions": loop})

    times: dict[str, dict[str, Any]] = {}
    for aid in order:
        a = by_id[aid]
        base = 0.0
        for d in deps(a):
            t = times[d["action"]]
            base = max(base, t["end"] if d["edge"] == "end" else t["start"])
        start = base + a["delay"]
        times[aid] = {"start": start, "end": start + a["duration"], "latest": 0.0, "slack": 0.0, "critical": False}
    cycle = max((times[aid]["end"] for aid in order), default=0.0)
    for aid in reversed(order):
        a = by_id[aid]
        latest_end, latest_start = cycle, cycle - a["duration"]
        for s in successors[aid]:
            limit = times[s["id"]]["latest"] - s["delay"]
            for d in deps(s):
                if d["action"] == aid:
                    if d["edge"] == "end":
                        latest_end = min(latest_end, limit)
                    else:
                        latest_start = min(latest_start, limit)
        t = times[aid]
        t["latest"] = min(latest_end - a["duration"], latest_start)
        t["slack"] = max(0.0, t["latest"] - t["start"])
        t["critical"] = t["latest"] - t["start"] < EPS

    scheduled = [a for a in actions if a["id"] in times]

    def overlaps(a, b) -> bool:
        ta, tb = times[a["id"]], times[b["id"]]
        return ta["start"] < tb["end"] - EPS and tb["start"] < ta["end"] - EPS

    for i, a in enumerate(scheduled):
        for b in scheduled[i + 1:]:
            if a["duration"] <= 0 or b["duration"] <= 0 or not overlaps(a, b):
                continue
            if a["mechanism"] == b["mechanism"]:
                issues.append({"level": "warn", "kind": "overlap",
                               "text": f"同一机构的“{a['label'] or a['id']}”和“{b['label'] or b['id']}”时间重叠", "actions": [a["id"], b["id"]]})
            elif a["zone"].strip() and a["zone"].strip() == b["zone"].strip():
                issues.append({"level": "error", "kind": "zone",
                               "text": f"干涉区“{a['zone'].strip()}”：{name(a['id'])} 与 {name(b['id'])} 同时进行", "actions": [a["id"], b["id"]]})
    target = chart.get("targetCycle", 0)
    if target > 0 and cycle > target + EPS:
        issues.append({"level": "warn", "kind": "target",
                       "text": f"节拍 {_round(cycle)} ms，超过目标 {_round(target)} ms（多 {_round(cycle - target)} ms）",
                       "actions": [aid for aid in order if times[aid]["critical"]]})
    rows = []
    for aid in sorted(order, key=lambda x: (times[x]["start"], order.index(x))):
        a, t = by_id[aid], times[aid]
        rows.append({"id": aid, "name": name(aid), "start": t["start"], "end": t["end"], "duration": a["duration"],
                     "slack": t["slack"], "critical": t["critical"],
                     "after": [{"action": d["action"], "edge": d["edge"]} for d in a["deps"]], "delay": a["delay"]})
    return {"cycle": cycle, "target": target, "critical_count": sum(1 for aid in order if times[aid]["critical"]),
            "times": times, "schedule": rows, "issues": issues}
