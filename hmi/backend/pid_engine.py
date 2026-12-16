"""PID loop simulation, tuning rules and step identification: a line-by-line port of
app/desktop/src/plc/pid/engine.ts (simulate, rules, identify).

Agents use it through MCP; hmi/tests/fixtures/pid_cases.json keeps both versions in step. Units: PV in the
loop's engineering unit, output in %, times in seconds.
"""
from __future__ import annotations

import math

MAX_STEPS = 20000
MAX_SUBSTEPS = 2_000_000
INF = math.inf

DEFAULT_PROCESS = {"kind": "fopdt", "gain": 1.0, "t1": 10.0, "t2": 0.0, "deadTime": 1.0}
DEFAULT_CONTROLLER = {"kp": 1.0, "ti": 10.0, "td": 0.0, "n": 10.0, "b": 1.0, "dOnPv": True, "ts": 0.1, "outMin": 0.0, "outMax": 100.0}
DEFAULT_SCENARIO = {"pv0": 0.0, "u0": 0.0, "setpoint": 10.0, "stepAt": 1.0, "disturbance": 0.0, "disturbanceAt": 0.0, "noise": 0.0, "duration": 60.0}
KINDS = ("fopdt", "sopdt", "integrating")


def js_round(v: float) -> float:
    return math.floor(v + 0.5)


def rnd(v: float, digits: int = 3) -> float:
    f = 10 ** digits
    return math.floor(v * f + 0.5) / f


def _fmt(v: float, digits: int) -> str:
    r = rnd(v, digits)
    return str(int(r)) if r == int(r) else repr(r)


def _num(v, default):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else default


def _pick(src, base: dict) -> dict:
    src = src if isinstance(src, dict) else {}
    out = {}
    for k, v in base.items():
        got = src.get(k)
        if isinstance(v, bool):
            out[k] = got if isinstance(got, bool) else v
        elif isinstance(v, str):
            out[k] = got if isinstance(got, str) else v
        else:
            out[k] = _num(got, v)
    return out


def normalize(raw: dict) -> dict:
    """Fill defaults like engine.ts normalize(); the Pydantic model in pid_loops.py does the same for stored loops."""
    raw = raw if isinstance(raw, dict) else {}
    process = _pick(raw.get("process"), DEFAULT_PROCESS)
    if process["kind"] not in KINDS:
        process["kind"] = "fopdt"
    ref = raw.get("reference")
    return {
        "name": raw.get("name") if isinstance(raw.get("name"), str) else "新回路",
        "description": raw.get("description") if isinstance(raw.get("description"), str) else "",
        "unit": raw.get("unit") if isinstance(raw.get("unit"), str) else "",
        "pvSpan": _num(raw.get("pvSpan"), 100),
        "blockName": raw.get("blockName") if isinstance(raw.get("blockName"), str) and raw.get("blockName") else "FB_PID",
        "process": process,
        "controller": _pick(raw.get("controller"), DEFAULT_CONTROLLER),
        "scenario": _pick(raw.get("scenario"), DEFAULT_SCENARIO),
        "lambda": _num(raw.get("lambda"), 0),
        "reference": {"kp": _num(ref.get("kp"), 0), "ti": _num(ref.get("ti"), 0), "td": _num(ref.get("td"), 0)} if isinstance(ref, dict) else None,
    }


class _Prng:
    """mulberry32, bit-exact with the TypeScript version."""

    def __init__(self, seed: int):
        self.a = seed & 0xFFFFFFFF

    def __call__(self) -> float:
        m = 0xFFFFFFFF
        self.a = (self.a + 0x6D2B79F5) & m
        t = self.a
        t = ((t ^ (t >> 15)) * (t | 1)) & m
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & m)) & m
        return ((t ^ (t >> 14)) & m) / 4294967296


def check_loop(loop: dict) -> list[dict]:
    issues: list[dict] = []

    def add(level, kind, text):
        issues.append({"level": level, "kind": kind, "text": text})

    p, c, s = loop["process"], loop["controller"], loop["scenario"]
    if p["gain"] == 0:
        add("error", "model", "对象增益不能为 0")
    if p["t1"] < 0 or p["t2"] < 0 or p["deadTime"] < 0:
        add("error", "model", "时间常数和滞后不能为负")
    if p["kind"] != "integrating" and p["t1"] <= 0:
        add("error", "model", "惯性时间常数 T 须大于 0")
    if c["ts"] <= 0:
        add("error", "controller", "控制周期须大于 0")
    if c["outMin"] >= c["outMax"]:
        add("error", "controller", "输出下限须小于上限")
    if c["ti"] < 0 or c["td"] < 0 or c["n"] <= 0:
        add("error", "controller", "Ti、Td 不能为负，微分滤波系数 N 须大于 0")
    if s["duration"] < c["ts"] * 10:
        add("error", "scenario", "仿真时长至少为 10 个控制周期")
    if c["ts"] > 0 and s["duration"] / c["ts"] + 1 > MAX_STEPS:
        add("error", "scenario", f"仿真步数超过 {MAX_STEPS}，请加大控制周期或缩短时长")
    if s["u0"] < c["outMin"] or s["u0"] > c["outMax"]:
        add("warn", "scenario", "工作点输出不在输出上下限之内")
    lag = p["t1"] + p["deadTime"] if p["kind"] == "integrating" else p["t1"]
    if c["ts"] > 0 and c["ts"] > max(p["deadTime"] / 2, lag / 10):
        add("warn", "cycle", f"控制周期 {_fmt(c['ts'], 9)} s 偏大：一般不超过滞后的一半、时间常数的 1/10")
    return issues


def _empty_metrics() -> dict:
    return {"rise": None, "overshoot": 0, "settling": None, "steadyError": 0, "disturbancePeak": None, "recovery": None,
            "iae": 0, "uMax": 0, "uMin": 0, "saturated": 0, "unstable": False}


def simulate(loop: dict, gains: dict | None = None) -> dict:
    """Closed-loop simulation; `gains` overrides kp, ti and td."""
    issues = check_loop(loop)
    p, s = loop["process"], loop["scenario"]
    c = {**loop["controller"], **gains} if gains else loop["controller"]
    empty = {"trace": {"t": [], "sp": [], "pv": [], "pvTrue": [], "u": []}, "issues": issues, "substeps": 0, "metrics": _empty_metrics()}
    if any(i["level"] == "error" for i in issues):
        return empty
    taus = [x for x in (p["t1"], p["t2"] if p["kind"] == "sopdt" else 0) if x > 0]
    h_max = min(taus) / 10 if taus else c["ts"]
    m = min(50, max(1, math.ceil(c["ts"] / h_max - 1e-9)))
    steps = math.floor(s["duration"] / c["ts"] + 1e-9) + 1
    if steps * m > MAX_SUBSTEPS:
        issues.append({"level": "error", "kind": "scenario", "text": "仿真计算量过大，请加大控制周期或缩短时长"})
        return empty
    h = c["ts"] / m
    a1 = math.exp(-h / p["t1"]) if p["t1"] > 0 else 0
    a2 = math.exp(-h / p["t2"]) if p["kind"] == "sopdt" and p["t2"] > 0 else 0
    # Response of the second pole to the first pole's initial deviation from the held input.
    coupling = 0.0
    if p["kind"] == "sopdt" and p["t2"] > 0 and (a1 > 0 or a2 > 0):
        d = h / p["t2"] - h / p["t1"]
        if abs(d) < 0.5:
            coupling = a2 * (h / p["t2"]) * (1 if d == 0 else math.expm1(d) / d)
        else:
            coupling = (a1 - a2) / ((p["t1"] - p["t2"]) / p["t1"])
    delay = int(js_round(min(p["deadTime"] / h, (steps - 1) * m)))
    buffer = [0.0] * delay
    head = 0
    x1 = x2 = y = 0.0
    rand = _Prng(1)
    trace = {"t": [], "sp": [], "pv": [], "pvTrue": [], "u": []}
    integral = deriv = x_prev = 0.0
    saturated = 0
    for k in range(steps):
        t = k * c["ts"]
        sp = s["setpoint"] if t >= s["stepAt"] - 1e-9 else s["pv0"]
        pv_true = s["pv0"] + y
        pv = pv_true + ((rand() * 2 - 1) * s["noise"] if s["noise"] > 0 else 0)
        e = sp - pv
        prop = c["kp"] * (c["b"] * sp - pv)
        x = -pv if c["dOnPv"] else e
        if k == 0:
            integral = s["u0"] - c["kp"] * (c["b"] * s["pv0"] - pv)
            x_prev = -pv if c["dOnPv"] else s["pv0"] - pv
        if c["td"] > 0:
            tf = c["td"] / c["n"]
            deriv = tf / (tf + c["ts"]) * deriv + c["kp"] * c["td"] / (tf + c["ts"]) * (x - x_prev)
        else:
            deriv = 0
        nxt = integral + c["kp"] * c["ts"] / c["ti"] * e if c["ti"] > 0 else integral
        u = prop + nxt + deriv
        requested_beyond_limit = u > c["outMax"] or u < c["outMin"]
        if (u > c["outMax"] and nxt > integral) or (u < c["outMin"] and nxt < integral):
            nxt = integral
            u = prop + nxt + deriv
        clamped = min(c["outMax"], max(c["outMin"], u))
        if requested_beyond_limit or clamped != u:
            saturated += 1
        u = clamped
        integral = nxt
        x_prev = x
        trace["t"].append(t)
        trace["sp"].append(sp)
        trace["pv"].append(pv)
        trace["pvTrue"].append(pv_true)
        trace["u"].append(u)
        if k == steps - 1:
            break
        inp = u - s["u0"] + (s["disturbance"] if s["disturbance"] != 0 and t >= s["disturbanceAt"] - 1e-9 else 0)
        for _ in range(m):
            delayed = inp
            if delay > 0:
                delayed = buffer[head]
                buffer[head] = inp
                head = (head + 1) % delay
            if p["kind"] == "fopdt":
                x1 = a1 * x1 + p["gain"] * (1 - a1) * delayed
                y = x1
            elif p["kind"] == "sopdt":
                held = p["gain"] * delayed
                x2 = a2 * x2 + (1 - a2) * held + coupling * (x1 - held)
                x1 = a1 * x1 + (1 - a1) * held
                y = x2 if p["t2"] > 0 else x1
            else:
                x1 = a1 * x1 + (1 - a1) * delayed if p["t1"] > 0 else delayed
                y += p["gain"] * x1 * h
    metrics = _measure(loop, trace, saturated)
    if metrics["unstable"]:
        issues.append({"level": "error", "kind": "unstable", "text": "闭环不稳定或持续振荡：减小 Kp、加大 Ti，或减小 Td"})
    else:
        dsp = s["setpoint"] - s["pv0"]
        if c["ti"] == 0 and s["setpoint"] != s["pv0"] and metrics["steadyError"] > 0.02 * abs(dsp):
            unit = " " + loop["unit"] if loop.get("unit") else ""
            issues.append({"level": "warn", "kind": "offset", "text": f"Ti = 0（纯比例）有静差 {_fmt(metrics['steadyError'], 3)}{unit}"})
        elif s["setpoint"] != s["pv0"] and metrics["settling"] is None:
            issues.append({"level": "warn", "kind": "settle", "text": "设定值阶跃后在仿真时间内没有稳定到 ±2% 以内"})
        if metrics["overshoot"] > 20:
            issues.append({"level": "warn", "kind": "overshoot", "text": f"超调 {_fmt(metrics['overshoot'], 1)}% 偏大"})
    if metrics["saturated"] > 0.3:
        issues.append({"level": "warn", "kind": "saturated", "text": f"输出有 {_fmt(metrics['saturated'] * 100, 0)}% 的时间处于限幅，执行机构能力不足或参数过猛"})
    return {"trace": trace, "metrics": metrics, "issues": issues, "substeps": m}


def _measure(loop: dict, tr: dict, saturated: int) -> dict:
    s = loop["scenario"]
    T, SP, PV, U = tr["t"], tr["sp"], tr["pvTrue"], tr["u"]
    n = len(T)
    dsp = s["setpoint"] - s["pv0"]
    end = s["disturbanceAt"] if s["disturbance"] != 0 and s["stepAt"] < s["disturbanceAt"] < s["duration"] else INF
    rise = settling = None
    overshoot = steady = 0.0
    if dsp != 0:
        t10 = t90 = None
        peak, last_out, last_in = -INF, -1, -1
        for k in range(n):
            t = T[k]
            if t < s["stepAt"] - 1e-9 or t >= end - 1e-9:
                continue
            r = (PV[k] - s["pv0"]) / dsp
            if t10 is None and r >= 0.1:
                t10 = t
            if t90 is None and r >= 0.9:
                t90 = t
            peak = max(peak, r)
            if abs(r - 1) > 0.02:
                last_out = k
            last_in = k
        if t10 is not None and t90 is not None:
            rise = t90 - t10
        overshoot = max(0, peak - 1) * 100
        if last_in >= 0 and last_out < last_in:
            settling = (T[last_out + 1] if last_out >= 0 else s["stepAt"]) - s["stepAt"]
        if last_in >= 0:
            steady = abs(PV[last_in] - s["setpoint"])
    dist_peak = recovery = None
    if s["disturbance"] != 0 and s["disturbanceAt"] < s["duration"]:
        peak, peak_at = 0.0, -1
        for k in range(n):
            if T[k] >= s["disturbanceAt"] - 1e-9:
                dev = abs(PV[k] - SP[k])
                if dev > peak:
                    peak, peak_at = dev, k
        dist_peak = peak
        if peak_at >= 0 and peak > 0:
            last = -1
            for k in range(peak_at, n):
                if abs(PV[k] - SP[k]) > peak * 0.1:
                    last = k
            recovery = T[last + 1] - s["disturbanceAt"] if last < n - 1 else None
    iae, u_max, u_min = 0.0, -INF, INF
    for k in range(n):
        interval = max(0, (T[k + 1] if k + 1 < n else s["duration"]) - T[k])
        iae += abs(SP[k] - PV[k]) * interval
        u_max = max(u_max, U[k])
        u_min = min(u_min, U[k])
    q = n // 4

    def swing(a, b):
        lo, hi = INF, -INF
        for k in range(a, b):
            lo = min(lo, PV[k])
            hi = max(hi, PV[k])
        return lo, hi, hi - lo

    scale = max(abs(dsp), abs(s["disturbance"] * loop["process"]["gain"]), 1e-9)
    lo, hi, pp = swing(n - q, n)
    crossings = 0
    if q > 2:
        mid, band, side = (lo + hi) / 2, pp * 0.1, 0
        for k in range(n - q, n):
            d = PV[k] - mid
            now = 1 if d > band else -1 if d < -band else 0
            if now != 0 and side != 0 and now != side:
                crossings += 1
            if now != 0:
                side = now
    unstable = (q > 2 and pp > 0.05 * scale and crossings >= 3) \
        or any(not math.isfinite(v) or abs(v - s["pv0"]) > 1e6 * scale for v in PV)
    return {"rise": rise, "overshoot": overshoot, "settling": settling, "steadyError": steady,
            "disturbancePeak": dist_peak, "recovery": recovery, "iae": iae,
            "uMax": u_max if n else 0, "uMin": u_min if n else 0, "saturated": saturated / n if n else 0, "unstable": bool(unstable)}


def _series_to_ideal(kc: float, ti: float, td: float) -> dict:
    if td > 0:
        return {"kp": kc * (1 + td / ti), "ti": ti + td, "td": ti * td / (ti + td)}
    return {"kp": kc, "ti": ti, "td": 0}


def rules(loop: dict) -> list[dict]:
    p = loop["process"]
    k = p["gain"]
    if k == 0:
        return []
    out: list[dict] = []
    lam_set = loop.get("lambda") or 0
    if p["kind"] == "integrating":
        l = max(p["deadTime"], 1e-6)
        lam = lam_set if lam_set > 0 else l
        out.append({"key": "simc", "label": "SIMC PID" if p["t1"] > 0 else "SIMC PI", "gains": _series_to_ideal(1 / (k * (lam + l)), 4 * (lam + l), p["t1"])})
        le = max(p["deadTime"] + p["t1"], 1e-6)
        lame = lam_set if lam_set > 0 else le
        out.append({"key": "lambda", "label": "Lambda PI", "gains": {"kp": (2 * lame + le) / (k * (lame + le) ** 2), "ti": 2 * lame + le, "td": 0}})
        return out
    t = p["t1"] + p["t2"] / 2 if p["kind"] == "sopdt" else p["t1"]
    l = max(p["deadTime"] + p["t2"] / 2 if p["kind"] == "sopdt" else p["deadTime"], 1e-6)
    lam = lam_set if lam_set > 0 else l
    out.append({"key": "zn-pi", "label": "Ziegler–Nichols PI", "gains": {"kp": 0.9 * t / (k * l), "ti": 3.33 * l, "td": 0}})
    out.append({"key": "zn-pid", "label": "Ziegler–Nichols PID", "gains": {"kp": 1.2 * t / (k * l), "ti": 2 * l, "td": 0.5 * l}})
    r = l / t
    out.append({"key": "cc", "label": "Cohen–Coon PID", "gains": {"kp": (1 / k) * (1 / r) * (4 / 3 + r / 4), "ti": l * (32 + 6 * r) / (13 + 8 * r), "td": 4 * l / (11 + 2 * r)}})
    if p["kind"] == "sopdt":
        lt = max(p["deadTime"], 1e-6)
        tc = lam_set if lam_set > 0 else lt
        out.append({"key": "simc", "label": "SIMC PID", "gains": _series_to_ideal(p["t1"] / (k * (tc + lt)), min(p["t1"], 4 * (tc + lt)), p["t2"])})
    else:
        out.append({"key": "simc", "label": "SIMC PI", "gains": {"kp": t / (k * (lam + l)), "ti": min(t, 4 * (lam + l)), "td": 0}})
    out.append({"key": "lambda", "label": "Lambda PI", "gains": {"kp": t / (k * (lam + l)), "ti": t, "td": 0}})
    return out


def parse_series(text: str) -> list[dict]:
    import re
    rows = []
    for line in re.split(r"\r?\n", text):
        cells = [c for c in re.split(r"[,;\t ]+", line.strip()) if c]
        if len(cells) < 2:
            continue
        try:
            t, pv = float(cells[0]), float(cells[1])
        except ValueError:
            continue
        if math.isfinite(t) and math.isfinite(pv):
            rows.append({"t": t, "pv": pv})
    rows.sort(key=lambda r: r["t"])
    return rows


def identify(rows: list[dict], step_at: float, du: float) -> dict:
    """Two-point (Smith) FOPDT fit of an open-loop step test."""
    if len(rows) < 10:
        return {"error": "数据少于 10 行"}
    if du == 0:
        return {"error": "输出变化量不能为 0"}
    before = [r for r in rows if r["t"] <= step_at]
    pv0 = sum(r["pv"] for r in before) / len(before) if before else rows[0]["pv"]
    tail = rows[math.floor(len(rows) * 0.9):]
    pv_end = sum(r["pv"] for r in tail) / len(tail)
    dy = pv_end - pv0
    if abs(dy) < 1e-12:
        return {"error": "PV 没有明显变化"}

    def cross(f):
        return next((r["t"] for r in rows if r["t"] >= step_at and (r["pv"] - pv0) / dy >= f), None)

    t28, t63 = cross(0.283), cross(0.632)
    if t28 is None or t63 is None:
        return {"error": "PV 没有达到变化量的 63%，试验时间不够"}
    t1 = 1.5 * (t63 - t28)
    dead = max(0, t63 - t1 - step_at)
    warnings = []
    last, mid = rows[-1], tail[0]
    slope = (last["pv"] - mid["pv"]) / (last["t"] - mid["t"]) if last["t"] > mid["t"] else 0
    if abs(slope * (last["t"] - step_at)) > 0.1 * abs(dy):
        warnings.append("末段 PV 仍在明显变化：可能没到稳态，或是积分对象")
    if t1 <= 0:
        warnings.append("时间常数接近 0，数据分辨率可能不够")
    return {"gain": dy / du, "t1": t1, "deadTime": dead, "pv0": pv0, "pvEnd": pv_end, "warnings": warnings}


def summary(loop: dict) -> dict:
    """What agents see: rounded metrics, issues and every tuning rule simulated on the same scenario."""
    def clean(v):
        if isinstance(v, bool) or v is None:
            return v
        return None if not math.isfinite(v) else rnd(v, 4)

    sim = simulate(loop)
    out = {"metrics": {k: clean(v) for k, v in sim["metrics"].items()}, "issues": sim["issues"], "points": len(sim["trace"]["t"])}
    if sim["trace"]["t"]:
        out["final"] = {"pv": clean(sim["trace"]["pvTrue"][-1]), "u": clean(sim["trace"]["u"][-1])}
    suggestions = []
    if not any(i["level"] == "error" and i["kind"] != "unstable" for i in sim["issues"]):
        for r in rules(loop):
            m = simulate(loop, r["gains"])["metrics"]
            suggestions.append({"key": r["key"], "label": r["label"], **{k: rnd(v, 4) for k, v in r["gains"].items()},
                                "overshoot": rnd(m["overshoot"], 2), "settling": clean(m["settling"]) if m["settling"] is not None else None,
                                "iae": rnd(m["iae"], 3), "unstable": m["unstable"]})
    out["rules"] = suggestions
    return out
