"""Point-to-point motion planning: a line-by-line port of app/desktop/src/plc/motion/engine.ts (plan, state_at).

Agents use it through MCP; hmi/tests/fixtures/motion_cases.json keeps both versions in step. Units: position mm or °,
time s, speed /s, acceleration /s², jerk /s³.
"""
from __future__ import annotations

import math

MAX_AXES = 6
ITER = 200
MODES = ("independent", "sync", "linear")
MODE_LABELS = {"independent": "各自最快", "sync": "同步到达", "linear": "直线插补"}


def rnd(v: float, digits: int = 3) -> float:
    f = 10 ** digits
    return math.floor(v * f + 0.5) / f


def _fmt(v: float, digits: int) -> str:
    r = rnd(v, digits)
    return str(int(r)) if r == int(r) else repr(r)


def _num(v, default):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else default


def _str(v, default=""):
    return v if isinstance(v, str) else default


def normalize(raw: dict) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    axes = []
    for i, a in enumerate((raw.get("axes") if isinstance(raw.get("axes"), list) else [])[:MAX_AXES]):
        a = a if isinstance(a, dict) else {}
        axes.append({"id": _str(a.get("id")) or f"a{i + 1}", "name": _str(a.get("name")) or f"Axis{i + 1}", "unit": _str(a.get("unit"), "mm"),
                     "start": _num(a.get("start"), 0), "end": _num(a.get("end"), 100), "vmax": _num(a.get("vmax"), 100),
                     "amax": _num(a.get("amax"), 1000), "dmax": _num(a.get("dmax"), 1000), "jerk": _num(a.get("jerk"), 0)})
    return {"name": _str(raw.get("name"), "新规划"), "description": _str(raw.get("description")),
            "mode": raw.get("mode") if raw.get("mode") in MODES else "independent",
            "timeMode": "fixed" if raw.get("timeMode") == "fixed" else "fastest",
            "duration": _num(raw.get("duration"), 1), "cycle": _num(raw.get("cycle"), 4), "axes": axes}


# ---------- Single profile ----------

def _ramp(v, a, j, sign, names):
    if v <= 0:
        return []
    if j <= 0:
        return [{"dt": v / a, "a0": sign * a, "j": 0, "kind": names[1]}]
    if v / a >= a / j:
        tj, tc = a / j, v / a - a / j
        segs = [{"dt": tj, "a0": 0, "j": sign * j, "kind": names[0]}, {"dt": tc, "a0": sign * a, "j": 0, "kind": names[1]},
                {"dt": tj, "a0": sign * a, "j": -sign * j, "kind": names[2]}]
        return [s for s in segs if s["dt"] > 0]
    tj = math.sqrt(v) / math.sqrt(j)
    return [{"dt": tj, "a0": 0, "j": sign * j, "kind": names[0]}, {"dt": tj, "a0": sign * j * tj, "j": -sign * j, "kind": names[2]}]


def _ramp_time(v, a, j):
    if v <= 0:
        return 0
    if j <= 0:
        return v / a
    return v / a + a / j if v / a >= a / j else 2 * (math.sqrt(v) / math.sqrt(j))


def _ramp_dist(v, a, j):
    return v * (_ramp_time(v, a, j) / 2)


def time_at(s, v, l):
    if s <= 0:
        return 0
    if v <= 0:
        return math.inf
    return s / v + _ramp_time(v, l["a"], l["j"]) / 2 + _ramp_time(v, l["d"], l["j"]) / 2


def reachable(s, l):
    if s <= 0:
        return 0
    # Each ramp alone must fit s; bound the search by acceleration and jerk distances.
    acceleration_bound = math.sqrt(s) * (math.sqrt(2) * math.sqrt(min(l["a"], l["d"])))
    jerk_bound = s ** (2 / 3) * math.cbrt(l["j"]) if l["j"] > 0 else math.inf
    lo, hi = 0, min(l["v"], acceleration_bound, jerk_bound)
    if _ramp_dist(hi, l["a"], l["j"]) + _ramp_dist(hi, l["d"], l["j"]) <= s:
        return hi
    for _ in range(ITER):
        mid = lo + (hi - lo) / 2
        if _ramp_dist(mid, l["a"], l["j"]) + _ramp_dist(mid, l["d"], l["j"]) <= s:
            lo = mid
        else:
            hi = mid
    return lo


def profile(s, v, l):
    if s <= 0 or v <= 0:
        return []
    up = _ramp(v, l["a"], l["j"], 1, ("加加速", "匀加速", "减加速"))
    down = _ramp(v, l["d"], l["j"], -1, ("加减速", "匀减速", "减减速"))
    cruise = (s - _ramp_dist(v, l["a"], l["j"]) - _ramp_dist(v, l["d"], l["j"])) / v
    return up + ([{"dt": cruise, "a0": 0, "j": 0, "kind": "匀速"}] if cruise > (s / v) * 1e-12 else []) + down


def fit_speed(s, t, l):
    vf = reachable(s, l)
    if s <= 0 or time_at(s, vf, l) >= t:
        return vf
    lo, hi = 0, min(vf, 2 * (s / t))
    for _ in range(ITER):
        mid = lo + (hi - lo) / 2
        if mid > 0 and time_at(s, mid, l) <= t:
            hi = mid
        else:
            lo = mid
    return hi


def total_time(segments):
    total = 0
    for s in segments:
        total += s["dt"]
    return total


# ---------- Plan ----------

def _limits(a):
    return {"v": a["vmax"], "a": a["amax"], "d": a["dmax"], "j": a["jerk"]}


def check(m: dict) -> list[dict]:
    issues: list[dict] = []
    if not m["axes"]:
        issues.append({"level": "error", "kind": "empty", "text": "还没有轴"})
    ids = set()
    for a in m["axes"]:
        if a["id"] in ids:
            issues.append({"level": "error", "kind": "duplicate", "text": f"轴 id {a['id']} 重复", "axis": a["id"]})
        ids.add(a["id"])
        if not (a["vmax"] > 0 and a["amax"] > 0 and a["dmax"] > 0):
            issues.append({"level": "error", "kind": "limit", "text": f"{a['name']}：最大速度、加速度和减速度须大于 0", "axis": a["id"]})
        if a["jerk"] < 0:
            issues.append({"level": "error", "kind": "limit", "text": f"{a['name']}：加加速度不能为负", "axis": a["id"]})
        if a["end"] == a["start"]:
            issues.append({"level": "warn", "kind": "zero", "text": f"{a['name']}：起点和终点相同，不运动", "axis": a["id"]})
    if m["timeMode"] == "fixed" and not m["duration"] > 0:
        issues.append({"level": "error", "kind": "duration", "text": "指定时间须大于 0"})
    if not m["cycle"] > 0:
        issues.append({"level": "error", "kind": "cycle", "text": "采样周期须大于 0"})
    if m["mode"] == "linear":
        moving = [a for a in m["axes"] if a["end"] != a["start"]]
        if any(a["jerk"] > 0 for a in moving) and any(a["jerk"] <= 0 for a in moving):
            issues.append({"level": "warn", "kind": "jerk", "text": "直线插补中有的轴不限加加速度：路径按限值的轴取 S 曲线"})
    return issues


def _axis_plan(a, segments, distance, fastest, trapezoid, scale=1):
    sign = -1 if distance < 0 else 1
    if scale == 0:
        segs = [{"dt": total_time(segments), "a0": 0, "j": 0, "kind": "静止"}] if segments else []
    elif scale == 1:
        segs = segments
    else:
        segs = [{**s, "a0": s["a0"] * scale, "j": s["j"] * scale} for s in segments]
    v = v_peak = a_peak = d_peak = j_peak = 0
    for s in segs:
        a1 = s["a0"] + s["j"] * s["dt"]
        a_peak = max(a_peak, s["a0"], a1)
        d_peak = max(d_peak, -s["a0"], -a1)
        j_peak = max(j_peak, abs(s["j"]))
        v += s["a0"] * s["dt"] + s["j"] * s["dt"] * s["dt"] / 2
        v_peak = max(v_peak, v)
    return {"id": a["id"], "distance": distance, "sign": sign, "time": total_time(segs), "fastest": fastest, "trapezoid": trapezoid,
            "vPeak": v_peak, "aPeak": a_peak, "dPeak": d_peak, "jPeak": j_peak, "segments": segs}


def _pad_to(p, t):
    gap = t - p["time"]
    if gap > 1e-9 and not p["segments"]:
        p["segments"] = [{"dt": gap, "a0": 0, "j": 0, "kind": "静止"}]
        p["time"] = t


def plan(m: dict) -> dict:
    issues = check(m)
    if any(i["level"] == "error" for i in issues):
        return {"time": 0, "axes": [], "issues": issues}
    fixed = m["duration"] if m["timeMode"] == "fixed" else 0
    axes = []
    tol = 1 + 1e-9
    if m["mode"] == "linear":
        moving = [a for a in m["axes"] if a["end"] != a["start"]]

        def pick(key):
            return min(a[key] / abs(a["end"] - a["start"]) for a in moving) if moving else 1

        jerky = [a for a in moving if a["jerk"] > 0]
        path = {"v": pick("vmax"), "a": pick("amax"), "d": pick("dmax"),
                "j": min(a["jerk"] / abs(a["end"] - a["start"]) for a in jerky) if jerky else 0}
        s = 1 if moving else 0
        vf = reachable(s, path)
        fastest = time_at(s, vf, path)
        flat = {**path, "j": 0}
        trapezoid = time_at(s, reachable(s, flat), flat)
        if s and (not all(math.isfinite(v) for v in (*path.values(), fastest, trapezoid)) or fastest <= 0 or trapezoid <= 0):
            issues.append({"level": "error", "kind": "range", "text": "直线插补的行程与限值超出可计算范围"})
            return {"time": 0, "axes": [], "issues": issues}
        if fixed and fastest > fixed * tol:
            issues.append({"level": "error", "kind": "time", "text": f"指定时间 {_fmt(fixed, 4)} s 不够：直线插补最快需要 {_fmt(fastest, 4)} s"})
        v = fit_speed(s, fixed, path) if fixed and fastest <= fixed * tol else vf
        segs = profile(s, v, path)
        for a in m["axes"]:
            d = a["end"] - a["start"]
            axes.append(_axis_plan(a, segs, d, fastest, trapezoid, abs(d)))
        if fixed and fastest <= fixed * tol:
            for p in axes:
                _pad_to(p, fixed)
        return {"time": max(p["time"] for p in axes) if axes else 0, "axes": axes, "issues": issues}
    base = []
    for a in m["axes"]:
        d = a["end"] - a["start"]
        s, l = abs(d), _limits(a)
        vf = reachable(s, l)
        flat = {**l, "j": 0}
        base.append({"a": a, "d": d, "s": s, "l": l, "vf": vf, "fastest": time_at(s, vf, l), "trapezoid": time_at(s, reachable(s, flat), flat)})
    for b in base:
        if b["s"] > 0 and (not all(math.isfinite(b[key]) for key in ("s", "fastest", "trapezoid"))
                           or b["fastest"] <= 0 or b["trapezoid"] <= 0):
            issues.append({"level": "error", "kind": "range", "axis": b["a"]["id"], "text": f"{b['a']['name']}：行程与限值超出可计算范围"})
    if any(i["level"] == "error" for i in issues):
        return {"time": 0, "axes": [], "issues": issues}
    slowest = max([0] + [b["fastest"] for b in base])
    target = fixed or (slowest if m["mode"] == "sync" else 0)
    for b in base:
        v = b["vf"]
        if target:
            if b["fastest"] > target * tol:
                issues.append({"level": "error", "kind": "time", "axis": b["a"]["id"],
                               "text": f"{b['a']['name']}：指定时间 {_fmt(target, 4)} s 不够，最快需要 {_fmt(b['fastest'], 4)} s"})
            else:
                v = fit_speed(b["s"], target, b["l"])
        p = _axis_plan(b["a"], profile(b["s"], v, b["l"]), b["d"], b["fastest"], b["trapezoid"])
        if target and b["fastest"] <= target * tol:
            _pad_to(p, target)
        axes.append(p)
    return {"time": max([0] + [p["time"] for p in axes]), "axes": axes, "issues": issues}


def state_at(p: dict, t: float) -> dict:
    pos = v = time = 0
    sg = p["sign"]
    for index, s in enumerate(p["segments"]):
        end = time + s["dt"]
        if t <= end or (index == len(p["segments"]) - 1 and t <= end + 2 * math.ulp(1.0) * end):
            x = min(s["dt"], max(0, t - time))
            return {"p": sg * (pos + v * x + s["a0"] * x * x / 2 + s["j"] * x * x * x / 6),
                    "v": sg * (v + s["a0"] * x + s["j"] * x * x / 2), "a": sg * (s["a0"] + s["j"] * x), "j": sg * s["j"]}
        pos += v * s["dt"] + s["a0"] * s["dt"] * s["dt"] / 2 + s["j"] * s["dt"] ** 3 / 6
        v += s["a0"] * s["dt"] + s["j"] * s["dt"] * s["dt"] / 2
        time += s["dt"]
    return {"p": sg * pos, "v": 0, "a": 0, "j": 0}


def summary(m: dict) -> dict:
    """What agents see: total time, issues and per-axis MC_MoveAbsolute figures with the segment list."""
    p = plan(m)
    axes = []
    for a, x in zip(m["axes"], p["axes"]):
        axes.append({"id": x["id"], "name": a["name"], "unit": a["unit"], "distance": rnd(x["distance"], 6), "time": rnd(x["time"], 6),
                     "fastest": rnd(x["fastest"], 6), "trapezoid": rnd(x["trapezoid"], 6),
                     "velocity": rnd(x["vPeak"], 4), "acceleration": rnd(x["aPeak"], 4), "deceleration": rnd(x["dPeak"], 4), "jerk": rnd(x["jPeak"], 4),
                     "segments": [{"kind": s["kind"], "dt": rnd(s["dt"], 6)} for s in x["segments"]]})
    return {"time": rnd(p["time"], 6), "mode": m["mode"], "issues": p["issues"], "axes": axes}
