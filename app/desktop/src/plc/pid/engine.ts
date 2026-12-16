/** PID loop tuning: process models, a closed-loop simulation that runs the same discrete PID as the exported
 *  blocks, response metrics, tuning rules and two-point step identification.
 *  hmi/backend/pid_engine.py is a line-by-line port for agents; hmi/tests/fixtures/pid_cases.json keeps both in step. */

export type ProcessKind = 'fopdt' | 'sopdt' | 'integrating'
export const processKinds: { key: ProcessKind; label: string; hint: string }[] = [
  { key: 'fopdt', label: '一阶惯性 + 滞后', hint: '温度、压力、流量等大多数自衡对象' },
  { key: 'sopdt', label: '二阶惯性 + 滞后', hint: '两个容积串联、电机转速' },
  { key: 'integrating', label: '积分 + 滞后', hint: '液位、位置，无自衡' },
]
export interface Process { kind: ProcessKind; gain: number; t1: number; t2: number; deadTime: number }
export interface Controller { kp: number; ti: number; td: number; n: number; b: number; dOnPv: boolean; ts: number; outMin: number; outMax: number }
export interface Scenario { pv0: number; u0: number; setpoint: number; stepAt: number; disturbance: number; disturbanceAt: number; noise: number; duration: number }
export interface Gains { kp: number; ti: number; td: number }
export interface PidLoop {
  name: string; description: string; unit: string; pvSpan: number; blockName: string
  process: Process; controller: Controller; scenario: Scenario
  lambda: number; reference: Gains | null
}

export const MAX_STEPS = 20000, MAX_SUBSTEPS = 2_000_000
export const round = (v: number, digits = 3) => { const f = 10 ** digits; return Math.round(v * f) / f }
const num = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) ? v : d

export const defaultController: Controller = { kp: 1, ti: 10, td: 0, n: 10, b: 1, dOnPv: true, ts: 0.1, outMin: 0, outMax: 100 }
export const defaultScenario: Scenario = { pv0: 0, u0: 0, setpoint: 10, stepAt: 1, disturbance: 0, disturbanceAt: 0, noise: 0, duration: 60 }
export const defaultProcess: Process = { kind: 'fopdt', gain: 1, t1: 10, t2: 0, deadTime: 1 }

export function normalize(raw: any): PidLoop {
  const str = (v: unknown, d = '') => typeof v === 'string' ? v : d
  const pick = <T extends object>(src: any, base: T): T => Object.fromEntries(Object.entries(base).map(([k, v]) =>
    [k, typeof v === 'boolean' ? (typeof src?.[k] === 'boolean' ? src[k] : v) : typeof v === 'string' ? (typeof src?.[k] === 'string' ? src[k] : v) : num(src?.[k], v as number)])) as T
  const process = pick(raw?.process, defaultProcess)
  if (!processKinds.some(k => k.key === process.kind)) process.kind = 'fopdt'
  const ref = raw?.reference
  return {
    name: str(raw?.name, '新回路'), description: str(raw?.description), unit: str(raw?.unit), pvSpan: num(raw?.pvSpan, 100),
    blockName: str(raw?.blockName) || 'FB_PID', process, controller: pick(raw?.controller, defaultController), scenario: pick(raw?.scenario, defaultScenario),
    lambda: num(raw?.lambda, 0),
    reference: ref && typeof ref === 'object' ? { kp: num(ref.kp, 0), ti: num(ref.ti, 0), td: num(ref.td, 0) } : null,
  }
}

// ---------- Simulation ----------

export interface Trace { t: number[]; sp: number[]; pv: number[]; pvTrue: number[]; u: number[] }
export interface Metrics {
  rise: number | null; overshoot: number; settling: number | null; steadyError: number
  disturbancePeak: number | null; recovery: number | null
  iae: number; uMax: number; uMin: number; saturated: number; unstable: boolean
}
export interface Issue { level: 'error' | 'warn'; kind: string; text: string }
export interface Simulation { trace: Trace; metrics: Metrics; issues: Issue[]; substeps: number }

/** mulberry32: a tiny deterministic PRNG so noise is identical in the app, the backend and every rerun. */
function prng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function checkLoop(loop: PidLoop): Issue[] {
  const issues: Issue[] = []
  const add = (level: Issue['level'], kind: string, text: string) => issues.push({ level, kind, text })
  const { process: p, controller: c, scenario: s } = loop
  if (p.gain === 0) add('error', 'model', '对象增益不能为 0')
  if (p.t1 < 0 || p.t2 < 0 || p.deadTime < 0) add('error', 'model', '时间常数和滞后不能为负')
  if (p.kind !== 'integrating' && p.t1 <= 0) add('error', 'model', '惯性时间常数 T 须大于 0')
  if (c.ts <= 0) add('error', 'controller', '控制周期须大于 0')
  if (c.outMin >= c.outMax) add('error', 'controller', '输出下限须小于上限')
  if (c.ti < 0 || c.td < 0 || c.n <= 0) add('error', 'controller', 'Ti、Td 不能为负，微分滤波系数 N 须大于 0')
  if (s.duration < c.ts * 10) add('error', 'scenario', '仿真时长至少为 10 个控制周期')
  if (c.ts > 0 && s.duration / c.ts + 1 > MAX_STEPS) add('error', 'scenario', `仿真步数超过 ${MAX_STEPS}，请加大控制周期或缩短时长`)
  if (s.u0 < c.outMin || s.u0 > c.outMax) add('warn', 'scenario', '工作点输出不在输出上下限之内')
  if (c.ts > 0 && c.ts > Math.max(p.deadTime / 2, (p.kind === 'integrating' ? p.t1 + p.deadTime : p.t1) / 10)) add('warn', 'cycle', `控制周期 ${c.ts} s 偏大：一般不超过滞后的一半、时间常数的 1/10`)
  return issues
}

/** Closed-loop simulation; `gains` overrides Kp, Ti and Td (used for rule previews and the reference curve). */
export function simulate(loop: PidLoop, gains?: Gains): Simulation {
  const issues = checkLoop(loop)
  const { process: p, scenario: s } = loop
  const c = gains ? { ...loop.controller, ...gains } : loop.controller
  const empty: Simulation = { trace: { t: [], sp: [], pv: [], pvTrue: [], u: [] }, issues, substeps: 0,
    metrics: { rise: null, overshoot: 0, settling: null, steadyError: 0, disturbancePeak: null, recovery: null, iae: 0, uMax: 0, uMin: 0, saturated: 0, unstable: false } }
  if (issues.some(i => i.level === 'error')) return empty
  const taus = [p.t1, p.kind === 'sopdt' ? p.t2 : 0].filter(x => x > 0)
  const hMax = taus.length ? Math.min(...taus) / 10 : c.ts
  const m = Math.min(50, Math.max(1, Math.ceil(c.ts / hMax - 1e-9)))
  const steps = Math.floor(s.duration / c.ts + 1e-9) + 1
  if (steps * m > MAX_SUBSTEPS) { issues.push({ level: 'error', kind: 'scenario', text: '仿真计算量过大，请加大控制周期或缩短时长' }); return empty }
  const h = c.ts / m
  const a1 = p.t1 > 0 ? Math.exp(-h / p.t1) : 0
  const a2 = p.kind === 'sopdt' && p.t2 > 0 ? Math.exp(-h / p.t2) : 0
  // Response of the second pole to the first pole's initial deviation from the held input.
  let coupling = 0
  if (p.kind === 'sopdt' && p.t2 > 0 && (a1 > 0 || a2 > 0)) {
    const d = h / p.t2 - h / p.t1
    coupling = Math.abs(d) < 0.5 ? a2 * (h / p.t2) * (d === 0 ? 1 : Math.expm1(d) / d) : (a1 - a2) / ((p.t1 - p.t2) / p.t1)
  }
  const delay = Math.round(Math.min(p.deadTime / h, (steps - 1) * m))
  const buffer = new Array<number>(delay).fill(0)
  let head = 0
  let x1 = 0, x2 = 0, y = 0
  const rand = prng(1)
  const trace: Trace = { t: [], sp: [], pv: [], pvTrue: [], u: [] }
  let integral = 0, deriv = 0, xPrev = 0
  let saturated = 0
  for (let k = 0; k < steps; k++) {
    const t = k * c.ts
    const sp = t >= s.stepAt - 1e-9 ? s.setpoint : s.pv0
    const pvTrue = s.pv0 + y
    const pv = pvTrue + (s.noise > 0 ? (rand() * 2 - 1) * s.noise : 0)
    const e = sp - pv
    const prop = c.kp * (c.b * sp - pv)
    const x = c.dOnPv ? -pv : e
    if (k === 0) {
      integral = s.u0 - c.kp * (c.b * s.pv0 - pv)
      xPrev = c.dOnPv ? -pv : s.pv0 - pv
    }
    if (c.td > 0) {
      const tf = c.td / c.n
      deriv = tf / (tf + c.ts) * deriv + c.kp * c.td / (tf + c.ts) * (x - xPrev)
    } else deriv = 0
    let next = c.ti > 0 ? integral + c.kp * c.ts / c.ti * e : integral
    let u = prop + next + deriv
    const requestedBeyondLimit = u > c.outMax || u < c.outMin
    if ((u > c.outMax && next > integral) || (u < c.outMin && next < integral)) { next = integral; u = prop + next + deriv }
    const clamped = Math.min(c.outMax, Math.max(c.outMin, u))
    if (requestedBeyondLimit || clamped !== u) saturated++
    u = clamped
    integral = next
    xPrev = x
    trace.t.push(t); trace.sp.push(sp); trace.pv.push(pv); trace.pvTrue.push(pvTrue); trace.u.push(u)
    if (k === steps - 1) break
    const input = u - s.u0 + (s.disturbance !== 0 && t >= s.disturbanceAt - 1e-9 ? s.disturbance : 0)
    for (let j = 0; j < m; j++) {
      let delayed = input
      if (delay > 0) { delayed = buffer[head]!; buffer[head] = input; head = (head + 1) % delay }
      if (p.kind === 'fopdt') { x1 = a1 * x1 + p.gain * (1 - a1) * delayed; y = x1 }
      else if (p.kind === 'sopdt') {
        const held = p.gain * delayed
        x2 = a2 * x2 + (1 - a2) * held + coupling * (x1 - held)
        x1 = a1 * x1 + (1 - a1) * held
        y = p.t2 > 0 ? x2 : x1
      }
      else { x1 = p.t1 > 0 ? a1 * x1 + (1 - a1) * delayed : delayed; y += p.gain * x1 * h }
    }
  }
  const metrics = measure(loop, trace, saturated)
  if (metrics.unstable) issues.push({ level: 'error', kind: 'unstable', text: '闭环不稳定或持续振荡：减小 Kp、加大 Ti，或减小 Td' })
  else {
    if (c.ti === 0 && s.setpoint !== s.pv0 && metrics.steadyError > 0.02 * Math.abs(s.setpoint - s.pv0)) issues.push({ level: 'warn', kind: 'offset', text: `Ti = 0（纯比例）有静差 ${round(metrics.steadyError, 3)}${loop.unit ? ' ' + loop.unit : ''}` })
    else if (s.setpoint !== s.pv0 && metrics.settling === null) issues.push({ level: 'warn', kind: 'settle', text: '设定值阶跃后在仿真时间内没有稳定到 ±2% 以内' })
    if (metrics.overshoot > 20) issues.push({ level: 'warn', kind: 'overshoot', text: `超调 ${round(metrics.overshoot, 1)}% 偏大` })
  }
  if (metrics.saturated > 0.3) issues.push({ level: 'warn', kind: 'saturated', text: `输出有 ${round(metrics.saturated * 100, 0)}% 的时间处于限幅，执行机构能力不足或参数过猛` })
  return { trace, metrics, issues, substeps: m }
}

function measure(loop: PidLoop, tr: Trace, saturated: number): Metrics {
  const s = loop.scenario
  const n = tr.t.length
  const dsp = s.setpoint - s.pv0
  const end = s.disturbance !== 0 && s.disturbanceAt > s.stepAt && s.disturbanceAt < s.duration ? s.disturbanceAt : Infinity
  let rise: number | null = null, overshoot = 0, settling: number | null = null, steadyError = 0
  if (dsp !== 0) {
    let t10: number | null = null, t90: number | null = null, peak = -Infinity, lastOut = -1, lastIn = -1
    for (let k = 0; k < n; k++) {
      const t = tr.t[k]!
      if (t < s.stepAt - 1e-9 || t >= end - 1e-9) continue
      const r = (tr.pvTrue[k]! - s.pv0) / dsp
      if (t10 === null && r >= 0.1) t10 = t
      if (t90 === null && r >= 0.9) t90 = t
      peak = Math.max(peak, r)
      if (Math.abs(r - 1) > 0.02) lastOut = k
      lastIn = k
    }
    if (t10 !== null && t90 !== null) rise = t90 - t10
    overshoot = Math.max(0, peak - 1) * 100
    if (lastIn >= 0 && lastOut < lastIn) settling = (lastOut >= 0 ? tr.t[lastOut + 1]! : s.stepAt) - s.stepAt
    if (lastIn >= 0) steadyError = Math.abs(tr.pvTrue[lastIn]! - s.setpoint)
  }
  let disturbancePeak: number | null = null, recovery: number | null = null
  if (s.disturbance !== 0 && s.disturbanceAt < s.duration) {
    let peak = 0, peakAt = -1
    for (let k = 0; k < n; k++) if (tr.t[k]! >= s.disturbanceAt - 1e-9) {
      const dev = Math.abs(tr.pvTrue[k]! - tr.sp[k]!)
      if (dev > peak) { peak = dev; peakAt = k }
    }
    disturbancePeak = peak
    if (peakAt >= 0 && peak > 0) {
      let last = -1
      for (let k = peakAt; k < n; k++) if (Math.abs(tr.pvTrue[k]! - tr.sp[k]!) > peak * 0.1) last = k
      recovery = last < n - 1 ? tr.t[last + 1]! - s.disturbanceAt : null
    }
  }
  let iae = 0, uMax = -Infinity, uMin = Infinity
  for (let k = 0; k < n; k++) {
    const interval = Math.max(0, (tr.t[k + 1] ?? s.duration) - tr.t[k]!)
    iae += Math.abs(tr.sp[k]! - tr.pvTrue[k]!) * interval
    uMax = Math.max(uMax, tr.u[k]!); uMin = Math.min(uMin, tr.u[k]!)
  }
  // Growing or sustained oscillation: in the last quarter PV swings by more than 5% of the step and crosses its own
  // mid-line at least three times (a slow drift or a single late overshoot is not oscillation).
  const q = Math.floor(n / 4)
  const swing = (from: number, to: number) => { let lo = Infinity, hi = -Infinity; for (let k = from; k < to; k++) { lo = Math.min(lo, tr.pvTrue[k]!); hi = Math.max(hi, tr.pvTrue[k]!) } return { lo, hi, pp: hi - lo } }
  const scale = Math.max(Math.abs(dsp), Math.abs(s.disturbance * loop.process.gain), 1e-9)
  const last = swing(n - q, n)
  let crossings = 0
  if (q > 2) {
    const mid = (last.lo + last.hi) / 2, band = last.pp * 0.1
    let side = 0
    for (let k = n - q; k < n; k++) {
      const d = tr.pvTrue[k]! - mid
      const now = d > band ? 1 : d < -band ? -1 : 0
      if (now !== 0 && side !== 0 && now !== side) crossings++
      if (now !== 0) side = now
    }
  }
  const unstable = q > 2 && last.pp > 0.05 * scale && crossings >= 3
    || tr.pvTrue.some(v => !Number.isFinite(v) || Math.abs(v - s.pv0) > 1e6 * scale)
  return { rise, overshoot, settling, steadyError, disturbancePeak, recovery, iae, uMax: n ? uMax : 0, uMin: n ? uMin : 0, saturated: n ? saturated / n : 0, unstable }
}

// ---------- Tuning rules ----------

export interface Rule { key: string; label: string; gains: Gains; note: string }

/** Series PID (Kc, τI, τD) to the ideal form the block uses. */
const seriesToIdeal = (kc: number, ti: number, td: number): Gains => td > 0 ? { kp: kc * (1 + td / ti), ti: ti + td, td: ti * td / (ti + td) } : { kp: kc, ti, td: 0 }

export function rules(loop: PidLoop): Rule[] {
  const p = loop.process
  const k = p.gain
  if (k === 0) return []
  const out: Rule[] = []
  if (p.kind === 'integrating') {
    const l = Math.max(p.deadTime, 1e-6)
    const lam = loop.lambda > 0 ? loop.lambda : l
    out.push({ key: 'simc', label: p.t1 > 0 ? 'SIMC PID' : 'SIMC PI', gains: seriesToIdeal(1 / (k * (lam + l)), 4 * (lam + l), p.t1), note: `τc = ${round(lam, 3)} s` })
    // Lambda PI has no derivative to cancel the lag, so the lag counts as dead time.
    const le = Math.max(p.deadTime + p.t1, 1e-6), lame = loop.lambda > 0 ? loop.lambda : le
    out.push({ key: 'lambda', label: 'Lambda PI', gains: { kp: (2 * lame + le) / (k * (lame + le) ** 2), ti: 2 * lame + le, td: 0 }, note: `λ = ${round(lame, 3)} s，惯性计入滞后` })
    return out
  }
  // First-order equivalent by the SIMC half rule for second-order processes.
  const t = p.kind === 'sopdt' ? p.t1 + p.t2 / 2 : p.t1
  const l = Math.max(p.kind === 'sopdt' ? p.deadTime + p.t2 / 2 : p.deadTime, 1e-6)
  const lam = loop.lambda > 0 ? loop.lambda : l
  out.push({ key: 'zn-pi', label: 'Ziegler–Nichols PI', gains: { kp: 0.9 * t / (k * l), ti: 3.33 * l, td: 0 }, note: '阶跃响应法，响应快、超调大' })
  out.push({ key: 'zn-pid', label: 'Ziegler–Nichols PID', gains: { kp: 1.2 * t / (k * l), ti: 2 * l, td: 0.5 * l }, note: '阶跃响应法' })
  const r = l / t
  out.push({ key: 'cc', label: 'Cohen–Coon PID', gains: { kp: (1 / k) * (1 / r) * (4 / 3 + r / 4), ti: l * (32 + 6 * r) / (13 + 8 * r), td: 4 * l / (11 + 2 * r) }, note: '滞后较大时比 ZN 稳' })
  if (p.kind === 'sopdt') {
    // SIMC keeps the real dead time for second-order processes; the derivative cancels T2.
    const lt = Math.max(p.deadTime, 1e-6), tc = loop.lambda > 0 ? loop.lambda : lt
    out.push({ key: 'simc', label: 'SIMC PID', gains: seriesToIdeal(p.t1 / (k * (tc + lt)), Math.min(p.t1, 4 * (tc + lt)), p.t2), note: `τc = ${round(tc, 3)} s，兼顾设定值和扰动` })
  } else {
    out.push({ key: 'simc', label: 'SIMC PI', gains: { kp: t / (k * (lam + l)), ti: Math.min(t, 4 * (lam + l)), td: 0 }, note: `τc = ${round(lam, 3)} s，兼顾设定值和扰动` })
  }
  out.push({ key: 'lambda', label: 'Lambda PI', gains: { kp: t / (k * (lam + l)), ti: t, td: 0 }, note: `λ = ${round(lam, 3)} s，无超调、抗扰较慢` })
  return out
}

// ---------- Identification ----------

export interface Identified { gain: number; t1: number; deadTime: number; pv0: number; pvEnd: number; warnings: string[] }

/** Parse two columns (time, PV) separated by comma, tab, semicolon or spaces; skips header lines. */
export function parseSeries(text: string): { t: number; pv: number }[] {
  const rows: { t: number; pv: number }[] = []
  for (const line of text.split(/\r?\n/)) {
    const cells = line.trim().split(/[,;\t ]+/).filter(Boolean)
    if (cells.length < 2) continue
    const t = Number(cells[0]), pv = Number(cells[1])
    if (Number.isFinite(t) && Number.isFinite(pv)) rows.push({ t, pv })
  }
  return rows.sort((a, b) => a.t - b.t)
}

/** Two-point (Smith) FOPDT fit of an open-loop step test. */
export function identify(rows: { t: number; pv: number }[], stepAt: number, du: number): Identified | { error: string } {
  if (rows.length < 10) return { error: '数据少于 10 行' }
  if (du === 0) return { error: '输出变化量不能为 0' }
  const before = rows.filter(r => r.t <= stepAt)
  const pv0 = before.length ? before.reduce((s, r) => s + r.pv, 0) / before.length : rows[0]!.pv
  const tail = rows.slice(Math.floor(rows.length * 0.9))
  const pvEnd = tail.reduce((s, r) => s + r.pv, 0) / tail.length
  const dy = pvEnd - pv0
  if (Math.abs(dy) < 1e-12) return { error: 'PV 没有明显变化' }
  const cross = (f: number) => rows.find(r => r.t >= stepAt && (r.pv - pv0) / dy >= f)?.t
  const t28 = cross(0.283), t63 = cross(0.632)
  if (t28 === undefined || t63 === undefined) return { error: 'PV 没有达到变化量的 63%，试验时间不够' }
  const t1 = 1.5 * (t63 - t28)
  const deadTime = Math.max(0, t63 - t1 - stepAt)
  const warnings: string[] = []
  const last = rows[rows.length - 1]!, mid = tail[0]!
  const slope = last.t > mid.t ? (last.pv - mid.pv) / (last.t - mid.t) : 0
  if (Math.abs(slope * (last.t - stepAt)) > 0.1 * Math.abs(dy)) warnings.push('末段 PV 仍在明显变化：可能没到稳态，或是积分对象')
  if (t1 <= 0) warnings.push('时间常数接近 0，数据分辨率可能不够')
  return { gain: dy / du, t1, deadTime, pv0, pvEnd, warnings }
}

// ---------- Export ----------

export type ExportFormat = 'siemens_scl' | 'codesys_st' | 'params_md' | 'trace_csv'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'params_md', label: '参数对照表', vendor: 'PID_Compact / CONT_C / CODESYS' },
  { key: 'siemens_scl', label: 'SCL PID 功能块', vendor: '西门子博途' },
  { key: 'codesys_st', label: 'ST PID 功能块', vendor: 'CODESYS 等 IEC 平台' },
  { key: 'trace_csv', label: '仿真曲线 CSV', vendor: 'Excel' },
]
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
export const blockIdentifier = (name: string) => IDENT.test(name.trim()) ? name.trim() : 'FB_PID'
const fileName = (name: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || 'PID'
const real = (v: number) => { const s = String(Number(v.toPrecision(7))); return /[.eE]/.test(s) ? (s.includes('e') && !s.includes('.') ? s.replace('e', '.0e') : s) : s + '.0' }
const ms = (s: number) => `T#${Math.round(s * 1000)}MS`

export function generate(loop: PidLoop, format: ExportFormat): { filename: string; content: string; help: string } {
  const c = loop.controller
  if (format === 'trace_csv') {
    const sim = simulate(loop)
    const unit = loop.unit ? ` ${loop.unit}` : ''
    const rows = [[`时间 s`, `设定值${unit}`, `PV${unit}`, `PV 无噪声${unit}`, '输出 %'].join(',')]
    sim.trace.t.forEach((t, i) => rows.push([round(t, 6), round(sim.trace.sp[i]!, 6), round(sim.trace.pv[i]!, 6), round(sim.trace.pvTrue[i]!, 6), round(sim.trace.u[i]!, 6)].join(',')))
    return { filename: fileName(loop.name) + '_仿真.csv', content: rows.join('\r\n') + '\r\n', help: '' }
  }
  if (format === 'params_md') {
    const span = loop.pvSpan > 0 ? loop.pvSpan : 100
    const tf = c.td > 0 ? c.td / c.n : 0
    const lines = [
      `# ${loop.name}：PID 参数`, '', loop.description, '',
      `Kp = ${round(c.kp, 6)} %/${loop.unit || 'PV'}，Ti = ${round(c.ti, 6)} s，Td = ${round(c.td, 6)} s，微分滤波 N = ${c.n}（Tf = ${round(tf, 6)} s），设定值权重 b = ${c.b}，微分作用于${c.dOnPv ? ' PV' : '偏差'}，控制周期 ${c.ts} s，输出 ${c.outMin}–${c.outMax} %。`, '',
      '## 博途 PID_Compact', '', '| 参数 | 值 |', '| --- | --- |',
      `| Retain.CtrlParams.Gain | ${round(c.kp, 6)} |`, `| Retain.CtrlParams.Ti | ${round(c.ti, 6)} |`, `| Retain.CtrlParams.Td | ${round(c.td, 6)} |`,
      `| Retain.CtrlParams.TdFiltRatio | ${round(1 / c.n, 6)} |`, `| Retain.CtrlParams.PWeighting | ${c.b} |`, `| Retain.CtrlParams.DWeighting | ${c.dOnPv ? 0 : 1} |`,
      `| Retain.CtrlParams.Cycle | ${c.ts} |`, `| Config.OutputUpperLimit / OutputLowerLimit | ${c.outMax} / ${c.outMin} |`, '',
      'PID_Compact 的输入按工程量、输出按 %，增益单位与这里相同。Ti = 0 在 PID_Compact 中表示关闭积分。', '',
      '## 博途 CONT_C（FB41）', '', '| 参数 | 值 |', '| --- | --- |',
      `| GAIN | ${round(c.kp * span / 100, 6)} |`, `| TI | ${ms(c.ti)} |`, `| TD | ${ms(c.td)} |`, `| TM_LAG | ${ms(tf)} |`, `| CYCLE | ${ms(c.ts)} |`,
      `| LMN_HLM / LMN_LLM | ${c.outMax} / ${c.outMin} |`, '',
      `CONT_C 的 PV 按 0–100% 规格化（PV_IN 或 PV_PER 换算），GAIN = Kp × 量程 / 100，量程 ${span} ${loop.unit}。CONT_C 微分作用于偏差、没有设定值权重。`, '',
      '## CODESYS PID（Util 库）', '', '| 参数 | 值 |', '| --- | --- |',
      `| KP | ${round(c.kp, 6)} |`, `| TN | ${round(c.ti, 6)} |`, `| TV | ${round(c.td, 6)} |`, `| Y_MAX / Y_MIN | ${c.outMax} / ${c.outMin} |`, '',
      'CODESYS Util 的 PID 无微分滤波，按调用间隔计算，须在固定周期任务里调用。', '',
      '由 HMI Studio PID 调参生成。参数基于对象模型仿真，现场投用时先用较小增益试运行。', '',
    ]
    return { filename: fileName(loop.name) + '_PID参数.md', content: lines.join('\r\n'), help: '' }
  }
  const scl = format === 'siemens_scl'
  const block = blockIdentifier(loop.blockName)
  const v = (name: string) => scl ? '#' + name : name
  const lines: string[] = []
  const decl = (name: string, type: string, init: string | null, note: string) => {
    const t = scl ? type : type.toUpperCase()
    const value = init === null ? '' : ` := ${init}`
    return scl ? `      ${name} : ${t}${value};   // ${note}` : `    ${name} : ${t}${value}; (* ${note} *)`
  }
  const section = (k: string) => lines.push(scl ? `   ${k}` : k)
  const endVar = () => lines.push(scl ? '   END_VAR' : 'END_VAR')
  if (scl) lines.push(`FUNCTION_BLOCK "${block}"`, `TITLE = '${loop.name.replace(/'/g, '')}'`, `{ S7_Optimized_Access := 'TRUE' }`, 'VERSION : 0.1',
    `// ${loop.name}：在循环中断 OB（周期 = Cycle）中调用。由 HMI Studio PID 调参生成，算法与仿真一致。`)
  else lines.push(`(* ${loop.name}：在固定周期任务（周期 = Cycle）中调用。由 HMI Studio PID 调参生成，算法与仿真一致。 *)`, `FUNCTION_BLOCK ${block}`)
  section('VAR_INPUT')
  lines.push(decl('Enable', 'Bool', null, 'TRUE 时自动调节'), decl('Manual', 'Bool', null, 'TRUE 时输出 = ManualValue'),
    decl('ManualValue', 'Real', null, '手动输出 %'), decl('Setpoint', 'Real', null, `设定值 ${loop.unit}`), decl('Input', 'Real', null, `过程值 ${loop.unit}`),
    decl('Kp', 'Real', real(c.kp), `比例增益 %/${loop.unit || 'PV'}`), decl('Ti', 'Real', real(c.ti), '积分时间 s，0 = 无积分'),
    decl('Td', 'Real', real(c.td), '微分时间 s'), decl('DFilter', 'Real', real(c.n), '微分滤波系数 N，Tf = Td / N'),
    decl('SpWeight', 'Real', real(c.b), '比例作用的设定值权重 b'), decl('DOnPv', 'Bool', c.dOnPv ? 'TRUE' : 'FALSE', 'TRUE 时微分只作用于 PV'),
    decl('OutMin', 'Real', real(c.outMin), '输出下限 %'), decl('OutMax', 'Real', real(c.outMax), '输出上限 %'), decl('Cycle', 'Real', real(c.ts), '调用周期 s'))
  endVar()
  section('VAR_OUTPUT')
  lines.push(decl('Output', 'Real', null, '输出 %'), decl('Saturated', 'Bool', null, '输出在限幅'))
  endVar()
  section('VAR')
  lines.push(decl('IPart', 'Real', null, '积分项'), decl('DPart', 'Real', null, '微分项'), decl('XPrev', 'Real', null, '上次微分输入'), decl('Active', 'Bool', null, '上周期处于自动'))
  endVar()
  section('VAR_TEMP')
  lines.push(decl('E', 'Real', null, '偏差'), decl('P', 'Real', null, '比例项'), decl('X', 'Real', null, '微分输入'), decl('INext', 'Real', null, '本周期积分'),
    decl('Tf', 'Real', null, '微分滤波时间'), decl('U', 'Real', null, '未限幅输出'))
  endVar()
  if (scl) lines.push('', 'BEGIN')
  const i = scl ? '   ' : ''
  const cm = (text: string) => scl ? `${i}// ${text}` : `${i}(* ${text} *)`
  lines.push(
    `${i}${v('E')} := ${v('Setpoint')} - ${v('Input')};`,
    `${i}${v('P')} := ${v('Kp')} * (${v('SpWeight')} * ${v('Setpoint')} - ${v('Input')});`,
    `${i}IF ${v('DOnPv')} THEN ${v('X')} := -${v('Input')}; ELSE ${v('X')} := ${v('E')}; END_IF;`,
    cm('手动或停止：输出跟随，积分项预置，切回自动时无扰'),
    `${i}IF ${v('Manual')} OR NOT ${v('Enable')} THEN`,
    `${i}   IF ${v('Manual')} THEN ${v('Output')} := ${v('ManualValue')}; END_IF;`,
    `${i}   ${v('Output')} := LIMIT(MN := ${v('OutMin')}, IN := ${v('Output')}, MX := ${v('OutMax')});`,
    `${i}   ${v('IPart')} := ${v('Output')} - ${v('P')};`,
    `${i}   ${v('DPart')} := 0.0;`,
    `${i}   ${v('XPrev')} := ${v('X')};`,
    `${i}   ${v('Active')} := FALSE;`,
    `${i}   ${v('Saturated')} := FALSE;`,
    `${i}   RETURN;`,
    `${i}END_IF;`,
    `${i}IF NOT ${v('Active')} THEN ${v('XPrev')} := ${v('X')}; ${v('Active')} := TRUE; END_IF;`,
    cm('微分：一阶滤波的后向差分'),
    `${i}IF ${v('Td')} > 0.0 AND ${v('DFilter')} > 0.0 THEN`,
    `${i}   ${v('Tf')} := ${v('Td')} / ${v('DFilter')};`,
    `${i}   ${v('DPart')} := ${v('Tf')} / (${v('Tf')} + ${v('Cycle')}) * ${v('DPart')} + ${v('Kp')} * ${v('Td')} / (${v('Tf')} + ${v('Cycle')}) * (${v('X')} - ${v('XPrev')});`,
    `${i}ELSE`,
    `${i}   ${v('DPart')} := 0.0;`,
    `${i}END_IF;`,
    cm('积分：输出饱和且积分继续同向时本周期不积分'),
    `${i}IF ${v('Ti')} > 0.0 THEN ${v('INext')} := ${v('IPart')} + ${v('Kp')} * ${v('Cycle')} / ${v('Ti')} * ${v('E')}; ELSE ${v('INext')} := ${v('IPart')}; END_IF;`,
    `${i}${v('U')} := ${v('P')} + ${v('INext')} + ${v('DPart')};`,
    `${i}IF (${v('U')} > ${v('OutMax')} AND ${v('INext')} > ${v('IPart')}) OR (${v('U')} < ${v('OutMin')} AND ${v('INext')} < ${v('IPart')}) THEN`,
    `${i}   ${v('INext')} := ${v('IPart')};`,
    `${i}   ${v('U')} := ${v('P')} + ${v('INext')} + ${v('DPart')};`,
    `${i}END_IF;`,
    `${i}${v('Output')} := LIMIT(MN := ${v('OutMin')}, IN := ${v('U')}, MX := ${v('OutMax')});`,
    `${i}${v('Saturated')} := ${v('Output')} <> ${v('U')};`,
    `${i}${v('IPart')} := ${v('INext')};`,
    `${i}${v('XPrev')} := ${v('X')};`,
    '', 'END_FUNCTION_BLOCK')
  return {
    filename: block + (scl ? '.scl' : '.st'), content: lines.join('\r\n') + '\r\n',
    help: scl ? `在博途中“添加新的外部源文件”导入后“从源生成块”，在周期 ${c.ts} s 的循环中断 OB 中调用，Cycle 与 OB 周期一致。`
      : `CODESYS 中新建功能块后粘贴，在周期 ${c.ts} s 的任务中调用。`,
  }
}

// ---------- Templates ----------

const make = (patch: Partial<PidLoop> & { process: Process; scenario: Scenario }, pick: string, controller: Partial<Controller> = {}): PidLoop => {
  const loop: PidLoop = { name: '', description: '', unit: '', pvSpan: 100, blockName: 'FB_PID', controller: { ...defaultController, ...controller }, lambda: 0, reference: null, ...patch }
  const rule = rules(loop).find(r => r.key === pick)
  if (rule) loop.controller = { ...loop.controller, ...roundGains(rule.gains) }
  return loop
}
export const roundGains = (g: Gains): Gains => ({ kp: Number(g.kp.toPrecision(4)), ti: Number(g.ti.toPrecision(4)), td: Number(g.td.toPrecision(4)) })

export const templates: { key: string; title: string; hint: string; loop: PidLoop }[] = [
  {
    key: 'oven', title: '加热炉温度', hint: '一阶 + 滞后，K 1.5 °C/%，T 300 s，L 40 s',
    loop: make({ name: '加热炉温度', description: '电加热炉，加热功率 0–100%，25 °C 升到 80 °C，20 min 时炉门打开相当于 −15% 加热。', unit: '°C', pvSpan: 200, blockName: 'FB_PID_Oven',
      process: { kind: 'fopdt', gain: 1.5, t1: 300, t2: 0, deadTime: 40 },
      scenario: { pv0: 25, u0: 0, setpoint: 80, stepAt: 10, disturbance: -15, disturbanceAt: 1500, noise: 0.1, duration: 2400 } }, 'zn-pid', { ts: 1, n: 10 }),
  },
  {
    key: 'flow', title: '管道流量', hint: '一阶 + 滞后，T 2 s，L 0.5 s，调节阀',
    loop: make({ name: '管道流量', description: '调节阀控制流量，工作点开度 40%，阀前压力波动相当于 +8% 开度。', unit: 'm³/h', pvSpan: 50, blockName: 'FB_PID_Flow',
      process: { kind: 'fopdt', gain: 0.6, t1: 2, t2: 0, deadTime: 0.5 },
      scenario: { pv0: 24, u0: 40, setpoint: 30, stepAt: 1, disturbance: 8, disturbanceAt: 20, noise: 0.15, duration: 40 } }, 'simc', { ts: 0.1, n: 10 }),
  },
  {
    key: 'level', title: '水箱液位', hint: '积分 + 滞后，出口流量变化作扰动',
    loop: make({ name: '水箱液位', description: '进水阀控制液位，出水量平衡在进水阀 50% 开度；200 s 时出水增加，相当于 −10% 进水。', unit: '%', pvSpan: 100, blockName: 'FB_PID_Level',
      process: { kind: 'integrating', gain: 0.02, t1: 4, t2: 0, deadTime: 3 },
      scenario: { pv0: 40, u0: 50, setpoint: 60, stepAt: 5, disturbance: -10, disturbanceAt: 300, noise: 0.05, duration: 600 } }, 'simc', { ts: 0.5, n: 10 }),
  },
  {
    key: 'speed', title: '电机转速', hint: '二阶 + 滞后，T1 1.2 s，T2 0.3 s',
    loop: make({ name: '电机转速', description: '变频器 + 皮带输送机，按速度给定 0–100% 控制转速，负载突增。', unit: 'rpm', pvSpan: 1500, blockName: 'FB_PID_Speed',
      process: { kind: 'sopdt', gain: 15, t1: 1.2, t2: 0.3, deadTime: 0.1 },
      scenario: { pv0: 600, u0: 40, setpoint: 900, stepAt: 0.5, disturbance: -6, disturbanceAt: 8, noise: 2, duration: 15 } }, 'simc', { ts: 0.02, n: 10 }),
  },
]
