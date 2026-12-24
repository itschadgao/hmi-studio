/**
 * How a cam runs on real axes: start positions, absolute or relative coupling, offsets and scaling, and the
 * tappets (cam switches) that follow the master. Offsets and scaling are defined as in CODESYS SoftMotion:
 *   phase = masterScale · master + phaseOffset,   slave = slaveScale · cam(phase) + slaveOffset
 * Siemens and Beckhoff divide by the master scaling, and Siemens subtracts the offset; see `platformValues`.
 * hmi/backend/cam_engine.py keeps the same rules; hmi/tests/cam_coupling_reference.json checks both copies.
 */
import {
  diagnose, evaluate, masterSpeed, round, scaling, unitFor, unitText,
  type CamCoupling, type CamProfile, type CamTappet, type Diagnosis, type DiagnosisLevel,
} from './engine.ts'

export const MAX_TAPPETS = 32
/** Shorter windows can fall between two PLC cycles. */
export const SHORT_TAPPET_MS = 4
const eps = 1e-9

export const defaultCoupling: CamCoupling = {
  masterMode: 'absolute', slaveMode: 'absolute', periodic: true, masterStart: 0, slaveStart: 0,
  phaseOffset: 0, slaveOffset: 0, masterScale: 1, slaveScale: 1,
}
export const couplingOf = (p: CamProfile): CamCoupling => p.coupling ?? defaultCoupling
export const mod = (value: number, cycle: number) => {
  const rest = value - Math.floor(value / cycle) * cycle
  return cycle - rest < cycle * eps ? 0 : rest
}

/** Cam phase before it is folded into one cycle. */
export function rawPhase(p: CamProfile, master: number): number {
  const c = couplingOf(p)
  return c.masterScale * (master - (c.masterMode === 'relative' ? c.masterStart : 0)) + c.phaseOffset
}

export interface CoupledState {
  /** waiting: not coupled yet. done: a single run has reached the end of the cam. */
  state: 'waiting' | 'running' | 'done'
  phase: number; turn: number; s: number; v: number; a: number; tappets: boolean[]
}
const turnOf = (u: number, cycle: number) => Math.floor(u / cycle + eps)

export function coupled(p: CamProfile, master: number): CoupledState {
  const c = couplingOf(p), start = rawPhase(p, c.masterStart), u = rawPhase(p, master)
  const off = (p.tappets ?? []).map(() => false)
  if (master < c.masterStart || (!c.periodic && (start < -eps || start >= p.cycle))) {
    return { state: 'waiting', phase: c.periodic ? mod(u, p.cycle) : Math.min(p.cycle, Math.max(0, u)), turn: 0, s: c.slaveStart, v: 0, a: 0, tappets: off }
  }
  const turn = c.periodic ? turnOf(u, p.cycle) - turnOf(start, p.cycle) : 0
  const done = !c.periodic && u >= p.cycle
  const phase = c.periodic ? mod(u, p.cycle) : Math.min(p.cycle, Math.max(0, u))
  const at = evaluate(p, phase)
  const rise = p.points.at(-1)!.y - p.points[0]!.y
  const base = c.slaveMode === 'relative' ? c.slaveStart + turn * c.slaveScale * rise : 0
  return {
    state: done ? 'done' : 'running', phase, turn, s: base + c.slaveScale * at.s + c.slaveOffset,
    v: done ? 0 : c.slaveScale * c.masterScale * at.v, a: done ? 0 : c.slaveScale * c.masterScale ** 2 * at.a,
    tappets: (p.tappets ?? []).map(t => tappetSpans(p, t, master, master).length > 0),
  }
}

// ---------------------------------------------------------------- tappets

/** The window of a tappet in cam phase at the rated speed, with the lead times taken off. `span` ≤ 0 never switches on. */
export function tappetWindow(p: CamProfile, t: CamTappet) {
  const perMs = masterSpeed(p) * scaling(p).master / 1000
  const width = t.off - t.on
  const nominal = Math.abs(Math.abs(width) - p.cycle) < eps ? p.cycle : width < 0 ? width + p.cycle : width
  const span = t.mode === 'time' ? t.duration * perMs : nominal + (t.leadOn - t.leadOff) * perMs
  return { on: t.on - t.leadOn * perMs, span, ms: perMs > 0 ? span / perMs : 0 }
}

/** Master positions between `from` and `to` where the tappet is on. */
export function tappetSpans(p: CamProfile, t: CamTappet, from: number, to: number): { from: number; to: number }[] {
  const c = couplingOf(p), { on, span } = tappetWindow(p, t)
  const first = rawPhase(p, c.masterStart)
  if (span <= 0 || to < c.masterStart || (!c.periodic && (first < -eps || first >= p.cycle))) return []
  const toMaster = (u: number) => (u - rawPhase(p, 0)) / c.masterScale
  const low = Math.max(from, c.masterStart)
  if (c.periodic && t.mode === 'phase' && span >= p.cycle) return [{ from: low, to }]
  const result: { from: number; to: number }[] = []
  const u0 = rawPhase(p, low), u1 = rawPhase(p, to)
  const n0 = c.periodic ? Math.floor((u0 - on - span) / p.cycle) : 0, n1 = c.periodic ? Math.floor((u1 - on) / p.cycle + eps) : 0
  for (let n = n0; n <= n1; n++) {
    const begin = on + n * p.cycle, end = begin + span
    // A timed pulse starts when the master passes its position, so coupling in the middle does not start it.
    if (t.mode === 'time' && begin < first - eps) continue
    if (end <= u0 + eps || begin > u1 + eps) continue
    result.push({ from: Math.max(low, toMaster(begin)), to: Math.min(to, toMaster(end)) })
  }
  return result
}

/** On or off at a phase of the plain cam, for the disc simulation. */
export function tappetAt(p: CamProfile, t: CamTappet, phase: number): boolean {
  const { on, span } = tappetWindow(p, t)
  return span > 0 && (span >= p.cycle || mod(phase - on, p.cycle) < span)
}

// ---------------------------------------------------------------- checks

/** Where the slave has to stand when it is coupled, and how fast the cam moves there. */
export function couplingStart(p: CamProfile) {
  const c = couplingOf(p), u = rawPhase(p, c.masterStart)
  const valid = c.periodic || (u >= -eps && u < p.cycle)
  const phase = c.periodic ? mod(u, p.cycle) : Math.min(p.cycle, Math.max(0, u))
  const at = evaluate(p, phase), next = evaluate(p, phase + p.cycle * 1e-7)
  const target = c.slaveScale * at.s + c.slaveOffset + (c.slaveMode === 'relative' ? c.slaveStart : 0)
  return { valid, phase, target, jump: target - c.slaveStart, v: c.slaveScale * c.masterScale * next.v }
}

/** The curve diagnosis plus the coupling and tappet settings. */
export function check(p: CamProfile): Diagnosis {
  const issues: Diagnosis['issues'] = [...diagnose(p).issues]
  const su = unitText[p.unit]
  if (p.coupling) {
    const c = p.coupling, start = couplingStart(p)
    if (!start.valid) issues.push({ kind: 'setup', message: `单次运行时，耦合点的相位 ${round(rawPhase(p, c.masterStart), 2)}° 不在曲线范围 0 至 ${round(p.cycle, 1)}° 内，凸轮不会启动。请调整主轴起始位置或相位偏移。` })
    else {
      if (Math.abs(start.jump) > 0.05) issues.push({ kind: 'rigid', message: `耦合瞬间从轴要从 ${round(c.slaveStart, 2)} 跳到 ${round(start.target, 2)} ${su}（相位 ${round(start.phase, 1)}°）。${c.slaveMode === 'absolute' ? '请先把从轴移到目标位置，或改用相对耦合。' : '相对耦合时，起始相位的曲线位置加从轴偏移应为 0。'}` })
      if (Math.abs(start.v) > 0.1) issues.push({ kind: 'notice', message: `耦合点的从轴速度为 ${round(start.v, 1)} ${unitFor(p, 'velocity')}。主轴运行中耦合会有冲击，请在驻留段耦合，或使用斜坡耦入（ramp_in）。` })
      if (c.periodic && c.slaveMode === 'relative' && (Math.abs(c.slaveOffset) > 0.05 || Math.abs(c.slaveScale * p.points[0]!.y) > 0.05)) {
        issues.push({ kind: 'notice', message: '相对循环时，从轴偏移和曲线起点最好都为 0。不为 0 时各平台逐周期累加的方式不同，请在控制器上核对。' })
      }
    }
  }
  const tappets = p.tappets ?? [], periodic = couplingOf(p).periodic
  tappets.forEach((t, i) => {
    const at = `挺杆 ${i + 1}${t.name ? `「${t.name}」` : ''}`, { on, span, ms } = tappetWindow(p, t)
    if (span <= eps) issues.push({ kind: 'setup', message: `${at}在当前转速下不会接通，请检查接通、断开相位和提前时间。` })
    else if (span >= p.cycle - eps) issues.push({ kind: t.mode === 'time' ? 'setup' : 'notice', message: `${at}在当前转速下一直接通，不会断开。` })
    else if (ms < SHORT_TAPPET_MS) issues.push({ kind: 'notice', message: `${at}只接通 ${round(ms, 2)} ms，可能短于 PLC 任务周期而漏掉。` })
    if (!periodic && (on < -eps || (t.mode === 'phase' && t.off < t.on))) issues.push({ kind: 'setup', message: `${at}的接通区跨过 0°，单次运行时不完整。` })
    for (let k = 0; k < i; k++) {
      const other = tappets[k]!, w = tappetWindow(p, other)
      if (other.track === t.track && span > 0 && w.span > 0 && (mod(on - w.on, p.cycle) < w.span - eps || mod(w.on - on, p.cycle) < span - eps)) {
        issues.push({ kind: 'notice', message: `${at}与挺杆 ${k + 1} 同在轨道 ${t.track}，接通区重叠，输出会连成一段。` })
      }
    }
  })
  return { level: levelOf(issues), issues }
}

function levelOf(issues: Diagnosis['issues']): DiagnosisLevel {
  const has = (...kinds: string[]) => issues.some(i => kinds.includes(i.kind))
  return has('error', 'rigid') ? 'rigid' : has('setup') ? 'setup' : has('soft') ? 'soft' : has('notice') ? 'notice' : 'ok'
}

// ---------------------------------------------------------------- platforms

/** MC_CamIn inputs of each platform for this coupling, from the formulas in the vendor manuals. */
export function platformValues(p: CamProfile) {
  const c = couplingOf(p), relM = c.masterMode === 'relative', relS = c.slaveMode === 'relative'
  const shift = c.phaseOffset / c.masterScale, clean = (v: number) => round(v, 6) + 0
  return {
    /** phase = MasterScaling · master + MasterOffset */
    codesys: { masterOffset: clean(c.phaseOffset), masterScaling: clean(c.masterScale), slaveOffset: clean(c.slaveOffset), slaveScaling: clean(c.slaveScale),
      periodic: c.periodic, masterAbsolute: !relM, slaveAbsolute: !relS, startMode: relS ? 'relative' : 'absolute' },
    /** phase = (master − MasterOffset) / MasterScaling. There is no relative mode, so the coupling positions go into the offsets. */
    siemens: { masterOffset: clean((relM ? c.masterStart : 0) - shift), masterScaling: clean(1 / c.masterScale),
      slaveOffset: clean((relS ? c.slaveStart : 0) + c.slaveOffset), slaveScaling: clean(c.slaveScale), applicationMode: !c.periodic ? 0 : relS ? 2 : 1 },
    /** phase = (master + MasterOffset) / MasterScaling */
    beckhoff: { masterOffset: clean(shift), masterScaling: clean(1 / c.masterScale), slaveOffset: clean(c.slaveOffset), slaveScaling: clean(c.slaveScale),
      startMode: relM ? (relS ? 'MC_STARTMODE_RELATIVE' : 'MC_STARTMODE_MASTERREL_SLAVEABS') : relS ? 'MC_STARTMODE_MASTERABS_SLAVEREL' : 'MC_STARTMODE_ABSOLUTE' },
  }
}
