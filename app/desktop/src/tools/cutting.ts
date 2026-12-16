// Cut to length on a moving line: rotary knife (旋切) and flying saw (追剪).
// The knife or carriage follows the line through a sync zone; outside it a cam brings it to the next cut.
// Every part is a velocity ratio ρ(x) against the line (master) position x: slave speed = ρ·V, slave
// acceleration = dρ/dx·V², slave position = ∫ρ dx. Line speed V is constant over a cycle of one cut length.
import { evalLaw, lawPeaks, type CurveLaw } from '../plc/cam/engine.ts'

export type CutKind = 'rotary' | 'flying'
export type CutLaw = Extract<CurveLaw, 'quintic' | 'poly7' | 'modified_sine' | 'cycloidal'>
export const cutLaws: { key: CutLaw; label: string }[] = [
  { key: 'poly7', label: '七次多项式（最平滑）' }, { key: 'quintic', label: '五次多项式' },
  { key: 'modified_sine', label: '修正正弦（速度峰值低）' }, { key: 'cycloidal', label: '摆线' },
]

export interface Cutter {
  kind: CutKind
  speed: number      // m/min line speed
  length: number     // mm cut length
  law: CutLaw
  // rotary knife
  diameter: number   // mm blade tip circle
  knives: number
  syncAngle: number  // ° of knife roll at line speed around the cut
  knifeInertia: number // kg·m² knife roll at its shaft
  ratio: number      // motor : knife roll
  // flying saw
  syncLength: number // mm of line the saw rides along while cutting
  accelLimit: number // m/s² carriage
  stroke: number     // mm carriage travel available
  mass: number       // kg carriage
  lead: number       // mm carriage travel per motor turn
  // motor
  motorInertia: number // kg·m²
  ratedTorque: number; maxTorque: number // N·m
  maxSpeed: number   // rpm
}

export const defaultRotary: Cutter = {
  kind: 'rotary', speed: 60, length: 250, law: 'poly7',
  diameter: 100, knives: 1, syncAngle: 20, knifeInertia: 0.012, ratio: 1,
  syncLength: 100, accelLimit: 20, stroke: 600, mass: 40, lead: 20,
  motorInertia: 0.0012, ratedTorque: 6, maxTorque: 18, maxSpeed: 3000,
}
export const defaultFlying: Cutter = { ...defaultRotary, kind: 'flying', speed: 30, length: 1500, motorInertia: 0.0008, ratedTorque: 4, maxTorque: 12 }

export function cutterIssue(c: Cutter): string | null {
  const common: [keyof Cutter, string][] = [['speed', '线速度'], ['length', '切长'], ['motorInertia', '电机惯量'], ['ratedTorque', '额定转矩'], ['maxTorque', '最大转矩'], ['maxSpeed', '最高转速']]
  const rotary: [keyof Cutter, string][] = [['diameter', '刀辊直径'], ['knives', '刀数'], ['syncAngle', '同步角'], ['knifeInertia', '刀辊惯量'], ['ratio', '减速比']]
  const flying: [keyof Cutter, string][] = [['syncLength', '同步长度'], ['accelLimit', '加速度上限'], ['stroke', '可用行程'], ['mass', '滑台质量'], ['lead', '电机一圈行程']]
  for (const [key, name] of [...common, ...(c.kind === 'rotary' ? rotary : flying)]) {
    const v = c[key] as number
    const zeroOk = key === 'motorInertia' || key === 'knifeInertia'
    if (!Number.isFinite(v) || v < 0 || (!zeroOk && v === 0)) return `${name}需要是大于 0 的数字。`
  }
  if (c.maxTorque < c.ratedTorque) return '最大转矩不能小于额定转矩。'
  if (c.kind === 'rotary') {
    if (!Number.isInteger(c.knives) || c.knives > 12) return '刀数需要是 1 到 12 的整数。'
    if (c.syncAngle >= 360 / c.knives) return `同步角需要小于两刀之间的角度 ${trim(360 / c.knives)}°。`
    if (syncOf(c) >= c.length) return '同步区长度需要小于切长。'
  } else if (c.syncLength >= c.length) return '同步长度需要小于切长。'
  return null
}

const trim = (v: number, d = 1) => Number(v.toFixed(d)).toString()
/** Knife surface travel between two cuts (mm). */
export const pitchOf = (c: Cutter) => Math.PI * c.diameter / c.knives
/** Line length the rotary knife rides at line speed (mm). */
export const syncOf = (c: Cutter) => c.kind === 'rotary' ? Math.PI * c.diameter * c.syncAngle / 360 : c.syncLength

/** Peak |s'| and |s''| of a normalized law. */
export const peaks = (law: CutLaw) => lawPeaks[law]

/** Integral of the normalized position law from 0 to u. Each supported law has mean 1/2. */
function integral(law: CutLaw, u: number): number {
  if (u === 1) return 0.5
  switch (law) {
    case 'quintic': return u ** 4 * (2.5 - 3 * u + u * u)
    case 'poly7': return u ** 5 * (7 - 14 * u + 10 * u * u - 2.5 * u ** 3)
    case 'cycloidal': return u * u / 2 - (Math.sin(Math.PI * u) / Math.PI) ** 2 / 2
    case 'modified_sine': {
      if (u > 0.5) return u - 0.5 + integral(law, 1 - u)
      const pi = Math.PI, scale = 4 + pi
      if (u <= 0.125) return (pi * u * u / 2 + (Math.cos(4 * pi * u) - 1) / (16 * pi)) / scale
      const d = u - 0.125, k = 4 * pi / 3
      return integral(law, 0.125) + evalLaw(law, 0.125)[0] * d + (pi * d * d / 2 + 2.25 * (d - Math.sin(k * d) / k)) / scale
    }
  }
}

type Part =
  | { kind: 'sync'; len: number }
  | { kind: 'dwell'; len: number }
  | { kind: 'blend'; len: number; delta: number }   // ρ: 1 → 1 with extra slave travel delta
  | { kind: 'ramp'; len: number; from: number; to: number } // ρ follows the law shape between from and to
  | { kind: 'move'; len: number; delta: number }    // ρ: 0 → 0, slave travels delta (return stroke)
export const partName: Record<Part['kind'], string> = { sync: '同步', dwell: '停止等待', blend: '追赶 / 减速', ramp: '加减速', move: '返回' }

function travelAt(part: Part, u: number, law: CutLaw): number {
  switch (part.kind) {
    case 'sync': return part.len * u
    case 'dwell': return 0
    case 'blend': return part.len * u + part.delta * evalLaw(law, u)[0]
    case 'ramp': return part.len * (part.from * u + (part.to - part.from) * integral(law, u))
    case 'move': return part.delta * evalLaw(law, u)[0]
  }
}

function ratioAt(part: Part, u: number, law: CutLaw): [number, number] {
  if (part.kind === 'sync') return [1, 0]
  if (part.kind === 'dwell') return [0, 0]
  const [s, v, a] = evalLaw(law, u)
  switch (part.kind) {
    case 'blend': return [1 + part.delta / part.len * v, part.delta / part.len ** 2 * a]
    case 'ramp': return [part.from + (part.to - part.from) * s, (part.to - part.from) / part.len * v]
    case 'move': return [part.delta / part.len * v, part.delta / part.len ** 2 * a]
  }
}

/** Two ends of the speed-ratio range, and the maximum absolute derivative of the ratio. */
function partLimits(part: Part, law: CutLaw): [number, number, number] {
  const { v, a } = peaks(law)
  switch (part.kind) {
    case 'sync': return [1, 1, 0]
    case 'dwell': return [0, 0, 0]
    case 'blend': return [1, 1 + part.delta / part.len * v, Math.abs(part.delta) / part.len ** 2 * a]
    case 'ramp': return [part.from, part.to, Math.abs(part.to - part.from) / part.len * v]
    case 'move': return [0, part.delta / part.len * v, Math.abs(part.delta) / part.len ** 2 * a]
  }
}

export interface CutPlan {
  kind: CutKind
  mode: 'equal' | 'short' | 'long' | 'stop' | 'flying'
  parts: (Part & { start: number })[]
  pitch: number        // rotary: knife surface per cut; flying: stroke used
  sync: number         // mm
  cycleTime: number    // s per cut
  cutsPerMin: number
  samples: { x: number; s: number; ratio: number; accel: number; rpm: number; torque: number }[]
  peakRatio: number; minRatio: number
  peakAccel: number    // m/s² slave (surface or carriage)
  peakRpm: number
  peakTorque: number; rmsTorque: number
  stroke: number       // flying: carriage travel; rotary: 0
  slack: number        // flying: line length the return could still give up (mm), negative when it is too short
  checks: { level: 'ok' | 'warn' | 'error'; text: string }[]
  feasible: boolean
}

function partsOf(c: Cutter): { parts: Part[]; mode: CutPlan['mode']; stroke: number; slack: number } {
  const L = c.length, Ls = syncOf(c)
  if (c.kind === 'rotary') {
    const P = pitchOf(c)
    const free = L - Ls, remaining = P - Ls
    const lowest = 1 + (P - L) / free * peaks(c.law).v // slowest point of a plain catch-up blend
    if (P === L) return { parts: [{ kind: 'sync', len: L }], mode: 'equal', stroke: 0, slack: 0 }
    const sync: Part = { kind: 'sync', len: Ls / 2 }
    if (P > L || lowest >= 0) {
      return { parts: [sync, { kind: 'blend', len: free, delta: P - L }, sync], mode: P > L ? 'short' : 'long', stroke: 0, slack: 0 }
    }
    // The two ramps must cover the remaining knife travel. Their mean ratio is (1 + minimum) / 2.
    const rampLength = Math.min(free / 2, remaining)
    const minimum = Math.max(0, 2 * (remaining / free) - 1)
    const wait = Math.max(0, free - 2 * rampLength)
    const parts: Part[] = [sync, { kind: 'ramp', len: rampLength, from: 1, to: minimum }]
    if (wait > 0) parts.push({ kind: 'dwell', len: wait })
    parts.push({ kind: 'ramp', len: rampLength, from: minimum, to: 1 }, sync)
    return { parts, mode: minimum > 0 ? 'long' : 'stop', stroke: 0, slack: 0 }
  }
  const V = c.speed / 60, a = c.accelLimit
  const { v: fv, a: fa } = peaks(c.law)
  const La = V * V * fv / a * 1000          // mm of line to reach line speed within the accel limit
  const stroke = La + Ls
  // The return takes all the line left over, so it is as gentle as the cut length allows.
  const Lr = V * Math.sqrt(stroke / 1000 * fa / a) * 1000
  const room = L - 2 * La - Ls
  const parts: Part[] = [{ kind: 'ramp', len: La, from: 0, to: 1 }, { kind: 'sync', len: Ls }, { kind: 'ramp', len: La, from: 1, to: 0 },
    { kind: 'move', len: room > 0 ? room : 1e-3, delta: -stroke }]
  return { parts, mode: 'flying', stroke, slack: room - Lr }
}

export function planCut(c: Cutter, count = 720): CutPlan {
  const { parts, mode, stroke, slack } = partsOf(c)
  const V = c.speed / 60 * 1000 // mm/s
  const placed: CutPlan['parts'] = []
  const origins: number[] = []
  let at = 0, displacement = 0
  for (const p of parts) {
    placed.push({ ...p, start: at }); origins.push(displacement)
    at += p.len; displacement += travelAt(p, 1, c.law)
  }
  const total = at
  const samples: CutPlan['samples'] = []
  const motorRpm = (ratio: number) => c.kind === 'rotary'
    ? ratio * V / (Math.PI * c.diameter) * 60 * c.ratio
    : ratio * V / c.lead * 60
  const torque = (accel: number) => {
    if (c.kind === 'rotary') {
      const alpha = accel / 1000 / (c.diameter / 2000) * c.ratio
      return (c.knifeInertia / (c.ratio * c.ratio) + c.motorInertia) * alpha
    }
    const lead = c.lead / 1000
    return c.mass * accel / 1000 * lead / (2 * Math.PI * 0.9) + c.motorInertia * accel / 1000 / lead * 2 * Math.PI
  }
  let index = 0
  for (let i = 0; i <= count; i++) {
    const x = total * i / count
    while (index < placed.length - 1 && x >= placed[index + 1]!.start) index++
    const part = placed[index]!
    const u = i === count ? 1 : Math.min(1, (x - part.start) / part.len)
    const [ratio, slope] = ratioAt(part, u, c.law)
    const s = origins[index]! + travelAt(part, u, c.law)
    const accel = slope * V * V // mm/s²
    samples.push({ x, s, ratio, accel, rpm: motorRpm(ratio), torque: torque(accel) })
  }
  const limits = parts.map(p => partLimits(p, c.law))
  const ratios = limits.flatMap(([r1, r2]) => [r1, r2])
  const peakRatio = Math.max(...ratios), minRatio = Math.min(...ratios)
  const accel = Math.max(...limits.map(([, , slope]) => slope)) * V * V
  const peakAccel = accel / 1000
  const peakRpm = motorRpm(Math.max(Math.abs(peakRatio), Math.abs(minRatio)))
  const peakTorque = torque(accel)
  // Integrate torque squared separately over each active part, weighting by its share of the cycle.
  let torqueIntegral = 0
  for (const part of parts) {
    if (part.kind === 'sync' || part.kind === 'dwell') continue
    const intervals = 64
    let sum = 0
    for (let i = 0; i <= intervals; i++) {
      const weight = i === 0 || i === intervals ? 1 : i % 2 ? 4 : 2
      sum += weight * torque(ratioAt(part, i / intervals, c.law)[1] * V * V) ** 2
    }
    torqueIntegral += part.len * sum / (3 * intervals)
  }
  const rmsTorque = Math.sqrt(torqueIntegral / total)
  const checks: CutPlan['checks'] = []
  if (mode === 'flying' && slack < 0) {
    checks.push({ level: 'error', text: `一个切长内放不下“加速—同步—减速—返回”：返回段在加速度上限内还差 ${trim(-slack)} mm。加长切长、降低线速度、提高加速度上限或缩短同步长度。` })
  }
  if (mode === 'flying' && stroke > c.stroke) checks.push({ level: 'error', text: `需要行程 ${trim(stroke)} mm，超过可用行程 ${trim(c.stroke)} mm。` })
  if (peakRpm > c.maxSpeed) checks.push({ level: 'error', text: `电机最高要转 ${trim(peakRpm, 0)} rpm，超过最高转速 ${trim(c.maxSpeed, 0)} rpm。` })
  if (peakTorque > c.maxTorque) checks.push({ level: 'error', text: `峰值转矩 ${trim(peakTorque, 2)} N·m 超过最大转矩 ${trim(c.maxTorque, 2)} N·m。` })
  if (rmsTorque > c.ratedTorque) checks.push({ level: 'warn', text: `有效转矩 ${trim(rmsTorque, 2)} N·m 超过额定转矩 ${trim(c.ratedTorque, 2)} N·m，连续运行会过热。` })
  if (mode === 'stop') checks.push({ level: 'warn', text: '切长远大于刀辊一圈，刀辊每刀都要停下等待，再加速追上，冲击较大；可考虑增加刀辊直径或改为一刀多切。' })
  if (mode === 'short' && peakRatio > 2) checks.push({ level: 'warn', text: `短切时刀尖最快到线速度的 ${trim(peakRatio, 2)} 倍，加减速很急；可减少刀数或换小刀辊。` })
  const feasible = !checks.some(x => x.level === 'error')
  if (feasible) checks.unshift({ level: 'ok', text: `可以切：峰值转矩占最大转矩 ${trim(peakTorque / c.maxTorque * 100, 0)}%，最高转速占 ${trim(peakRpm / c.maxSpeed * 100, 0)}%。` })
  const cycleTime = c.length / V
  return {
    kind: c.kind, mode, parts: placed, pitch: c.kind === 'rotary' ? pitchOf(c) : stroke, sync: syncOf(c), cycleTime, cutsPerMin: 60 / cycleTime,
    samples, peakRatio, minRatio, peakAccel, peakRpm, peakTorque, rmsTorque, stroke, slack, checks, feasible,
  }
}

/** Refine a known feasible bound on a monotone branch, then check its dense trajectory. */
function search(c: Cutter, key: 'speed' | 'length', good: number, bound: number): number | null {
  const ok = (v: number) => !cutterIssue({ ...c, [key]: v }) && planCut({ ...c, [key]: v }, 1).feasible
  if (!ok(good)) return null
  let g = good, b = bound
  if (ok(b)) g = b
  else {
    for (let i = 0; i < 40; i++) {
      const m = g + (b - g) / 2
      if (ok(m)) g = m; else b = m
    }
  }
  const plan = planCut({ ...c, [key]: g }, 4000)
  return plan.feasible && plan.samples.every(p => Math.abs(p.rpm) <= c.maxSpeed * (1 + 1e-12) && Math.abs(p.torque) <= c.maxTorque * (1 + 1e-12)) ? g : null
}
/** Fastest line speed (m/min) this cut length allows. */
export function maxLineSpeed(c: Cutter) {
  const syncSpeed = c.kind === 'rotary' ? c.maxSpeed * Math.PI * c.diameter / c.ratio / 1000 : c.maxSpeed * c.lead / 1000
  if (cutterIssue(c)) return null
  // Fixed rotary geometry: speed grows with V and torque with V². The flying return also shortens as V rises.
  let low = syncSpeed
  for (let i = 0; i < 60; i++, low /= 2) {
    if (planCut({ ...c, speed: low }, 1).feasible) return search(c, 'speed', low, syncSpeed)
  }
  return null
}
/** Shortest cut (mm) at this line speed. */
export function minCutLength(c: Cutter) {
  const sync = syncOf(c)
  if (c.kind === 'rotary') {
    // Equal-length cutting has zero acceleration and already reaches the sync speed shared by all modes.
    // If it is feasible, only the short branch can improve on it. Both short-branch peaks fall toward pitch.
    return search(c, 'length', pitchOf(c), sync)
  }
  // For a fixed flying approach, a longer cut only eases the return. Neither approach nor stroke changes.
  let high = Math.max(c.length, sync * 2)
  while (!planCut({ ...c, length: high }, 1).feasible && high < 1e6) high *= 2
  return search(c, 'length', high, sync)
}

/** Cam table: master line position (mm) against knife angle (°) or carriage position (mm). */
export function camTable(c: Cutter, plan: CutPlan, points: number) {
  const out: { master: number; slave: number }[] = []
  const step = (plan.samples.length - 1) / (points - 1)
  for (let i = 0; i < points; i++) {
    const p = plan.samples[Math.round(i * step)]!
    const slave = c.kind === 'rotary' ? p.s / (Math.PI * c.diameter) * 360 : p.s
    out.push({ master: p.x, slave })
  }
  return out
}

export function camCode(format: 'csv' | 'st', c: Cutter, plan: CutPlan, points: number, name = 'Cut') {
  const rows = camTable(c, plan, points)
  const unit = c.kind === 'rotary' ? 'deg' : 'mm'
  const f = (v: number) => (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4)
  if (format === 'csv') return `master_mm,slave_${unit}\n` + rows.map(r => `${f(r.master)},${f(r.slave)}`).join('\n') + '\n'
  const list = (vals: number[]) => vals.map(f).reduce((lines, v, i) => {
    if (i % 8 === 0) lines.push('')
    lines[lines.length - 1] += (i % 8 ? ', ' : '      ') + v
    return lines
  }, [] as string[]).join(',\n')
  const kind = c.kind === 'rotary' ? `rotary knife, ${c.knives} knife(s), slave = knife angle (deg)` : 'flying saw, slave = carriage position (mm)'
  return `// ${name} cam table (HMI Studio 定长切断): ${kind}
// Master = line position within one cut, 0 .. ${f(c.length)} mm. ${c.kind === 'rotary' ? 'The knife cuts at master 0, the centre of the sync zone.' : `The saw rides the line from ${f(plan.parts[1]!.start)} to ${f(plan.parts[2]!.start)} mm; it starts and ends at home (0).`}
VAR_GLOBAL CONSTANT
   ${name}_Points : INT := ${points};
   ${name}_Master : ARRAY[0..${points - 1}] OF REAL := [
${list(rows.map(r => r.master))}];
   ${name}_Slave : ARRAY[0..${points - 1}] OF REAL := [
${list(rows.map(r => r.slave))}];
END_VAR
`
}
