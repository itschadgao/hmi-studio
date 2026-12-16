"""Cam curve maths for agents: a port of the analysis half of app/desktop/src/plc/cam/engine.ts.

Motion laws follow VDI 2143 with analytical derivatives. The desktop page keeps its own copy for drawing and
for the PLC export texts; this module gives the backend the same segment figures, peaks and diagnosis so an
agent can check a profile before saving it. Keep both copies in step (tests compare them on sample profiles).
"""
from __future__ import annotations

import math
from typing import Any

CURVE_NAMES = {
    "quintic": "五次多项式", "poly7": "七次多项式", "cycloidal": "摆线", "modified_sine": "修正正弦 MS",
    "modified_trapezoid": "修正梯形 MT", "harmonic": "简谐", "cubic": "三次多项式", "parabolic": "等加速度抛物线",
    "linear": "直线（等速）", "dwell": "驻留",
}
UNIT_TEXT = {"mm": "mm", "deg": "°", "pulse": "pulse"}
PI = math.pi


def law(kind: str, t: float) -> tuple[float, float, float, float]:
    """Normalized law on t in [0, 1]: s, s', s'', s''' with s(0) = 0 and s(1) = 1."""
    t = min(1.0, max(0.0, t))
    if kind == "linear":
        return t, 1.0, 0.0, 0.0
    if kind == "dwell":
        return 0.0, 0.0, 0.0, 0.0
    if kind == "cubic":
        t2 = t * t
        return 3 * t2 - 2 * t * t2, 6 * t - 6 * t2, 6 - 12 * t, -12.0
    if kind == "parabolic":
        if t <= 0.5:
            return 2 * t * t, 4 * t, 4.0, 0.0
        u = 1 - t
        return 1 - 2 * u * u, 4 * u, -4.0, 0.0
    if kind == "harmonic":
        a = PI * t
        sine = 0.0 if t == 1 else math.sin(a)
        return (1 - math.cos(a)) / 2, PI / 2 * sine, PI * PI / 2 * math.cos(a), -(PI ** 3) / 2 * sine
    if kind == "cycloidal":
        a = 2 * PI * t
        sine = 0.0 if t == 1 else math.sin(a)
        return t - sine / (2 * PI), 1 - math.cos(a), 2 * PI * sine, (2 * PI) * (2 * PI) * math.cos(a)
    if kind == "poly7":
        t2 = t * t
        t3, t4 = t2 * t, t2 * t * t
        t5 = t4 * t
        t6, t7 = t5 * t, t5 * t * t
        return (35 * t4 - 84 * t5 + 70 * t6 - 20 * t7,
                140 * t3 - 420 * t4 + 420 * t5 - 140 * t6,
                420 * t2 - 1680 * t3 + 2100 * t4 - 840 * t5,
                840 * t - 5040 * t2 + 8400 * t3 - 4200 * t4)
    if kind == "modified_sine":
        c = 4 + PI
        if t == 1:
            return 1.0, 0.0, 0.0, 16 * PI ** 3 / c
        peak = 4 * PI * PI / c
        if t <= 0.125:
            a = 4 * PI * t
            return (PI * t - 0.25 * math.sin(a)) / c, PI * (1 - math.cos(a)) / c, peak * math.sin(a), 16 * PI ** 3 / c * math.cos(a)
        if t <= 0.875:
            tau = t - 0.125
            b = 4 * PI / 3 * tau
            s1 = (PI - 2) / (8 * c)
            return (s1 + (PI * tau - 2.25 * (math.cos(b) - 1)) / c, (PI + 3 * PI * math.sin(b)) / c,
                    peak * math.cos(b), -(16 * PI ** 3) / (3 * c) * math.sin(b))
        tau = t - 0.875
        a = 4 * PI * tau
        s2 = (7 * PI + 34) / (8 * c)
        return (s2 + (PI * tau + 0.25 * (math.cos(a) - 1)) / c, PI * (1 - math.sin(a)) / c,
                -peak * math.cos(a), 16 * PI ** 3 / c * math.sin(a))
    if kind == "modified_trapezoid":
        if t > 0.5:
            s, v, a, j = law(kind, 1 - t)
            return 1 - s, v, -a, j
        am = 8 * PI / (PI + 2)
        v1 = am / (4 * PI)
        y1 = am * (PI - 2) / (32 * PI * PI)
        y2 = y1 + v1 * 0.25 + 0.5 * am * 0.0625
        v2 = am * (PI + 1) / (4 * PI)
        if t <= 0.125:
            a = 4 * PI * t
            return am / (4 * PI) * (t - math.sin(a) / (4 * PI)), am / (4 * PI) * (1 - math.cos(a)), am * math.sin(a), 4 * PI * am * math.cos(a)
        if t <= 0.375:
            tau = t - 0.125
            return y1 + v1 * tau + 0.5 * am * tau * tau, v1 + am * tau, am, 0.0
        tau = t - 0.375
        a = 4 * PI * tau
        return (y2 + v2 * tau + am / (16 * PI * PI) * (1 - math.cos(a)), v2 + am / (4 * PI) * math.sin(a),
                am * math.cos(a), -4 * PI * am * math.sin(a))
    # quintic, also the default for an unknown law
    t2 = t * t
    t3, t4 = t2 * t, t2 * t * t
    return (10 * t3 - 15 * t4 + 6 * t4 * t, 30 * t2 - 60 * t3 + 30 * t4,
            60 * t - 180 * t2 + 120 * t3, 60 - 360 * t + 360 * t2)


# Derivative roots and joins of the piecewise laws in normalized phase.
_CRITICAL_POINTS = {
    "linear": (), "dwell": (), "cubic": (0.5,), "parabolic": (0.5,), "harmonic": (0.5,), "cycloidal": (0.25, 0.5, 0.75),
    "quintic": (0.5, (3 - math.sqrt(3)) / 6, (3 + math.sqrt(3)) / 6),
    "poly7": (0.5, (5 - math.sqrt(5)) / 10, (5 + math.sqrt(5)) / 10, (5 - math.sqrt(15)) / 10, (5 + math.sqrt(15)) / 10),
    "modified_sine": (0.125, 0.5, 0.875), "modified_trapezoid": (0.125, 0.375, 0.5, 0.625, 0.875),
}


def _law_peaks(kind: str, points: tuple[float, ...]) -> tuple[float, float, float]:
    states = [law(kind, u) for u in (0, 1, *points)]
    return tuple(max(abs(s[index]) for s in states) for index in (1, 2, 3))


_LAW_PEAKS = {kind: _law_peaks(kind, points) for kind, points in _CRITICAL_POINTS.items()}


def master_speed(p: dict[str, Any]) -> float:
    """Master units per second."""
    return p["rpm"] * p["cycle"] / 60


def _span_rate(span: float, omega: float) -> float:
    return omega / span if span > 0 else 0.0


def _segment_state(p0: dict, p1: dict, omega: float, u: float) -> tuple[float, float, float, float]:
    h = p1["y"] - p0["y"]
    k = _span_rate(p1["x"] - p0["x"], omega)
    s, v, a, j = law(p0.get("curve") or "quintic", u)
    return p0["y"] + h * s, h * k * v, h * k * k * a, h * k * k * k * j


def evaluate(p: dict[str, Any], x: float) -> tuple[float, float, float, float]:
    """Slave position, velocity, acceleration and jerk at master phase x (per second, from rpm)."""
    pts = p["points"]
    x = min(p["cycle"], max(0.0, x))
    if x <= pts[0]["x"]:
        return pts[0]["y"], 0.0, 0.0, 0.0
    if x >= pts[-1]["x"]:
        return pts[-1]["y"], 0.0, 0.0, 0.0
    i = next((k for k in range(len(pts) - 1) if pts[k]["x"] <= x <= pts[k + 1]["x"]), 0)
    p0, p1 = pts[i], pts[i + 1]
    dx = p1["x"] - p0["x"]
    return _segment_state(p0, p1, master_speed(p), (x - p0["x"]) / dx if dx > 0 else 0.0)


def unit_for(p: dict[str, Any], view: str) -> str:
    u = UNIT_TEXT[p.get("unit", "mm")]
    return {"position": u, "velocity": f"{u}/s", "acceleration": f"{u}/s²"}.get(view, f"{u}/s³")


def r(value: float, digits: int = 3) -> float:
    return round(value, digits)


def num(value: float, digits: int) -> str:
    """Numbers in messages as the page shows them: 12 rather than 12.0."""
    x = round(value, digits)
    return str(int(x)) if x == int(x) else repr(x)


def _segment_stats(p: dict[str, Any]):
    omega = master_speed(p)
    for i, (p0, p1) in enumerate(zip(p["points"], p["points"][1:])):
        span = p1["x"] - p0["x"]
        kind = p0.get("curve") or "quintic"
        v, a, j = _LAW_PEAKS.get(kind, _LAW_PEAKS["quintic"])
        k = _span_rate(span, abs(omega))
        stroke = p1["y"] - p0["y"]
        h = abs(stroke)
        yield {"index": i, "law": kind, "law_name": CURVE_NAMES.get(kind, kind), "start": p0["x"], "end": p1["x"],
               "from": p0["y"], "to": p1["y"], "stroke": stroke, "duration_ms": span / abs(omega) * 1000 if omega else math.inf,
               "v_max": h * k * v, "a_max": h * k * k * a, "j_max": h * k * k * k * j}


def segments(p: dict[str, Any]) -> list[dict[str, Any]]:
    return [{**s, "stroke": r(s["stroke"]), "duration_ms": r(s["duration_ms"], 2), "v_max": r(s["v_max"]),
             "a_max": r(s["a_max"]), "j_max": r(s["j_max"])} for s in _segment_stats(p)]


def metrics(p: dict[str, Any]) -> dict[str, Any]:
    positions = [pt["y"] for pt in p["points"]]
    spans = list(_segment_stats(p))
    v_max, a_max, j_max = (max(s[key] for s in spans) for key in ("v_max", "a_max", "j_max"))
    pulse = p.get("pulsePerUnit")
    unit = p.get("unit")
    physical_a = (a_max / pulse if pulse and pulse > 0 else None) if unit == "pulse" else a_max
    # Ball screw: F = m·a, T = F·Pb / (2π·η), η = 0.9. Direct drive: T = J·α with the load entered as inertia.
    thrust = torque = None
    if physical_a is not None and p.get("mechType", "screw") == "screw":
        acc = physical_a / 1000 if unit in ("mm", "pulse") else physical_a
        thrust = p.get("loadMass", 15) * acc
        torque = thrust * (p.get("screwLead", 10) / 1000) / (2 * PI * 0.9)
    elif physical_a is not None:
        alpha = physical_a * PI / 180 if unit in ("deg", "pulse") else physical_a
        torque = p.get("loadMass", 15) * alpha
    v_limit, a_limit = p.get("vLimit", 0) or 0, p.get("aLimit", 0) or 0
    return {"travel": r(max(positions) - min(positions)), "v_max": r(v_max), "a_max": r(a_max), "j_max": r(j_max),
            "v_over": v_limit > 0 and v_max > v_limit, "a_over": a_limit > 0 and a_max > a_limit,
            "thrust_n": None if thrust is None else r(thrust, 6 if unit == "pulse" else 2),
            "torque_nm": None if torque is None else r(torque, 6 if unit == "pulse" else 3),
            "units": {"velocity": unit_for(p, "velocity"), "acceleration": unit_for(p, "acceleration"), "jerk": unit_for(p, "jerk")}}


def diagnose(p: dict[str, Any]) -> dict[str, Any]:
    """Continuity at every joint and across the cycle wrap, plus the velocity and acceleration limits."""
    issues: list[dict[str, Any]] = []
    vu, au, su = unit_for(p, "velocity"), unit_for(p, "acceleration"), UNIT_TEXT[p.get("unit", "mm")]
    pts = p["points"]
    if any(b["x"] <= a["x"] for a, b in zip(pts, pts[1:])):
        issues.append({"kind": "error", "message": "节点的主轴相位没有严格递增，请检查分段起止角度。"})
    omega = master_speed(p)
    for i in range(1, len(pts) - 1):
        x = pts[i]["x"]
        left = _segment_state(pts[i - 1], pts[i], omega, 1)
        right = _segment_state(pts[i], pts[i + 1], omega, 0)
        at = f"节点 {i}（{num(x, 1)}°）"
        if abs(right[0] - left[0]) > 0.05:
            issues.append({"kind": "rigid", "node": i, "message": f"{at}位移跳变 {num(right[0] - left[0], 2)} {su}，曲线不连续。"})
        dv = abs(right[1] - left[1])
        if dv > 0.1:
            issues.append({"kind": "rigid", "node": i, "message": f"{at}速度突变 {num(dv, 2)} {vu}，产生刚性冲击，伺服易报过流。"})
        else:
            da = abs(right[2] - left[2])
            if da > 1:
                issues.append({"kind": "soft", "node": i, "message": f"{at}加速度突变 {num(da, 2)} {au}，产生柔性冲击，机构会振动和发出噪声。"})
    start = _segment_state(pts[0], pts[1], omega, 0)
    end = _segment_state(pts[-2], pts[-1], omega, 1)
    if abs(end[0] - start[0]) > 0.05:
        issues.append({"kind": "soft", "message": f"首尾位置不闭合（0° 为 {num(start[0], 2)}，{num(p['cycle'], 1)}° 为 {num(end[0], 2)} {su}）。"
                                                  "往复单程机构可忽略；连续循环运行时会跳变。"})
    elif abs(end[1] - start[1]) > 0.1:
        issues.append({"kind": "rigid", "message": f"首尾速度不一致（相差 {num(abs(end[1] - start[1]), 2)} {vu}），周期循环 MC_CamIn 进入下一周期时产生刚性冲击。"})
    elif abs(end[2] - start[2]) > 1:
        issues.append({"kind": "soft", "message": f"首尾加速度不一致（相差 {num(abs(end[2] - start[2]), 2)} {au}），循环衔接处有柔性冲击。"})
    m = metrics(p)
    if m["v_over"]:
        issues.append({"kind": "rigid", "message": f"峰值速度 {num(m['v_max'], 1)} 超过限值 {num(p['vLimit'], 6)} {vu}。"})
    if m["a_over"]:
        issues.append({"kind": "soft", "message": f"峰值加速度 {num(m['a_max'], 1)} 超过限值 {num(p['aLimit'], 6)} {au}。"})
    level = "rigid" if any(i["kind"] != "soft" for i in issues) else "soft" if issues else "ok"
    return {"level": level, "issues": issues}


def sample(p: dict[str, Any], count: int) -> list[list[float]]:
    """Rows of master phase, position, velocity, acceleration over one cycle, ends included."""
    count = max(2, min(count, 3600))
    return [[r(x), *(r(v, 4) for v in evaluate(p, x)[:3])] for x in (p["cycle"] * i / (count - 1) for i in range(count))]


def analyze(p: dict[str, Any], samples: int = 0) -> dict[str, Any]:
    result: dict[str, Any] = {"master_speed": r(master_speed(p)), "segments": segments(p), "metrics": metrics(p), "diagnosis": diagnose(p)}
    if samples:
        result["samples"] = {"columns": ["x", "s", "v", "a"], "rows": sample(p, samples)}
    return result
