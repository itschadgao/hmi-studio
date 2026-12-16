"""Servo sizing calculation, a line-by-line port of app/desktop/src/plc/sizing/engine.ts analyze().

Agents use it through MCP; hmi/tests/fixtures/sizing_cases.json keeps both versions in step. Units at the
interface: mm or degree, ms, kg, kg·cm², N·m, rpm.
"""
from __future__ import annotations

import math

G = 9.80665
STEEL = 7850
CM2 = 1e-4
TAU = 2 * math.pi
UNITS = {"ballscrew": "mm", "belt": "mm", "rack": "mm", "rotary": "°"}


def rpm(w: float) -> float:
    return w * 60 / TAU


def rnd(v: float, digits: int = 3) -> float:
    f = 10 ** digits
    return math.floor(v * f + 0.5) / f


def _per_unit(m: dict) -> float:
    if m["kind"] == "ballscrew":
        return TAU / (m["lead"] / 1000) / 1000 if m["lead"] > 0 else 0
    if m["kind"] == "rotary":
        return math.pi / 180
    return 2 / m["pulleyDiameter"] if m["pulleyDiameter"] > 0 else 0


def _arm(m: dict) -> float:
    return m["lead"] / 1000 / TAU if m["kind"] == "ballscrew" else m["pulleyDiameter"] / 2000


def shaft_inertia(m: dict) -> float:
    if m["kind"] == "ballscrew":
        d, length = m["screwDiameter"] / 1000, m["screwLength"] / 1000
        return m["mass"] * _arm(m) ** 2 + math.pi * STEEL * length * d ** 4 / 32
    if m["kind"] == "belt":
        return (m["mass"] + m["beltMass"]) * _arm(m) ** 2 + m["pulleyInertia"] * CM2
    if m["kind"] == "rack":
        return m["mass"] * _arm(m) ** 2 + m["pulleyInertia"] * CM2
    return m["loadInertia"] * CM2


def _shaft_torque(m: dict, s: float) -> float:
    if m["kind"] == "rotary":
        return s * m["frictionTorque"]
    rad = m["angle"] * math.pi / 180
    force = s * (m["friction"] * m["mass"] * G * math.cos(rad) + m["force"]) + m["mass"] * G * math.sin(rad)
    return force * _arm(m)


def _sign(v: float) -> int:
    return (v > 0) - (v < 0)


def _fmt(v: float, digits: int) -> str:
    r = rnd(v, digits)
    return str(int(r)) if r == int(r) else repr(r)


def analyze(sz: dict) -> dict:
    m, d = sz["mechanism"], sz["drive"]
    issues: list[dict] = []

    def add(level: str, kind: str, text: str, move: int | None = None) -> None:
        issues.append({"level": level, "kind": kind, "text": text, **({"move": move} if move is not None else {})})

    unit = UNITS[m["kind"]]
    if m["kind"] == "ballscrew" and m["lead"] <= 0:
        add("error", "mechanism", "导程须大于 0")
    if m["kind"] in ("belt", "rack") and m["pulleyDiameter"] <= 0:
        add("error", "mechanism", "带轮或齿轮直径须大于 0")
    if not (0 < m["efficiency"] <= 1) or not (0 < d["gearEfficiency"] <= 1):
        add("error", "mechanism", "效率须在 0–1 之间且大于 0")
    if d["ratio"] <= 0:
        add("error", "mechanism", "减速比须大于 0")
    eta = min(max(m["efficiency"] * d["gearEfficiency"], 1e-6), 1)
    ratio = d["ratio"] if d["ratio"] > 0 else 1
    k = _per_unit(m) * ratio
    j_shaft = shaft_inertia(m)
    j_fixed = (d["gearInertia"] + d["couplingInertia"]) * CM2
    j_load = j_shaft / ratio ** 2
    phases: list[dict] = []
    t = 0.0

    def motor_load(s: float, alpha: float) -> float:
        demand = j_load * alpha + _shaft_torque(m, s) / ratio
        if s == 0:
            through = demand
        else:
            through = demand / eta if demand * s >= 0 else demand * eta
        return through + j_fixed * alpha

    for i, mv in enumerate(sz["moves"]):
        n = i + 1
        if mv["time"] <= 0:
            if mv["kind"] == "move" and mv["distance"] != 0:
                add("error", "time", f"第 {n} 段时间须大于 0", i)
            continue
        if mv["kind"] == "dwell" or mv["distance"] == 0:
            hold = 0 if sz.get("brake") else motor_load(0, 0)
            phases.append({"move": i, "kind": "dwell", "t0": t, "t1": t + mv["time"], "w0": 0, "w1": 0, "alpha": 0, "load": hold})
            t += mv["time"]
            continue
        ta = mv["accel"]
        if ta <= 0 or ta * 2 > mv["time"] + 1e-9:
            add("error", "accel", f"第 {n} 段加减速时间须大于 0 且不超过时间的一半（{_fmt(mv['time'] / 2, 1)} ms）", i)
            ta = min(max(ta, mv["time"] / 2), mv["time"] / 2)
        s = _sign(mv["distance"])
        w = mv["distance"] * k / ((mv["time"] - ta) / 1000)
        alpha = w / (ta / 1000)
        tc = mv["time"] - 2 * ta
        phases.append({"move": i, "kind": "acc", "t0": t, "t1": t + ta, "w0": 0, "w1": w, "alpha": alpha, "load": motor_load(s, alpha)})
        if tc > 1e-9:
            phases.append({"move": i, "kind": "const", "t0": t + ta, "t1": t + ta + tc, "w0": w, "w1": w, "alpha": 0, "load": motor_load(s, 0)})
        phases.append({"move": i, "kind": "dec", "t0": t + ta + tc, "t1": t + mv["time"], "w0": w, "w1": 0, "alpha": -alpha, "load": motor_load(s, -alpha)})
        t += mv["time"]
        if w == 0:
            add("error", "mechanism", f"第 {n} 段无法换算到电机转速（{unit}）", i)
    cycle = t
    if not any(p["kind"] != "dwell" for p in phases):
        add("warn", "empty", "还没有运动段")

    def stats(rotor: float) -> dict:
        peak = sq = peak_power = regen = 0.0
        for p in phases:
            torque = p["load"] + rotor * p["alpha"]
            dt = (p["t1"] - p["t0"]) / 1000
            peak = max(peak, abs(torque))
            sq += torque * torque * dt
            peak_power = max(peak_power, abs(torque * p["w0"]), abs(torque * p["w1"]))
            w_avg = (p["w0"] + p["w1"]) / 2
            if torque * w_avg < 0:
                regen += abs(torque * w_avg) * dt
        seconds = cycle / 1000
        return {"peak": peak, "rms": min(peak, math.sqrt(sq / seconds)) if seconds > 0 else 0, "peakPower": peak_power,
                "regen": regen, "regenPower": regen / seconds if seconds > 0 else 0}

    base = stats(0)
    max_speed = rpm(max([0] + [max(abs(p["w0"]), abs(p["w1"])) for p in phases]))
    load_inertia = (j_load + j_fixed) / CM2
    limit = sz["inertiaLimit"] if sz["inertiaLimit"] > 0 else 10
    safety = sz["safety"] if sz["safety"] > 0 else 1
    motors = []
    for motor in sz["motors"]:
        st = stats(motor["inertia"] * CM2)
        mi: list[dict] = []
        ratio_j = load_inertia / motor["inertia"] if motor["inertia"] > 0 else None
        peak_margin = motor["peakTorque"] / st["peak"] if st["peak"] > 0 else math.inf
        rms_margin = motor["ratedTorque"] / st["rms"] if st["rms"] > 0 else math.inf
        if peak_margin < safety:
            mi.append({"level": "error", "kind": "peak", "text": f"峰值转矩 {_fmt(st['peak'], 3)} N·m，最大转矩只有 {_fmt(peak_margin, 2)} 倍余量（要求 {_fmt(safety, 3)}）"})
        if max_speed > motor["maxSpeed"] + 1e-9:
            mi.append({"level": "error", "kind": "speed", "text": f"最高转速 {_fmt(max_speed, 0)} rpm 超过电机最高转速 {_fmt(motor['maxSpeed'], 3)} rpm"})
        if rms_margin < 1:
            mi.append({"level": "error", "kind": "rms", "text": f"有效转矩 {_fmt(st['rms'], 3)} N·m 超过额定转矩 {_fmt(motor['ratedTorque'], 3)} N·m"})
        elif rms_margin < safety:
            mi.append({"level": "warn", "kind": "rms", "text": f"有效转矩 {_fmt(st['rms'], 3)} N·m，额定转矩只有 {_fmt(rms_margin, 2)} 倍余量（要求 {_fmt(safety, 3)}）"})
        elif motor["ratedSpeed"] + 1e-9 < max_speed <= motor["maxSpeed"]:
            mi.append({"level": "warn", "kind": "field", "text": f"最高转速 {_fmt(max_speed, 0)} rpm 超过额定转速 {_fmt(motor['ratedSpeed'], 3)} rpm，高速段可用转矩下降，请对照转矩—转速曲线"})
        if ratio_j is not None and ratio_j > limit:
            mi.append({"level": "warn", "kind": "inertia", "text": f"惯量比 {_fmt(ratio_j, 1)} 超过上限 {_fmt(limit, 3)}，响应和稳定性会变差"})
        motors.append({"id": motor["id"], "name": motor["name"], "peak": st["peak"], "rms": st["rms"], "ratio": ratio_j,
                       "peakMargin": peak_margin, "rmsMargin": rms_margin, "peakPower": st["peakPower"],
                       "regenEnergy": st["regen"], "regenPower": st["regenPower"],
                       "ok": not any(x["level"] == "error" for x in mi), "issues": mi})
    result = {"cycle": cycle, "phases": phases, "shaftInertia": j_shaft / CM2, "loadInertia": load_inertia, "maxSpeed": max_speed,
              "peak": base["peak"], "rms": base["rms"], "peakPower": base["peakPower"], "regenEnergy": base["regen"],
              "regenPower": base["regenPower"], "minRotor": load_inertia / limit, "issues": issues, "motors": motors}
    chosen = next((x for x in sz["motors"] if x["id"] == sz.get("selected")), None)
    if (chosen and chosen["inertia"] > 0 and j_shaft > 0
            and any(m["id"] == chosen["id"] and m["ok"] for m in motors)
            and not any(x["level"] == "error" for x in issues)):
        speed_ratio = ratio * chosen["ratedSpeed"] / max_speed if max_speed > 0 and chosen["ratedSpeed"] > 0 else None
        result["best"] = {"inertiaRatio": math.sqrt(j_shaft / CM2 / chosen["inertia"]), "speedRatio": speed_ratio}
    return result


def summary(result: dict) -> dict:
    """Rounded figures for agents: no phase list, infinities as None."""
    def clean(v):
        if isinstance(v, float):
            return None if math.isinf(v) else rnd(v, 4)
        return v
    out = {k: clean(v) for k, v in result.items() if k not in ("phases", "motors", "issues", "best")}
    out["issues"] = result["issues"]
    out["motors"] = [{k: clean(v) for k, v in m.items()} for m in result["motors"]]
    if "best" in result:
        out["best"] = {k: clean(v) for k, v in result["best"].items()}
    out["phases"] = len(result["phases"])
    return out
