"""Structural and expression checks shared with the desktop sequence editor."""
from __future__ import annotations

import re

KEYWORDS = {"AND", "OR", "XOR", "NOT", "TRUE", "FALSE", "MOD", "IF", "THEN", "ELSE", "ELSIF", "END_IF", "CASE", "OF",
            "END_CASE", "FOR", "TO", "DO", "WHILE", "VAR", "END_VAR"}
RESERVED = {"reset", "hold", "step", "fault", "faultstep", "steptime", "prevstep", "steptimer", "entry", "initialized"}
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# Same token order as engine.ts tokenize(): time literals, numbers, then identifiers.
_TOKEN = re.compile(r"(?:T|TIME)#-?[0-9][0-9A-Za-z_.]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|([A-Za-z_][A-Za-z0-9_]*)", re.I)
_EXPRESSION_TOKEN = re.compile(
    r"(?P<time>(?:T|TIME)#-?[0-9][0-9A-Za-z_.]*)|(?P<num>[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)|"
    r"(?P<id>[A-Za-z_][A-Za-z0-9_]*)|(?P<op><=|>=|<>|[=<>+\-*/&])|(?P<lp>\()|(?P<rp>\))", re.I,
)
_TIME_BODY = re.compile(r"(?:[0-9]+(?:\.[0-9]+)?(?:MS|D|H|M|S))+", re.I)
_PRECEDENCE = {"OR": 1, "XOR": 2, "AND": 3, "&": 3, "=": 4, "<>": 4, "<": 5, ">": 5, "<=": 5, ">=": 5,
               "+": 6, "-": 6, "*": 7, "/": 7}
_TYPE_HINTS = {"boolean": "条件需要得到真/假，例如 Amount >= 450", "number": "赋值需要得到数值，例如 Amount + 1"}


def identifiers(expr: str) -> list[str]:
    """Identifiers used in an ST-style expression, skipping keywords, numbers and time literals."""
    return [w for w in _TOKEN.findall(expr) if w and w.upper() not in KEYWORDS]


def _expression_tokens(source: str) -> list[tuple[str, str]]:
    tokens = []
    cursor = 0
    while cursor < len(source):
        if source[cursor].isspace():
            cursor += 1
            continue
        match = _EXPRESSION_TOKEN.match(source, cursor)
        if not match:
            raise SyntaxError(f"不认识的字符“{source[cursor]}”")
        text = match[0]
        if match.lastgroup == "time" and not _TIME_BODY.fullmatch(text.split("#")[1].lstrip("-").replace("_", "")):
            raise SyntaxError(f"时间常量“{text}”格式不对，例如 T#2S、T#500MS")
        tokens.append((match.lastgroup or "", text))
        cursor = match.end()
    return tokens


def _binary_type(op: str, left: str | None, right: str | None) -> str | None:
    if left is None or left != right:
        return None
    if op in ("=", "<>"):
        return "boolean"
    if op in ("AND", "&", "OR", "XOR"):
        return "boolean" if left == "boolean" else None
    if left != "number":
        return None
    return "boolean" if op in ("<", ">", "<=", ">=") else "number"


def _variable_type(variable: dict) -> str:
    return "boolean" if variable["type"] == "Bool" else "number"


def _expression_type(source: str, variables: dict[str, dict]) -> tuple[str | None, bool, list[str]]:
    """Parse the same grammar as engine.ts, folding each node to its type and tracking literal TRUE."""
    tokens = _expression_tokens(source)
    if not tokens:
        raise SyntaxError("表达式为空")
    pos = 0
    unknown: dict[str, None] = {}

    def parse(minimum: int) -> tuple[str | None, bool]:
        nonlocal pos
        if pos == len(tokens):
            raise SyntaxError("表达式不完整")
        kind, text = tokens[pos]
        pos += 1
        up = text.upper()
        always = False
        if kind == "lp":
            resolved, always = parse(1)
            if pos == len(tokens) or tokens[pos][0] != "rp":
                raise SyntaxError("缺少右括号")
            pos += 1
        elif up == "NOT" or (kind == "op" and text == "-"):
            argument, _ = parse(8)
            expected = "boolean" if up == "NOT" else "number"
            resolved = argument if argument == expected else None
        elif kind in ("num", "time"):
            resolved = "number"
        elif kind == "id" and up in ("TRUE", "FALSE"):
            resolved, always = "boolean", up == "TRUE"
        elif kind == "id" and up not in KEYWORDS:
            key = text.lower()
            if key == "steptime":
                resolved = "number"
            elif key in variables:
                resolved = _variable_type(variables[key])
            else:
                unknown[text] = None
                resolved = None
        else:
            raise SyntaxError(f"“{text}”位置不对")

        while pos < len(tokens):
            op = tokens[pos][1].upper()
            priority = _PRECEDENCE.get(op, 0)
            if priority < minimum:
                break
            pos += 1
            right, _ = parse(priority + 1)
            resolved = _binary_type(op, resolved, right)
            always = False
        return resolved, always

    resolved, always = parse(1)
    if pos < len(tokens):
        raise SyntaxError(f"“{tokens[pos][1]}”多余或缺少运算符")
    return resolved, always, list(unknown)


def label(step: dict | None) -> str:
    return f"{step['no']} {step.get('name', '')}".strip() if step else "?"


def spoken(variable: dict | None, name: str) -> str:
    """What engineers call a variable: its comment, or its name when there is none."""
    return ((variable or {}).get("comment", "").strip() or (variable or {}).get("name") or name)


def conditions(seq: dict) -> list[tuple[str, str, str]]:
    """(rule id, 'on' or 'off', expression) of every condition the always-on rules use."""
    return [(r["id"], key, r.get(key, "")) for r in seq.get("rules", []) for key in ("on", "off")
            if r.get(key, "").strip() and (key == "on" or r["mode"] in ("latch", "count"))]


def logic_only(seq: dict) -> bool:
    """Only always-on rules: the chart is one bare step."""
    steps = seq.get("steps", [])
    return bool(seq.get("rules")) and len(steps) == 1 and not seq.get("transitions") and \
        not steps[0].get("actions") and not steps[0].get("timeout")


def check(seq: dict) -> dict:
    issues: list[dict] = []

    def add(level: str, kind: str, text: str, kind_where: str, wid: str) -> None:
        issues.append({"level": level, "kind": kind, "text": text, "where": {"kind": kind_where, "id": wid}})

    variables: dict[str, dict] = {}
    for v in seq.get("variables", []):
        name = v["name"]
        key = name.lower()
        if not IDENT.fullmatch(name) or name.upper() in KEYWORDS:
            add("error", "name", f"变量名“{name}”须为字母或下划线开头的标识符", "variable", name)
        elif key in RESERVED:
            add("error", "name", f"变量名“{name}”与功能块自带的变量重名", "variable", name)
        elif key in variables:
            add("error", "duplicate", f"变量“{name}”重复", "variable", name)
        variables.setdefault(key, v)

    steps = {s["id"]: s for s in seq.get("steps", [])}
    seen: dict[int, dict] = {}
    for s in seq.get("steps", []):
        no = s["no"]
        if not isinstance(no, int) or not 1 <= no <= 9999:
            add("error", "name", f"步号 {no} 须为 1–9999 的整数", "step", s["id"])
        elif no in seen:
            add("error", "duplicate", f"步号 {no} 重复（{seen[no].get('name', '')}、{s.get('name', '')}）", "step", s["id"])
        else:
            seen[no] = s
    initial = seq.get("initial", "")
    if initial not in steps:
        add("error", "initial", "没有设置初始步", "sequence", "")

    def check_expression(expr: str, what: str, kind_where: str, wid: str, expected: str) -> bool:
        try:
            resolved, always_true, unknown = _expression_type(expr, variables)
        except SyntaxError as error:
            add("error", "syntax", f"{what}：{error}", kind_where, wid)
            return False
        if unknown:
            for name in unknown:
                add("error", "unknown", f"{what}中的“{name}”未定义，请先在变量中添加", kind_where, wid)
        elif resolved != expected:
            add("error", "type", f"{what}：{_TYPE_HINTS[expected]}", kind_where, wid)
        else:
            return always_true
        return False

    transitions = seq.get("transitions", [])
    always: set[str] = set()
    for t in transitions:
        src, dst = steps.get(t["from"]), steps.get(t["to"])
        if not src or not dst:
            add("error", "missing", "转移指向不存在的步", "transition", t["id"])
            continue
        what = f"{label(src)} → {label(dst)} 的条件"
        cond = t.get("condition", "").strip()
        if not cond:
            add("warn", "empty", f"{what}为空，视为 TRUE（立即转移）", "transition", t["id"])
            always.add(t["id"])
            continue
        if check_expression(cond, what, "transition", t["id"], "boolean"):
            always.add(t["id"])

    n_targets: dict[str, str] = {}
    latched: dict[str, set[str]] = {}
    for s in seq.get("steps", []):
        for a in s.get("actions", []):
            key = a.get("target", "").lower()
            v = variables.get(key)
            if not v:
                add("error", "target", f"{label(s)} 的动作目标“{a.get('target') or '（空）'}”未定义", "step", s["id"])
            elif v["dir"] == "input":
                add("error", "target", f"{label(s)} 的动作不能写输入变量“{v['name']}”", "step", s["id"])
            elif a["qualifier"] != "P" and v["type"] != "Bool":
                add("error", "target", f"{label(s)} 的 {a['qualifier']} 动作只能用于 Bool 变量，“{v['name']}”是 {v['type']}", "step", s["id"])
            elif a["qualifier"] == "N":
                n_targets.setdefault(key, s["id"])
            elif a["qualifier"] in ("S", "R"):
                latched.setdefault(key, set()).add(a["qualifier"])
            elif a["qualifier"] == "P":
                if not a.get("value", "").strip():
                    add("error", "syntax", f"{label(s)} 给 {v['name']} 的赋值为空", "step", s["id"])
                else:
                    check_expression(a["value"], f"{label(s)} 给 {v['name']} 的赋值", "step", s["id"], _variable_type(v))

    for key, sid in n_targets.items():
        if key in latched:
            add("error", "conflict", f"“{variables[key]['name']}”既用 N 又用 S/R，生成的程序会互相覆盖", "step", sid)
    for key, qualifiers in latched.items():
        if qualifiers == {"S"}:
            name = variables[key]["name"]
            add("warn", "latched", f"“{name}”置位后没有任何步复位它（只有 Reset 会复位）", "variable", name)

    writers: dict[str, int] = {}
    for i, r in enumerate(seq.get("rules", []), 1):
        output = r.get("output", "")
        key = output.lower()
        v = variables.get(key)
        what = f"常驻逻辑第 {i} 条「{spoken(v, output or '未选输出')}」"

        def report(level: str, kind: str, text: str, rid=r["id"]) -> None:
            add(level, kind, text, "rule", rid)

        if not v:
            report("error", "target", f"{what}的输出“{output}”未定义" if output else f"{what}没有选择输出")
        elif v["dir"] == "input":
            report("error", "target", f"{what}不能写输入变量“{v['name']}”")
        elif v["type"] != "Bool":
            report("error", "target", f"{what}只能写 Bool 变量，“{v['name']}”是 {v['type']}")
        else:
            step = next((s for s in seq.get("steps", []) if any(a.get("target", "").lower() == key for a in s.get("actions", []))), None)
            tail = "写入，后执行的会覆盖前面的。请只留一处"
            if key in writers:
                report("error", "conflict", f"重复写输出：「{spoken(v, v['name'])}」同时由常驻逻辑第 {writers[key]} 条和第 {i} 条{tail}")
            else:
                writers[key] = i
            if step:
                report("error", "conflict", f"重复写输出：「{spoken(v, v['name'])}」同时由常驻逻辑第 {i} 条和步 {label(step)} {tail}")

        def condition(field: str, name: str) -> None:
            source = r.get(field, "")
            if not source.strip():
                return
            try:
                _expression_type(source, variables)
                timed = "steptime" in (x.lower() for x in identifiers(source))
            except SyntaxError:
                timed = False
            if timed:
                report("error", "unknown", f"{what}的{name}不能用 StepTime，它只表示当前步的时间。请改用延时方式")
            else:
                check_expression(source, f"{what}的{name}", "rule", r["id"], "boolean")

        if not r.get("on", "").strip():
            report("error", "syntax", f"{what}没有填写接通条件")
        condition("on", "接通条件")
        if r["mode"] in ("latch", "count"):
            name = "断开条件" if r["mode"] == "latch" else "清零条件"
            if not r.get("off", "").strip():
                report("warn", "latched", f"{what}没有{name}，接通后只有 Reset 会断开")
            condition("off", name)
        if r["mode"] == "delay" and r.get("time", 0) <= 0:
            report("error", "missing", f"{what}的延时须大于 0")
        if r["mode"] == "count" and r.get("limit", 0) < 1:
            report("error", "missing", f"{what}的计数次数须不小于 1")

    reachable: set[str] = set()
    stack = [initial] if initial in steps else []
    while stack:
        sid = stack.pop()
        if sid in reachable:
            continue
        reachable.add(sid)
        stack.extend(t["to"] for t in transitions if t["from"] == sid and t["to"] in steps)
    for s in seq.get("steps", []):
        if initial in steps and s["id"] not in reachable:
            add("warn", "unreachable", f"{label(s)} 从初始步到达不了", "step", s["id"])
        outs = [t for t in transitions if t["from"] == s["id"]]
        if not outs and not logic_only(seq):
            add("warn", "deadend", f"{label(s)} 没有出口，到这一步后会一直停住", "step", s["id"])
        first = next((i for i, t in enumerate(outs) if t["id"] in always), None)
        if first is not None:
            for t in outs[first + 1:]:
                add("warn", "shadowed", f"{label(s)} → {label(steps.get(t['to']))} 排在恒为 TRUE 的转移之后，永远不会走到", "transition", t["id"])

    errors = sum(1 for i in issues if i["level"] == "error")
    return {"issues": issues, "errors": errors, "warnings": len(issues) - errors,
            "reachable": sorted(reachable, key=lambda sid: steps[sid]["no"])}
