/** Step sequences (SFC with alternative branches): model, ST-style expressions, checks, a scan-by-scan
 *  simulator and CASE state machine generation for TIA SCL and CODESYS ST.
 *  hmi/backend/sequence_engine.py keeps the structural checks for agents; keep both in step. */

import pickPlaceSequence from '../../../../../hmi/plc_defaults/vsim/pick_place/sequence.json'

export type VarType = 'Bool' | 'Int' | 'DInt' | 'Real' | 'Time'
export type VarDir = 'input' | 'output' | 'static'
export const varTypes: VarType[] = ['Bool', 'Int', 'DInt', 'Real', 'Time']
export const varDirs: { key: VarDir; label: string }[] = [{ key: 'input', label: '输入' }, { key: 'output', label: '输出' }, { key: 'static', label: '内部' }]
export interface Variable { name: string; type: VarType; dir: VarDir; comment: string; address: string }
export type Qualifier = 'N' | 'S' | 'R' | 'P'
export const qualifiers: { key: Qualifier; label: string; hint: string }[] = [
  { key: 'N', label: 'N 活动时', hint: '本步活动期间为 TRUE' },
  { key: 'S', label: 'S 置位', hint: '进入本步时置位并保持' },
  { key: 'R', label: 'R 复位', hint: '进入本步时复位' },
  { key: 'P', label: 'P 赋值', hint: '进入本步时执行一次赋值' },
]
export interface StepAction { qualifier: Qualifier; target: string; value: string }
export interface Step { id: string; no: number; name: string; comment: string; timeout: number; actions: StepAction[] }
export interface Transition { id: string; from: string; to: string; condition: string; comment: string }
export interface Sequence {
  name: string; description: string; blockName: string; initial: string
  variables: Variable[]; steps: Step[]; transitions: Transition[]
}

export const MAX_STEPS = 200, MAX_TRANSITIONS = 400, MAX_VARIABLES = 300
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const KEYWORDS = new Set(['AND', 'OR', 'XOR', 'NOT', 'TRUE', 'FALSE', 'MOD', 'IF', 'THEN', 'ELSE', 'ELSIF', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'DO', 'WHILE', 'VAR', 'END_VAR'])
/** Names the generated block declares itself. */
export const RESERVED = ['Reset', 'Hold', 'Step', 'Fault', 'FaultStep', 'StepTime', 'PrevStep', 'StepTimer', 'Entry', 'Initialized']

export function nextId(prefix: 's' | 't', used: { id: string }[]) {
  let n = used.length + 1
  const ids = new Set(used.map(u => u.id))
  while (ids.has(prefix + n)) n++
  return prefix + n
}

export function normalize(raw: any): Sequence {
  const str = (v: unknown, d = '') => typeof v === 'string' ? v : d
  const steps: Step[] = Array.isArray(raw?.steps) ? raw.steps.filter((s: any) => s && typeof s.id === 'string').map((s: any) => ({
    id: s.id, no: Math.round(Number(s.no) || 0), name: str(s.name), comment: str(s.comment), timeout: Math.max(0, Number(s.timeout) || 0),
    actions: Array.isArray(s.actions) ? s.actions.filter((a: any) => a && ['N', 'S', 'R', 'P'].includes(a.qualifier))
      .map((a: any) => ({ qualifier: a.qualifier, target: str(a.target), value: str(a.value) })) : [],
  })) : []
  return {
    name: str(raw?.name, '新步序'), description: str(raw?.description), blockName: str(raw?.blockName) || 'FB_Sequence',
    initial: str(raw?.initial) || steps[0]?.id || '',
    variables: Array.isArray(raw?.variables) ? raw.variables.filter((v: any) => v && typeof v.name === 'string').map((v: any) => ({
      name: v.name, type: varTypes.includes(v.type) ? v.type : 'Bool', dir: ['input', 'output', 'static'].includes(v.dir) ? v.dir : 'static',
      comment: str(v.comment), address: str(v.address),
    })) : [],
    steps,
    transitions: Array.isArray(raw?.transitions) ? raw.transitions.filter((t: any) => t && typeof t.id === 'string')
      .map((t: any) => ({ id: t.id, from: str(t.from), to: str(t.to), condition: str(t.condition), comment: str(t.comment) })) : [],
  }
}

// ---------- Expressions ----------

type Token = { t: 'id' | 'num' | 'time' | 'op' | 'lp' | 'rp'; v: string; n?: number; at: number }
export type Expr =
  | { k: 'lit'; v: boolean | number; text: string; time?: boolean }
  | { k: 'var'; name: string }
  | { k: 'un'; op: 'NOT' | '-'; e: Expr }
  | { k: 'bin'; op: string; l: Expr; r: Expr }

const UNIT_MS: Record<string, number> = { D: 86_400_000, H: 3_600_000, M: 60_000, S: 1000, MS: 1 }

function timeLiteral(text: string): number | null {
  const m = /^(?:T|TIME)#(-?)(.+)$/i.exec(text)
  if (!m) return null
  const body = m[2]!.replace(/_/g, '').toUpperCase()
  const parts = body.match(/(\d+(?:\.\d+)?)(MS|D|H|M|S)/g)
  if (!parts || parts.join('') !== body) return null
  const ms = parts.reduce((sum, p) => { const [, n, u] = /(\d+(?:\.\d+)?)(MS|D|H|M|S)/.exec(p)!; return sum + Number(n) * UNIT_MS[u!]! }, 0)
  return m[1] ? -ms : ms
}

function tokenize(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    if (/\s/.test(c)) { i++; continue }
    const rest = src.slice(i)
    const time = /^(?:T|TIME)#-?[0-9][0-9A-Za-z_.]*/i.exec(rest)
    if (time) {
      const ms = timeLiteral(time[0])
      if (ms === null) throw new SyntaxError(`时间常量“${time[0]}”格式不对，例如 T#2S、T#500MS`)
      out.push({ t: 'time', v: time[0].toUpperCase(), n: ms, at: i }); i += time[0].length; continue
    }
    const num = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)
    if (num) { out.push({ t: 'num', v: num[0], n: Number(num[0]), at: i }); i += num[0].length; continue }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)
    if (id) { out.push({ t: 'id', v: id[0], at: i }); i += id[0].length; continue }
    const op = /^(<=|>=|<>|[=<>+\-*/&])/.exec(rest)
    if (op) { out.push({ t: 'op', v: op[0], at: i }); i += op[0].length; continue }
    if (c === '(') { out.push({ t: 'lp', v: c, at: i }); i++; continue }
    if (c === ')') { out.push({ t: 'rp', v: c, at: i }); i++; continue }
    throw new SyntaxError(`不认识的字符“${c}”`)
  }
  return out
}

const BINARY: Record<string, number> = { OR: 1, XOR: 2, AND: 3, '&': 3, '=': 4, '<>': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7 }

/** Parse an ST-style expression; throws SyntaxError with a Chinese message. */
export function parse(src: string): Expr {
  const tokens = tokenize(src)
  let pos = 0
  const peek = () => tokens[pos]
  const opOf = (tk: Token | undefined) => !tk ? null : tk.t === 'op' ? tk.v : tk.t === 'id' && ['AND', 'OR', 'XOR'].includes(tk.v.toUpperCase()) ? tk.v.toUpperCase() : null
  const expr = (min: number): Expr => {
    let left = unary()
    for (;;) {
      const op = opOf(peek())
      if (!op || BINARY[op] === undefined || BINARY[op]! < min) return left
      pos++
      const right = expr(BINARY[op]! + 1)
      left = { k: 'bin', op: op === '&' ? 'AND' : op, l: left, r: right }
    }
  }
  const unary = (): Expr => {
    const tk = peek()
    if (!tk) throw new SyntaxError('表达式不完整')
    if (tk.t === 'id' && tk.v.toUpperCase() === 'NOT') { pos++; return { k: 'un', op: 'NOT', e: unary() } }
    if (tk.t === 'op' && tk.v === '-') { pos++; return { k: 'un', op: '-', e: unary() } }
    return primary()
  }
  const primary = (): Expr => {
    const tk = tokens[pos++]
    if (!tk) throw new SyntaxError('表达式不完整')
    if (tk.t === 'num') return { k: 'lit', v: tk.n!, text: tk.v }
    if (tk.t === 'time') return { k: 'lit', v: tk.n!, text: tk.v, time: true }
    if (tk.t === 'lp') {
      const inner = expr(1)
      if (peek()?.t !== 'rp') throw new SyntaxError('缺少右括号')
      pos++
      return inner
    }
    if (tk.t === 'id') {
      const up = tk.v.toUpperCase()
      if (up === 'TRUE' || up === 'FALSE') return { k: 'lit', v: up === 'TRUE', text: up }
      if (KEYWORDS.has(up)) throw new SyntaxError(`“${tk.v}”位置不对`)
      return { k: 'var', name: tk.v }
    }
    throw new SyntaxError(`“${tk.v}”位置不对`)
  }
  if (!tokens.length) throw new SyntaxError('表达式为空')
  const result = expr(1)
  if (pos < tokens.length) throw new SyntaxError(`“${tokens[pos]!.v}”多余或缺少运算符`)
  return result
}

export function identifiers(e: Expr, out = new Set<string>()): Set<string> {
  if (e.k === 'var') out.add(e.name)
  else if (e.k === 'un') identifiers(e.e, out)
  else if (e.k === 'bin') { identifiers(e.l, out); identifiers(e.r, out) }
  return out
}

export type ExpressionType = 'boolean' | 'number'
export const variableType = (type: VarType): ExpressionType => type === 'Bool' ? 'boolean' : 'number'
export const typeHint = (expected: ExpressionType) => expected === 'boolean' ? '条件需要得到真/假，例如 Amount >= 450' : '赋值需要得到数值，例如 Amount + 1'

/** Determines expression types for the supported ST operators. Simulator TIME values are milliseconds. */
export function expressionType(e: Expr, lookup: (id: string) => ExpressionType | undefined): ExpressionType | undefined {
  if (e.k === 'lit') return typeof e.v === 'boolean' ? 'boolean' : 'number'
  if (e.k === 'var') return e.name.toLowerCase() === 'steptime' ? 'number' : lookup(e.name.toLowerCase())
  if (e.k === 'un') {
    const expected = e.op === 'NOT' ? 'boolean' : 'number'
    return expressionType(e.e, lookup) === expected ? expected : undefined
  }
  const left = expressionType(e.l, lookup), right = expressionType(e.r, lookup)
  if (!left || left !== right) return undefined
  if (e.op === '=' || e.op === '<>') return 'boolean'
  if (['AND', 'OR', 'XOR'].includes(e.op)) return left === 'boolean' ? 'boolean' : undefined
  if (left !== 'number') return undefined
  return ['<', '>', '<=', '>='].includes(e.op) ? 'boolean' : 'number'
}

/** Emit an expression; `name` maps an identifier to its spelling in code (e.g. '#Start' in SCL). */
export function emit(e: Expr, name: (id: string) => string, parent = 0, right = false): string {
  if (e.k === 'lit') return e.text
  if (e.k === 'var') return name(e.name)
  if (e.k === 'un') return e.op === 'NOT' ? `NOT ${emit(e.e, name, 8)}` : `-${emit(e.e, name, 8)}`
  const p = BINARY[e.op]!
  const text = `${emit(e.l, name, p)} ${e.op} ${emit(e.r, name, p, true)}`
  return p < parent || (right && p === parent) ? `(${text})` : text
}

export type Value = boolean | number
export function evaluate(e: Expr, env: (id: string) => Value | undefined): Value {
  if (e.k === 'lit') return e.v
  if (e.k === 'var') {
    const v = env(e.name)
    if (v === undefined) throw new ReferenceError(`未定义的变量“${e.name}”`)
    return v
  }
  if (e.k === 'un') { const v = evaluate(e.e, env); return e.op === 'NOT' ? !v : -Number(v) }
  const l = evaluate(e.l, env), r = evaluate(e.r, env)
  switch (e.op) {
    case 'AND': return Boolean(l) && Boolean(r)
    case 'OR': return Boolean(l) || Boolean(r)
    case 'XOR': return Boolean(l) !== Boolean(r)
    case '=': return Number(l) === Number(r)
    case '<>': return Number(l) !== Number(r)
    case '<': return Number(l) < Number(r)
    case '>': return Number(l) > Number(r)
    case '<=': return Number(l) <= Number(r)
    case '>=': return Number(l) >= Number(r)
    case '+': return Number(l) + Number(r)
    case '-': return Number(l) - Number(r)
    case '*': return Number(l) * Number(r)
    case '/': return Number(r) === 0 ? 0 : Number(l) / Number(r)
  }
  return false
}

// ---------- Checks ----------

export type Where = { kind: 'step' | 'transition' | 'variable' | 'sequence'; id: string }
export type IssueKind = 'syntax' | 'unknown' | 'missing' | 'duplicate' | 'initial' | 'target' | 'conflict' | 'name'
  | 'unreachable' | 'deadend' | 'empty' | 'latched' | 'shadowed' | 'type'
export type Issue = { level: 'error' | 'warn'; kind: IssueKind; text: string; where: Where }
export type Check = { issues: Issue[]; parsed: Map<string, Expr | null>; values: Map<string, Expr | null>; reachable: Set<string> }

export const stepLabel = (s: Step | undefined) => s ? `${s.no} ${s.name}`.trim() : '?'

export function check(seq: Sequence): Check {
  const issues: Issue[] = []
  const add = (level: Issue['level'], kind: IssueKind, text: string, where: Where) => issues.push({ level, kind, text, where })
  const vars = new Map<string, Variable>()
  const reserved = new Set(RESERVED.map(r => r.toLowerCase()))
  for (const v of seq.variables) {
    const key = v.name.toLowerCase()
    if (!IDENT.test(v.name) || KEYWORDS.has(v.name.toUpperCase())) add('error', 'name', `变量名“${v.name}”须为字母或下划线开头的标识符`, { kind: 'variable', id: v.name })
    else if (reserved.has(key)) add('error', 'name', `变量名“${v.name}”与功能块自带的变量重名`, { kind: 'variable', id: v.name })
    else if (vars.has(key)) add('error', 'duplicate', `变量“${v.name}”重复`, { kind: 'variable', id: v.name })
    if (!vars.has(key)) vars.set(key, v)
  }
  const known = (id: string) => vars.has(id.toLowerCase()) || id.toLowerCase() === 'steptime'
  const steps = new Map(seq.steps.map(s => [s.id, s]))
  const seen = new Map<number, Step>()
  for (const s of seq.steps) {
    if (!Number.isInteger(s.no) || s.no < 1 || s.no > 9999) add('error', 'name', `步号 ${s.no} 须为 1–9999 的整数`, { kind: 'step', id: s.id })
    else if (seen.has(s.no)) add('error', 'duplicate', `步号 ${s.no} 重复（${seen.get(s.no)!.name}、${s.name}）`, { kind: 'step', id: s.id })
    else seen.set(s.no, s)
  }
  if (!steps.has(seq.initial)) add('error', 'initial', '没有设置初始步', { kind: 'sequence', id: '' })

  const parsed = new Map<string, Expr | null>()
  const parseChecked = (src: string, where: Where, what: string, expected: ExpressionType): Expr | null => {
    try {
      const e = parse(src)
      const unknown = [...identifiers(e)].filter(id => !known(id))
      for (const id of unknown) add('error', 'unknown', `${what}中的“${id}”未定义，请先在变量中添加`, where)
      if (unknown.length) return null
      const type = expressionType(e, id => { const x = vars.get(id); return x && variableType(x.type) })
      if (type !== expected) {
        add('error', 'type', `${what}：${typeHint(expected)}`, where)
        return null
      }
      return e
    } catch (error) {
      add('error', 'syntax', `${what}：${(error as Error).message}`, where)
      return null
    }
  }
  for (const t of seq.transitions) {
    const where: Where = { kind: 'transition', id: t.id }
    const from = steps.get(t.from), to = steps.get(t.to)
    if (!from || !to) { add('error', 'missing', `转移指向不存在的步`, where); parsed.set(t.id, null); continue }
    const what = `${stepLabel(from)} → ${stepLabel(to)} 的条件`
    if (!t.condition.trim()) { add('warn', 'empty', `${what}为空，视为 TRUE（立即转移）`, where); parsed.set(t.id, { k: 'lit', v: true, text: 'TRUE' }); continue }
    parsed.set(t.id, parseChecked(t.condition, where, what, 'boolean'))
  }
  const values = new Map<string, Expr | null>()
  const nTargets = new Map<string, Step[]>(), latched = new Map<string, { s: boolean; r: boolean }>()
  for (const s of seq.steps) {
    s.actions.forEach((a, i) => {
      const where: Where = { kind: 'step', id: s.id }
      const v = vars.get(a.target.toLowerCase())
      if (!v) { add('error', 'target', `${stepLabel(s)} 的动作目标“${a.target || '（空）'}”未定义`, where); return }
      if (v.dir === 'input') { add('error', 'target', `${stepLabel(s)} 的动作不能写输入变量“${v.name}”`, where); return }
      if (a.qualifier !== 'P' && v.type !== 'Bool') { add('error', 'target', `${stepLabel(s)} 的 ${a.qualifier} 动作只能用于 Bool 变量，“${v.name}”是 ${v.type}`, where); return }
      const key = v.name.toLowerCase()
      if (a.qualifier === 'N') nTargets.set(key, [...(nTargets.get(key) ?? []), s])
      if (a.qualifier === 'S' || a.qualifier === 'R') {
        const l = latched.get(key) ?? { s: false, r: false }
        latched.set(key, { s: l.s || a.qualifier === 'S', r: l.r || a.qualifier === 'R' })
      }
      if (a.qualifier === 'P') {
        const what = `${stepLabel(s)} 给 ${v.name} 的赋值`
        if (!a.value.trim()) add('error', 'syntax', `${what}为空`, where)
        values.set(s.id + ':' + i, a.value.trim() ? parseChecked(a.value, where, what, variableType(v.type)) : null)
      }
    })
  }
  for (const [key, list] of nTargets) {
    if (latched.has(key)) add('error', 'conflict', `“${vars.get(key)!.name}”既用 N 又用 S/R，生成的程序会互相覆盖`, { kind: 'step', id: list[0]!.id })
  }
  for (const [key, l] of latched) {
    if (l.s && !l.r) add('warn', 'latched', `“${vars.get(key)!.name}”置位后没有任何步复位它（只有 Reset 会复位）`, { kind: 'variable', id: vars.get(key)!.name })
  }
  // Reachability from the initial step and dead ends.
  const reachable = new Set<string>()
  const stack = steps.has(seq.initial) ? [seq.initial] : []
  while (stack.length) {
    const id = stack.pop()!
    if (reachable.has(id)) continue
    reachable.add(id)
    for (const t of seq.transitions) if (t.from === id && steps.has(t.to)) stack.push(t.to)
  }
  for (const s of seq.steps) {
    if (steps.has(seq.initial) && !reachable.has(s.id)) add('warn', 'unreachable', `${stepLabel(s)} 从初始步到达不了`, { kind: 'step', id: s.id })
    const outs = seq.transitions.filter(t => t.from === s.id)
    if (!outs.length) add('warn', 'deadend', `${stepLabel(s)} 没有出口，到这一步后会一直停住`, { kind: 'step', id: s.id })
    const always = outs.findIndex(t => { const e = parsed.get(t.id); return e?.k === 'lit' && e.v === true })
    if (always >= 0) for (const t of outs.slice(always + 1)) {
      add('warn', 'shadowed', `${stepLabel(s)} → ${stepLabel(steps.get(t.to))} 排在恒为 TRUE 的转移之后，永远不会走到`, { kind: 'transition', id: t.id })
    }
  }
  return { issues, parsed, values, reachable }
}

// ---------- Simulation ----------

export interface SimState {
  step: string; prev: string; time: number; fault: boolean; faultStep: number; scans: number
  values: Record<string, Value>
  log: { scan: number; text: string }[]
}
export const SCAN_MS = 100
const zero = (v: Variable): Value => v.type === 'Bool' ? false : 0

export function initSim(seq: Sequence, keepInputs?: Record<string, Value>): SimState {
  const values: Record<string, Value> = {}
  for (const v of seq.variables) {
    const key = v.name.toLowerCase()
    values[key] = v.dir === 'input' && keepInputs && key in keepInputs ? keepInputs[key]! : zero(v)
  }
  return { step: seq.initial, prev: '', time: 0, fault: false, faultStep: 0, scans: 0, values, log: [] }
}

interface ScanOptions {
  quiet?: boolean
  observe?(transition: string | undefined, read: (name: string) => Value | undefined): void
}

/** One PLC scan: entry actions, transitions (unless held or faulted), timeout, then N outputs. */
export function scan(seq: Sequence, chk: Check, state: SimState, dt = SCAN_MS, hold = false, options?: ScanOptions): SimState {
  const s = { ...state, values: { ...state.values }, log: options?.quiet ? [] : state.log.slice(-49), scans: state.scans + 1 }
  const step = seq.steps.find(x => x.id === s.step)
  if (!step) return s
  const entry = s.step !== s.prev
  s.prev = s.step
  s.time = entry ? 0 : s.time + dt
  const env = (id: string): Value | undefined => id.toLowerCase() === 'steptime' ? s.time : s.values[id.toLowerCase()]
  if (entry) {
    if (!options?.quiet) s.log.push({ scan: s.scans, text: `进入 ${stepLabel(step)}` })
    step.actions.forEach((a, i) => {
      const key = a.target.toLowerCase()
      if (!(key in s.values)) return
      if (a.qualifier === 'S') s.values[key] = true
      else if (a.qualifier === 'R') s.values[key] = false
      else if (a.qualifier === 'P') {
        const e = chk.values.get(step.id + ':' + i)
        if (e) try { s.values[key] = coerce(evaluate(e, env), seq.variables.find(v => v.name.toLowerCase() === key)!.type) } catch { /* unknown names are reported by check() */ }
      }
    })
  }
  let transition: string | undefined
  if (!s.fault && !hold) {
    for (const t of seq.transitions.filter(x => x.from === step.id)) {
      const e = chk.parsed.get(t.id)
      let ok = false
      if (e) try { ok = evaluate(e, env) === true } catch { ok = false }
      if (ok) {
        const to = seq.steps.find(x => x.id === t.to)
        if (to) {
          s.step = to.id
          transition = t.id
          if (!options?.quiet) s.log.push({ scan: s.scans, text: `${stepLabel(step)} → ${stepLabel(to)}` })
        }
        break
      }
    }
  }
  options?.observe?.(transition, env)
  if (!s.fault && step.timeout > 0 && s.time >= step.timeout && s.step === step.id) {
    s.fault = true; s.faultStep = step.no
    if (!options?.quiet) s.log.push({ scan: s.scans, text: `${stepLabel(step)} 超时（${step.timeout} ms）` })
  }
  const current = seq.steps.find(x => x.id === s.step)
  const nKeys = new Set(seq.steps.flatMap(x => x.actions.filter(a => a.qualifier === 'N').map(a => a.target.toLowerCase())))
  for (const key of nKeys) if (key in s.values) s.values[key] = !!current?.actions.some(a => a.qualifier === 'N' && a.target.toLowerCase() === key)
  return s
}

function coerce(v: Value, type: VarType): Value {
  if (type === 'Bool') return Boolean(v)
  const n = Number(v)
  return type === 'Real' ? n : Math.trunc(n)
}

// ---------- Code generation ----------

export type ExportFormat = 'siemens_scl' | 'codesys_st' | 'steps_csv' | 'alarms_csv'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'siemens_scl', label: 'SCL 状态机功能块', vendor: '西门子博途' },
  { key: 'codesys_st', label: 'ST 状态机功能块', vendor: 'CODESYS 等 IEC 平台' },
  { key: 'steps_csv', label: '步序文本表 CSV', vendor: '触摸屏文本列表' },
  { key: 'alarms_csv', label: '超时报警表 CSV', vendor: '触摸屏报警' },
]
export const blockIdentifier = (name: string) => IDENT.test(name.trim()) ? name.trim() : 'FB_Sequence'
const comment = (text: string) => text.replace(/\*\)|\(\*|[\r\n]/g, ' ')
const csvCell = (v: string | number) => { const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
const time = (ms: number) => `T#${Math.round(ms)}MS`
const sclType = (t: VarType, scl: boolean) => scl ? t : t.toUpperCase()

export function generate(seq: Sequence, format: ExportFormat): { filename: string; content: string; help: string } {
  const chk = check(seq)
  const block = blockIdentifier(seq.blockName)
  const ordered = [...seq.steps].sort((a, b) => a.no - b.no)
  if (format === 'steps_csv') {
    const rows = [['步号', '名称', '说明'], ...ordered.map(s => [String(s.no), s.name, s.comment])]
    return { filename: block + '_步序文本.csv', content: rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', help: '可导入触摸屏文本列表，按 Step 输出显示当前步名称。' }
  }
  if (format === 'alarms_csv') {
    const rows = [['序号', '步号', '报警文本']]
    ordered.filter(s => s.timeout > 0).forEach((s, i) => rows.push([String(i + 1), String(s.no), `${seq.name}：${s.no} ${s.name} 超时（${round1(s.timeout / 1000)} s）`]))
    return { filename: block + '_超时报警.csv', content: rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', help: 'Fault 置位时按 FaultStep 对应步号显示报警文本。' }
  }
  const errors = chk.issues.filter(i => i.level === 'error')
  const scl = format === 'siemens_scl'
  if (errors.length) return { filename: block + (scl ? '.scl' : '.st'), content: `步序有 ${errors.length} 个错误，请先在“检查”中修正。`, help: '' }
  const declared = new Map(seq.variables.map(v => [v.name.toLowerCase(), v.name]))
  const ref = (id: string) => {
    const name = id.toLowerCase() === 'steptime' ? 'StepTime' : declared.get(id.toLowerCase()) ?? id
    return scl ? '#' + name : name
  }
  const v = (name: string) => scl ? '#' + name : name
  const initial = seq.steps.find(s => s.id === seq.initial)!
  const lines: string[] = []
  const push = (...items: string[]) => lines.push(...items)
  const decl = (name: string, type: string, note: string) => scl ? `      ${name} : ${type};   // ${comment(note)}` : `    ${name} : ${type}; (* ${comment(note)} *)`
  const section = (kind: string) => push(scl ? `   ${kind}` : kind)
  const end = () => push(scl ? '   END_VAR' : 'END_VAR')
  const head = `${seq.name}：${seq.steps.length} 步，${seq.transitions.length} 个转移，初始步 ${initial.no}`
  if (scl) push(`FUNCTION_BLOCK "${block}"`, `TITLE = '${comment(seq.name).replace(/'/g, '')}'`, `{ S7_Optimized_Access := 'TRUE' }`, 'VERSION : 0.1', `// ${comment(head)}`, '// 由 HMI Studio 步序编辑器生成。')
  else push(`(* ${comment(head)} *)`, '(* 由 HMI Studio 步序编辑器生成。 *)', `FUNCTION_BLOCK ${block}`)
  const note = (x: Variable) => [x.comment, x.address].filter(Boolean).join(' ') || x.name
  section('VAR_INPUT')
  push(decl('Reset', sclType('Bool', scl), '复位：回到初始步，复位全部保持输出'), decl('Hold', sclType('Bool', scl), 'TRUE 时暂停转移'))
  for (const x of seq.variables.filter(x => x.dir === 'input')) push(decl(x.name, sclType(x.type, scl), note(x)))
  end()
  section('VAR_OUTPUT')
  push(decl('Step', sclType('Int', scl), '当前步号'), decl('Fault', sclType('Bool', scl), '步超时'), decl('FaultStep', sclType('Int', scl), '超时的步号，0 = 无'))
  for (const x of seq.variables.filter(x => x.dir === 'output')) push(decl(x.name, sclType(x.type, scl), note(x)))
  end()
  section('VAR')
  for (const x of seq.variables.filter(x => x.dir === 'static')) push(decl(x.name, sclType(x.type, scl), note(x)))
  push(decl('PrevStep', sclType('Int', scl), '上一周期的步号'), decl('Entry', sclType('Bool', scl), '本周期刚进入当前步'),
    decl('StepTime', sclType('Time', scl), '当前步已持续时间'), decl('StepTimer', scl ? 'TON_TIME' : 'TON', '步计时'),
    decl('Initialized', sclType('Bool', scl), '首次运行已初始化'))
  end()
  if (scl) push('', 'BEGIN')
  const ind = scl ? '   ' : ''
  const body = ind + '   '
  const writable = seq.variables.filter(x => x.dir !== 'input')
  const clearTimer = `${v('StepTimer')}(IN := FALSE, PT := T#24D);`
  push(`${ind}${scl ? '//' : '(*'} 复位与首次运行${scl ? '' : ' *)'}`,
    `${ind}IF ${v('Reset')} OR NOT ${v('Initialized')} THEN`,
    `${body}${v('Initialized')} := TRUE; ${v('Step')} := ${initial.no}; ${v('PrevStep')} := 0; ${v('Fault')} := FALSE; ${v('FaultStep')} := 0;`,
    `${body}${v('StepTime')} := T#0MS; ${v('Entry')} := FALSE;`,
    `${body}${clearTimer}`,
    ...writable.map(x => `${body}${v(x.name)} := ${x.type === 'Bool' ? 'FALSE' : x.type === 'Time' ? 'T#0MS' : x.type === 'Real' ? '0.0' : '0'};`),
    `${ind}END_IF;`,
    `${ind}IF NOT ${v('Reset')} THEN`,
    `${body}${v('Entry')} := ${v('Step')} <> ${v('PrevStep')};`,
    `${body}${v('PrevStep')} := ${v('Step')};`,
    `${body}${v('StepTimer')}(IN := TRUE, PT := T#24D);`,
    `${body}${v('StepTime')} := ${v('StepTimer')}.ET;`, '',
    `${body}CASE ${v('Step')} OF`)
  for (const s of ordered) {
    const i2 = body + '   ', i3 = body + '      ', i4 = body + '         '
    push(`${i2}${s.no}:${scl ? ' //' : ' (*'} ${comment(s.name)}${s.comment ? '：' + comment(s.comment) : ''}${scl ? '' : ' *)'}`)
    const entryActs = s.actions.map((a, idx) => ({ a, idx })).filter(({ a }) => a.qualifier !== 'N')
    if (entryActs.length) {
      push(`${i3}IF ${v('Entry')} THEN`)
      for (const { a, idx } of entryActs) {
        const target = v(declared.get(a.target.toLowerCase())!)
        if (a.qualifier === 'S') push(`${i4}${target} := TRUE;`)
        else if (a.qualifier === 'R') push(`${i4}${target} := FALSE;`)
        else push(`${i4}${target} := ${emit(chk.values.get(s.id + ':' + idx)!, ref)};`)
      }
      push(`${i3}END_IF;`)
    }
    const outs = seq.transitions.filter(t => t.from === s.id)
    if (outs.length) {
      push(`${i3}IF NOT (${v('Fault')} OR ${v('Hold')}) THEN`)
      outs.forEach((t, idx) => {
        const to = seq.steps.find(x => x.id === t.to)!
        push(`${i4}${idx ? 'ELSIF' : 'IF'} ${emit(chk.parsed.get(t.id)!, ref)} THEN`,
          `${i4}   ${v('Step')} := ${to.no};${scl ? ' //' : ' (*'} → ${comment(to.name)}${t.comment ? '：' + comment(t.comment) : ''}${scl ? '' : ' *)'}`)
      })
      push(`${i4}END_IF;`, `${i3}END_IF;`)
    }
    if (s.timeout > 0) push(`${i3}IF ${v('StepTime')} >= ${time(s.timeout)} AND ${v('Step')} = ${s.no} AND NOT ${v('Fault')} THEN ${v('Fault')} := TRUE; ${v('FaultStep')} := ${s.no}; END_IF;`)
  }
  push(`${body}END_CASE;`,
    `${body}IF ${v('Step')} <> ${v('PrevStep')} THEN`,
    `${body}   ${clearTimer}`,
    `${body}END_IF;`)
  const nOut = new Map<string, number[]>()
  for (const s of ordered) for (const a of s.actions) if (a.qualifier === 'N') {
    const name = declared.get(a.target.toLowerCase())!
    nOut.set(name, [...new Set([...(nOut.get(name) ?? []), s.no])])
  }
  if (nOut.size) {
    push('', `${body}${scl ? '//' : '(*'} N 动作：所在步活动时为 TRUE${scl ? '' : ' *)'}`)
    for (const [name, nos] of nOut) push(`${body}${v(name)} := ${nos.map(n => `${v('Step')} = ${n}`).join(' OR ')};`)
  }
  push(`${ind}END_IF;`, '', 'END_FUNCTION_BLOCK')
  const scanHelp = '进入步的首个扫描从 StepTime = 0 开始计时。Reset 为 TRUE 时保持初始步并清零输出和内部变量。Hold 为 TRUE 时暂停转移。'
  return {
    filename: block + (scl ? '.scl' : '.st'), content: lines.join('\r\n') + '\r\n',
    help: (scl ? '在博途中“添加新的外部源文件”导入后“从源生成块”。'
      : 'CODESYS 中新建功能块后粘贴，声明与实现分别放入声明区和实现区。') + scanHelp,
  }
}
const round1 = (n: number) => Math.round(n * 10) / 10

// ---------- Templates ----------

const io = (name: string, type: VarType, dir: VarDir, comment: string): Variable => ({ name, type, dir, comment, address: '' })
const st = (id: string, no: number, name: string, actions: StepAction[] = [], timeout = 0, comment = ''): Step => ({ id, no, name, comment, timeout, actions })
const act = (qualifier: Qualifier, target: string, value = ''): StepAction => ({ qualifier, target, value })
const tr = (id: string, from: string, to: string, condition: string, comment = ''): Transition => ({ id, from, to, condition, comment })

export const templates: { key: string; title: string; hint: string; seq: Sequence }[] = [
  {
    key: 'blank', title: '空白', hint: '一个初始步',
    seq: { name: '新步序', description: '', blockName: 'FB_Sequence', initial: 's1', variables: [io('Start', 'Bool', 'input', '启动')], steps: [st('s1', 10, '初始')], transitions: [] },
  },
  { key: 'pick-place', title: '取放工站（虚拟调试示例）', hint: '输送进料、气缸取放及来料报警', seq: normalize(pickPlaceSequence) },
  {
    key: 'fill', title: '灌装工位', hint: '夹紧、下降、灌装、上升、松开，瓶检不合格分支剔除',
    seq: {
      name: '灌装工位', description: '瓶到位且瓶检合格后夹紧灌装，不合格直接剔除。', blockName: 'FB_Filling', initial: 's1',
      variables: [
        io('Start', 'Bool', 'input', '自动运行'), io('BottleIn', 'Bool', 'input', '瓶到位'), io('BottleOK', 'Bool', 'input', '瓶检合格'),
        io('ClampClosed', 'Bool', 'input', '夹紧到位'), io('HeadDown', 'Bool', 'input', '灌装头下限'), io('HeadUp', 'Bool', 'input', '灌装头上限'),
        io('LevelOK', 'Bool', 'input', '液位到达'),
        io('Clamp', 'Bool', 'output', '夹紧阀'), io('HeadLower', 'Bool', 'output', '灌装头下降'), io('FillValve', 'Bool', 'output', '灌装阀'),
        io('RejectPush', 'Bool', 'output', '剔除气缸'), io('Running', 'Bool', 'output', '灌装中'), io('Count', 'DInt', 'output', '灌装计数'),
      ],
      steps: [
        st('s1', 10, '等待来瓶'),
        st('s2', 20, '夹紧', [act('S', 'Clamp'), act('N', 'Running')], 3000),
        st('s3', 30, '下降', [act('N', 'HeadLower'), act('N', 'Running')], 3000),
        st('s4', 40, '灌装', [act('N', 'HeadLower'), act('N', 'FillValve'), act('N', 'Running')], 15000),
        st('s5', 50, '上升', [act('N', 'Running')], 3000),
        st('s6', 60, '松开计数', [act('R', 'Clamp'), act('P', 'Count', 'Count + 1'), act('N', 'Running')], 2000),
        st('s7', 90, '剔除', [act('N', 'RejectPush')], 2000, '瓶检不合格'),
      ],
      transitions: [
        tr('t1', 's1', 's2', 'Start AND BottleIn AND BottleOK'), tr('t2', 's1', 's7', 'Start AND BottleIn AND NOT BottleOK', '不合格'),
        tr('t3', 's2', 's3', 'ClampClosed'), tr('t4', 's3', 's4', 'HeadDown'), tr('t5', 's4', 's5', 'LevelOK'),
        tr('t6', 's5', 's6', 'HeadUp'), tr('t7', 's6', 's1', 'NOT ClampClosed AND StepTime >= T#300MS'),
        tr('t8', 's7', 's1', 'StepTime >= T#800MS AND NOT BottleIn'),
      ],
    },
  },
]

// ---------- Edits ----------

const word = (name: string) => new RegExp(`(?<![A-Za-z0-9_#])${name.replace(/[^A-Za-z0-9_]/g, '')}(?![A-Za-z0-9_])`, 'gi')

/** Rename a variable and every whole-word use of it in conditions, assignments and action targets. */
export function renameVariable(seq: Sequence, from: string, to: string): Sequence {
  if (!from || from === to) return seq
  const re = () => word(from)
  const swap = (text: string) => IDENT.test(from) ? text.replace(re(), to) : text
  return {
    ...seq,
    variables: seq.variables.map(v => v.name === from ? { ...v, name: to } : v),
    steps: seq.steps.map(s => ({ ...s, actions: s.actions.map(a => ({ ...a, target: a.target.toLowerCase() === from.toLowerCase() ? to : a.target, value: swap(a.value) })) })),
    transitions: seq.transitions.map(t => ({ ...t, condition: swap(t.condition) })),
  }
}

/** Remove a step with every transition into or out of it; the initial step moves to the first remaining one. */
export function removeStep(seq: Sequence, id: string): Sequence {
  const steps = seq.steps.filter(s => s.id !== id)
  return {
    ...seq, steps,
    initial: seq.initial === id ? [...steps].sort((a, b) => a.no - b.no)[0]?.id ?? '' : seq.initial,
    transitions: seq.transitions.filter(t => t.from !== id && t.to !== id),
  }
}

/** The next free step number after `after` on a grid of 10 (10, 20, 30 …), or between two steps when there is room. */
export function nextStepNo(seq: Sequence, after?: number): number {
  const used = new Set(seq.steps.map(s => s.no))
  const max = Math.max(0, ...seq.steps.map(s => s.no))
  if (after !== undefined) {
    const above = seq.steps.map(s => s.no).filter(n => n > after).sort((a, b) => a - b)[0]
    if (above === undefined) return Math.min(9999, Math.floor(after / 10) * 10 + 10)
    for (let n = Math.floor(after / 10) * 10 + 10; n < above; n += 10) if (!used.has(n) && n > after) return n
    for (let n = after + 1; n < above; n++) if (!used.has(n)) return n
  }
  return Math.min(9999, Math.floor(max / 10) * 10 + 10)
}

/** Point-table signals as sequence variables: DI/AI read, DO/AO written. */
export function variableFromPoint(p: { name: string | null; signal: string | null; data_type: string | null; description: string; address: { raw: string } | null }): Variable | null {
  if (!p.name || !IDENT.test(p.name)) return null
  const input = p.signal === 'DI' || p.signal === 'AI'
  const analog = p.signal === 'AI' || p.signal === 'AO'
  const declared = varTypes.find(t => t.toLowerCase() === (p.data_type ?? '').toLowerCase())
  return { name: p.name, type: declared ?? (analog ? 'Real' : 'Bool'), dir: input ? 'input' : p.signal === 'DO' || p.signal === 'AO' ? 'output' : 'static',
    comment: p.description.slice(0, 120), address: p.address?.raw.slice(0, 40) ?? '' }
}
