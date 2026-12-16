// Planar path planning: lines and arcs in XY, a speed profile along the path with corner and arc limits,
// and the MC_MoveLinear / MC_MoveCircular parameters that reproduce it. Units: mm, s.

export type SegKind = 'line' | 'cw' | 'ccw'
export interface Seg { kind: SegKind; x: number; y: number; r: number } // r: arc radius, negative = the long way round
export type CornerMode = 'stop' | 'blend'
export interface PathJob {
  start: { x: number; y: number }
  segs: Seg[]
  vmax: number      // mm/s
  accel: number     // mm/s², along the path and sideways in arcs
  corner: CornerMode
  tolerance: number // mm, how far a blended corner may cut inside the sharp corner
}

export interface Geo {
  kind: SegKind
  from: { x: number; y: number }; to: { x: number; y: number }
  length: number
  center?: { x: number; y: number }; radius?: number; a0?: number; sweep?: number // sweep signed: + ccw
  tin: { x: number; y: number }; tout: { x: number; y: number } // unit tangents at start and end
}

const hyp = Math.hypot
/** Geometry of every segment, or the first problem found. */
export function geometry(job: PathJob): { geo: Geo[] } | { error: string } {
  const geo: Geo[] = []
  let p = job.start
  for (const [i, s] of job.segs.entries()) {
    const to = { x: s.x, y: s.y }
    const dx = to.x - p.x, dy = to.y - p.y, chord = hyp(dx, dy)
    if (s.kind === 'line') {
      if (chord === 0) return { error: `第 ${i + 1} 段终点与起点重合。` }
      const t = { x: dx / chord, y: dy / chord }
      geo.push({ kind: 'line', from: p, to, length: chord, tin: t, tout: t })
    } else {
      const R = Math.abs(s.r)
      if (!(R > 0)) return { error: `第 ${i + 1} 段圆弧需要半径。` }
      if (R < chord / 2) return { error: `第 ${i + 1} 段圆弧半径 ${R} 小于弦长的一半 ${round(chord / 2, 3)}，画不出来。` }
      const ccw = s.kind === 'ccw'
      const sign = ccw ? 1 : -1
      const incoming = geo.at(-1)?.tout ?? { x: 1, y: 0 }
      const along = chord === 0 ? incoming : { x: dx / chord, y: dy / chord }
      const halfRatio = Math.min(1, (chord / R) / 2)
      const halfAngle = Math.asin(halfRatio)
      const full = chord === 0
      const major = s.r < 0 && !full
      const side = sign * (major ? -1 : 1)
      const h = R * Math.cos(halfAngle)
      const center = { x: p.x + dx / 2 - side * h * along.y, y: p.y + dy / 2 + side * h * along.x }
      const sweep = sign * (full || major ? 2 * (Math.PI - halfAngle) : 2 * halfAngle)
      const heading = Math.atan2(along.y, along.x)
      const turn = sign * (major ? Math.PI - halfAngle : halfAngle)
      const a0 = heading - turn - sign * Math.PI / 2
      const tangent = (a: number) => ({ x: Math.cos(a), y: Math.sin(a) })
      geo.push({ kind: s.kind, from: p, to, length: full || major ? R * Math.abs(sweep) : chord * (halfRatio ? halfAngle / halfRatio : 1),
        center, radius: R, a0, sweep, tin: tangent(heading - turn), tout: tangent(heading + turn) })
    }
    p = to
  }
  if (!geo.length) return { error: '至少需要一段。' }
  return { geo }
}

export const round = (v: number, d = 2) => Number(v.toFixed(d))

export interface SegPlan extends Geo {
  index: number
  cap: number        // speed limit inside the segment (arc: sqrt(a·R))
  vin: number; vpeak: number; vout: number
  time: number; t0: number
  turn: number       // degrees the direction turns at the start of this segment (0 for the first)
  ta: number; tc: number; td: number
}
export interface PathPlan { segs: SegPlan[]; time: number; length: number; mean: number; corners: number; error?: undefined }

/** Speed allowed through a corner: stop, or the junction-deviation rule (circle tangent to both legs within the tolerance). */
export function cornerSpeed(tin: Geo['tout'], tout: Geo['tin'], job: PathJob): number {
  const dot = Math.max(-1, Math.min(1, tin.x * tout.x + tin.y * tout.y))
  if (dot > 1 - 1e-9) return Infinity // tangent: no corner
  if (job.corner === 'stop') return 0
  const sinHalf = Math.sqrt((1 + dot) / 2) // sine of half the angle between the legs
  if (sinHalf < 1e-9) return 0              // full reversal
  return Math.sqrt(job.accel * job.tolerance * sinHalf / (1 - sinHalf))
}

export function planPath(job: PathJob): PathPlan | { error: string } {
  if (!(job.vmax > 0) || !(job.accel > 0)) return { error: '速度和加速度需要大于 0。' }
  if (job.corner === 'blend' && !(job.tolerance > 0)) return { error: '过渡容差需要大于 0。' }
  const g = geometry(job)
  if ('error' in g) return g
  const geo = g.geo, n = geo.length, a = job.accel
  const cap = geo.map(s => Math.min(job.vmax, s.radius ? Math.sqrt(a * s.radius) : Infinity))
  const node = Array.from({ length: n + 1 }, (_, k) => k === 0 || k === n ? 0
    : Math.min(cap[k - 1]!, cap[k]!, cornerSpeed(geo[k - 1]!.tout, geo[k]!.tin, job)))
  for (let k = n - 1; k >= 0; k--) node[k] = Math.min(node[k]!, Math.sqrt(node[k + 1]! ** 2 + 2 * a * geo[k]!.length))
  for (let k = 1; k <= n; k++) node[k] = Math.min(node[k]!, Math.sqrt(node[k - 1]! ** 2 + 2 * a * geo[k - 1]!.length))
  let t = 0
  const segs = geo.map((s, i): SegPlan => {
    const vin = node[i]!, vout = node[i + 1]!, L = s.length
    const vpeak = Math.min(cap[i]!, Math.sqrt((2 * a * L + vin * vin + vout * vout) / 2))
    const la = (vpeak ** 2 - vin ** 2) / (2 * a), ld = (vpeak ** 2 - vout ** 2) / (2 * a)
    const ta = (vpeak - vin) / a, td = (vpeak - vout) / a
    const tc = vpeak > 0 ? Math.max(0, L - la - ld) / vpeak : 0
    const turn = i === 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, geo[i - 1]!.tout.x * s.tin.x + geo[i - 1]!.tout.y * s.tin.y))) * 180 / Math.PI
    const seg: SegPlan = { ...s, index: i, cap: cap[i]!, vin, vpeak, vout, time: ta + tc + td, t0: t, turn, ta, tc, td }
    t += seg.time
    return seg
  })
  const length = geo.reduce((sum, s) => sum + s.length, 0)
  return { segs, time: t, length, mean: length / t, corners: segs.filter(s => s.turn > 0.5).length }
}

/** Speed along the path at time t. */
export function speedAt(plan: PathPlan, a: number, t: number): number {
  const s = plan.segs.find(x => t <= x.t0 + x.time + 1e-12) ?? plan.segs.at(-1)!
  const u = Math.max(0, t - s.t0)
  if (u < s.ta) return s.vin + a * u
  if (u < s.ta + s.tc) return s.vpeak
  return Math.max(s.vout, s.vpeak - a * (u - s.ta - s.tc))
}

/** Points along the drawn path for plotting. */
export function trace(geo: Geo[], perArc = 48): { x: number; y: number }[][] {
  return geo.map(s => {
    if (!s.center) return [s.from, s.to]
    const pts = []
    const steps = Math.max(4, Math.ceil(perArc * Math.abs(s.sweep!) / (2 * Math.PI)))
    for (let i = 0; i <= steps; i++) {
      const a = s.a0! + s.sweep! * i / steps
      pts.push({ x: s.center.x + s.radius! * Math.cos(a), y: s.center.y + s.radius! * Math.sin(a) })
    }
    return pts
  })
}

export const templates: { key: string; title: string; job: PathJob }[] = [
  { key: 'rect', title: '圆角矩形点胶', job: { start: { x: 10, y: 0 }, vmax: 150, accel: 2000, corner: 'blend', tolerance: 0.2, segs: [
    { kind: 'line', x: 190, y: 0, r: 0 }, { kind: 'ccw', x: 200, y: 10, r: 10 }, { kind: 'line', x: 200, y: 90, r: 0 }, { kind: 'ccw', x: 190, y: 100, r: 10 },
    { kind: 'line', x: 10, y: 100, r: 0 }, { kind: 'ccw', x: 0, y: 90, r: 10 }, { kind: 'line', x: 0, y: 10, r: 0 }, { kind: 'ccw', x: 10, y: 0, r: 10 }] } },
  { key: 'slot', title: '长圆孔切割', job: { start: { x: 0, y: 0 }, vmax: 80, accel: 1000, corner: 'blend', tolerance: 0.05, segs: [
    { kind: 'line', x: 60, y: 0, r: 0 }, { kind: 'ccw', x: 60, y: 20, r: 10 }, { kind: 'line', x: 0, y: 20, r: 0 }, { kind: 'ccw', x: 0, y: 0, r: 10 }] } },
  { key: 'zigzag', title: '之字形扫描', job: { start: { x: 0, y: 0 }, vmax: 300, accel: 3000, corner: 'blend', tolerance: 1, segs: [
    { kind: 'line', x: 200, y: 0, r: 0 }, { kind: 'line', x: 200, y: 20, r: 0 }, { kind: 'line', x: 0, y: 20, r: 0 }, { kind: 'line', x: 0, y: 40, r: 0 },
    { kind: 'line', x: 200, y: 40, r: 0 }, { kind: 'line', x: 200, y: 60, r: 0 }, { kind: 'line', x: 0, y: 60, r: 0 }] } },
  { key: 'pick', title: '龙门取放走位', job: { start: { x: 0, y: 0 }, vmax: 1000, accel: 8000, corner: 'blend', tolerance: 5, segs: [
    { kind: 'line', x: 0, y: 80, r: 0 }, { kind: 'line', x: 400, y: 80, r: 0 }, { kind: 'line', x: 400, y: 0, r: 0 }] } },
]

const kindText: Record<SegKind, string> = { line: 'MC_MoveLinearAbsolute', cw: 'MC_MoveCircularAbsolute', ccw: 'MC_MoveCircularAbsolute' }
/** Motion command table: one row per segment, as CSV. */
export function commandTable(plan: PathPlan, job: PathJob) {
  const head = 'no,command,x,y,center_x,center_y,radius,direction,velocity,acceleration,deceleration,transition,blend_mm,v_in,v_out,time_s'
  const rows = plan.segs.map((s, i) => {
    const last = i === plan.segs.length - 1
    const transition = last || job.corner === 'stop' || plan.segs[i + 1]!.vin === 0 && plan.segs[i + 1]!.turn > 0.5 ? 'buffered_stop' : 'blending'
    return [i + 1, kindText[s.kind], round(s.to.x, 3), round(s.to.y, 3),
      s.center ? round(s.center.x, 3) : '', s.center ? round(s.center.y, 3) : '', s.radius ? round(s.radius, 3) : '',
      s.kind === 'line' ? '' : s.kind === 'ccw' ? 'CCW' : 'CW', round(s.vpeak, 2), job.accel, job.accel,
      transition, transition === 'blending' && job.corner === 'blend' && plan.segs[i + 1]!.turn > 0.5 ? job.tolerance : '',
      round(s.vin, 2), round(s.vout, 2), round(s.time, 4)].join(',')
  })
  return [head, ...rows].join('\n') + '\n'
}
