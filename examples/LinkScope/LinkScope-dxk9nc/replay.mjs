const name = "取放工站（虚拟调试示例）";
const description = "进料光电到位后取料，移至出料位放下，退回初始位置并继续进料。";
const blockName = "FB_PickPlace";
const initial = "s10";
const variables = [{ "name": "Y_FeedRun", "type": "Bool", "dir": "output", "comment": "进料输送", "address": "" }, { "name": "Y_XExt", "type": "Bool", "dir": "output", "comment": "水平缸伸出", "address": "" }, { "name": "Y_ZExt", "type": "Bool", "dir": "output", "comment": "垂直缸下降", "address": "" }, { "name": "Y_Grip", "type": "Bool", "dir": "output", "comment": "夹紧", "address": "" }, { "name": "X_FeedAtPick", "type": "Bool", "dir": "input", "comment": "到料光电", "address": "" }, { "name": "X_XExt", "type": "Bool", "dir": "input", "comment": "水平缸伸出到位", "address": "" }, { "name": "X_XRet", "type": "Bool", "dir": "input", "comment": "水平缸缩回到位", "address": "" }, { "name": "X_ZExt", "type": "Bool", "dir": "input", "comment": "垂直缸下降到位", "address": "" }, { "name": "X_ZRet", "type": "Bool", "dir": "input", "comment": "垂直缸上升到位", "address": "" }, { "name": "X_GripClosed", "type": "Bool", "dir": "input", "comment": "夹紧到位", "address": "" }, { "name": "X_GripOpen", "type": "Bool", "dir": "input", "comment": "夹爪张开", "address": "" }, { "name": "X_Holding", "type": "Bool", "dir": "input", "comment": "夹爪有料", "address": "" }];
const steps = [{ "id": "s10", "no": 10, "name": "等候来料", "comment": "", "timeout": 0, "actions": [{ "qualifier": "N", "target": "Y_FeedRun", "value": "" }] }, { "id": "s20", "no": 20, "name": "下降取料", "comment": "", "timeout": 900, "actions": [{ "qualifier": "N", "target": "Y_ZExt", "value": "" }] }, { "id": "s30", "no": 30, "name": "夹紧工件", "comment": "", "timeout": 750, "actions": [{ "qualifier": "N", "target": "Y_ZExt", "value": "" }, { "qualifier": "N", "target": "Y_Grip", "value": "" }] }, { "id": "s40", "no": 40, "name": "抬升工件", "comment": "", "timeout": 850, "actions": [{ "qualifier": "N", "target": "Y_Grip", "value": "" }] }, { "id": "s50", "no": 50, "name": "横移到出料位", "comment": "", "timeout": 1e3, "actions": [{ "qualifier": "N", "target": "Y_XExt", "value": "" }, { "qualifier": "N", "target": "Y_Grip", "value": "" }] }, { "id": "s60", "no": 60, "name": "下降放料", "comment": "", "timeout": 900, "actions": [{ "qualifier": "N", "target": "Y_XExt", "value": "" }, { "qualifier": "N", "target": "Y_ZExt", "value": "" }, { "qualifier": "N", "target": "Y_Grip", "value": "" }] }, { "id": "s70", "no": 70, "name": "张开放料", "comment": "", "timeout": 700, "actions": [{ "qualifier": "N", "target": "Y_XExt", "value": "" }, { "qualifier": "N", "target": "Y_ZExt", "value": "" }] }, { "id": "s80", "no": 80, "name": "抬升夹爪", "comment": "", "timeout": 850, "actions": [{ "qualifier": "N", "target": "Y_XExt", "value": "" }] }, { "id": "s90", "no": 90, "name": "横移复位", "comment": "", "timeout": 1e3, "actions": [] }, { "id": "s900", "no": 900, "name": "来料超时报警", "comment": "", "timeout": 0, "actions": [] }];
const transitions = [{ "id": "t1", "from": "s10", "to": "s20", "condition": "X_FeedAtPick", "comment": "" }, { "id": "t2", "from": "s10", "to": "s900", "condition": "StepTime >= T#3500MS", "comment": "" }, { "id": "t3", "from": "s20", "to": "s30", "condition": "X_ZExt", "comment": "" }, { "id": "t4", "from": "s30", "to": "s40", "condition": "X_GripClosed AND X_Holding", "comment": "" }, { "id": "t5", "from": "s40", "to": "s50", "condition": "X_ZRet", "comment": "" }, { "id": "t6", "from": "s50", "to": "s60", "condition": "X_XExt", "comment": "" }, { "id": "t7", "from": "s60", "to": "s70", "condition": "X_ZExt", "comment": "" }, { "id": "t8", "from": "s70", "to": "s80", "condition": "X_GripOpen", "comment": "" }, { "id": "t9", "from": "s80", "to": "s90", "condition": "X_ZRet", "comment": "" }, { "id": "t10", "from": "s90", "to": "s10", "condition": "X_XRet", "comment": "" }];
const pickPlaceSequence = {
  name,
  description,
  blockName,
  initial,
  variables,
  steps,
  transitions
};
const varTypes = ["Bool", "Int", "DInt", "Real", "Time"];
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEYWORDS = /* @__PURE__ */ new Set(["AND", "OR", "XOR", "NOT", "TRUE", "FALSE", "MOD", "IF", "THEN", "ELSE", "ELSIF", "END_IF", "CASE", "OF", "END_CASE", "FOR", "TO", "DO", "WHILE", "VAR", "END_VAR"]);
const RESERVED = ["Reset", "Hold", "Step", "Fault", "FaultStep", "StepTime", "PrevStep", "StepTimer", "Entry", "Initialized"];
function normalize(raw) {
  const str = (v, d = "") => typeof v === "string" ? v : d;
  const steps2 = Array.isArray(raw?.steps) ? raw.steps.filter((s) => s && typeof s.id === "string").map((s) => ({
    id: s.id,
    no: Math.round(Number(s.no) || 0),
    name: str(s.name),
    comment: str(s.comment),
    timeout: Math.max(0, Number(s.timeout) || 0),
    actions: Array.isArray(s.actions) ? s.actions.filter((a) => a && ["N", "S", "R", "P"].includes(a.qualifier)).map((a) => ({ qualifier: a.qualifier, target: str(a.target), value: str(a.value) })) : []
  })) : [];
  return {
    name: str(raw?.name, "新步序"),
    description: str(raw?.description),
    blockName: str(raw?.blockName) || "FB_Sequence",
    initial: str(raw?.initial) || steps2[0]?.id || "",
    variables: Array.isArray(raw?.variables) ? raw.variables.filter((v) => v && typeof v.name === "string").map((v) => ({
      name: v.name,
      type: varTypes.includes(v.type) ? v.type : "Bool",
      dir: ["input", "output", "static"].includes(v.dir) ? v.dir : "static",
      comment: str(v.comment),
      address: str(v.address)
    })) : [],
    steps: steps2,
    transitions: Array.isArray(raw?.transitions) ? raw.transitions.filter((t) => t && typeof t.id === "string").map((t) => ({ id: t.id, from: str(t.from), to: str(t.to), condition: str(t.condition), comment: str(t.comment) })) : []
  };
}
const UNIT_MS = { D: 864e5, H: 36e5, M: 6e4, S: 1e3, MS: 1 };
function timeLiteral(text) {
  const m = /^(?:T|TIME)#(-?)(.+)$/i.exec(text);
  if (!m) return null;
  const body = m[2].replace(/_/g, "").toUpperCase();
  const parts = body.match(/(\d+(?:\.\d+)?)(MS|D|H|M|S)/g);
  if (!parts || parts.join("") !== body) return null;
  const ms = parts.reduce((sum, p) => {
    const [, n, u] = /(\d+(?:\.\d+)?)(MS|D|H|M|S)/.exec(p);
    return sum + Number(n) * UNIT_MS[u];
  }, 0);
  return m[1] ? -ms : ms;
}
function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const time2 = /^(?:T|TIME)#-?[0-9][0-9A-Za-z_.]*/i.exec(rest);
    if (time2) {
      const ms = timeLiteral(time2[0]);
      if (ms === null) throw new SyntaxError(`时间常量“${time2[0]}”格式不对，例如 T#2S、T#500MS`);
      out.push({ t: "time", v: time2[0].toUpperCase(), n: ms, at: i });
      i += time2[0].length;
      continue;
    }
    const num = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) {
      out.push({ t: "num", v: num[0], n: Number(num[0]), at: i });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (id) {
      out.push({ t: "id", v: id[0], at: i });
      i += id[0].length;
      continue;
    }
    const op = /^(<=|>=|<>|[=<>+\-*/&])/.exec(rest);
    if (op) {
      out.push({ t: "op", v: op[0], at: i });
      i += op[0].length;
      continue;
    }
    if (c === "(") {
      out.push({ t: "lp", v: c, at: i });
      i++;
      continue;
    }
    if (c === ")") {
      out.push({ t: "rp", v: c, at: i });
      i++;
      continue;
    }
    throw new SyntaxError(`不认识的字符“${c}”`);
  }
  return out;
}
const BINARY = { OR: 1, XOR: 2, AND: 3, "&": 3, "=": 4, "<>": 4, "<": 5, ">": 5, "<=": 5, ">=": 5, "+": 6, "-": 6, "*": 7, "/": 7 };
function parse(src) {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const opOf = (tk) => !tk ? null : tk.t === "op" ? tk.v : tk.t === "id" && ["AND", "OR", "XOR"].includes(tk.v.toUpperCase()) ? tk.v.toUpperCase() : null;
  const expr = (min) => {
    let left = unary();
    for (; ; ) {
      const op = opOf(peek());
      if (!op || BINARY[op] === void 0 || BINARY[op] < min) return left;
      pos++;
      const right = expr(BINARY[op] + 1);
      left = { k: "bin", op: op === "&" ? "AND" : op, l: left, r: right };
    }
  };
  const unary = () => {
    const tk = peek();
    if (!tk) throw new SyntaxError("表达式不完整");
    if (tk.t === "id" && tk.v.toUpperCase() === "NOT") {
      pos++;
      return { k: "un", op: "NOT", e: unary() };
    }
    if (tk.t === "op" && tk.v === "-") {
      pos++;
      return { k: "un", op: "-", e: unary() };
    }
    return primary();
  };
  const primary = () => {
    const tk = tokens[pos++];
    if (!tk) throw new SyntaxError("表达式不完整");
    if (tk.t === "num") return { k: "lit", v: tk.n, text: tk.v };
    if (tk.t === "time") return { k: "lit", v: tk.n, text: tk.v, time: true };
    if (tk.t === "lp") {
      const inner = expr(1);
      if (peek()?.t !== "rp") throw new SyntaxError("缺少右括号");
      pos++;
      return inner;
    }
    if (tk.t === "id") {
      const up = tk.v.toUpperCase();
      if (up === "TRUE" || up === "FALSE") return { k: "lit", v: up === "TRUE", text: up };
      if (KEYWORDS.has(up)) throw new SyntaxError(`“${tk.v}”位置不对`);
      return { k: "var", name: tk.v };
    }
    throw new SyntaxError(`“${tk.v}”位置不对`);
  };
  if (!tokens.length) throw new SyntaxError("表达式为空");
  const result = expr(1);
  if (pos < tokens.length) throw new SyntaxError(`“${tokens[pos].v}”多余或缺少运算符`);
  return result;
}
function identifiers(e, out = /* @__PURE__ */ new Set()) {
  if (e.k === "var") out.add(e.name);
  else if (e.k === "un") identifiers(e.e, out);
  else if (e.k === "bin") {
    identifiers(e.l, out);
    identifiers(e.r, out);
  }
  return out;
}
const variableType = (type) => type === "Bool" ? "boolean" : "number";
const typeHint = (expected) => expected === "boolean" ? "条件需要得到真/假，例如 Amount >= 450" : "赋值需要得到数值，例如 Amount + 1";
function expressionType(e, lookup) {
  if (e.k === "lit") return typeof e.v === "boolean" ? "boolean" : "number";
  if (e.k === "var") return e.name.toLowerCase() === "steptime" ? "number" : lookup(e.name.toLowerCase());
  if (e.k === "un") {
    const expected = e.op === "NOT" ? "boolean" : "number";
    return expressionType(e.e, lookup) === expected ? expected : void 0;
  }
  const left = expressionType(e.l, lookup), right = expressionType(e.r, lookup);
  if (!left || left !== right) return void 0;
  if (e.op === "=" || e.op === "<>") return "boolean";
  if (["AND", "OR", "XOR"].includes(e.op)) return left === "boolean" ? "boolean" : void 0;
  if (left !== "number") return void 0;
  return ["<", ">", "<=", ">="].includes(e.op) ? "boolean" : "number";
}
function evaluate$1(e, env) {
  if (e.k === "lit") return e.v;
  if (e.k === "var") {
    const v = env(e.name);
    if (v === void 0) throw new ReferenceError(`未定义的变量“${e.name}”`);
    return v;
  }
  if (e.k === "un") {
    const v = evaluate$1(e.e, env);
    return e.op === "NOT" ? !v : -Number(v);
  }
  const l = evaluate$1(e.l, env), r = evaluate$1(e.r, env);
  switch (e.op) {
    case "AND":
      return Boolean(l) && Boolean(r);
    case "OR":
      return Boolean(l) || Boolean(r);
    case "XOR":
      return Boolean(l) !== Boolean(r);
    case "=":
      return Number(l) === Number(r);
    case "<>":
      return Number(l) !== Number(r);
    case "<":
      return Number(l) < Number(r);
    case ">":
      return Number(l) > Number(r);
    case "<=":
      return Number(l) <= Number(r);
    case ">=":
      return Number(l) >= Number(r);
    case "+":
      return Number(l) + Number(r);
    case "-":
      return Number(l) - Number(r);
    case "*":
      return Number(l) * Number(r);
    case "/":
      return Number(r) === 0 ? 0 : Number(l) / Number(r);
  }
  return false;
}
const stepLabel = (s) => s ? `${s.no} ${s.name}`.trim() : "?";
function check$1(seq) {
  const issues = [];
  const add = (level, kind, text, where) => issues.push({ level, kind, text, where });
  const vars = /* @__PURE__ */ new Map();
  const reserved = new Set(RESERVED.map((r) => r.toLowerCase()));
  for (const v of seq.variables) {
    const key = v.name.toLowerCase();
    if (!IDENT.test(v.name) || KEYWORDS.has(v.name.toUpperCase())) add("error", "name", `变量名“${v.name}”须为字母或下划线开头的标识符`, { kind: "variable", id: v.name });
    else if (reserved.has(key)) add("error", "name", `变量名“${v.name}”与功能块自带的变量重名`, { kind: "variable", id: v.name });
    else if (vars.has(key)) add("error", "duplicate", `变量“${v.name}”重复`, { kind: "variable", id: v.name });
    if (!vars.has(key)) vars.set(key, v);
  }
  const known = (id) => vars.has(id.toLowerCase()) || id.toLowerCase() === "steptime";
  const steps2 = new Map(seq.steps.map((s) => [s.id, s]));
  const seen = /* @__PURE__ */ new Map();
  for (const s of seq.steps) {
    if (!Number.isInteger(s.no) || s.no < 1 || s.no > 9999) add("error", "name", `步号 ${s.no} 须为 1–9999 的整数`, { kind: "step", id: s.id });
    else if (seen.has(s.no)) add("error", "duplicate", `步号 ${s.no} 重复（${seen.get(s.no).name}、${s.name}）`, { kind: "step", id: s.id });
    else seen.set(s.no, s);
  }
  if (!steps2.has(seq.initial)) add("error", "initial", "没有设置初始步", { kind: "sequence", id: "" });
  const parsed = /* @__PURE__ */ new Map();
  const parseChecked = (src, where, what, expected) => {
    try {
      const e = parse(src);
      const unknown = [...identifiers(e)].filter((id) => !known(id));
      for (const id of unknown) add("error", "unknown", `${what}中的“${id}”未定义，请先在变量中添加`, where);
      if (unknown.length) return null;
      const type = expressionType(e, (id) => {
        const x = vars.get(id);
        return x && variableType(x.type);
      });
      if (type !== expected) {
        add("error", "type", `${what}：${typeHint(expected)}`, where);
        return null;
      }
      return e;
    } catch (error) {
      add("error", "syntax", `${what}：${error.message}`, where);
      return null;
    }
  };
  for (const t of seq.transitions) {
    const where = { kind: "transition", id: t.id };
    const from = steps2.get(t.from), to = steps2.get(t.to);
    if (!from || !to) {
      add("error", "missing", `转移指向不存在的步`, where);
      parsed.set(t.id, null);
      continue;
    }
    const what = `${stepLabel(from)} → ${stepLabel(to)} 的条件`;
    if (!t.condition.trim()) {
      add("warn", "empty", `${what}为空，视为 TRUE（立即转移）`, where);
      parsed.set(t.id, { k: "lit", v: true, text: "TRUE" });
      continue;
    }
    parsed.set(t.id, parseChecked(t.condition, where, what, "boolean"));
  }
  const values = /* @__PURE__ */ new Map();
  const nTargets = /* @__PURE__ */ new Map(), latched = /* @__PURE__ */ new Map();
  for (const s of seq.steps) {
    s.actions.forEach((a, i) => {
      const where = { kind: "step", id: s.id };
      const v = vars.get(a.target.toLowerCase());
      if (!v) {
        add("error", "target", `${stepLabel(s)} 的动作目标“${a.target || "（空）"}”未定义`, where);
        return;
      }
      if (v.dir === "input") {
        add("error", "target", `${stepLabel(s)} 的动作不能写输入变量“${v.name}”`, where);
        return;
      }
      if (a.qualifier !== "P" && v.type !== "Bool") {
        add("error", "target", `${stepLabel(s)} 的 ${a.qualifier} 动作只能用于 Bool 变量，“${v.name}”是 ${v.type}`, where);
        return;
      }
      const key = v.name.toLowerCase();
      if (a.qualifier === "N") nTargets.set(key, [...nTargets.get(key) ?? [], s]);
      if (a.qualifier === "S" || a.qualifier === "R") {
        const l = latched.get(key) ?? { s: false, r: false };
        latched.set(key, { s: l.s || a.qualifier === "S", r: l.r || a.qualifier === "R" });
      }
      if (a.qualifier === "P") {
        const what = `${stepLabel(s)} 给 ${v.name} 的赋值`;
        if (!a.value.trim()) add("error", "syntax", `${what}为空`, where);
        values.set(s.id + ":" + i, a.value.trim() ? parseChecked(a.value, where, what, variableType(v.type)) : null);
      }
    });
  }
  for (const [key, list] of nTargets) {
    if (latched.has(key)) add("error", "conflict", `“${vars.get(key).name}”既用 N 又用 S/R，生成的程序会互相覆盖`, { kind: "step", id: list[0].id });
  }
  for (const [key, l] of latched) {
    if (l.s && !l.r) add("warn", "latched", `“${vars.get(key).name}”置位后没有任何步复位它（只有 Reset 会复位）`, { kind: "variable", id: vars.get(key).name });
  }
  const reachable2 = /* @__PURE__ */ new Set();
  const stack = steps2.has(seq.initial) ? [seq.initial] : [];
  while (stack.length) {
    const id = stack.pop();
    if (reachable2.has(id)) continue;
    reachable2.add(id);
    for (const t of seq.transitions) if (t.from === id && steps2.has(t.to)) stack.push(t.to);
  }
  for (const s of seq.steps) {
    if (steps2.has(seq.initial) && !reachable2.has(s.id)) add("warn", "unreachable", `${stepLabel(s)} 从初始步到达不了`, { kind: "step", id: s.id });
    const outs = seq.transitions.filter((t) => t.from === s.id);
    if (!outs.length) add("warn", "deadend", `${stepLabel(s)} 没有出口，到这一步后会一直停住`, { kind: "step", id: s.id });
    const always = outs.findIndex((t) => {
      const e = parsed.get(t.id);
      return e?.k === "lit" && e.v === true;
    });
    if (always >= 0) for (const t of outs.slice(always + 1)) {
      add("warn", "shadowed", `${stepLabel(s)} → ${stepLabel(steps2.get(t.to))} 排在恒为 TRUE 的转移之后，永远不会走到`, { kind: "transition", id: t.id });
    }
  }
  return { issues, parsed, values, reachable: reachable2 };
}
const io = (name2, type, dir, comment2) => ({ name: name2, type, dir, comment: comment2, address: "" });
const st = (id, no, name2, actions = [], timeout = 0, comment2 = "") => ({ id, no, name: name2, comment: comment2, timeout, actions });
const act = (qualifier, target, value = "") => ({ qualifier, target, value });
const tr = (id, from, to, condition, comment2 = "") => ({ id, from, to, condition, comment: comment2 });
[
  {
    key: "blank",
    title: "空白",
    hint: "一个初始步",
    seq: { name: "新步序", description: "", blockName: "FB_Sequence", initial: "s1", variables: [io("Start", "Bool", "input", "启动")], steps: [st("s1", 10, "初始")], transitions: [] }
  },
  { key: "pick-place", title: "取放工站（虚拟调试示例）", hint: "输送进料、气缸取放及来料报警", seq: normalize(pickPlaceSequence) },
  {
    key: "fill",
    title: "灌装工位",
    hint: "夹紧、下降、灌装、上升、松开，瓶检不合格分支剔除",
    seq: {
      name: "灌装工位",
      description: "瓶到位且瓶检合格后夹紧灌装，不合格直接剔除。",
      blockName: "FB_Filling",
      initial: "s1",
      variables: [
        io("Start", "Bool", "input", "自动运行"),
        io("BottleIn", "Bool", "input", "瓶到位"),
        io("BottleOK", "Bool", "input", "瓶检合格"),
        io("ClampClosed", "Bool", "input", "夹紧到位"),
        io("HeadDown", "Bool", "input", "灌装头下限"),
        io("HeadUp", "Bool", "input", "灌装头上限"),
        io("LevelOK", "Bool", "input", "液位到达"),
        io("Clamp", "Bool", "output", "夹紧阀"),
        io("HeadLower", "Bool", "output", "灌装头下降"),
        io("FillValve", "Bool", "output", "灌装阀"),
        io("RejectPush", "Bool", "output", "剔除气缸"),
        io("Running", "Bool", "output", "灌装中"),
        io("Count", "DInt", "output", "灌装计数")
      ],
      steps: [
        st("s1", 10, "等待来瓶"),
        st("s2", 20, "夹紧", [act("S", "Clamp"), act("N", "Running")], 3e3),
        st("s3", 30, "下降", [act("N", "HeadLower"), act("N", "Running")], 3e3),
        st("s4", 40, "灌装", [act("N", "HeadLower"), act("N", "FillValve"), act("N", "Running")], 15e3),
        st("s5", 50, "上升", [act("N", "Running")], 3e3),
        st("s6", 60, "松开计数", [act("R", "Clamp"), act("P", "Count", "Count + 1"), act("N", "Running")], 2e3),
        st("s7", 90, "剔除", [act("N", "RejectPush")], 2e3, "瓶检不合格")
      ],
      transitions: [
        tr("t1", "s1", "s2", "Start AND BottleIn AND BottleOK"),
        tr("t2", "s1", "s7", "Start AND BottleIn AND NOT BottleOK", "不合格"),
        tr("t3", "s2", "s3", "ClampClosed"),
        tr("t4", "s3", "s4", "HeadDown"),
        tr("t5", "s4", "s5", "LevelOK"),
        tr("t6", "s5", "s6", "HeadUp"),
        tr("t7", "s6", "s1", "NOT ClampClosed AND StepTime >= T#300MS"),
        tr("t8", "s7", "s1", "StepTime >= T#800MS AND NOT BottleIn")
      ]
    }
  }
];
function parseDeviceExpression(source) {
  let prefix = "__vsim_ref_";
  while (source.toLowerCase().includes(prefix)) prefix += "_";
  const references = /* @__PURE__ */ new Map();
  const prepared = source.replace(/(?<![\w#.])[A-Za-z_]\w*\.[A-Za-z_]\w*(?![\w.])/g, (match) => {
    const key = prefix + references.size;
    references.set(key, match);
    return key;
  });
  const result = parse(prepared);
  function restore(expr) {
    switch (expr.k) {
      case "var":
        return { ...expr, name: references.get(expr.name) ?? expr.name };
      case "un":
        return { ...expr, e: restore(expr.e) };
      case "bin":
        return { ...expr, l: restore(expr.l), r: restore(expr.r) };
      case "lit":
        return expr;
    }
  }
  return references.size ? restore(result) : result;
}
function test(expr, read) {
  return Boolean(evaluate$1(expr, read));
}
const isTime = (name2) => name2.toLowerCase() === "steptime";
function linear(expr, read) {
  if (expr.k === "lit") return { rate: 0, offset: Number(expr.v) };
  if (expr.k === "var") return isTime(expr.name) ? { rate: 1, offset: 0 } : { rate: 0, offset: Number(read(expr.name)) };
  if (expr.k === "un" && expr.op === "-") {
    const inner = linear(expr.e, read);
    return inner && { rate: -inner.rate, offset: -inner.offset };
  }
  if (expr.k !== "bin") return null;
  const left = linear(expr.l, read), right = linear(expr.r, read);
  if (!left || !right) return null;
  switch (expr.op) {
    case "+":
      return { rate: left.rate + right.rate, offset: left.offset + right.offset };
    case "-":
      return { rate: left.rate - right.rate, offset: left.offset - right.offset };
    case "*":
      if (left.rate && right.rate) return null;
      return { rate: left.rate * right.offset + right.rate * left.offset, offset: left.offset * right.offset };
    case "/":
      if (right.rate) return null;
      return right.offset ? { rate: left.rate / right.offset, offset: left.offset / right.offset } : { rate: 0, offset: 0 };
    default:
      return null;
  }
}
function mayBecomeTrue(expr, read, dt, horizon) {
  const times = [Number(read("StepTime")) + dt, horizon];
  if (times[0] > horizon) return false;
  const first = times[0];
  function collect(node) {
    if (![...identifiers(node)].some(isTime)) return true;
    if (node.k === "un" && node.op === "NOT") return collect(node.e);
    if (node.k === "bin" && ["AND", "OR", "XOR"].includes(node.op)) return collect(node.l) && collect(node.r);
    const compare = node.k === "bin" && ["=", "<>", "<", ">", "<=", ">="].includes(node.op);
    const difference = compare && node.k === "bin" ? linear({ k: "bin", op: "-", l: node.l, r: node.r }, read) : linear(node, read);
    if (!difference || !Number.isFinite(difference.rate) || !Number.isFinite(difference.offset)) return false;
    if (difference.rate) {
      const near = Math.floor((-difference.offset / difference.rate - first) / dt);
      for (const tick of [near - 1, near, near + 1, near + 2]) {
        const time = first + tick * dt;
        if (time >= first && time <= horizon) times.push(time);
      }
    }
    return true;
  }
  const known = collect(expr);
  if (known) return times.some((time) => test(expr, (id) => isTime(id) ? time : read(id)));
  function possibilities(node) {
    if (![...identifiers(node)].some(isTime)) return test(node, read) ? [false, true] : [true, false];
    if (node.k === "un" && node.op === "NOT") {
      const [mayFalse, mayTrue] = possibilities(node.e);
      return [mayTrue, mayFalse];
    }
    if (node.k === "bin" && ["AND", "OR", "XOR"].includes(node.op)) {
      const [lf, lt] = possibilities(node.l), [rf, rt] = possibilities(node.r);
      if (node.op === "AND") return [lf || rf, lt && rt];
      if (node.op === "OR") return [lf && rf, lt || rt];
      return [lf && rf || lt && rt, lf && rt || lt && rf];
    }
    return [true, true];
  }
  return possibilities(expr)[1];
}
const curveMeta = {
  quintic: { name: "五次多项式", tag: "C2 无刚性 / 柔性冲击", desc: "速度与加速度连续，伺服首选", continuity: "c2" },
  poly7: { name: "七次多项式", tag: "C3 跃度连续", desc: "跃度连续，高速超平滑", continuity: "c3" },
  cycloidal: { name: "摆线", tag: "C2 无冲击", desc: "经典正弦加速度，通用推荐", continuity: "c2" },
  modified_sine: { name: "修正正弦 MS", tag: "C2 低峰值加速度", desc: "VDI 2143，高速轻载包装机械", continuity: "c2" },
  modified_trapezoid: { name: "修正梯形 MT", tag: "C2 极低加速度", desc: "VDI 2143，刚性重载机构", continuity: "c2" },
  harmonic: { name: "简谐", tag: "C1 有柔性冲击", desc: "余弦加速度，端点加速度跳变", continuity: "c1" },
  cubic: { name: "三次多项式", tag: "C1 速度连续", desc: "端点加速度突变", continuity: "c1" },
  parabolic: { name: "等加速度抛物线", tag: "C1 中点突变", desc: "理论加速度最小，中点有冲击", continuity: "c1" },
  linear: { name: "直线（等速）", tag: "C0 有刚性冲击", desc: "旋切、追剪、贴标同步区", continuity: "c0" },
  dwell: { name: "驻留", tag: "静止", desc: "保持当前位置不变", continuity: "hold" }
};
const curveOrder = Object.keys(curveMeta);
const MAX_POINTS = 40;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
function evalLaw(type, t) {
  t = clamp(t, 0, 1);
  const PI = Math.PI;
  const PI2 = 2 * PI;
  switch (type) {
    case "linear":
      return [t, 1, 0, 0];
    case "dwell":
      return [0, 0, 0, 0];
    case "cubic": {
      const t2 = t * t;
      return [3 * t2 - 2 * t * t2, 6 * t - 6 * t2, 6 - 12 * t, -12];
    }
    case "parabolic": {
      if (t <= 0.5) return [2 * t * t, 4 * t, 4, 0];
      const u = 1 - t;
      return [1 - 2 * u * u, 4 * u, -4, 0];
    }
    case "harmonic": {
      const angle = PI * t;
      const sine = t === 1 ? 0 : Math.sin(angle);
      return [(1 - Math.cos(angle)) / 2, PI / 2 * sine, PI * PI / 2 * Math.cos(angle), -(PI ** 3 / 2) * sine];
    }
    case "cycloidal": {
      const angle = PI2 * t;
      const sine = t === 1 ? 0 : Math.sin(angle);
      return [t - sine / PI2, 1 - Math.cos(angle), PI2 * sine, PI2 * PI2 * Math.cos(angle)];
    }
    case "poly7": {
      const t2 = t * t, t3 = t2 * t, t4 = t3 * t, t5 = t4 * t, t6 = t5 * t, t7 = t6 * t;
      return [
        35 * t4 - 84 * t5 + 70 * t6 - 20 * t7,
        140 * t3 - 420 * t4 + 420 * t5 - 140 * t6,
        420 * t2 - 1680 * t3 + 2100 * t4 - 840 * t5,
        840 * t - 5040 * t2 + 8400 * t3 - 4200 * t4
      ];
    }
    case "modified_sine": {
      const C = 4 + PI;
      if (t === 1) return [1, 0, 0, 16 * PI ** 3 / C];
      const peak = 4 * PI * PI / C;
      if (t <= 0.125) {
        const angle2 = 4 * PI * t;
        return [(PI * t - 0.25 * Math.sin(angle2)) / C, PI * (1 - Math.cos(angle2)) / C, peak * Math.sin(angle2), 16 * PI ** 3 / C * Math.cos(angle2)];
      }
      if (t <= 0.875) {
        const tau2 = t - 0.125;
        const beta = 4 * PI / 3 * tau2;
        const s1 = (PI - 2) / (8 * C);
        return [
          s1 + (PI * tau2 - 2.25 * (Math.cos(beta) - 1)) / C,
          (PI + 3 * PI * Math.sin(beta)) / C,
          peak * Math.cos(beta),
          -(16 * PI ** 3 / (3 * C)) * Math.sin(beta)
        ];
      }
      const tau = t - 0.875;
      const angle = 4 * PI * tau;
      const s2 = (7 * PI + 34) / (8 * C);
      return [
        s2 + (PI * tau + 0.25 * (Math.cos(angle) - 1)) / C,
        PI * (1 - Math.sin(angle)) / C,
        -peak * Math.cos(angle),
        16 * PI ** 3 / C * Math.sin(angle)
      ];
    }
    case "modified_trapezoid": {
      if (t > 0.5) {
        const [s, v, a, j] = evalLaw("modified_trapezoid", 1 - t);
        return [1 - s, v, -a, j];
      }
      const Am = 8 * PI / (PI + 2);
      const v1 = Am / (4 * PI);
      const y1 = Am * (PI - 2) / (32 * PI * PI);
      const y2 = y1 + v1 * 0.25 + 0.5 * Am * 0.0625;
      const v2 = Am * (PI + 1) / (4 * PI);
      if (t <= 0.125) {
        const angle2 = 4 * PI * t;
        return [Am / (4 * PI) * (t - Math.sin(angle2) / (4 * PI)), Am / (4 * PI) * (1 - Math.cos(angle2)), Am * Math.sin(angle2), 4 * PI * Am * Math.cos(angle2)];
      }
      if (t <= 0.375) {
        const tau2 = t - 0.125;
        return [y1 + v1 * tau2 + 0.5 * Am * tau2 * tau2, v1 + Am * tau2, Am, 0];
      }
      const tau = t - 0.375;
      const angle = 4 * PI * tau;
      return [y2 + v2 * tau + Am / (16 * PI * PI) * (1 - Math.cos(angle)), v2 + Am / (4 * PI) * Math.sin(angle), Am * Math.cos(angle), -4 * PI * Am * Math.sin(angle)];
    }
    case "quintic":
    default: {
      const t2 = t * t, t3 = t2 * t, t4 = t3 * t, t5 = t4 * t;
      return [10 * t3 - 15 * t4 + 6 * t5, 30 * t2 - 60 * t3 + 30 * t4, 60 * t - 180 * t2 + 120 * t3, 60 - 360 * t + 360 * t2];
    }
  }
}
const criticalPoints = {
  linear: [],
  dwell: [],
  cubic: [0.5],
  parabolic: [0.5],
  harmonic: [0.5],
  cycloidal: [0.25, 0.5, 0.75],
  quintic: [0.5, (3 - Math.sqrt(3)) / 6, (3 + Math.sqrt(3)) / 6],
  poly7: [0.5, (5 - Math.sqrt(5)) / 10, (5 + Math.sqrt(5)) / 10, (5 - Math.sqrt(15)) / 10, (5 + Math.sqrt(15)) / 10],
  modified_sine: [0.125, 0.5, 0.875],
  modified_trapezoid: [0.125, 0.375, 0.5, 0.625, 0.875]
};
Object.fromEntries(curveOrder.map((kind) => {
  const states = [0, 1, ...criticalPoints[kind]].map((u) => evalLaw(kind, u));
  const maxAbs = (index) => Math.max(...states.map((s) => Math.abs(s[index])));
  return [kind, { v: maxAbs(1), a: maxAbs(2), j: maxAbs(3) }];
}));
const masterSpeed = (p) => p.rpm * p.cycle / 60;
const spanRate = (span, omega) => span > 0 ? omega / span : 0;
function segmentState(p0, p1, omega, u) {
  const h = p1.y - p0.y;
  const k = spanRate(p1.x - p0.x, omega);
  const [s, v, a, j] = evalLaw(p0.curve ?? "quintic", u);
  return { s: p0.y + h * s, v: h * k * v, a: h * k * k * a, j: h * k * k * k * j };
}
function evaluate(p, x) {
  const points = p.points;
  const omega = masterSpeed(p);
  x = clamp(x, 0, p.cycle);
  const first = points[0], last = points[points.length - 1];
  if (x <= first.x) return { s: first.y, v: 0, a: 0, j: 0 };
  if (x >= last.x) return { s: last.y, v: 0, a: 0, j: 0 };
  let i = points.findIndex((pt, k) => k < points.length - 1 && x >= pt.x && x <= points[k + 1].x);
  if (i < 0) i = 0;
  const p0 = points[i], p1 = points[i + 1];
  const dx = p1.x - p0.x;
  return segmentState(p0, p1, omega, dx > 0 ? (x - p0.x) / dx : 0);
}
const DEFAULT_SCAN_MS = 10;
const DEFAULT_RELEASE_AT = 0.3;
const PART_DEPARTURE_MS = 260;
const keyOf = (key) => key.trim().toLowerCase();
const partSpawn = (spawn) => spawn && spawn.mode !== "strip" ? spawn : void 0;
const signalIsMotion = (state) => "moving" in state ? state.moving : state.kind === "conveyor" ? state.running : state.kind === "follower" || state.kind === "labeler" ? state.v !== 0 : state.kind === "doser" && state.flowing;
const sensorFields = {
  cylinder: ["pos", "moving", "dir"],
  gripper: ["pos", "moving", "holding"],
  conveyor: ["running", "parts", "travel"],
  axis: ["x", "moving", "target", "done"],
  follower: ["x", "v", "engaged", "synced"],
  signal: ["value"],
  sensor: ["value"],
  doser: ["flowing", "amount"],
  labeler: ["dispensing", "left", "v"]
};
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function drivesSceneNode(binding, device) {
  return binding.stroke !== 0 && (binding.role === "rod" && device.kind === "cylinder" || (binding.role === "finger_l" || binding.role === "finger_r") && device.kind === "gripper" || binding.role === "carriage" && (device.kind === "axis" || device.kind === "follower") || binding.role === "belt" && device.kind === "conveyor" || binding.role === "spin" && binding.motion === "rotate" && (device.kind === "labeler" || device.kind === "cylinder" && !!device.params.cut));
}
const sizeOf = (body) => subtract(body.max, body.min);
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
function checkPhysics(data, links, bindings, devices) {
  const nodes = new Map(links.map((m) => [m.node, m]));
  const free = data.bodies.filter((b) => b.mode === "dynamic");
  if (!finite(data.gravity, 0, 100) || !free.length || free.length > 32 || data.bodies.length > 256 || data.grips.length > 32)
    return "请配置 1 至 32 个动态工件并检查重力参数。";
  if (links.some((m) => m.scale.some((v) => Math.abs(1 - v) > 1e-5) || Math.abs(Math.hypot(...m.rotation) - 1) > 1e-4))
    return "刚体坐标链需要单位缩放和有效旋转。";
  const identified = /* @__PURE__ */ new Set();
  const moving = new Set(free.map((b) => b.node));
  if (new Set(free.map((b) => b.id)).size !== free.length) return "动态工件编号重复。";
  for (const link of links) if (moving.has(link.parent)) moving.add(link.node);
  for (const b of data.bodies) {
    const mount = nodes.get(b.node);
    if (!b.id || !b.name || !mount || identified.has(b.node) || !sizeOf(b).every((v) => finite(v, 1e-4, 2e3)) || !finite(b.mass, 0, 1e6) || !["box", "cylinder"].includes(b.shape) || !["dynamic", "surface"].includes(b.mode) || !finite(b.friction, 0, 2) || !finite(b.bounce, 0, 1) || !b.velocity.every((v) => finite(v, -5e4, 5e4)))
      return b.name + " 的刚体尺寸、坐标或材质无效。";
    identified.add(b.node);
    if (b.mode === "dynamic" && (mount.parent || !finite(b.mass, 1e-3, 1e6) || bindings.some((m) => m.node === b.node)))
      return b.name + " 须为独立工件且质量至少为 0.001 kg。";
    if (b.mode === "surface" && moving.has(b.node)) return b.name + " 的碰撞面不可安装在动态工件下。";
  }
  const owners = /* @__PURE__ */ new Set();
  if (new Set(data.grips.map((g) => g.id)).size !== data.grips.length) return "夹持区编号重复。";
  for (const g of data.grips) {
    const key = keyOf(g.device), device = devices.find((d) => keyOf(d.id) === key);
    if (!g.id || !nodes.has(g.node) || nodes.get(g.finger)?.parent !== g.node || moving.has(g.node) || device?.kind !== "gripper" || owners.has(key) || !g.reach.every((v) => v > 0) || !bindings.some((b) => b.node === g.finger && b.role === "finger_l" && b.motion === "translate" && keyOf(b.device) === key && b.stroke !== 0))
      return g.name + " 须绑定独立的夹爪设备和夹指。";
    if (device.params.pickFrom || device.params.dropTo) return g.name + " 已使用空间夹持，请取消设备的输送带拾取和放料点。";
    owners.add(key);
  }
  return null;
}
const sensorTypes = {
  photo: "光电开关",
  proximity: "接近开关",
  limit: "限位开关",
  laser: "激光测距",
  encoder: "编码器",
  weight: "称重传感器",
  vision: "视觉检测"
};
function validProbe(p) {
  return Object.hasOwn(sensorTypes, p.kind) && ["X", "Y", "Z", "-X", "-Y", "-Z"].includes(p.axis) && [p.width, p.height, p.range].every((v) => v >= 1e-3 && v <= 1e6) && p.offset.length === 3 && p.offset.every((v) => Math.abs(v) <= 1e6) && Number.isInteger(p.count) && p.count >= 1 && p.count <= 1e6 && Number.isInteger(p.delay) && p.delay >= 0 && p.delay <= 6e4 && ["position", "speed", "pulses"].includes(p.measure) && (!p.items || p.kind !== "encoder");
}
function validateSpace(data, bindings, devices) {
  if (!data.probes.length && !data.physics || data.probes.length > 32 || data.links.length > 384 || data.targets.length > 256) return "空间传感器或检测目标数量无效。";
  if (data.physics) {
    const issue = checkPhysics(data.physics, data.links, bindings, devices);
    if (issue) return issue;
  }
  const known = /* @__PURE__ */ new Set();
  for (const link of data.links) {
    if (!link.node || known.has(link.node) || link.parent && !known.has(link.parent)) return "空间传感器坐标链无效。";
    known.add(link.node);
  }
  for (const t of data.targets) {
    if (!known.has(t.node) || t.belt && !known.has(t.belt.node) || t.min.some((x, i) => !(t.max[i] > x)) || !(t.mass >= 0 && t.mass <= 1e6)) return "空间检测目标尺寸或质量无效。";
  }
  const seen = /* @__PURE__ */ new Set();
  for (const p of data.probes) {
    if (!p.id || !known.has(p.node) || !validProbe(p) || seen.has(p.id)) return "空间传感器参数或编号无效。";
    seen.add(p.id);
    const target = data.targets.find((t) => t.id === p.target);
    if (!target && (p.target !== "*" || !data.targets.length) || p.target === p.id) return p.name + " 缺少检测目标。";
    if (p.items) {
      const belt = target?.belt;
      if (!belt || !devices.some((d) => d.kind === "conveyor" && keyOf(d.id) === keyOf(belt.device)) || ![0, 1].every((i) => bindings.some((b) => b.node === p.target + "_path_00" + i && b.role === "path" && keyOf(b.device) === keyOf(belt.device))))
        return p.name + " 须选择已绑定且路径完整的输送机。";
    }
    if (p.kind === "encoder" && (!target || !bindings.some((b) => b.node === target.node && b.motion === target.motion && devices.some((d) => keyOf(d.id) === keyOf(b.device) && drivesSceneNode(b, d))))) return p.name + " 须绑定可运动的目标轴。";
  }
  return null;
}
function emptyVSim(sequenceId, name2 = "新仿真") {
  return {
    name: name2,
    description: "",
    sequenceId,
    scanMs: DEFAULT_SCAN_MS,
    seed: 1,
    devices: [],
    interlocks: [],
    faults: [],
    scene: { file: null, bindings: [] }
  };
}
function ports(d) {
  const read = (path, name2, optional = false, types = ["Bool"]) => ({ path, name: name2, dir: "read", types, optional });
  const write = (path, name2, optional = false, types = ["Bool"]) => ({ path, name: name2, dir: "write", types, optional });
  switch (d.kind) {
    case "cylinder":
      return [
        read("extend", d.extend),
        read("retract", d.retract, d.params.solenoid === "single"),
        write("extended", d.extended, true),
        write("retracted", d.retracted, true)
      ];
    case "gripper":
      return [
        read("close", d.close),
        read("open", d.open, true),
        write("closed", d.closed, true),
        write("opened", d.opened, true),
        write("part", d.part, true)
      ];
    case "conveyor":
      return [
        read("run", d.run),
        read("reverse", d.reverse, true),
        ...d.params.sensors.map((s, i) => write("params.sensors." + i + ".input", s.input))
      ];
    case "axis":
      return [
        read("start", d.start),
        read("target", d.target, false, ["Int", "Real"]),
        read("home", d.home, true),
        write("done", d.done),
        write("busy", d.busy, true),
        write("actual", d.actual, true, ["Real"])
      ];
    case "follower":
      return [
        read("engage", d.engage),
        read("home", d.home, true),
        write("inSync", d.inSync, true),
        write("actual", d.actual, true, ["Real"])
      ];
    case "doser":
      return [
        read("valve", d.valve),
        read("fine", d.fine, true),
        write("full", d.full, true),
        write("amount", d.amount, true, ["Real"])
      ];
    case "labeler":
      return [read("dispense", d.dispense), write("gap", d.gap, true), write("low", d.low, true), write("ready", d.ready, true)];
    case "signal":
    case "sensor":
      return [write("input", d.input)];
  }
}
function checkProbeInputs(probes, seq, devices) {
  const inputs = /* @__PURE__ */ new Set();
  const issues = [];
  if (!probes.length) return { inputs, issues };
  const variables2 = new Map(seq.variables.map((v) => [keyOf(v.name), v]));
  const occupied = new Set(devices.flatMap((d) => ports(d).filter((p) => p.dir === "write" && p.name).map((p) => keyOf(p.name))));
  for (const sensor of probes) {
    for (const [field, type] of [["input", "Bool"], ["analog", "Real"]]) {
      const name2 = sensor[field], key = keyOf(name2);
      if (!key) continue;
      const v = variables2.get(key), path = "scene.spatial." + sensor.id + "." + field;
      if (!v || v.dir !== "input" || v.type !== type) issues.push({ path, text: name2 + " 须为 " + type + " 输入" });
      if (inputs.has(key) || occupied.has(key) && !sensor.replace) issues.push({ path, text: "输入“" + name2 + "”已有写入来源" });
      inputs.add(key);
    }
  }
  return { inputs, issues };
}
function compileVSim(vsim, seq) {
  const issues = [];
  const add = (kind, path, text, device) => issues.push({
    kind,
    level: kind === "input_missing" ? "warn" : "error",
    path,
    text,
    ...device ? { device } : {}
  });
  const valid = (ok, path, label) => {
    if (!ok) add("parameter", path, label);
  };
  const finite2 = (n, lo, hi = Infinity) => Number.isFinite(n) && n >= lo && n <= hi;
  const positive = (n) => Number.isFinite(n) && n > 0;
  const integer = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
  valid(!!vsim.name.trim() && vsim.name.length <= 64, "name", "仿真名称须为 1–64 个字符");
  valid(vsim.description.length <= 500, "description", "说明不可超过 500 个字符");
  valid(/^[a-f0-9]{12}$/.test(vsim.sequenceId), "sequenceId", "请选择已保存的步序");
  valid(integer(vsim.scanMs, 1, 1e3), "scanMs", "扫描周期须为 1–1000 ms 的整数");
  valid(integer(vsim.seed, 0, 4294967295), "seed", "种子须为 0–4294967295 的整数");
  valid(vsim.devices.length <= 128 && vsim.interlocks.length <= 128 && vsim.faults.length <= 128, "limits", "设备、互锁和故障各最多 128 条");
  const devs = /* @__PURE__ */ new Map(), writers = /* @__PURE__ */ new Map();
  const partAttributes = /* @__PURE__ */ new Set();
  const attrName = (name2) => IDENT.test(name2) && name2.length <= 64;
  const variables2 = new Map(seq.variables.map((v) => [keyOf(v.name), v]));
  const sequenceCheck = check$1(seq);
  const partReference = /\bPart\.[A-Za-z_]\w*\b/i;
  const scopedRows = /* @__PURE__ */ new Set([
    ...seq.transitions.filter((row) => partReference.test(row.condition)).map((row) => "transition:" + row.id),
    ...seq.steps.filter((row) => row.actions.some((action) => action.qualifier === "P" && partReference.test(action.value))).map((row) => "step:" + row.id)
  ]);
  if (scopedRows.size) add("reference", "sequenceId", "Part 属性只能用于工件光电条件和质量规则");
  for (const issue of sequenceCheck.issues) {
    if (issue.level === "error" && !(issue.kind === "syntax" && scopedRows.has(issue.where.kind + ":" + issue.where.id))) {
      add("sequence", "sequenceId", issue.text);
    }
  }
  for (const d of vsim.devices) {
    const key = keyOf(d.id), path = "devices." + d.id;
    valid(IDENT.test(d.id) && d.id.length <= 64, path + ".id", "设备 ID 须为 1–64 位标识符");
    valid(!!d.name.trim() && d.name.length <= 64, path + ".name", "设备名称须为 1–64 个字符");
    if (devs.has(key)) add("reference", path + ".id", "设备 ID 重复", d.id);
    else devs.set(key, d);
  }
  function location(place, path, d) {
    const belt = devs.get(keyOf(place.device));
    if (belt?.kind !== "conveyor") add("reference", path + ".device", "请选择拾取或放料位置所在的输送带", d.id);
    else valid(finite2(place.at, 0, belt.params.length), path + ".at", "拾取或放料位置须在输送带范围内");
  }
  function checkSite(site, path, device) {
    const belt = devs.get(keyOf(site.conveyor));
    if (belt?.kind !== "conveyor") add("reference", path + ".conveyor", "请选择工位所在的输送带", device);
    else valid(finite2(site.at, 0, belt.params.length), path + ".at", "工位位置须在输送带范围内");
    valid(finite2(site.tolerance, 0), path + ".tolerance", "工位公差不得为负数");
  }
  for (const d of vsim.devices) {
    const path = "devices." + d.id;
    for (const p of ports(d)) {
      const key = keyOf(p.name ?? "");
      if (!key && p.optional) continue;
      const v = variables2.get(key);
      if (!v) {
        add("reference", path + "." + p.path, p.name ? "步序中没有变量“" + p.name + "”" : "请选择步序变量", d.id);
        continue;
      }
      if (v.dir === "input" !== (p.dir === "write") || !p.types.includes(v.type)) {
        add("reference", path + "." + p.path, v.name + " 须为 " + p.types.join(" / ") + (p.dir === "write" ? " 输入" : " 输出或内部变量"), d.id);
        continue;
      }
      if (p.dir === "write") {
        if (writers.has(key)) add("reference", path + "." + p.path, "输入“" + v.name + "”已有写入设备", d.id);
        else writers.set(key, d);
      }
    }
    const param = (ok, field, text) => valid(ok, path + ".params." + field, text);
    switch (d.kind) {
      case "cylinder":
        param(positive(d.params.tExtend), "tExtend", "伸出时间须大于 0");
        param(positive(d.params.tRetract), "tRetract", "缩回时间须大于 0");
        param(positive(d.params.stroke), "stroke", "行程须大于 0");
        param(finite2(d.params.sensorBand ?? 0.02, 0, 0.499999), "sensorBand", "到位开关端区须在 0 至 0.5 之间，不含 0.5");
        if (d.params.solenoid === "double" && keyOf(d.extend) === keyOf(d.retract ?? "") && !!d.extend) {
          add("reference", path + ".retract", "双电控的伸出和缩回输出须不同", d.id);
        }
        if (d.params.reject) checkSite(d.params.reject, path + ".params.reject", d.id);
        if (d.params.cut) {
          const cut = d.params.cut, strip = devs.get(keyOf(cut.strip));
          if (strip?.kind !== "conveyor" || strip.params.spawn?.mode !== "strip") {
            add("reference", path + ".params.cut.strip", "请选择连续料输送带", d.id);
          } else param(finite2(cut.at, 0, strip.params.length), "cut.at", "切点须在材料线范围内");
          if (cut.carriage && devs.get(keyOf(cut.carriage))?.kind !== "follower") {
            add("reference", path + ".params.cut.carriage", "请选择承载切刀的跟随轴", d.id);
          }
          partAttributes.add("length");
        }
        break;
      case "gripper":
        param(positive(d.params.tClose), "tClose", "闭合时间须大于 0");
        param(positive(d.params.tOpen), "tOpen", "张开时间须大于 0");
        param(
          d.params.releaseAt === void 0 || finite2(d.params.releaseAt, 0) && d.params.releaseAt < 1,
          "releaseAt",
          "放料张开比例须在 0 至 1 之间，不含 1"
        );
        if (d.open && keyOf(d.open) === keyOf(d.close)) add("reference", path + ".open", "夹紧和张开输出须不同", d.id);
        if (d.params.pickFrom) {
          location(d.params.pickFrom, path + ".params.pickFrom", d);
          param(finite2(d.params.pickFrom.tolerance, 0), "pickFrom.tolerance", "拾取公差不得为负数");
        }
        if (d.params.dropTo) location(d.params.dropTo, path + ".params.dropTo", d);
        break;
      case "conveyor": {
        const p = d.params;
        param(positive(p.speed), "speed", "带速须大于 0");
        param(positive(p.length), "length", "带长须大于 0");
        param(positive(p.partLength ?? 50), "partLength", "工件长度须大于 0");
        param(p.sensors.length <= 128, "sensors", "光电最多 128 个");
        const sensorIds = /* @__PURE__ */ new Set();
        for (const [index, sensor] of p.sensors.entries()) {
          const id = keyOf(sensor.id);
          param(IDENT.test(sensor.id) && sensor.id.length <= 64 && !sensorIds.has(id), "sensors." + index + ".id", "光电 ID 须为不重复的标识符");
          sensorIds.add(id);
          param(finite2(sensor.at, 0, p.length), "sensors." + index + ".at", "光电位置须在输送带范围内");
        }
        if (p.spawn?.mode === "strip" && p.spawn.outfeed) {
          const out = devs.get(keyOf(p.spawn.outfeed));
          if (out?.kind !== "conveyor" || out.params.spawn?.mode === "strip") {
            add("reference", path + ".params.spawn.outfeed", "请选择成品输送带", d.id);
          }
        }
        const spawn = partSpawn(p.spawn);
        if (spawn) {
          param(positive(spawn.interval), "spawn.interval", "来料间隔须大于 0");
          param(finite2(spawn.jitter, 0) && spawn.jitter < spawn.interval, "spawn.jitter", "抖动须小于来料间隔");
          param(integer(spawn.maxParts, 1, 1e3), "spawn.maxParts", "带上工件数量上限须为 1–1000 的整数");
          const attributes = /* @__PURE__ */ new Set();
          for (const [index, defect] of (spawn.defects ?? []).entries()) {
            const key = keyOf(defect.attr);
            const field = "spawn.defects." + index;
            param(attrName(defect.attr) && !attributes.has(key), field + ".attr", "属性须为不重复的标识符");
            param(finite2(defect.rate, 0, 1), field + ".rate", "不良率须在 0 至 1 之间");
            attributes.add(key);
            partAttributes.add(key);
          }
        }
        break;
      }
      case "axis": {
        const p = d.params;
        for (const key of ["v", "a", "d"]) param(positive(p[key]), key, "速度和加减速度须大于 0");
        param(finite2(p.j, 0), "j", "跃度不得为负数");
        param(Number.isFinite(p.min) && Number.isFinite(p.max) && p.max > p.min, "max", "轴上限须大于下限");
        break;
      }
      case "follower": {
        const p = d.params, coupling = p.coupling;
        if ("conveyor" in p.master) {
          if (devs.get(keyOf(p.master.conveyor))?.kind !== "conveyor") {
            add("reference", path + ".params.master.conveyor", "请选择作为主轴的输送带", d.id);
          }
        } else param(Number.isFinite(p.master.virtual.speed), "master.virtual.speed", "虚拟主轴速度须为有限数值");
        param(positive(p.v), "v", "回零速度须大于 0");
        param(positive(p.a), "a", "加速度须大于 0");
        param(Number.isFinite(p.min) && Number.isFinite(p.max) && p.max > p.min, "max", "跟随轴上限须大于下限");
        param(finite2(p.syncTol, 0, 100), "syncTol", "同步容差须在 0 至 100% 之间");
        if (coupling.mode === "gear") {
          param(Number.isFinite(coupling.ratio) && coupling.ratio !== 0, "coupling.ratio", "齿轮比须为有限非零数值");
        } else {
          param(positive(coupling.masterCycle), "coupling.masterCycle", "主轴周期走长须大于 0");
          const cam = coupling.cam, profile2 = cam?.profile, points = profile2?.points;
          param(
            !!cam?.id.trim() && cam.id.length <= 64 && !!cam.name.trim() && cam.name.length <= 64 && !!profile2 && profile2.unit === "mm" && positive(profile2.cycle) && profile2.cycle <= 1e6 && finite2(profile2.rpm, 1, 6e4) && Array.isArray(points) && points.length >= 2 && points.length <= MAX_POINTS && Math.abs(points[0].x) <= 1e-6 && Math.abs(points.at(-1).x - profile2.cycle) <= 1e-6 && points.every((point, i) => Number.isFinite(point.x) && Number.isFinite(point.y) && (!i || point.x > points[i - 1].x) && (!point.curve || Object.hasOwn(curveMeta, point.curve))),
            "coupling.cam",
            "请选择有效的毫米凸轮曲线"
          );
        }
        break;
      }
      case "doser": {
        const p = d.params, attr = p.attr ?? "fill";
        checkSite(p, path + ".params", d.id);
        param(positive(p.flow), "flow", "主阀流量须大于 0");
        param(d.fine ? positive(p.fineFlow ?? 0) : finite2(p.fineFlow ?? 0, 0), "fineFlow", "配置慢加阀后，慢加流量须大于 0");
        param(positive(p.fullAt), "fullAt", "到量设定须大于 0");
        param(finite2(p.afterflow, 0), "afterflow", "关阀余量不得为负数");
        param(finite2(p.jitter, 0, 100), "jitter", "流量波动须在 0 至 100% 之间");
        param(attrName(attr), "attr", "工件属性须为标识符");
        if (d.fine && keyOf(d.fine) === keyOf(d.valve)) add("reference", path + ".fine", "主阀与慢加阀须使用不同输出", d.id);
        partAttributes.add(keyOf(attr));
        break;
      }
      case "labeler": {
        const p = d.params, belt = devs.get(keyOf(p.conveyor));
        if (belt?.kind !== "conveyor") add("reference", path + ".params.conveyor", "请选择剥标板所在的输送带", d.id);
        else param(finite2(p.at, 0, belt.params.length), "at", "剥标板位置须在输送带范围内");
        param(positive(p.labelLength), "labelLength", "标签长度须大于 0");
        param(positive(p.a), "a", "出标加速度须大于 0");
        param(integer(p.stock, 0, Number.MAX_SAFE_INTEGER), "stock", "标签张数须为非负整数");
        param(integer(p.lowAt, 0, Number.MAX_SAFE_INTEGER), "lowAt", "将尽阈值须为非负整数");
        param(finite2(p.speedTol, 0, 100), "speedTol", "速度匹配容差须在 0 至 100% 之间");
        param(
          "follow" in p.speed ? !("fixed" in p.speed) && positive(p.speed.follow) : positive(p.speed.fixed),
          "speed",
          "请选择大于 0 的出标速度或跟随比例"
        );
        for (const attr of ["labeled", "labeloffset", "labelslip"]) partAttributes.add(attr);
        break;
      }
      case "signal": {
        const p = d.params;
        if (p.mode === "pulse") {
          param(finite2(p.at, 0), "at", "开始时间不得为负数");
          param(positive(p.width), "width", "脉宽须大于 0");
          param(p.every === 0 || p.every >= p.width && Number.isFinite(p.every), "every", "周期应为 0（仅一次）或不小于脉宽");
        }
        if (p.mode === "follow") param(finite2(p.delay, 0), "delay", "跟随延时不得为负数");
        break;
      }
    }
  }
  const checkedExpr = (source, path, device, partScope = false) => {
    let parsed;
    try {
      if (source.length > 1e3) throw new Error("表达式不可超过 1000 个字符");
      parsed = parseDeviceExpression(source);
    } catch (err) {
      add("expression", path, err.message, device);
      return;
    }
    for (const ident of identifiers(parsed)) {
      const [key, field] = keyOf(ident).split(".");
      if (partScope) {
        if (key !== "part" || !field || !partAttributes.has(field)) add("reference", path, "未知工件属性“" + ident + "”", device);
      } else if (field) {
        const ref = devs.get(key);
        if (!ref || !sensorFields[ref.kind].includes(field)) add("reference", path, "未知设备状态“" + ident + "”", device);
      } else if (key !== "steptime" && !variables2.has(key)) add("reference", path, "未知变量“" + ident + "”", device);
    }
    return parsed;
  };
  const expressions = /* @__PURE__ */ new Map();
  for (const d of vsim.devices) {
    if (d.kind !== "sensor" && !(d.kind === "signal" && d.params.mode === "follow")) continue;
    const source = d.kind === "sensor" ? d.params.expr : d.params.mode === "follow" ? d.params.expr : "";
    const expr = checkedExpr(source, "devices." + d.id + ".params.expr", d.id);
    if (expr) expressions.set(d, expr);
  }
  const checkRow = (section, ids, row) => {
    const path = section + "." + row.id;
    const key = keyOf(row.id);
    valid(IDENT.test(row.id) && row.id.length <= 64 && !ids.has(key), path + ".id", "ID 须为不重复的标识符");
    valid(!!row.name.trim() && row.name.length <= 64, path + ".name", "名称须为 1–64 个字符");
    ids.add(key);
    return path;
  };
  const partCondition = (source, path, device) => {
    const expression = checkedExpr(source, path, device, true);
    if (expression) return { expression, attrs: [...identifiers(expression)].map((ref) => keyOf(ref).slice(5)) };
  };
  const partConditions = /* @__PURE__ */ new Map();
  for (const d of vsim.devices) {
    if (d.kind !== "conveyor") continue;
    for (const [index, sensor] of d.params.sensors.entries()) {
      if (!sensor.when?.trim()) continue;
      const condition = partCondition(sensor.when, "devices." + d.id + ".params.sensors." + index + ".when", d.id);
      if (condition) partConditions.set(sensor, condition);
    }
  }
  const quality = [], qualityIds = /* @__PURE__ */ new Set();
  valid((vsim.quality?.length ?? 0) <= 128, "quality", "质量规则最多 128 条");
  for (const rule of vsim.quality ?? []) {
    const path = checkRow("quality", qualityIds, rule) + ".expr";
    valid(!!rule.expr.trim(), path, "请填写质量条件");
    const condition = partCondition(rule.expr, path);
    if (condition) quality.push({ ...rule, ...condition });
  }
  const interlocks = [], interlockIds = /* @__PURE__ */ new Set();
  const isOutput = (e) => e.k === "var" && variables2.get(keyOf(e.name))?.dir === "output" && variables2.get(keyOf(e.name))?.type === "Bool";
  for (const item of vsim.interlocks) {
    const path = checkRow("interlocks", interlockIds, item);
    const expr = checkedExpr(item.never, path + ".never");
    if (expr) interlocks.push({
      id: item.id,
      name: item.name,
      expr,
      outputs: expr.k === "bin" && expr.op === "AND" && isOutput(expr.l) && isOutput(expr.r)
    });
  }
  const { inputs: spatialInputs, issues: probeIssues } = checkProbeInputs(vsim.scene.spatial?.probes ?? [], seq, vsim.devices);
  if (vsim.scene.spatial) {
    const issue = validateSpace(vsim.scene.spatial, vsim.scene.bindings, vsim.devices);
    if (issue) add("parameter", "scene.spatial", issue);
    for (const { path, text } of probeIssues) add("reference", path, text);
  }
  const faultIds = /* @__PURE__ */ new Set();
  const stepNos = new Set(seq.steps.map((s) => s.no));
  for (const fault of vsim.faults) {
    const path = checkRow("faults", faultIds, fault);
    const target = keyOf(fault.target), v = variables2.get(target), dev = devs.get(target);
    const boolInput = v?.dir === "input" && v.type === "Bool";
    const motion = dev && ["cylinder", "gripper", "conveyor", "axis"].includes(dev.kind);
    const targetValid = {
      stuck_on: boolInput,
      stuck_off: boolInput,
      slow: !!motion || dev?.kind === "doser" || dev?.kind === "labeler",
      no_move: !!motion,
      no_part: dev?.kind === "conveyor" && dev.params.spawn?.mode !== "strip",
      never: dev?.kind === "signal" || boolInput && (!writers.has(target) || writers.get(target)?.kind === "signal"),
      defect_rate: dev?.kind === "conveyor" && !!partSpawn(dev.params.spawn)?.defects?.some((defect) => keyOf(defect.attr) === keyOf(fault.attr ?? "")),
      no_label: dev?.kind === "labeler"
    };
    if (!targetValid[fault.kind]) add("reference", path + ".target", "目标不适用于这种故障", dev?.id);
    valid(finite2(fault.from ?? 0, 0), path + ".from", "注入时间不得为负数");
    if (fault.kind === "slow") {
      if (dev?.kind === "doser") valid(positive(fault.factor ?? 2), path + ".factor", "流量倍率的分母须大于 0");
      else if (dev?.kind === "conveyor") valid(positive(fault.factor ?? 2), path + ".factor", "速度除数须大于 0");
      else if (dev?.kind === "labeler") valid(finite2(fault.factor ?? 2, 1), path + ".factor", "出标速度除数须不小于 1");
      else valid(finite2(fault.factor ?? 2, 1), path + ".factor", "动作时间倍率须不小于 1");
    }
    if (fault.kind === "defect_rate") valid(finite2(fault.rate ?? NaN, 0, 1), path + ".rate", "故障不良率须在 0 至 1 之间");
    if (fault.alarmSteps?.some((n) => !stepNos.has(n))) add("reference", path + ".alarmSteps", "报警步号须存在于所选步序");
  }
  const outgoing = /* @__PURE__ */ new Map();
  const missing = /* @__PURE__ */ new Set();
  for (const t of seq.transitions) {
    const expr = sequenceCheck.parsed.get(t.id);
    if (!expr) continue;
    const refs = [...identifiers(expr)];
    for (const name2 of refs) {
      const key = keyOf(name2);
      if (variables2.get(key)?.dir === "input" && !writers.has(key) && !spatialInputs.has(key) && !missing.has(key)) {
        missing.add(key);
        add("input_missing", "variables." + key, "转移使用的输入“" + name2 + "”没有设备或信号来源");
      }
    }
    const list = outgoing.get(t.from);
    const item = { ...t, expr, refs };
    if (list) list.push(item);
    else outgoing.set(t.from, [item]);
  }
  const errors = issues.filter((i) => i.level === "error").length;
  return { issues, errors, warnings: issues.length - errors, sequenceCheck, writers, expressions, partConditions, quality, interlocks, outgoing };
}
const ITER = 200;
const round = (v, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
function ramp(v, a, j, sign, names) {
  if (v <= 0) return [];
  if (j <= 0) return [{ dt: v / a, a0: sign * a, j: 0, kind: names[1] }];
  if (v / a >= a / j) {
    const tj2 = a / j, tc = v / a - a / j;
    return [{ dt: tj2, a0: 0, j: sign * j, kind: names[0] }, { dt: tc, a0: sign * a, j: 0, kind: names[1] }, { dt: tj2, a0: sign * a, j: -sign * j, kind: names[2] }].filter((s) => s.dt > 0);
  }
  const tj = Math.sqrt(v) / Math.sqrt(j);
  return [{ dt: tj, a0: 0, j: sign * j, kind: names[0] }, { dt: tj, a0: sign * j * tj, j: -sign * j, kind: names[2] }];
}
const rampTime = (v, a, j) => v <= 0 ? 0 : j <= 0 ? v / a : v / a >= a / j ? v / a + a / j : 2 * (Math.sqrt(v) / Math.sqrt(j));
const rampDist = (v, a, j) => v * (rampTime(v, a, j) / 2);
function timeAt(s, v, l) {
  if (s <= 0) return 0;
  if (v <= 0) return Infinity;
  return s / v + rampTime(v, l.a, l.j) / 2 + rampTime(v, l.d, l.j) / 2;
}
function reachable(s, l) {
  if (s <= 0) return 0;
  const accelerationBound = Math.sqrt(s) * (Math.SQRT2 * Math.sqrt(Math.min(l.a, l.d)));
  const jerkBound = l.j > 0 ? s ** (2 / 3) * Math.cbrt(l.j) : Infinity;
  let lo = 0, hi = Math.min(l.v, accelerationBound, jerkBound);
  if (rampDist(hi, l.a, l.j) + rampDist(hi, l.d, l.j) <= s) return hi;
  for (let k = 0; k < ITER; k++) {
    const mid = lo + (hi - lo) / 2;
    if (rampDist(mid, l.a, l.j) + rampDist(mid, l.d, l.j) <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}
function profile(s, v, l) {
  if (s <= 0 || v <= 0) return [];
  const up = ramp(v, l.a, l.j, 1, ["加加速", "匀加速", "减加速"]);
  const down = ramp(v, l.d, l.j, -1, ["加减速", "匀减速", "减减速"]);
  const cruise = (s - rampDist(v, l.a, l.j) - rampDist(v, l.d, l.j)) / v;
  return [...up, ...cruise > s / v * 1e-12 ? [{ dt: cruise, a0: 0, j: 0, kind: "匀速" }] : [], ...down];
}
function fitSpeed(s, t, l) {
  const vf = reachable(s, l);
  if (s <= 0 || timeAt(s, vf, l) >= t) return vf;
  let lo = 0, hi = Math.min(vf, 2 * (s / t));
  for (let k = 0; k < ITER; k++) {
    const mid = lo + (hi - lo) / 2;
    if (mid > 0 && timeAt(s, mid, l) <= t) hi = mid;
    else lo = mid;
  }
  return hi;
}
const totalTime = (segments) => segments.reduce((sum, seg) => sum + seg.dt, 0);
const limitsOf = (a) => ({ v: a.vmax, a: a.amax, d: a.dmax, j: a.jerk });
function check(m) {
  const issues = [];
  if (!m.axes.length) issues.push({ level: "error", kind: "empty", text: "还没有轴" });
  const ids = /* @__PURE__ */ new Set();
  for (const a of m.axes) {
    if (ids.has(a.id)) issues.push({ level: "error", kind: "duplicate", text: `轴 id ${a.id} 重复`, axis: a.id });
    ids.add(a.id);
    if (!(a.vmax > 0 && a.amax > 0 && a.dmax > 0)) issues.push({ level: "error", kind: "limit", text: `${a.name}：最大速度、加速度和减速度须大于 0`, axis: a.id });
    if (a.jerk < 0) issues.push({ level: "error", kind: "limit", text: `${a.name}：加加速度不能为负`, axis: a.id });
    if (a.end === a.start) issues.push({ level: "warn", kind: "zero", text: `${a.name}：起点和终点相同，不运动`, axis: a.id });
  }
  if (m.timeMode === "fixed" && !(m.duration > 0)) issues.push({ level: "error", kind: "duration", text: "指定时间须大于 0" });
  if (!(m.cycle > 0)) issues.push({ level: "error", kind: "cycle", text: "采样周期须大于 0" });
  if (m.mode === "linear") {
    const moving = m.axes.filter((a) => a.end !== a.start);
    if (moving.some((a) => a.jerk > 0) && moving.some((a) => a.jerk <= 0)) issues.push({ level: "warn", kind: "jerk", text: "直线插补中有的轴不限加加速度：路径按限值的轴取 S 曲线" });
  }
  return issues;
}
function axisPlan(a, segments, distance, fastest, trapezoid, scale = 1) {
  const sign = distance < 0 ? -1 : 1;
  const segs = scale === 0 ? segments.length ? [{ dt: totalTime(segments), a0: 0, j: 0, kind: "静止" }] : [] : scale === 1 ? segments : segments.map((s) => ({ ...s, a0: s.a0 * scale, j: s.j * scale }));
  let v = 0, vPeak = 0, aPeak = 0, dPeak = 0, jPeak = 0;
  for (const s of segs) {
    const a1 = s.a0 + s.j * s.dt;
    aPeak = Math.max(aPeak, s.a0, a1);
    dPeak = Math.max(dPeak, -s.a0, -a1);
    jPeak = Math.max(jPeak, Math.abs(s.j));
    v += s.a0 * s.dt + s.j * s.dt * s.dt / 2;
    vPeak = Math.max(vPeak, v);
  }
  return { id: a.id, distance, sign, time: totalTime(segs), fastest, trapezoid, vPeak, aPeak, dPeak, jPeak, segments: segs };
}
function plan(m) {
  const issues = check(m);
  if (issues.some((i) => i.level === "error")) return { time: 0, axes: [], issues };
  const fixed = m.timeMode === "fixed" ? m.duration : 0;
  const axes = [];
  if (m.mode === "linear") {
    const moving = m.axes.filter((a) => a.end !== a.start);
    const pick = (f) => moving.length ? Math.min(...moving.map((a) => f(a) / Math.abs(a.end - a.start))) : 1;
    const jerky = moving.filter((a) => a.jerk > 0);
    const path = {
      v: pick((a) => a.vmax),
      a: pick((a) => a.amax),
      d: pick((a) => a.dmax),
      j: jerky.length ? Math.min(...jerky.map((a) => a.jerk / Math.abs(a.end - a.start))) : 0
    };
    const s = moving.length ? 1 : 0;
    const vf = reachable(s, path);
    const fastest = timeAt(s, vf, path);
    const trapezoid = timeAt(s, reachable(s, { ...path, j: 0 }), { ...path, j: 0 });
    if (s && (![...Object.values(path), fastest, trapezoid].every(Number.isFinite) || fastest <= 0 || trapezoid <= 0)) {
      issues.push({ level: "error", kind: "range", text: "直线插补的行程与限值超出可计算范围" });
      return { time: 0, axes: [], issues };
    }
    if (fixed && fastest > fixed * (1 + 1e-9)) issues.push({ level: "error", kind: "time", text: `指定时间 ${round(fixed, 4)} s 不够：直线插补最快需要 ${round(fastest, 4)} s` });
    const v = fixed && fastest <= fixed * (1 + 1e-9) ? fitSpeed(s, fixed, path) : vf;
    const segs = profile(s, v, path);
    for (const a of m.axes) {
      const d = a.end - a.start;
      axes.push(axisPlan(a, segs, d, fastest, trapezoid, Math.abs(d)));
    }
    if (fixed && fastest <= fixed * (1 + 1e-9)) for (const p of axes) padTo(p, fixed);
    return { time: axes.length ? Math.max(...axes.map((p) => p.time)) : 0, axes, issues };
  }
  const base = m.axes.map((a) => {
    const d = a.end - a.start, s = Math.abs(d), l = limitsOf(a);
    const vf = reachable(s, l);
    return { a, d, s, l, vf, fastest: timeAt(s, vf, l), trapezoid: timeAt(s, reachable(s, { ...l, j: 0 }), { ...l, j: 0 }) };
  });
  for (const b of base) {
    if (b.s > 0 && (![b.s, b.fastest, b.trapezoid].every(Number.isFinite) || b.fastest <= 0 || b.trapezoid <= 0)) {
      issues.push({ level: "error", kind: "range", axis: b.a.id, text: `${b.a.name}：行程与限值超出可计算范围` });
    }
  }
  if (issues.some((i) => i.level === "error")) return { time: 0, axes: [], issues };
  const slowest = Math.max(0, ...base.map((b) => b.fastest));
  const target = fixed || (m.mode === "sync" ? slowest : 0);
  for (const b of base) {
    let v = b.vf;
    if (target) {
      if (b.fastest > target * (1 + 1e-9)) issues.push({ level: "error", kind: "time", axis: b.a.id, text: `${b.a.name}：指定时间 ${round(target, 4)} s 不够，最快需要 ${round(b.fastest, 4)} s` });
      else v = fitSpeed(b.s, target, b.l);
    }
    const p = axisPlan(b.a, profile(b.s, v, b.l), b.d, b.fastest, b.trapezoid);
    if (target && b.fastest <= target * (1 + 1e-9)) padTo(p, target);
    axes.push(p);
  }
  return { time: Math.max(0, ...axes.map((p) => p.time)), axes, issues };
}
function padTo(p, t) {
  const gap = t - p.time;
  if (gap > 1e-9 && p.segments.length === 0) {
    p.segments = [{ dt: gap, a0: 0, j: 0, kind: "静止" }];
    p.time = t;
  }
}
function stateAt(p, t) {
  let pos = 0, v = 0, time = 0;
  for (const [index, s] of p.segments.entries()) {
    const end = time + s.dt;
    if (t <= end || index === p.segments.length - 1 && t <= end + 2 * Number.EPSILON * end) {
      const x = Math.min(s.dt, Math.max(0, t - time));
      return { p: p.sign * (pos + v * x + s.a0 * x * x / 2 + s.j * x * x * x / 6), v: p.sign * (v + s.a0 * x + s.j * x * x / 2), a: p.sign * (s.a0 + s.j * x), j: p.sign * s.j };
    }
    pos += v * s.dt + s.a0 * s.dt * s.dt / 2 + s.j * s.dt ** 3 / 6;
    v += s.a0 * s.dt + s.j * s.dt * s.dt / 2;
    time += s.dt;
  }
  return { p: p.sign * pos, v: 0, a: 0, j: 0 };
}
const epsilon$1 = 1e-9;
function speedDeviation(actual, target) {
  if (Math.abs(actual - target) <= epsilon$1) return 0;
  return target === 0 ? Infinity : Math.abs((actual - target) / target) * 100;
}
function rampMotion(initial2, target, acceleration, seconds) {
  const gap = target - initial2;
  const rampTime2 = Math.min(seconds, Math.abs(gap) / acceleration);
  const v = rampTime2 < seconds ? target : initial2 + Math.sign(gap) * rampTime2 * acceleration;
  const rampDistance = (initial2 + v) * rampTime2 / 2;
  return { v, rampTime: rampTime2, rampDistance, distance: rampDistance + v * (seconds - rampTime2) };
}
const stoppedMaster = { travel: 0, speed: 0 };
class FollowingAxis {
  constructor(config) {
    this.config = config;
    const { min, max } = config.params;
    this.state = { kind: "follower", x: Math.max(min, Math.min(max, 0)), v: 0, engaged: false, synced: false };
  }
  kind = "follower";
  state;
  virtualTravel = 0;
  lastTravel = 0;
  masterVelocity = 0;
  limited = false;
  requested = false;
  homeOn = false;
  returnMove;
  get phaseAdvancing() {
    return this.config.params.coupling.mode === "cam" && this.requested && this.masterVelocity !== 0 && !this.limited;
  }
  advance(master, engage, home, seconds, limit) {
    const d = this.config, p = d.params, s = this.state, coupling = p.coupling;
    if ("virtual" in p.master) {
      this.virtualTravel += p.master.virtual.speed * seconds;
      master = { travel: this.virtualTravel, speed: p.master.virtual.speed };
    }
    const { travel, speed } = master ?? stoppedMaster;
    const previousTravel = this.lastTravel;
    this.lastTravel = travel;
    this.masterVelocity = speed;
    const startHome = home && (!this.homeOn || this.requested);
    this.homeOn = home;
    this.requested = engage;
    s.synced = false;
    if (!engage) {
      s.engaged = false;
      s.v = 0;
      this.limited = false;
      if (startHome) {
        if (p.min > 0 || p.max < 0) limit(0);
        else {
          const axis = plan({
            name: d.name,
            mode: "independent",
            timeMode: "fastest",
            duration: 0,
            cycle: 10,
            axes: [{ id: d.id, name: d.name, unit: "mm", start: s.x, end: 0, vmax: p.v, amax: p.a, dmax: p.a, jerk: 0 }]
          }).axes[0];
          if (axis) this.returnMove = { axis, start: s.x, elapsed: 0 };
        }
      }
      const move = this.returnMove;
      if (move) {
        move.elapsed += seconds;
        const at = stateAt(move.axis, move.elapsed);
        s.x = move.start + at.p;
        s.v = at.v;
        if (move.elapsed >= move.axis.time) {
          s.x = s.v = 0;
          this.returnMove = void 0;
        }
      }
      return;
    }
    this.returnMove = void 0;
    if (this.limited) return;
    let x, v, target;
    if (coupling.mode === "gear") {
      if (!s.engaged) s.v = 0;
      target = coupling.ratio * speed;
      const motion = rampMotion(s.v, target, p.a, seconds);
      v = motion.v;
      x = s.x + motion.distance;
    } else {
      if (!coupling.cam) return;
      const { profile: profile2 } = coupling.cam, cycle = coupling.masterCycle;
      if (!s.engaged) {
        const crossed = travel > previousTravel ? Math.floor((travel + epsilon$1) / cycle) > Math.floor((previousTravel + epsilon$1) / cycle) : Math.ceil((travel - epsilon$1) / cycle) < Math.ceil((previousTravel - epsilon$1) / cycle);
        if (!crossed) {
          s.v = 0;
          return;
        }
      }
      const offset = travel % cycle;
      const distance = Math.abs(offset) <= epsilon$1 || cycle - Math.abs(offset) <= epsilon$1 ? 0 : offset < 0 ? offset + cycle : offset;
      const at = evaluate(profile2, distance / cycle * profile2.cycle);
      x = at.s;
      v = at.v / masterSpeed(profile2) * (speed / cycle * profile2.cycle);
      target = speed;
    }
    if (x < p.min - epsilon$1 || x > p.max + epsilon$1) {
      s.x = Math.max(p.min, Math.min(p.max, x));
      s.v = 0;
      s.engaged = false;
      this.limited = true;
      limit(x);
      return;
    }
    s.x = Math.max(p.min, Math.min(p.max, x));
    s.v = v;
    s.engaged = true;
    const error = speedDeviation(v, target);
    s.synced = (coupling.mode === "gear" || speed !== 0) && (error === 0 || error < p.syncTol);
  }
}
const epsilon = 1e-9;
class LabelDispenser {
  constructor(config) {
    this.config = config;
    this.state = { kind: "labeler", dispensing: false, left: config.params.stock, v: 0, fed: 0 };
  }
  kind = "labeler";
  state;
  gap = false;
  commanded = false;
  exhausted = false;
  sent = 0;
  applying;
  get part() {
    return this.applying?.part;
  }
  get low() {
    return this.exhausted || this.config.params.stock > 0 && this.state.left <= this.config.params.lowAt;
  }
  get ready() {
    return !this.state.dispensing && !this.exhausted && (this.config.params.stock === 0 || this.state.left > 0);
  }
  command(on, empty) {
    this.gap = false;
    if (!this.state.dispensing) delete this.state.missed;
    if (empty) {
      this.exhausted = true;
      this.state.left = 0;
    }
    const start = on && !this.commanded && this.ready;
    this.commanded = on;
    return start;
  }
  start(part, position, offset) {
    this.sent = 0;
    this.state.dispensing = true;
    if (this.state.left > 0) this.state.left--;
    this.applying = part ? { part, offset, position, travel: 0 } : void 0;
    if (!part) this.state.missed = true;
  }
  advance(seconds, speed, factor, position, leaving = false) {
    const p = this.config.params, s = this.state;
    if (!s.dispensing) return;
    const target = ("follow" in p.speed ? speed * p.speed.follow : p.speed.fixed) / factor;
    const motion = rampMotion(s.v, target, p.a, seconds);
    if (motion.distance <= 0) {
      s.v = motion.v;
      return;
    }
    const remaining = p.labelLength - this.sent;
    const finished = remaining - motion.distance <= epsilon;
    const elapsed = finished ? this.completionTime(s.v, target, remaining, motion, seconds) : seconds;
    const advance = finished ? remaining : motion.distance;
    this.sent += advance;
    s.fed += advance;
    const applying = this.applying;
    if (applying) {
      if (position === void 0) this.applying = void 0;
      else {
        const moved = Math.abs(position - applying.position);
        applying.travel += Math.min(moved, speed * elapsed);
        applying.position = position;
        if (leaving && (!finished || moved + epsilon < speed * elapsed)) this.applying = void 0;
      }
    }
    s.v = finished ? 0 : motion.v;
    if (!finished) return;
    s.dispensing = false;
    this.gap = true;
    const applied = this.applying;
    this.applying = void 0;
    if (applied) return { part: applied.part, offset: applied.offset, slip: Math.abs(p.labelLength - applied.travel) / p.labelLength * 100 };
  }
  completionTime(initial2, target, remaining, motion, seconds) {
    if (remaining > motion.rampDistance) {
      return target > 0 ? Math.min(seconds, motion.rampTime + (remaining - motion.rampDistance) / target) : seconds;
    }
    const acceleration = Math.sign(target - initial2) * this.config.params.a;
    const end = Math.sqrt(Math.max(0, initial2 ** 2 + 2 * acceleration * remaining));
    return Math.min(seconds, 2 * remaining / (initial2 + end));
  }
}
const QUALITY_ROW_LIMIT = 1e4;
const labelSpeedRule = { id: "builtin:label_speed", name: "标签速度匹配" };
function partAttribute(attrs, name2) {
  if (!attrs) return void 0;
  const key = keyOf(name2);
  if (Object.hasOwn(attrs, key)) return attrs[key];
  const actual = Object.keys(attrs).find((attr) => keyOf(attr) === key);
  return actual === void 0 ? void 0 : attrs[actual];
}
function partMatches(condition, part) {
  const attrs = part.attrs;
  if (condition.attrs.some((attr) => partAttribute(attrs, attr) === void 0)) return false;
  return test(condition.expression, (name2) => partAttribute(attrs, name2.slice(5)));
}
class QualityLog {
  constructor(rules, labelSpeed = false) {
    this.rules = rules;
    if (labelSpeed) this.labelFailures = /* @__PURE__ */ new WeakSet();
  }
  rows = [];
  failures = /* @__PURE__ */ new Map();
  attributes = /* @__PURE__ */ new Map();
  labelFailures;
  produced = 0;
  qualified = 0;
  rejected = 0;
  falseRejected = 0;
  trim = 0;
  recordTrim() {
    this.trim++;
  }
  recordLabelFailure(part) {
    this.labelFailures?.add(part);
  }
  record(part, exit, t) {
    const failed = this.rules.filter((rule) => !partMatches(rule, part));
    const labelFailed = this.labelFailures?.has(part) ?? false;
    const passed = !failed.length && !labelFailed;
    const falseReject = exit === "reject" && this.rules.length > 0 && passed;
    if (this.rows.length < QUALITY_ROW_LIMIT) this.rows.push({
      part: part.id,
      t,
      exit,
      attrs: { ...part.attrs },
      failed: exit === "output" ? [...failed.map((rule) => rule.id), ...labelFailed ? [labelSpeedRule.id] : []] : [],
      ...falseReject ? { falseReject: true } : {}
    });
    if (exit === "reject") {
      this.rejected++;
      if (falseReject) this.falseRejected++;
    } else {
      this.produced++;
      if (passed) this.qualified++;
      if (labelFailed) this.failures.set(labelSpeedRule.id, (this.failures.get(labelSpeedRule.id) ?? 0) + 1);
      for (const { id } of failed) this.failures.set(id, (this.failures.get(id) ?? 0) + 1);
      for (const [name2, value] of Object.entries(part.attrs ?? {})) {
        if (typeof value !== "number") continue;
        const previous = this.attributes.get(name2);
        if (!previous) this.attributes.set(name2, { count: 1, min: value, max: value, mean: value });
        else {
          previous.min = Math.min(previous.min, value);
          previous.max = Math.max(previous.max, value);
          previous.mean += (value - previous.mean) / ++previous.count;
        }
      }
    }
    return { failed: exit === "output" ? failed : [], falseReject, labelFailed };
  }
  report() {
    const rules = this.rules.map(({ id, name: name2 }) => ({ id, name: name2, failures: this.failures.get(id) ?? 0 }));
    if (this.labelFailures) rules.push({ ...labelSpeedRule, failures: this.failures.get(labelSpeedRule.id) ?? 0 });
    return {
      produced: this.produced,
      qualified: this.qualified,
      rejected: this.rejected,
      falseRejected: this.falseRejected,
      rows: this.rows.slice(),
      attributes: Object.fromEntries([...this.attributes].map(([name2, stats]) => [name2, { ...stats }])),
      rules,
      ...this.trim ? { summary: "料头 " + this.trim + " 段" } : {}
    };
  }
}
const bool = (values, name2) => !!name2 && Boolean(values[keyOf(name2)]);
const drive = (first, second, double) => first ? double && second ? 0 : 1 : !double || second ? -1 : 0;
const unitPosition = (p, delta) => p + delta >= 1 - 1e-10 ? 1 : p + delta <= 1e-10 ? 0 : p + delta;
const beltPosition = (part) => "s" in part.at ? part.at.s : 0;
const copyPart = (part) => ({ id: part.id, at: { ...part.at }, ...part.attrs ? { attrs: { ...part.attrs } } : {} });
function partAt(belt, at, tolerance) {
  let nearest = tolerance + 1e-9;
  let candidate = -1;
  for (const [i, part] of belt.parts.entries()) {
    const distance = Math.abs(beltPosition(part) - at);
    if (distance < nearest) {
      nearest = distance;
      candidate = i;
    }
  }
  return candidate;
}
function init(d) {
  switch (d.kind) {
    case "cylinder":
      return {
        kind: d.kind,
        config: d,
        contact: void 0,
        state: { kind: d.kind, pos: 0, moving: false, dir: 0, ...d.params.cut ? { turns: 0 } : {} }
      };
    case "gripper":
      return { kind: d.kind, config: d, state: { kind: d.kind, pos: 0, moving: false, holding: null } };
    case "conveyor":
      return {
        kind: d.kind,
        config: d,
        state: {
          kind: d.kind,
          running: false,
          parts: 0,
          travel: 0,
          ...d.params.spawn?.mode === "strip" ? { stock: d.params.length } : {}
        },
        parts: [],
        sweeps: [],
        nextArrival: 0,
        advancing: false,
        speed: 0
      };
    case "axis": {
      const x = Math.min(d.params.max, Math.max(d.params.min, 0));
      return {
        kind: d.kind,
        config: d,
        state: { kind: d.kind, x, moving: false, target: x, done: false },
        move: null,
        startAt: x,
        elapsed: 0,
        startOn: false,
        homeOn: false
      };
    }
    case "follower":
      return new FollowingAxis(d);
    case "signal":
      return { kind: d.kind, config: d, state: { kind: d.kind, value: false }, desired: false, due: 0 };
    case "sensor":
      return { kind: d.kind, config: d, state: { kind: d.kind, value: false }, desired: false, due: 0 };
    case "doser":
      return {
        kind: d.kind,
        config: d,
        state: { kind: d.kind, flowing: false, amount: 0 },
        part: void 0,
        flowScale: 1,
        residual: 0
      };
    case "labeler":
      return new LabelDispenser(d);
  }
}
class Machines {
  constructor(devices, seed, checks, spatialGrips = /* @__PURE__ */ new Set()) {
    this.checks = checks;
    this.spatialGrips = spatialGrips;
    this.randomState = seed >>> 0;
    this.all = devices.map(init);
    this.followers = this.all.filter((m) => m.kind === "follower");
    for (const m of this.all) this.byId.set(keyOf(m.config.id), m);
    let labelSpeed = false;
    for (const m of this.all) {
      if (m.kind === "labeler") {
        labelSpeed = true;
        const belt = this.belt(m.config.params.conveyor);
        if (belt) (belt.labelers ??= []).push(m);
        continue;
      }
      if (m.kind !== "conveyor") continue;
      const spawn = m.config.params.spawn;
      const to = spawn?.mode === "strip" && spawn.outfeed ? this.belt(spawn.outfeed) : void 0;
      if (to) this.outfeeds.push({ from: m, to });
    }
    if (labelSpeed || checks.quality.length || devices.some((d) => d.kind === "doser" || d.kind === "cylinder" && (d.params.reject || d.params.cut) || d.kind === "conveyor" && partSpawn(d.params.spawn)?.defects?.length)) this.quality = new QualityLog(checks.quality, labelSpeed);
  }
  all;
  followers;
  outfeeds = [];
  byId = /* @__PURE__ */ new Map();
  parts = /* @__PURE__ */ new Map();
  manual = /* @__PURE__ */ new Map();
  traveled = /* @__PURE__ */ new Set();
  quality;
  departures = [];
  nextPart = 1;
  randomState;
  /** Same 32-bit arithmetic in Node and the browser, including for seed zero. */
  random() {
    this.randomState = Math.imul(this.randomState, 1664525) + 1013904223 >>> 0;
    return this.randomState / 4294967296;
  }
  setManual(id, on) {
    const m = this.byId.get(keyOf(id));
    if (m?.kind === "signal" && m.config.params.mode === "manual") this.manual.set(keyOf(id), on);
  }
  belt(id) {
    const m = this.byId.get(keyOf(id));
    return m?.kind === "conveyor" ? m : void 0;
  }
  space(belt, at) {
    const length = belt.config.params.partLength ?? 50;
    return belt.parts.every((part) => Math.abs(beltPosition(part) - at) >= length - 1e-9);
  }
  finish(part, exit, t, device, problem) {
    const result = this.quality?.record(part, exit, t);
    if (!result) return;
    for (const rule of result.failed) {
      const values = rule.attrs.map((key) => {
        const value = partAttribute(part.attrs, key);
        return key + " = " + (typeof value === "number" ? Number(value.toPrecision(9)) : value === void 0 ? "缺失" : value ? "是" : "否");
      });
      problem(
        "quality",
        part.id + " 未通过「" + rule.name + "」" + (values.length ? "（" + values.join("，") + "）" : ""),
        device,
        "quality:" + part.id + ":" + rule.id,
        part.id
      );
    }
    if (result.falseReject) problem("false_reject", part.id + " 满足全部质量规则却被剔除", device, "reject:" + part.id, part.id);
    if (exit === "reject" || result.failed.length || result.labelFailed) {
      this.departures.push({ t, part: copyPart(part), device, action: exit === "reject" ? "reject" : "quality" });
    }
  }
  startLabels(belt, values, t, direction, fault, problem) {
    const length = belt.config.params.partLength ?? 50;
    for (const head of belt.labelers ?? []) {
      const { dispense, id, name: name2, params } = head.config;
      if (!head.command(bool(values, dispense), this.activeFault(head, fault)?.kind === "no_label")) continue;
      const part = belt.parts[partAt(belt, params.at, length / 2)];
      const center = part ? beltPosition(part) : 0;
      head.start(part, center, Math.max(0, Math.min(length, (center - params.at) * direction + length / 2)));
      if (!part) problem("label_miss", name2 + "出标时剥标板下没有工件，标签作废", id, "label_miss:" + id + ":" + t);
    }
  }
  advanceLabels(belt, t, scan, fault, emit, problem, removed) {
    for (const head of belt.labelers ?? []) {
      const { id, name: name2, params } = head.config;
      const active = this.activeFault(head, fault);
      const part = head.part;
      const at = part?.at;
      const position = part && at && "s" in at && at.device === belt.config.id && this.parts.has(part.id) ? at.s : void 0;
      const applied = head.advance(
        scan / 1e3,
        Math.abs(belt.speed),
        active?.kind === "slow" ? active.factor ?? 2 : 1,
        position,
        part ? removed?.includes(part) : false
      );
      if (!applied) continue;
      const { part: labeled, offset, slip } = applied;
      const { labeloffset: _offset, labelslip: _slip, ...attrs } = labeled.attrs ?? {};
      labeled.attrs = { ...attrs, labeled: true, labelOffset: offset, labelSlip: slip };
      emit({ t, type: "part", action: "label", part: labeled.id, device: id });
      if (slip > params.speedTol + 1e-9) {
        this.quality?.recordLabelFailure(labeled);
        problem(
          "quality",
          labeled.id + " 标签起皱或拉伸（" + name2 + "，滑差 " + slip.toFixed(2) + "%，容差 " + params.speedTol + "%）",
          id,
          "label_speed:" + id + ":" + t,
          labeled.id
        );
      }
    }
  }
  removePart(part, t, device, emit, problem) {
    this.finish(part, "output", t, device, problem);
    this.parts.delete(part.id);
    emit({ t, type: "part", action: "remove", part: part.id, device });
  }
  conveyor(m, values, t, dt, scan, fault, emit, problem) {
    const d = m.config, p = d.params;
    const direction = bool(values, d.reverse) ? -1 : 1;
    m.sweeps.length = 0;
    m.advancing = false;
    m.state.running = dt > 0 && bool(values, d.run);
    m.speed = m.state.running ? direction * p.speed * dt / scan : 0;
    if (m.labelers) this.startLabels(m, values, t, direction, fault, problem);
    if (!m.state.running) {
      if (m.labelers) this.advanceLabels(m, t, scan, fault, emit, problem);
      return;
    }
    if (m.parts.length > 1) m.parts.sort((a, b) => direction * (beltPosition(b) - beltPosition(a)));
    const distance = p.speed * dt / 1e3, length = p.partLength ?? 50, end = direction > 0 ? p.length : 0;
    m.state.travel += direction * distance;
    if (m.state.stock !== void 0) {
      m.advancing = true;
      if (m.cutAt !== void 0) m.state.stock = Math.max(0, Math.min(p.length, m.state.travel - m.cutAt));
    }
    const transfer = direction > 0 && p.spawn?.mode === "strip" && p.spawn.outfeed;
    let removed;
    let limit = direction * end, kept = 0;
    for (const part of m.parts) {
      const old = beltPosition(part);
      const pos = direction * Math.max(direction * old, Math.min(direction * old + distance, limit));
      if (pos !== old) {
        m.advancing = true;
        m.sweeps.push({ from: Math.min(old, pos), to: Math.max(old, pos), part });
      }
      if ("s" in part.at) part.at.s = pos;
      if (pos === end && p.exit === "remove" && !transfer) {
        if (m.labelers) (removed ??= []).push(part);
        else this.removePart(part, t, d.id, emit, problem);
        continue;
      }
      m.parts[kept++] = part;
      limit = direction * pos - length;
    }
    m.parts.length = kept;
    if (m.labelers) this.advanceLabels(m, t, scan, fault, emit, problem, removed);
    for (const part of removed ?? []) this.removePart(part, t, d.id, emit, problem);
    const entry = direction > 0 ? 0 : p.length;
    const spawn = partSpawn(p.spawn);
    const active = this.activeFault(m, fault);
    if (spawn && active?.kind !== "no_part" && t >= m.nextArrival && m.parts.length < spawn.maxParts && this.space(m, entry)) {
      const part = { id: "P" + this.nextPart++, at: { device: d.id, s: entry } };
      m.nextArrival = t + spawn.interval + (spawn.jitter ? (2 * this.random() - 1) * spawn.jitter : 0);
      if (spawn.defects?.length) {
        const override = active?.kind === "defect_rate" ? keyOf(active.attr ?? "") : void 0;
        part.attrs = Object.fromEntries(spawn.defects.map((defect) => {
          const attr = keyOf(defect.attr);
          const rate = attr === override ? active?.rate ?? defect.rate : defect.rate;
          return [attr, this.random() >= rate];
        }));
      }
      this.parts.set(part.id, part);
      m.parts.push(part);
      emit({ t, type: "part", action: "spawn", part: part.id, device: d.id });
    }
  }
  transfer(from, to) {
    const part = from.parts[0];
    if (from.speed <= 0 || !part || beltPosition(part) < from.config.params.length || !this.space(to, 0)) return;
    from.parts.shift();
    part.at = { device: to.config.id, s: 0 };
    to.parts.push(part);
  }
  cut(m, t, emit, problem) {
    const d = m.config, site = d.params.cut, s = m.state;
    if (s.pos < 0.5) {
      m.contact = void 0;
      delete s.syncError;
    }
    if (s.pos <= 0.5 && !m.contact) return;
    const belt = this.belt(site.strip);
    const carriage = site.carriage ? this.byId.get(keyOf(site.carriage)) : void 0;
    const follower = carriage?.kind === "follower" ? carriage : void 0;
    const contact = m.contact ??= { cut: false, peak: 0 };
    const error = speedDeviation(follower?.state.v ?? 0, belt.speed);
    if (error > (follower?.config.params.syncTol ?? 0) && error > contact.peak) {
      contact.peak = error;
      s.syncError = true;
      const deviation = Number.isFinite(error) ? error.toFixed(2) : "∞";
      const message = d.name + "与材料速度最大偏差 " + deviation + "%（" + (t / 1e3).toFixed(3) + " s）";
      if (contact.issue) contact.issue.text = message;
      else {
        const issue = problem("sync", message, d.id, "sync:" + d.id + ":" + t);
        if (issue) contact.issue = issue;
      }
    }
    if (s.pos !== 1 || contact.cut) return;
    contact.cut = true;
    const position = site.at + (follower?.state.x ?? 0);
    const coordinate = belt.state.travel - position;
    const previous = belt.cutAt;
    if (previous === void 0) this.quality?.recordTrim();
    belt.cutAt = coordinate;
    belt.state.stock = Math.max(0, Math.min(belt.config.params.length, position));
    const length = previous === void 0 ? 0 : Math.abs(coordinate - previous);
    if (length <= 1e-9) return;
    const part = { id: "P" + this.nextPart++, at: { device: belt.config.id, s: belt.state.stock }, attrs: { length } };
    this.parts.set(part.id, part);
    belt.parts.push(part);
    emit({ t, type: "part", action: "spawn", part: part.id, device: belt.config.id });
  }
  reject(m, t, emit, problem) {
    const site = m.config.params.reject;
    const belt = this.belt(site.conveyor);
    if (!belt) return;
    belt.parts = belt.parts.filter((part) => {
      if (Math.abs(beltPosition(part) - site.at) > site.tolerance + 1e-9) return true;
      this.finish(part, "reject", t, m.config.id, problem);
      this.parts.delete(part.id);
      emit({ t, type: "part", action: "reject", part: part.id, device: m.config.id });
      return false;
    });
  }
  dose(m, values, dt, problem) {
    const d = m.config, p = d.params, s = m.state;
    const attr = keyOf(p.attr ?? "fill");
    const belt = this.belt(p.conveyor);
    const part = belt && belt.parts[partAt(belt, p.at, p.tolerance)];
    const flow = (bool(values, d.valve) ? p.flow : 0) + (bool(values, d.fine) ? p.fineFlow ?? 0 : 0);
    const opening = flow > 0 && !s.flowing;
    const lost = s.flowing && m.part !== void 0 && m.part !== part?.id;
    if (lost || flow > 0 && !part) problem(
      "spill",
      d.name + (lost ? "灌装中工件离开" : "无工件时开阀"),
      d.id,
      "spill:" + d.id,
      lost ? m.part : void 0
    );
    if (opening) {
      const variation = () => p.jitter ? 1 + (2 * this.random() - 1) * p.jitter / 100 : 1;
      m.flowScale = variation();
      m.residual = p.afterflow * variation();
    }
    const present = part?.attrs && Object.hasOwn(part.attrs, attr) ? part.attrs[attr] : 0;
    s.amount = typeof present === "number" ? present : 0;
    const add = flow > 0 ? flow * (dt / 1e3) * m.flowScale : s.flowing && !lost && m.part ? m.residual : 0;
    if (part && add > 0) {
      s.amount += add;
      part.attrs = { ...part.attrs, [attr]: s.amount };
    }
    s.flowing = flow > 0;
    m.part = s.flowing ? part?.id : void 0;
  }
  gripper(m, values, t, dt, emit, problem) {
    const d = m.config, p = d.params, s = m.state;
    const close = bool(values, d.close), open = bool(values, d.open);
    if (close && open) problem("output_conflict", d.name + "的夹紧和张开输出同时得电", d.id, "valves:" + d.id);
    const dir = drive(close, open, !!d.open), prev = s.pos;
    s.pos = unitPosition(prev, dir * dt / (dir > 0 ? p.tClose : p.tOpen));
    s.moving = dt > 0 && dir !== 0 && s.pos !== (dir > 0 ? 1 : 0);
    if (this.spatialGrips.has(keyOf(d.id))) return;
    if (prev < 1 && s.pos === 1 && !s.holding && p.pickFrom) {
      const belt = this.belt(p.pickFrom.device);
      if (belt) {
        const candidate = partAt(belt, p.pickFrom.at, p.pickFrom.tolerance);
        if (candidate >= 0) {
          const part = belt.parts.splice(candidate, 1)[0];
          const from = { device: belt.config.id, s: beltPosition(part) };
          s.holding = part.id;
          part.at = { held: d.id };
          emit({ t, type: "part", action: "pick", part: part.id, device: d.id, from });
        }
      }
    }
    const releaseAt = p.releaseAt ?? DEFAULT_RELEASE_AT;
    if (s.holding && dt > 0 && (s.pos === 0 || 1 - s.pos > releaseAt + 1e-10)) {
      const part = this.parts.get(s.holding);
      const belt = p.dropTo ? this.belt(p.dropTo.device) : void 0;
      if (p.dropTo && belt) {
        if (!this.space(belt, p.dropTo.at)) return;
        part.at = { device: belt.config.id, s: p.dropTo.at };
        belt.parts.push(part);
      } else {
        part.at = { free: [0, 0, 0] };
        this.finish(part, "output", t, d.id, problem);
      }
      s.holding = null;
      emit({ t, type: "part", action: "drop", part: part.id, device: d.id });
    }
  }
  axis(m, values, dt, problem) {
    const d = m.config, p = d.params, s = m.state;
    const start = bool(values, d.start), home = bool(values, d.home);
    const homeEdge = home && !m.homeOn;
    const triggered = homeEdge || start && !m.startOn;
    m.startOn = start;
    m.homeOn = home;
    if (triggered) {
      const target = homeEdge ? 0 : Number(values[keyOf(d.target)]);
      s.target = target;
      s.done = false;
      m.move = null;
      if (!Number.isFinite(target) || target < p.min || target > p.max) {
        problem("axis_limit", d.name + "的目标 " + target + " mm 超出行程", d.id, "limit:" + d.id);
      } else if (dt > 0) {
        m.startAt = s.x;
        m.elapsed = 0;
        m.move = plan({
          name: d.name,
          mode: "independent",
          timeMode: "fastest",
          duration: 0,
          cycle: 10,
          axes: [{ id: d.id, name: d.name, unit: "mm", start: s.x, end: target, vmax: p.v, amax: p.a, dmax: p.d, jerk: p.j }]
        }).axes[0] ?? null;
      }
    }
    if (m.move && dt > 0) {
      m.elapsed += dt / 1e3;
      s.done = m.elapsed + 1e-12 >= m.move.time;
      s.x = s.done ? s.target : m.startAt + stateAt(m.move, m.elapsed).p;
      if (s.done) m.move = null;
    }
    s.moving = dt > 0 && !!m.move;
  }
  activeFault(m, fault) {
    return fault && keyOf(fault.target) === keyOf(m.config.id) ? fault : void 0;
  }
  advance(values, t, dt, fault, emit, problem) {
    this.traveled.clear();
    if (this.departures.length) this.departures = this.departures.filter((item) => t - item.t < PART_DEPARTURE_MS);
    let rejects;
    let cuts;
    for (const m of this.all) {
      if (m.kind === "gripper" || m.kind === "signal" || m.kind === "sensor" || m.kind === "doser" || m.kind === "follower" || m.kind === "labeler") continue;
      const active = this.activeFault(m, fault);
      const duration = active?.kind === "no_move" ? 0 : dt / (active?.kind === "slow" ? active.factor ?? 2 : 1);
      if (m.kind === "conveyor") this.conveyor(m, values, t, duration, dt, fault, emit, problem);
      else if (m.kind === "axis") {
        const previous = m.state.x;
        this.axis(m, values, duration, problem);
        if (m.state.x !== previous) this.traveled.add(m.config.id);
      } else if (m.kind === "cylinder") {
        const d = m.config, p = d.params, s = m.state;
        const extend = bool(values, d.extend), retract = p.solenoid === "double" && bool(values, d.retract);
        if (extend && retract) problem("output_conflict", d.name + "的伸出和缩回输出同时得电", d.id, "valves:" + d.id);
        const dir = drive(extend, retract, p.solenoid === "double");
        const previous = s.pos;
        s.pos = unitPosition(previous, dir * duration / (dir > 0 ? p.tExtend : p.tRetract));
        if (s.pos !== previous) this.traveled.add(d.id);
        s.moving = duration > 0 && dir !== 0 && s.pos !== (dir > 0 ? 1 : 0);
        s.dir = s.moving ? dir : 0;
        if (p.reject && previous <= 0.5 && s.pos > 0.5) (rejects ??= []).push(m);
        if (p.cut) {
          if (s.pos > 0 || previous > 0) s.turns = (s.turns ?? 0) + dt * 5e-3;
          if (s.pos > 0.5 || m.contact) (cuts ??= []).push(m);
        }
      }
    }
    for (const { from, to } of this.outfeeds) this.transfer(from, to);
    for (const m of this.followers) {
      const d = m.config, source = "conveyor" in d.params.master ? this.belt(d.params.master.conveyor) : void 0;
      const previous = m.state.x;
      m.advance(
        source && { travel: source.state.travel, speed: source.speed },
        bool(values, d.engage),
        bool(values, d.home),
        dt / 1e3,
        (x) => problem("axis_limit", d.name + "的位置 " + Number(x.toFixed(3)) + " mm 超出行程", d.id, "limit:" + d.id)
      );
      if (m.state.x !== previous) this.traveled.add(d.id);
    }
    for (const m of cuts ?? []) this.cut(m, t, emit, problem);
    for (const m of rejects ?? []) this.reject(m, t, emit, problem);
    for (const m of this.all) {
      if (m.kind === "gripper") {
        const active = this.activeFault(m, fault);
        const previous = m.state.pos;
        this.gripper(m, values, t, active?.kind === "no_move" ? 0 : dt / (active?.kind === "slow" ? active.factor ?? 2 : 1), emit, problem);
        if (m.state.pos !== previous) this.traveled.add(m.config.id);
      }
    }
    for (const m of this.all) {
      if (m.kind !== "doser") continue;
      const active = this.activeFault(m, fault);
      this.dose(m, values, dt / (active?.kind === "slow" ? active.factor ?? 2 : 1), problem);
    }
    for (const m of this.all) if (m.kind === "conveyor") m.state.parts = m.parts.length;
  }
  inputs(values, t, stepTime, fault, readings) {
    const write = (name2, value) => {
      if (name2) values[keyOf(name2)] = value;
    };
    const spatial = () => {
      if (readings) for (const r of readings) {
        write(r.input, r.active);
        write(r.analog, r.value);
      }
    };
    const force = () => {
      if (!fault) return;
      const key = keyOf(fault.target);
      if (fault.kind === "stuck_off" || fault.kind === "stuck_on") write(key, fault.kind === "stuck_on");
      if (fault.kind === "never") {
        const m = this.byId.get(key);
        if (m?.kind === "signal") write(m.config.input, false);
        if (this.checks.writers.get(key)?.kind === "signal" || !m && Object.hasOwn(values, key)) write(key, false);
      }
    };
    for (const m of this.all) {
      switch (m.kind) {
        case "cylinder": {
          const band = m.config.params.sensorBand ?? 0.02;
          write(m.config.extended, m.state.pos >= 1 - band);
          write(m.config.retracted, m.state.pos <= band);
          break;
        }
        case "gripper":
          write(m.config.closed, m.state.pos === 1);
          write(m.config.opened, m.state.pos === 0);
          write(m.config.part, m.state.holding !== null);
          break;
        case "conveyor": {
          const half = (m.config.params.partLength ?? 50) / 2;
          for (const sensor of m.config.params.sensors) {
            const condition = this.checks.partConditions.get(sensor);
            write(sensor.input, !condition && m.state.stock !== void 0 && m.state.stock >= sensor.at || m.parts.some((p) => Math.abs(beltPosition(p) - sensor.at) <= half + 1e-9 && (!condition || partMatches(condition, p))) || m.sweeps.some(({ from, to, part }) => from - half <= sensor.at && to + half >= sensor.at && (!condition || partMatches(condition, part))));
          }
          break;
        }
        case "axis":
          write(m.config.done, m.state.done);
          write(m.config.busy, m.state.moving);
          write(m.config.actual, m.state.x);
          break;
        case "follower":
          write(m.config.inSync, m.state.synced);
          write(m.config.actual, m.state.x);
          break;
        case "doser":
          write(m.config.full, m.state.amount + 1e-9 >= m.config.params.fullAt);
          write(m.config.amount, m.state.amount);
          break;
        case "labeler":
          write(m.config.gap, m.gap);
          write(m.config.low, m.low);
          write(m.config.ready, m.ready);
          break;
      }
    }
    spatial();
    force();
    const next = [];
    const read = this.reader(values, stepTime);
    for (const m of this.all) {
      if (m.kind !== "signal" && m.kind !== "sensor") continue;
      const expr = this.checks.expressions.get(m.config);
      const p = m.kind === "signal" ? m.config.params : void 0;
      const disabled = fault?.kind === "never" && (keyOf(fault.target) === keyOf(m.config.input) || m.kind === "signal" && keyOf(fault.target) === keyOf(m.config.id));
      let on = false;
      if (!disabled && p?.mode === "manual") on = this.manual.get(keyOf(m.config.id)) ?? false;
      else if (!disabled && p?.mode === "pulse") {
        const elapsed = t - p.at;
        on = elapsed >= 0 && (p.every > 0 ? elapsed % p.every : elapsed) < p.width;
      } else if (!disabled && expr) {
        const target = test(expr, read);
        if (target !== m.desired) {
          m.desired = target;
          m.due = t + (p?.mode === "follow" ? p.delay : 0);
        }
        on = t >= m.due ? target : m.state.value;
      }
      next.push({ m, on });
    }
    for (const { m, on } of next) {
      m.state.value = on;
      write(m.config.input, on);
    }
    spatial();
    force();
  }
  reader(values, stepTime) {
    return (name2) => {
      const key = keyOf(name2);
      if (key === "steptime") return stepTime;
      const dot = key.indexOf(".");
      if (dot < 0) return values[key];
      const state = this.byId.get(key.slice(0, dot))?.state;
      const field = key.slice(dot + 1);
      if (field === "holding" && state?.kind === "gripper") return state.holding !== null;
      return state?.[field];
    };
  }
  active() {
    for (const m of this.all) {
      if (m.kind === "conveyor" ? m.advancing : signalIsMotion(m.state) || m.kind === "follower" && m.phaseAdvancing) return true;
    }
    return false;
  }
  pending(t, dt, horizon, values, stepTime, fault) {
    const read = this.reader(values, stepTime);
    for (const m of this.all) {
      if (m.kind === "signal" || m.kind === "sensor") {
        if (fault?.kind === "never" && [m.config.id, m.config.input].some((s) => keyOf(s) === keyOf(fault.target))) continue;
        if (m.state.value !== m.desired && m.due > t && m.due <= horizon) return true;
        const p = m.kind === "signal" ? m.config.params : void 0;
        if (p?.mode === "pulse") {
          if (p.at + p.width > t && p.at <= horizon) return true;
          if (p.every > p.width && p.at <= t && t + p.every - (t - p.at) % p.every <= horizon) return true;
        }
        const expr = this.checks.expressions.get(m.config);
        if (expr && /\bStepTime\b/i.test(m.kind === "sensor" ? m.config.params.expr : m.config.params.mode === "follow" ? m.config.params.expr : "") && mayBecomeTrue(m.desired ? { k: "un", op: "NOT", e: expr } : expr, read, dt, stepTime + horizon - t)) return true;
      } else if (m.kind === "conveyor" && m.state.running && m.config.params.spawn) {
        const p = m.config.params;
        const spawn = partSpawn(p.spawn);
        if (!spawn) continue;
        if (this.activeFault(m, fault)?.kind === "no_part") continue;
        const entry = bool(values, m.config.reverse) ? p.length : 0;
        if (m.nextArrival <= horizon && m.parts.length < spawn.maxParts && this.space(m, entry)) return true;
      }
    }
    return false;
  }
  *activity() {
    for (const m of this.all) yield { id: m.config.id, moving: signalIsMotion(m.state), traveled: this.traveled.has(m.config.id) };
  }
  state(id) {
    return this.byId.get(keyOf(id))?.state;
  }
  setHeld(id, piece) {
    const state = this.state(id);
    if (state?.kind === "gripper") state.holding = piece;
  }
  qualityReport() {
    return this.quality?.report();
  }
  workpieces() {
    return Array.from(this.parts.values());
  }
  snapshot(t) {
    return {
      t,
      states: Object.fromEntries(this.all.map((m) => [m.config.id, { ...m.state }])),
      parts: [...this.parts.values()].map(copyPart),
      ...this.departures.length ? { departures: this.departures.slice() } : {}
    };
  }
}
const idle = () => void 0;
const finiteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const booleanValue = (value) => typeof value === "boolean";
function readSignal(frame, key, type) {
  const sample = frame.values[key];
  if (sample === void 0) return { q: "missing", value: null };
  if (sample?.q === "bad" || sample?.q === "stale") return { q: sample.q, value: null };
  if (sample?.q === "good" && type(sample.value)) return { q: "good", value: sample.value };
  return { q: "invalid", value: null };
}
function prepare(frames, periodMs) {
  const gaps = [];
  const offsetIncluded = frames.some((frame) => Object.hasOwn(frame.values, "OffsetMM"));
  let previous;
  const prepared = frames.map((frame) => {
    const { seq, timeMs } = frame;
    const deltaMs = previous ? timeMs - previous.timeMs : 0;
    let timeIssue = null;
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(timeMs) || timeMs < 0) timeIssue = "invalid-clock";
    else if (previous && (seq <= previous.seq || deltaMs <= 0)) timeIssue = "invalid-order";
    else if (previous && seq !== previous.seq + 1) timeIssue = "sequence-gap";
    else if (deltaMs > periodMs * 1.5) timeIssue = "time-gap";
    if (timeIssue) gaps.push({
      seq,
      timeMs,
      channel: "timeline",
      reason: timeIssue,
      previousSeq: previous?.seq ?? null,
      previousTimeMs: previous?.timeMs ?? null
    });
    if (timeIssue === "invalid-clock" || timeIssue === "invalid-order") {
      const invalid = { q: "invalid", value: null };
      return {
        seq,
        timeMs,
        deltaMs: 0,
        timeIssue,
        feed: invalid,
        weight: invalid,
        offset: invalid,
        sourceHome: null,
        sourceAtEnd: null
      };
    }
    previous = frame;
    const feed = readSignal(frame, "FeedBox", booleanValue);
    const weight = readSignal(frame, "WeightKg", finiteNumber);
    const offset = readSignal(frame, "OffsetMM", finiteNumber);
    if (feed.q !== "good") gaps.push({ seq, timeMs, channel: "FeedBox", reason: feed.q });
    if (weight.q !== "good") gaps.push({ seq, timeMs, channel: "WeightKg", reason: weight.q });
    if (offsetIncluded && offset.q !== "good") gaps.push({ seq, timeMs, channel: "OffsetMM", reason: offset.q });
    return {
      seq,
      timeMs,
      deltaMs,
      timeIssue,
      feed,
      weight,
      offset,
      sourceHome: readSignal(frame, "Home", booleanValue).value,
      sourceAtEnd: readSignal(frame, "AtEnd", booleanValue).value
    };
  });
  return { prepared, gaps, offsetIncluded };
}
function replayCylinder(frames, options) {
  const { strokeMm = 505, extendMs = 400, retractMs = 400, sensorBand = 0 } = options;
  const cylinder = {
    id: "Transfer",
    name: "LinkScope replay cylinder",
    kind: "cylinder",
    extend: "FeedBox",
    extended: "AtEnd",
    retracted: "Home",
    params: { solenoid: "single", stroke: strokeMm, tExtend: extendMs, tRetract: retractMs, sensorBand }
  };
  const config = { ...emptyVSim("000000000000", "LinkScope replay"), devices: [cylinder] };
  const sequence = normalize({
    name: "LinkScope replay",
    initial: "observe",
    variables: [
      { name: "FeedBox", type: "Bool", dir: "output" },
      { name: "Home", type: "Bool", dir: "input" },
      { name: "AtEnd", type: "Bool", dir: "input" }
    ],
    steps: [{ id: "observe", no: 1 }],
    transitions: [{ id: "loop", from: "observe", to: "observe", condition: "TRUE" }]
  });
  const checks = compileVSim(config, sequence);
  if (checks.errors) throw new RangeError(checks.issues.find((row) => row.level === "error")?.text ?? "Invalid replay cylinder");
  const machines = new Machines(config.devices, config.seed, checks);
  const state = machines.state(cylinder.id);
  if (state?.kind !== "cylinder") throw new Error("Replay cylinder is unavailable");
  const startMs = frames[0]?.timeMs ?? 0;
  let previousCommand = null;
  let pausedAtSeq = null;
  const samples = frames.map((frame) => {
    if (pausedAtSeq !== null || frame.timeIssue || frame.feed.q !== "good") {
      pausedAtSeq ??= frame.seq;
      return { positionMm: null, home: null, atEnd: null };
    }
    const elapsed = frame.timeMs - startMs;
    if (previousCommand !== null) {
      machines.advance({ [keyOf(cylinder.extend)]: previousCommand }, elapsed, frame.deltaMs, void 0, idle, idle);
    }
    const feedback = { home: false, atend: false };
    machines.inputs(feedback, elapsed, 0);
    previousCommand = frame.feed.value;
    return { positionMm: state.pos * strokeMm, home: feedback.home, atEnd: feedback.atend };
  });
  return { samples, pausedAtSeq };
}
function qualityCounts(frames, field) {
  const counts = { good: 0, bad: 0, stale: 0, missing: 0, invalid: 0 };
  for (const frame of frames) counts[frame[field].q]++;
  return counts;
}
function analyzeWeighing(frames, offsetIncluded) {
  const weights = qualityCounts(frames, "weight");
  const offsets = qualityCounts(offsetIncluded ? frames : [], "offset");
  let meanKg = 0;
  let peakKg = null;
  let count = 0;
  let previous = null;
  let lastRise;
  let crossesGap = false;
  const periodIntervals = [];
  for (const frame of frames) {
    const value = frame.weight.value;
    if (frame.timeIssue || value === null) crossesGap = true;
    if (value !== null) {
      count++;
      meanKg = meanKg * ((count - 1) / count) + value / count;
      peakKg = peakKg === null ? value : Math.max(peakKg, value);
      if (!frame.timeIssue && previous !== null && previous <= 0 && value > 0) {
        if (lastRise) periodIntervals.push({
          fromSeq: lastRise.seq,
          toSeq: frame.seq,
          periodMs: frame.timeMs - lastRise.timeMs,
          crossesGap
        });
        lastRise = frame;
        crossesGap = false;
      }
    }
    previous = value;
  }
  const periodsMs = periodIntervals.map((item) => item.periodMs);
  return {
    validSamples: weights.good,
    badSamples: weights.bad,
    staleSamples: weights.stale,
    missingSamples: weights.missing,
    invalidSamples: weights.invalid,
    meanKg: count ? meanKg : null,
    peakKg,
    offsetIncluded,
    offsetValidSamples: offsets.good,
    offsetBadSamples: offsets.bad,
    offsetStaleSamples: offsets.stale,
    offsetMissingSamples: offsets.missing,
    offsetInvalidSamples: offsets.invalid,
    periodsMs,
    meanPeriodMs: periodsMs.length ? periodsMs.reduce((sum, value) => sum + value, 0) / periodsMs.length : null,
    periodIntervals
  };
}
function replayWeigh(frames, periodMs, options = {}) {
  if (!Number.isSafeInteger(periodMs) || periodMs <= 0) throw new RangeError("Sample period must be a positive integer in milliseconds");
  const { prepared, gaps, offsetIncluded } = prepare(frames, periodMs);
  const motion = replayCylinder(prepared, options);
  const analysis = analyzeWeighing(prepared, offsetIncluded);
  const samples = prepared.map((frame, index) => ({
    seq: frame.seq,
    timeMs: frame.timeMs,
    feedBox: frame.feed.value,
    feedQuality: frame.feed.q,
    sourceHome: frame.sourceHome,
    sourceAtEnd: frame.sourceAtEnd,
    ...motion.samples[index],
    weightKg: frame.weight.value,
    weightQuality: frame.weight.q,
    offsetMm: frame.offset.value,
    offsetQuality: frame.offset.q
  }));
  return { samples, metrics: { ...analysis, frameCount: samples.length, motionPausedAtSeq: motion.pausedAtSeq, gaps } };
}
export {
  replayWeigh
};
