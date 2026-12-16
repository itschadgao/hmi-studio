/**
 * Electronic cam engine, ported from PLC Studio's cam curve editor (凸轮曲线编辑器/app.js).
 *
 * Motion laws follow VDI 2143 and return analytical derivatives, so velocity, acceleration
 * and jerk carry no finite-difference error. Everything here is pure: the page renders it,
 * the backend only stores profiles and writes the generated texts.
 */

export type CurveLaw = 'quintic' | 'poly7' | 'cycloidal' | 'modified_sine' | 'modified_trapezoid'
  | 'harmonic' | 'cubic' | 'parabolic' | 'linear' | 'dwell'
export type SlaveUnit = 'mm' | 'deg' | 'pulse'
export type MechType = 'screw' | 'direct'
export type CamView = 'position' | 'velocity' | 'acceleration' | 'jerk'

export interface CamPoint { x: number; y: number; curve: CurveLaw | null }
export interface CamProfile {
  name: string
  cycle: number
  unit: SlaveUnit
  rpm: number
  sampleCount: number
  vLimit: number
  aLimit: number
  mechType: MechType
  pulsePerUnit?: number | null
  screwLead: number
  loadMass: number
  description?: string
  points: CamPoint[]
}
export interface CamState { s: number; v: number; a: number; j: number }

/** Continuity class: c0 has a velocity step at its ends, c1 an acceleration step, c2/c3 neither. */
export type Continuity = 'c0' | 'c1' | 'c2' | 'c3' | 'hold'
export const curveMeta: Record<CurveLaw, { name: string; tag: string; desc: string; continuity: Continuity }> = {
  quintic: { name: '五次多项式', tag: 'C2 无刚性 / 柔性冲击', desc: '速度与加速度连续，伺服首选', continuity: 'c2' },
  poly7: { name: '七次多项式', tag: 'C3 跃度连续', desc: '跃度连续，高速超平滑', continuity: 'c3' },
  cycloidal: { name: '摆线', tag: 'C2 无冲击', desc: '经典正弦加速度，通用推荐', continuity: 'c2' },
  modified_sine: { name: '修正正弦 MS', tag: 'C2 低峰值加速度', desc: 'VDI 2143，高速轻载包装机械', continuity: 'c2' },
  modified_trapezoid: { name: '修正梯形 MT', tag: 'C2 极低加速度', desc: 'VDI 2143，刚性重载机构', continuity: 'c2' },
  harmonic: { name: '简谐', tag: 'C1 有柔性冲击', desc: '余弦加速度，端点加速度跳变', continuity: 'c1' },
  cubic: { name: '三次多项式', tag: 'C1 速度连续', desc: '端点加速度突变', continuity: 'c1' },
  parabolic: { name: '等加速度抛物线', tag: 'C1 中点突变', desc: '理论加速度最小，中点有冲击', continuity: 'c1' },
  linear: { name: '直线（等速）', tag: 'C0 有刚性冲击', desc: '旋切、追剪、贴标同步区', continuity: 'c0' },
  dwell: { name: '驻留', tag: '静止', desc: '保持当前位置不变', continuity: 'hold' },
}
export const curveOrder = Object.keys(curveMeta) as CurveLaw[]

export const viewMeta: Record<CamView, { title: string; label: string; short: string }> = {
  position: { title: '从轴位移', label: '位移', short: 'S' },
  velocity: { title: '从轴速度', label: '速度', short: 'V' },
  acceleration: { title: '从轴加速度', label: '加速度', short: 'A' },
  jerk: { title: '从轴跃度', label: '跃度', short: 'J' },
}
export const unitText: Record<SlaveUnit, string> = { mm: 'mm', deg: '°', pulse: 'pulse' }

export const MAX_POINTS = 40

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const round = (value: number, digits = 3) => { const f = 10 ** digits; return Math.round(value * f) / f }
const finite = (value: unknown, fallback: number) => { const n = Number(value); return Number.isFinite(n) ? n : fallback }

/** Normalized law on t ∈ [0, 1]: returns [s, s', s'', s'''] with s(0) = 0 and s(1) = 1. */
export function evalLaw(type: CurveLaw, t: number): [number, number, number, number] {
  t = clamp(t, 0, 1)
  const PI = Math.PI
  const PI2 = 2 * PI
  switch (type) {
    case 'linear': return [t, 1, 0, 0]
    case 'dwell': return [0, 0, 0, 0]
    case 'cubic': {
      const t2 = t * t
      return [3 * t2 - 2 * t * t2, 6 * t - 6 * t2, 6 - 12 * t, -12]
    }
    case 'parabolic': {
      if (t <= 0.5) return [2 * t * t, 4 * t, 4, 0]
      const u = 1 - t
      return [1 - 2 * u * u, 4 * u, -4, 0]
    }
    case 'harmonic': {
      const angle = PI * t
      const sine = t === 1 ? 0 : Math.sin(angle)
      return [(1 - Math.cos(angle)) / 2, (PI / 2) * sine, ((PI * PI) / 2) * Math.cos(angle), -((PI ** 3) / 2) * sine]
    }
    case 'cycloidal': {
      const angle = PI2 * t
      const sine = t === 1 ? 0 : Math.sin(angle)
      return [t - sine / PI2, 1 - Math.cos(angle), PI2 * sine, PI2 * PI2 * Math.cos(angle)]
    }
    case 'poly7': {
      const t2 = t * t, t3 = t2 * t, t4 = t3 * t, t5 = t4 * t, t6 = t5 * t, t7 = t6 * t
      return [
        35 * t4 - 84 * t5 + 70 * t6 - 20 * t7,
        140 * t3 - 420 * t4 + 420 * t5 - 140 * t6,
        420 * t2 - 1680 * t3 + 2100 * t4 - 840 * t5,
        840 * t - 5040 * t2 + 8400 * t3 - 4200 * t4,
      ]
    }
    case 'modified_sine': {
      const C = 4 + PI
      if (t === 1) return [1, 0, 0, (16 * PI ** 3) / C]
      const peak = (4 * PI * PI) / C
      if (t <= 0.125) {
        const angle = 4 * PI * t
        return [(PI * t - 0.25 * Math.sin(angle)) / C, (PI * (1 - Math.cos(angle))) / C, peak * Math.sin(angle), ((16 * PI ** 3) / C) * Math.cos(angle)]
      }
      if (t <= 0.875) {
        const tau = t - 0.125
        const beta = ((4 * PI) / 3) * tau
        const s1 = (PI - 2) / (8 * C)
        return [s1 + (PI * tau - 2.25 * (Math.cos(beta) - 1)) / C, (PI + 3 * PI * Math.sin(beta)) / C,
          peak * Math.cos(beta), -((16 * PI ** 3) / (3 * C)) * Math.sin(beta)]
      }
      const tau = t - 0.875
      const angle = 4 * PI * tau
      const s2 = (7 * PI + 34) / (8 * C)
      return [s2 + (PI * tau + 0.25 * (Math.cos(angle) - 1)) / C, (PI * (1 - Math.sin(angle))) / C,
        -peak * Math.cos(angle), ((16 * PI ** 3) / C) * Math.sin(angle)]
    }
    case 'modified_trapezoid': {
      if (t > 0.5) {
        const [s, v, a, j] = evalLaw('modified_trapezoid', 1 - t)
        return [1 - s, v, -a, j]
      }
      const Am = (8 * PI) / (PI + 2)
      const v1 = Am / (4 * PI)
      const y1 = (Am * (PI - 2)) / (32 * PI * PI)
      const y2 = y1 + v1 * 0.25 + 0.5 * Am * 0.0625
      const v2 = (Am * (PI + 1)) / (4 * PI)
      if (t <= 0.125) {
        const angle = 4 * PI * t
        return [(Am / (4 * PI)) * (t - Math.sin(angle) / (4 * PI)), (Am / (4 * PI)) * (1 - Math.cos(angle)), Am * Math.sin(angle), 4 * PI * Am * Math.cos(angle)]
      }
      if (t <= 0.375) {
        const tau = t - 0.125
        return [y1 + v1 * tau + 0.5 * Am * tau * tau, v1 + Am * tau, Am, 0]
      }
      const tau = t - 0.375
      const angle = 4 * PI * tau
      return [y2 + v2 * tau + (Am / (16 * PI * PI)) * (1 - Math.cos(angle)), v2 + (Am / (4 * PI)) * Math.sin(angle), Am * Math.cos(angle), -4 * PI * Am * Math.sin(angle)]
    }
    case 'quintic':
    default: {
      const t2 = t * t, t3 = t2 * t, t4 = t3 * t, t5 = t4 * t
      return [10 * t3 - 15 * t4 + 6 * t5, 30 * t2 - 60 * t3 + 30 * t4, 60 * t - 180 * t2 + 120 * t3, 60 - 360 * t + 360 * t2]
    }
  }
}

// Roots of the next derivative and the joins of the piecewise laws, in normalized phase.
const criticalPoints: Record<CurveLaw, number[]> = {
  linear: [], dwell: [], cubic: [0.5], parabolic: [0.5], harmonic: [0.5], cycloidal: [0.25, 0.5, 0.75],
  quintic: [0.5, (3 - Math.sqrt(3)) / 6, (3 + Math.sqrt(3)) / 6],
  poly7: [0.5, (5 - Math.sqrt(5)) / 10, (5 + Math.sqrt(5)) / 10, (5 - Math.sqrt(15)) / 10, (5 + Math.sqrt(15)) / 10],
  modified_sine: [0.125, 0.5, 0.875], modified_trapezoid: [0.125, 0.375, 0.5, 0.625, 0.875],
}
export const lawPeaks = Object.fromEntries(curveOrder.map(kind => {
  const states = [0, 1, ...criticalPoints[kind]].map(u => evalLaw(kind, u))
  const maxAbs = (index: 1 | 2 | 3) => Math.max(...states.map(s => Math.abs(s[index])))
  return [kind, { v: maxAbs(1), a: maxAbs(2), j: maxAbs(3) }]
})) as Record<CurveLaw, { v: number; a: number; j: number }>

/** Master speed in master units per second. */
export const masterSpeed = (p: Pick<CamProfile, 'rpm' | 'cycle'>) => (p.rpm * p.cycle) / 60

const spanRate = (span: number, omega: number) => span > 0 ? omega / span : 0
function segmentState(p0: CamPoint, p1: CamPoint, omega: number, u: number): CamState {
  const h = p1.y - p0.y
  const k = spanRate(p1.x - p0.x, omega)
  const [s, v, a, j] = evalLaw(p0.curve ?? 'quintic', u)
  return { s: p0.y + h * s, v: h * k * v, a: h * k * k * a, j: h * k * k * k * j }
}

/** Slave position, velocity, acceleration and jerk at master phase x (velocity per second, from rpm). */
export function evaluate(p: CamProfile, x: number): CamState {
  const points = p.points
  const omega = masterSpeed(p)
  x = clamp(x, 0, p.cycle)
  const first = points[0]!, last = points[points.length - 1]!
  if (x <= first.x) return { s: first.y, v: 0, a: 0, j: 0 }
  if (x >= last.x) return { s: last.y, v: 0, a: 0, j: 0 }
  let i = points.findIndex((pt, k) => k < points.length - 1 && x >= pt.x && x <= points[k + 1]!.x)
  if (i < 0) i = 0
  const p0 = points[i]!, p1 = points[i + 1]!
  const dx = p1.x - p0.x
  return segmentState(p0, p1, omega, dx > 0 ? (x - p0.x) / dx : 0)
}

export const pick = (state: CamState, view: CamView) =>
  view === 'velocity' ? state.v : view === 'acceleration' ? state.a : view === 'jerk' ? state.j : state.s

export function sample(p: CamProfile, view: CamView, count = 720): { x: number; y: number }[] {
  return Array.from({ length: count }, (_, i) => {
    const x = (p.cycle * i) / (count - 1)
    return { x, y: pick(evaluate(p, x), view) }
  })
}

export function unitFor(p: Pick<CamProfile, 'unit'>, view: CamView): string {
  const u = unitText[p.unit]
  return view === 'position' ? u : view === 'velocity' ? `${u}/s` : view === 'acceleration' ? `${u}/s²` : `${u}/s³`
}

export interface SegmentStats { index: number; law: CurveLaw; start: number; end: number; span: number; from: number; to: number; stroke: number; durationMs: number; vMax: number; aMax: number; jMax: number }
export function segments(p: CamProfile): SegmentStats[] {
  const omega = masterSpeed(p)
  return p.points.slice(0, -1).map((p0, index) => {
    const p1 = p.points[index + 1]!
    const span = p1.x - p0.x
    const law = p0.curve ?? 'quintic', stroke = p1.y - p0.y
    const peak = lawPeaks[law], k = spanRate(span, Math.abs(omega)), h = Math.abs(stroke)
    return {
      index, law, start: p0.x, end: p1.x, span, from: p0.y, to: p1.y, stroke,
      durationMs: omega === 0 ? Infinity : (span / Math.abs(omega)) * 1000,
      vMax: h * k * peak.v, aMax: h * k * k * peak.a, jMax: h * k * k * k * peak.j,
    }
  })
}

export interface CamMetrics { travel: number; vMax: number; aMax: number; jMax: number; vOver: boolean; aOver: boolean; thrust: number | null; torque: number | null }
export function metrics(p: CamProfile): CamMetrics {
  const positions = p.points.map(point => point.y)
  const travel = Math.max(...positions) - Math.min(...positions)
  const spans = segments(p)
  const vMax = Math.max(...spans.map(s => s.vMax)), aMax = Math.max(...spans.map(s => s.aMax)), jMax = Math.max(...spans.map(s => s.jMax))
  const pulse = p.pulsePerUnit
  const physicalA = p.unit === 'pulse' ? (pulse && pulse > 0 ? aMax / pulse : null) : aMax
  // Ball screw: F = m·a, T = F·Pb / (2π·η) with η = 0.9. Direct drive: T = J·α, the load entered as inertia.
  let thrust: number | null = null
  let torque: number | null = null
  if (physicalA !== null && p.mechType === 'screw') {
    const a = p.unit === 'mm' || p.unit === 'pulse' ? physicalA / 1000 : physicalA
    thrust = p.loadMass * a
    torque = (thrust * (p.screwLead / 1000)) / (2 * Math.PI * 0.9)
  } else if (physicalA !== null) {
    const alpha = p.unit === 'deg' || p.unit === 'pulse' ? (physicalA * Math.PI) / 180 : physicalA
    torque = p.loadMass * alpha
  }
  return { travel, vMax, aMax, jMax, vOver: p.vLimit > 0 && vMax > p.vLimit, aOver: p.aLimit > 0 && aMax > p.aLimit, thrust, torque }
}

export type IssueKind = 'error' | 'rigid' | 'soft'
export interface Diagnosis { level: 'ok' | 'soft' | 'rigid'; issues: { kind: IssueKind; message: string; node?: number }[] }

/** Continuity at every joint and across the cycle wrap, plus the velocity and acceleration limits. */
export function diagnose(p: CamProfile): Diagnosis {
  const issues: Diagnosis['issues'] = []
  const vu = unitFor(p, 'velocity'), au = unitFor(p, 'acceleration'), su = unitText[p.unit]
  if (p.points.some((pt, i) => i > 0 && pt.x <= p.points[i - 1]!.x)) {
    issues.push({ kind: 'error', message: '节点的主轴相位没有严格递增，请检查分段起止角度。' })
  }
  const omega = masterSpeed(p)
  for (let i = 1; i < p.points.length - 1; i++) {
    const x = p.points[i]!.x
    const left = segmentState(p.points[i - 1]!, p.points[i]!, omega, 1)
    const right = segmentState(p.points[i]!, p.points[i + 1]!, omega, 0)
    const at = `节点 ${i}（${round(x, 1)}°）`
    if (Math.abs(right.s - left.s) > 0.05) issues.push({ kind: 'rigid', node: i, message: `${at}位移跳变 ${round(right.s - left.s, 2)} ${su}，曲线不连续。` })
    const dV = Math.abs(right.v - left.v)
    if (dV > 0.1) issues.push({ kind: 'rigid', node: i, message: `${at}速度突变 ${round(dV, 2)} ${vu}，产生刚性冲击，伺服易报过流。` })
    else {
      const dA = Math.abs(right.a - left.a)
      if (dA > 1) issues.push({ kind: 'soft', node: i, message: `${at}加速度突变 ${round(dA, 2)} ${au}，产生柔性冲击，机构会振动和发出噪声。` })
    }
  }
  const start = segmentState(p.points[0]!, p.points[1]!, omega, 0)
  const end = segmentState(p.points.at(-2)!, p.points.at(-1)!, omega, 1)
  if (Math.abs(end.s - start.s) > 0.05) {
    issues.push({ kind: 'soft', message: `首尾位置不闭合（0° 为 ${round(start.s, 2)}，${round(p.cycle, 1)}° 为 ${round(end.s, 2)} ${su}）。往复单程机构可忽略；连续循环运行时会跳变。` })
  } else if (Math.abs(end.v - start.v) > 0.1) {
    issues.push({ kind: 'rigid', message: `首尾速度不一致（相差 ${round(Math.abs(end.v - start.v), 2)} ${vu}），周期循环 MC_CamIn 进入下一周期时产生刚性冲击。` })
  } else if (Math.abs(end.a - start.a) > 1) {
    issues.push({ kind: 'soft', message: `首尾加速度不一致（相差 ${round(Math.abs(end.a - start.a), 2)} ${au}），循环衔接处有柔性冲击。` })
  }
  const m = metrics(p)
  if (m.vOver) issues.push({ kind: 'rigid', message: `峰值速度 ${round(m.vMax, 1)} 超过限值 ${p.vLimit} ${vu}。` })
  if (m.aOver) issues.push({ kind: 'soft', message: `峰值加速度 ${round(m.aMax, 1)} 超过限值 ${p.aLimit} ${au}。` })
  const level = issues.some(i => i.kind !== 'soft') ? 'rigid' : issues.length ? 'soft' : 'ok'
  return { level, issues }
}

// ---------------------------------------------------------------- editing

export function normalize(data: unknown): CamProfile {
  const d = data as Partial<CamProfile> | null
  if (!d || !Array.isArray(d.points) || d.points.length < 2) throw new Error('凸轮数据格式无效：至少需要两个节点')
  const cycle = clamp(finite(d.cycle, 360), 1, 1_000_000)
  const points = d.points.slice(0, MAX_POINTS).map((pt, i, all) => ({
    x: finite(pt?.x, 0),
    y: finite(pt?.y, 0),
    curve: i === all.length - 1 ? null : (pt?.curve && pt.curve in curveMeta ? pt.curve : 'quintic'),
  })).sort((a, b) => a.x - b.x)
  points[0]!.x = 0
  points[points.length - 1]!.x = cycle
  points[points.length - 1]!.curve = null
  const pulsePerUnit = finite(d.pulsePerUnit, 0)
  return {
    name: String(d.name || '电子凸轮_01').slice(0, 64),
    cycle,
    unit: (['mm', 'deg', 'pulse'] as const).includes(d.unit as SlaveUnit) ? d.unit as SlaveUnit : 'mm',
    rpm: clamp(finite(d.rpm, 60), 1, 60_000),
    sampleCount: Math.round(clamp(finite(d.sampleCount, 361), 16, 10_000)),
    vLimit: Math.max(0, finite(d.vLimit, 0)),
    aLimit: Math.max(0, finite(d.aLimit, 0)),
    mechType: d.mechType === 'direct' ? 'direct' : 'screw',
    ...(pulsePerUnit > 0 ? { pulsePerUnit } : {}),
    screwLead: Math.max(0.1, finite(d.screwLead, 10)),
    loadMass: Math.max(0.01, finite(d.loadMass, 15)),
    description: String(d.description ?? '').slice(0, 500),
    points,
  }
}

const copy = (p: CamProfile): CamProfile => ({ ...p, points: p.points.map(pt => ({ ...pt })) })

/** Moves a node; inner nodes stay between their neighbours, and a dwell keeps both ends level. */
export function movePoint(p: CamProfile, index: number, x: number, y: number): CamProfile {
  const next = copy(p)
  const pts = next.points
  const pt = pts[index]!
  if (index > 0 && index < pts.length - 1) pt.x = clamp(x, pts[index - 1]!.x + 0.1, pts[index + 1]!.x - 0.1)
  pt.y = y
  if (index > 0 && pts[index - 1]!.curve === 'dwell') pts[index - 1]!.y = y
  if (index < pts.length - 1 && pt.curve === 'dwell') pts[index + 1]!.y = y
  return next
}

export function setLaw(p: CamProfile, segment: number, law: CurveLaw): CamProfile {
  const next = copy(p)
  next.points[segment]!.curve = law
  if (law === 'dwell') next.points[segment + 1]!.y = next.points[segment]!.y
  return next
}

/** Splits the segment under x (or the last one) at x, keeping the curve's position there. Returns null when full or on a node. */
export function splitAt(p: CamProfile, x?: number): { profile: CamProfile; segment: number } | null {
  if (p.points.length >= MAX_POINTS) return null
  const pts = p.points
  const at = clamp(x ?? (pts[pts.length - 2]!.x + pts[pts.length - 1]!.x) / 2, 0.1, p.cycle - 0.1)
  if (pts.some(pt => Math.abs(pt.x - at) < 0.1)) return null
  const index = pts.findIndex(pt => pt.x > at)
  const next = copy(p)
  next.points.splice(index, 0, { x: round(at, 2), y: round(evaluate(p, at).s, 2), curve: pts[index - 1]!.curve })
  return { profile: next, segment: index - 1 }
}

/** Removes the selected segment's end node (or the second node when the first segment is selected). */
export function removeSegment(p: CamProfile, segment: number): { profile: CamProfile; segment: number } | null {
  if (p.points.length <= 2) return null
  const next = copy(p)
  next.points.splice(segment === 0 ? 1 : segment, 1)
  return { profile: next, segment: clamp(segment - (segment > 0 ? 1 : 0), 0, next.points.length - 2) }
}

/** A new master cycle stretches every node proportionally. */
export function withCycle(p: CamProfile, cycle: number): CamProfile {
  cycle = clamp(cycle, 1, 1_000_000)
  if (cycle === p.cycle) return p
  const next = copy(p)
  const ratio = cycle / p.cycle
  next.points.forEach(pt => { pt.x *= ratio })
  next.points[next.points.length - 1]!.x = cycle
  next.cycle = cycle
  return next
}

// ---------------------------------------------------------------- presets

const base = { cycle: 360, vLimit: 0, aLimit: 0, screwLead: 10, description: '' }
export const presets: { key: string; title: string; hint: string; profile: CamProfile }[] = [
  { key: 'push', title: '推料机构', hint: '推—停—回—停四段，包装机械常用', profile: { ...base, name: '推料凸轮', unit: 'mm', rpm: 60, sampleCount: 361, vLimit: 1000, aLimit: 12000, mechType: 'screw', loadMass: 15, points: [
    { x: 0, y: 0, curve: 'dwell' }, { x: 60, y: 0, curve: 'quintic' }, { x: 150, y: 120, curve: 'dwell' },
    { x: 220, y: 120, curve: 'cycloidal' }, { x: 320, y: 0, curve: 'dwell' }, { x: 360, y: 0, curve: null }] } },
  { key: 'rotary_knife', title: '旋切飞剪', hint: '加速—1:1 同步切割—减速返回', profile: { ...base, name: '旋切飞剪凸轮', unit: 'deg', rpm: 120, sampleCount: 721, vLimit: 1200, aLimit: 15000, mechType: 'direct', loadMass: 5, points: [
    { x: 0, y: 0, curve: 'quintic' }, { x: 60, y: 40, curve: 'linear' }, { x: 180, y: 160, curve: 'quintic' },
    { x: 240, y: 220, curve: 'modified_sine' }, { x: 360, y: 360, curve: null }] } },
  { key: 'flying_saw', title: '追剪', hint: '等待—追随加速—同步锯切—快速复位', profile: { ...base, name: '追剪凸轮', unit: 'mm', rpm: 90, sampleCount: 721, vLimit: 800, aLimit: 8000, mechType: 'screw', screwLead: 20, loadMass: 25, points: [
    { x: 0, y: 0, curve: 'dwell' }, { x: 40, y: 0, curve: 'quintic' }, { x: 100, y: 60, curve: 'linear' },
    { x: 220, y: 240, curve: 'quintic' }, { x: 260, y: 280, curve: 'cycloidal' }, { x: 340, y: 0, curve: 'dwell' }, { x: 360, y: 0, curve: null }] } },
  { key: 'pick_place', title: '高速取放', hint: '七次多项式举升与回程，抑制抖动', profile: { ...base, name: '取放料凸轮', unit: 'mm', rpm: 80, sampleCount: 721, vLimit: 2000, aLimit: 30000, mechType: 'screw', screwLead: 16, loadMass: 10, points: [
    { x: 0, y: 0, curve: 'dwell' }, { x: 45, y: 0, curve: 'poly7' }, { x: 140, y: 150, curve: 'dwell' },
    { x: 185, y: 150, curve: 'poly7' }, { x: 280, y: 0, curve: 'dwell' }, { x: 360, y: 0, curve: null }] } },
  { key: 'gear_clutch', title: '电子齿轮啮合', hint: '从静止平滑挂入 1:1 恒速', profile: { ...base, name: '电子齿轮啮合', unit: 'mm', rpm: 60, sampleCount: 361, vLimit: 500, aLimit: 5000, mechType: 'screw', loadMass: 20, points: [
    { x: 0, y: 0, curve: 'dwell' }, { x: 60, y: 0, curve: 'modified_sine' }, { x: 180, y: 120, curve: 'linear' }, { x: 360, y: 300, curve: null }] } },
]
export const blankProfile = (): CamProfile => copy(presets[0]!.profile)

// ---------------------------------------------------------------- exports

export type ExportFormat = 'siemens_scl' | 'codesys_st' | 'twincat_csv' | 'mitsubishi_csv' | 'omron_csv' | 'points_csv' | 'vdi_report' | 'json'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'siemens_scl', label: '博途 SCL 数据块', vendor: '西门子 S7-1500 / S7-1200' },
  { key: 'codesys_st', label: 'CODESYS ST', vendor: 'CODESYS、汇川 InoProShop' },
  { key: 'twincat_csv', label: 'TwinCAT 凸轮表', vendor: '倍福 TwinCAT 3 NC' },
  { key: 'mitsubishi_csv', label: '三菱凸轮数据', vendor: '三菱 GX Works3 Simple Motion' },
  { key: 'omron_csv', label: '欧姆龙凸轮表', vendor: '欧姆龙 Sysmac Studio' },
  { key: 'points_csv', label: '采样点 CSV', vendor: '通用：主轴相位与从轴位置' },
  { key: 'vdi_report', label: 'VDI 2143 分段表', vendor: '工程归档，Excel 可打开' },
  { key: 'json', label: '凸轮工程 JSON', vendor: '可在本工具或 PLC Studio 凸轮编辑器导入' },
]

/** Identifier-safe name for PLC blocks: letters, digits and underscores, not starting with a digit. */
export function plcIdent(name: string): string {
  const ascii = name.normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  return /^[A-Za-z]/.test(ascii) ? ascii.slice(0, 40) : ('Cam_' + ascii).replace(/_$/, '').slice(0, 40)
}
const fileName = (name: string) => name.replace(/[\\/:*?"<>|]/g, '_')

export function generate(p: CamProfile, format: ExportFormat, now = new Date()): { filename: string; content: string; help: string } {
  const safe = fileName(p.name)
  const id = plcIdent(p.name)
  const count = p.sampleCount
  const rows = Array.from({ length: count }, (_, i) => {
    const x = (p.cycle * i) / (count - 1)
    return { x, ...evaluate(p, x) }
  })
  const f = (v: number, d: number) => round(v, d).toFixed(d)
  const stamp = now.toLocaleString('zh-CN', { hour12: false })
  switch (format) {
    case 'siemens_scl': return {
      filename: `${safe}_TIA_Cam.scl`,
      help: '博途：项目树 › PLC › 外部源文件 › 添加新的外部源文件，选中此文件后右键“从源生成块”。生成 UDT 和数据块，可供 TO_Cam 或自定义功能块使用。',
      content: [
        `// 电子凸轮数据块（HMI Studio 凸轮曲线生成）`,
        `// 曲线：${p.name}  主轴周期：${p.cycle}  转速：${p.rpm} rpm  从轴单位：${p.unit}  点数：${count}  生成：${stamp}`,
        ``,
        `TYPE "UDT_CamPoint_${id}"`, `VERSION : 0.1`, `   STRUCT`,
        `      Master : LReal;   // 主轴相位`, `      Slave : LReal;   // 从轴位置（${p.unit}）`,
        `   END_STRUCT;`, `END_TYPE`, ``,
        `DATA_BLOCK "DB_Cam_${id}"`, `{ S7_Optimized_Access := 'TRUE' }`, `VERSION : 0.1`, `NON_RETAIN`, `   VAR`,
        `      PointCount : Int;`, `      MasterCycle : LReal;`,
        `      Points : Array[0..${count - 1}] of "UDT_CamPoint_${id}";`, `   END_VAR`, ``, `BEGIN`,
        `   PointCount := ${count};`, `   MasterCycle := ${f(p.cycle, 4)};`,
        ...rows.map((r, i) => `   Points[${i}].Master := ${f(r.x, 4)}; Points[${i}].Slave := ${f(r.s, 4)};`),
        `END_DATA_BLOCK`, ``,
      ].join('\r\n'),
    }
    case 'codesys_st': return {
      filename: `${safe}_CODESYS.st`,
      help: 'CODESYS / 汇川：把 VAR_GLOBAL CONSTANT 部分粘贴到 GVL，程序模板粘贴到 PRG，再把 Axis_Master、Axis_Slave 换成实际轴，配合 MC_CamTableSelect 和 MC_CamIn 使用。',
      content: [
        `(* 电子凸轮数据与控制模板（HMI Studio 凸轮曲线生成）`,
        `   曲线：${p.name}  主轴周期：${f(p.cycle, 4)}  点数：${count}  生成：${stamp} *)`, ``,
        `VAR_GLOBAL CONSTANT`,
        `    CAM_${id}_COUNT : UINT := ${count};`,
        `    CAM_${id}_CYCLE : LREAL := ${f(p.cycle, 6)};`,
        `    CAM_${id}_MASTER : ARRAY[0..${count - 1}] OF LREAL := [`,
        '        ' + rows.map(r => f(r.x, 6)).join(',\r\n        '), `    ];`,
        `    CAM_${id}_SLAVE : ARRAY[0..${count - 1}] OF LREAL := [`,
        '        ' + rows.map(r => f(r.s, 6)).join(',\r\n        '), `    ];`,
        `END_VAR`, ``,
        `PROGRAM PRG_Cam_${id}`, `VAR`,
        `    fbCamTableSelect : MC_CamTableSelect;`, `    fbCamIn : MC_CamIn;`, `    fbCamOut : MC_CamOut;`,
        `    bSelect : BOOL := TRUE;`, `    bCamIn : BOOL;`, `    bCamOut : BOOL;`,
        `    bInSync : BOOL;`, `    bError : BOOL;`, `    nErrorID : UDINT;`, `END_VAR`, ``,
        `(* SoftMotion 的 CamTable 输入是 MC_CAM_REF：可把上面的点表导入 CODESYS 凸轮编辑器生成凸轮对象，`,
        `   或按控制器手册把 MASTER / SLAVE 数组填入 MC_CAM_REF 后再选择。下面以凸轮对象 Cam_${id} 为例。 *)`,
        `fbCamTableSelect(Execute := bSelect, Periodic := TRUE, MasterAbsolute := TRUE, SlaveAbsolute := TRUE,`,
        `    Master := Axis_Master, Slave := Axis_Slave, CamTable := Cam_${id});`,
        `fbCamIn(Execute := bCamIn, Master := Axis_Master, Slave := Axis_Slave,`,
        `    CamTableID := fbCamTableSelect.CamTableID, InSync => bInSync, Error => bError, ErrorID => nErrorID);`,
        `fbCamOut(Execute := bCamOut, Slave := Axis_Slave);`, ``,
      ].join('\r\n'),
    }
    case 'twincat_csv': return {
      filename: `${safe}_TwinCAT_Cam.csv`,
      help: 'TwinCAT 3：MOTION › Tables 中添加 Cam Table，从 CSV 导入点表。',
      content: [`Master,Slave,SlaveV,SlaveA`, ...rows.map(r => `${f(r.x, 6)},${f(r.s, 6)},${f(r.v, 6)},${f(r.a, 6)}`)].join('\r\n'),
    }
    case 'mitsubishi_csv': return {
      filename: `${safe}_Mitsubishi_Cam.csv`,
      help: '三菱 GX Works3：Simple Motion 模块设置 › 凸轮数据 › 导入 CSV。',
      content: [`"Cam Point No.","Master Angle(deg)","Stroke(${p.unit})"`, ...rows.map((r, i) => `${i + 1},${f(r.x, 4)},${f(r.s, 4)}`)].join('\r\n'),
    }
    case 'omron_csv': return {
      filename: `${safe}_Sysmac_Cam.csv`,
      help: '欧姆龙 Sysmac Studio：配置和设置 › 运动控制设置 › 凸轮数据，添加凸轮表后导入。',
      content: [`Index,Phase,Displacement`, ...rows.map((r, i) => `${i},${f(r.x, 4)},${f(r.s, 4)}`)].join('\r\n'),
    }
    case 'points_csv': return {
      filename: `${safe}_points.csv`,
      help: '每行一个采样点：主轴相位与从轴位置，可在 Excel 或其他工具中使用。',
      content: [`MasterAngle,SlavePosition_${p.unit}`, ...rows.map(r => `${round(r.x, 6)},${round(r.s, 6)}`)].join('\r\n'),
    }
    case 'vdi_report': return {
      filename: `${safe}_VDI2143.csv`,
      help: '各分段的运动规律、起止相位、行程、时长、峰值速度和加速度，可作为工程交底归档。',
      content: [
        '分段,运动规律,起始相位,结束相位,跨度,起始位置,结束位置,行程,时长_ms,峰值速度,峰值加速度,连续性',
        ...segments(p).map(s => [s.index + 1, `"${curveMeta[s.law].name}"`, f(s.start, 2), f(s.end, 2), f(s.span, 2), f(s.from, 2), f(s.to, 2),
          f(s.stroke, 2), f(s.durationMs, 1), f(s.vMax, 2), f(s.aMax, 2), `"${curveMeta[s.law].tag}"`].join(',')),
      ].join('\r\n'),
    }
    case 'json': return {
      filename: `${safe}.json`,
      help: '凸轮工程文件，包含全部节点、运动规律和参数。',
      content: JSON.stringify({ version: 2, ...p }, null, 2),
    }
  }
}
