/** Point-to-point motion planning: time-optimal rest-to-rest trapezoid and jerk-limited (7-segment) S-curve profiles,
 *  a fixed-time fit, multi-axis synchronisation and linear interpolation, sampling and exports.
 *  hmi/backend/motion_engine.py is a line-by-line port for agents; hmi/tests/fixtures/motion_cases.json keeps both in step. */

export type SyncMode = 'independent' | 'sync' | 'linear'
export type TimeMode = 'fastest' | 'fixed'
export const syncModes: { key: SyncMode; label: string; hint: string }[] = [
  { key: 'independent', label: '各自最快', hint: '每轴按自己的限值最快到位，到位时刻不同' },
  { key: 'sync', label: '同步到达', hint: '各轴同时到位，快的轴放慢；路径不是直线' },
  { key: 'linear', label: '直线插补', hint: '各轴按同一路径比例运动，轨迹是直线' },
]
export const MAX_AXES = 6, MAX_SAMPLES = 50_000, ITER = 200

export interface Axis { id: string; name: string; unit: string; start: number; end: number; vmax: number; amax: number; dmax: number; jerk: number }
export interface Motion { name: string; description: string; mode: SyncMode; timeMode: TimeMode; duration: number; cycle: number; axes: Axis[] }

/** One piece of the profile: acceleration starts at a0 and changes at jerk j for dt seconds. */
export interface Segment { dt: number; a0: number; j: number; kind: string }
export interface Issue { level: 'error' | 'warn'; kind: string; text: string; axis?: string }
export interface AxisPlan {
  id: string; distance: number; sign: number; time: number; fastest: number; trapezoid: number
  vPeak: number; aPeak: number; dPeak: number; jPeak: number; segments: Segment[]
}
export interface Plan { time: number; axes: AxisPlan[]; issues: Issue[] }

export const round = (v: number, digits = 3) => { const f = 10 ** digits; return Math.round(v * f) / f }
const num = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) ? v : d
const str = (v: unknown, d = '') => typeof v === 'string' ? v : d

export function normalize(raw: any): Motion {
  const axes = Array.isArray(raw?.axes) ? raw.axes.slice(0, MAX_AXES).map((a: any, i: number): Axis => ({
    id: str(a?.id) || 'a' + (i + 1), name: str(a?.name) || 'Axis' + (i + 1), unit: str(a?.unit, 'mm'),
    start: num(a?.start, 0), end: num(a?.end, 100), vmax: num(a?.vmax, 100), amax: num(a?.amax, 1000), dmax: num(a?.dmax, 1000), jerk: num(a?.jerk, 0),
  })) : []
  return {
    name: str(raw?.name, '新规划'), description: str(raw?.description),
    mode: syncModes.some(m => m.key === raw?.mode) ? raw.mode : 'independent',
    timeMode: raw?.timeMode === 'fixed' ? 'fixed' : 'fastest',
    duration: num(raw?.duration, 1), cycle: num(raw?.cycle, 4), axes,
  }
}

// ---------- Single profile ----------

/** Segments that take speed from 0 to v (sign +1) or from v to 0 (sign −1) with limit a and jerk j (0 = no jerk limit). */
function ramp(v: number, a: number, j: number, sign: number, names: [string, string, string]): Segment[] {
  if (v <= 0) return []
  if (j <= 0) return [{ dt: v / a, a0: sign * a, j: 0, kind: names[1] }]
  if (v / a >= a / j) {
    const tj = a / j, tc = v / a - a / j
    return [{ dt: tj, a0: 0, j: sign * j, kind: names[0] }, { dt: tc, a0: sign * a, j: 0, kind: names[1] }, { dt: tj, a0: sign * a, j: -sign * j, kind: names[2] }]
      .filter(s => s.dt > 0)
  }
  const tj = Math.sqrt(v) / Math.sqrt(j)
  return [{ dt: tj, a0: 0, j: sign * j, kind: names[0] }, { dt: tj, a0: sign * j * tj, j: -sign * j, kind: names[2] }]
}
const rampTime = (v: number, a: number, j: number) => v <= 0 ? 0 : j <= 0 ? v / a : v / a >= a / j ? v / a + a / j : 2 * (Math.sqrt(v) / Math.sqrt(j))
const rampDist = (v: number, a: number, j: number) => v * (rampTime(v, a, j) / 2)
export interface Limits { v: number; a: number; d: number; j: number }

/** Total move time at peak speed v (v must be reachable within distance s). */
export function timeAt(s: number, v: number, l: Limits) {
  if (s <= 0) return 0
  if (v <= 0) return Infinity
  return s / v + rampTime(v, l.a, l.j) / 2 + rampTime(v, l.d, l.j) / 2
}

/** Highest peak speed that fits distance s within the limits. */
export function reachable(s: number, l: Limits) {
  if (s <= 0) return 0
  // Each ramp alone must fit s: v²/(2a) <= s, and, when jerk-limited, v·sqrt(v/j) <= s.
  const accelerationBound = Math.sqrt(s) * (Math.SQRT2 * Math.sqrt(Math.min(l.a, l.d)))
  const jerkBound = l.j > 0 ? s ** (2 / 3) * Math.cbrt(l.j) : Infinity
  let lo = 0, hi = Math.min(l.v, accelerationBound, jerkBound)
  if (rampDist(hi, l.a, l.j) + rampDist(hi, l.d, l.j) <= s) return hi
  for (let k = 0; k < ITER; k++) {
    const mid = lo + (hi - lo) / 2
    if (rampDist(mid, l.a, l.j) + rampDist(mid, l.d, l.j) <= s) lo = mid; else hi = mid
  }
  return lo
}

/** Rest-to-rest profile over distance s ≥ 0 at peak speed v. */
export function profile(s: number, v: number, l: Limits): Segment[] {
  if (s <= 0 || v <= 0) return []
  const up = ramp(v, l.a, l.j, 1, ['加加速', '匀加速', '减加速'])
  const down = ramp(v, l.d, l.j, -1, ['加减速', '匀减速', '减减速'])
  const cruise = (s - rampDist(v, l.a, l.j) - rampDist(v, l.d, l.j)) / v
  return [...up, ...(cruise > (s / v) * 1e-12 ? [{ dt: cruise, a0: 0, j: 0, kind: '匀速' }] : []), ...down]
}

/** Smallest peak speed that still covers s within time t (the caller checks that t is reachable). */
export function fitSpeed(s: number, t: number, l: Limits) {
  const vf = reachable(s, l)
  if (s <= 0 || timeAt(s, vf, l) >= t) return vf
  // On the reachable branch the ramps occupy at most s, so timeAt(v) <= 2s/v.
  let lo = 0, hi = Math.min(vf, 2 * (s / t))
  for (let k = 0; k < ITER; k++) {
    const mid = lo + (hi - lo) / 2
    if (mid > 0 && timeAt(s, mid, l) <= t) hi = mid; else lo = mid
  }
  return hi
}

export const totalTime = (segments: Segment[]) => segments.reduce((sum, seg) => sum + seg.dt, 0)

// ---------- Plan ----------

const limitsOf = (a: Axis): Limits => ({ v: a.vmax, a: a.amax, d: a.dmax, j: a.jerk })

export function check(m: Motion): Issue[] {
  const issues: Issue[] = []
  if (!m.axes.length) issues.push({ level: 'error', kind: 'empty', text: '还没有轴' })
  const ids = new Set<string>()
  for (const a of m.axes) {
    if (ids.has(a.id)) issues.push({ level: 'error', kind: 'duplicate', text: `轴 id ${a.id} 重复`, axis: a.id })
    ids.add(a.id)
    if (!(a.vmax > 0 && a.amax > 0 && a.dmax > 0)) issues.push({ level: 'error', kind: 'limit', text: `${a.name}：最大速度、加速度和减速度须大于 0`, axis: a.id })
    if (a.jerk < 0) issues.push({ level: 'error', kind: 'limit', text: `${a.name}：加加速度不能为负`, axis: a.id })
    if (a.end === a.start) issues.push({ level: 'warn', kind: 'zero', text: `${a.name}：起点和终点相同，不运动`, axis: a.id })
  }
  if (m.timeMode === 'fixed' && !(m.duration > 0)) issues.push({ level: 'error', kind: 'duration', text: '指定时间须大于 0' })
  if (!(m.cycle > 0)) issues.push({ level: 'error', kind: 'cycle', text: '采样周期须大于 0' })
  if (m.mode === 'linear') {
    const moving = m.axes.filter(a => a.end !== a.start)
    if (moving.some(a => a.jerk > 0) && moving.some(a => a.jerk <= 0)) issues.push({ level: 'warn', kind: 'jerk', text: '直线插补中有的轴不限加加速度：路径按限值的轴取 S 曲线' })
  }
  return issues
}

function axisPlan(a: Axis, segments: Segment[], distance: number, fastest: number, trapezoid: number, scale = 1): AxisPlan {
  const sign = distance < 0 ? -1 : 1
  const segs = scale === 0 ? (segments.length ? [{ dt: totalTime(segments), a0: 0, j: 0, kind: '静止' }] : [])
    : scale === 1 ? segments : segments.map(s => ({ ...s, a0: s.a0 * scale, j: s.j * scale }))
  let v = 0, vPeak = 0, aPeak = 0, dPeak = 0, jPeak = 0
  for (const s of segs) {
    const a1 = s.a0 + s.j * s.dt
    aPeak = Math.max(aPeak, s.a0, a1); dPeak = Math.max(dPeak, -s.a0, -a1); jPeak = Math.max(jPeak, Math.abs(s.j))
    v += s.a0 * s.dt + s.j * s.dt * s.dt / 2
    vPeak = Math.max(vPeak, v)
  }
  return { id: a.id, distance, sign, time: totalTime(segs), fastest, trapezoid, vPeak, aPeak, dPeak, jPeak, segments: segs }
}

export function plan(m: Motion): Plan {
  const issues = check(m)
  if (issues.some(i => i.level === 'error')) return { time: 0, axes: [], issues }
  const fixed = m.timeMode === 'fixed' ? m.duration : 0
  const axes: AxisPlan[] = []
  if (m.mode === 'linear') {
    // Path coordinate u from 0 to 1; each axis' limits divided by its distance bound the path.
    const moving = m.axes.filter(a => a.end !== a.start)
    const pick = (f: (a: Axis) => number) => moving.length ? Math.min(...moving.map(a => f(a) / Math.abs(a.end - a.start))) : 1
    const jerky = moving.filter(a => a.jerk > 0)
    const path: Limits = { v: pick(a => a.vmax), a: pick(a => a.amax), d: pick(a => a.dmax),
      j: jerky.length ? Math.min(...jerky.map(a => a.jerk / Math.abs(a.end - a.start))) : 0 }
    const s = moving.length ? 1 : 0
    const vf = reachable(s, path)
    const fastest = timeAt(s, vf, path)
    const trapezoid = timeAt(s, reachable(s, { ...path, j: 0 }), { ...path, j: 0 })
    if (s && (![...Object.values(path), fastest, trapezoid].every(Number.isFinite) || fastest <= 0 || trapezoid <= 0)) {
      issues.push({ level: 'error', kind: 'range', text: '直线插补的行程与限值超出可计算范围' })
      return { time: 0, axes: [], issues }
    }
    if (fixed && fastest > fixed * (1 + 1e-9)) issues.push({ level: 'error', kind: 'time', text: `指定时间 ${round(fixed, 4)} s 不够：直线插补最快需要 ${round(fastest, 4)} s` })
    const v = fixed && fastest <= fixed * (1 + 1e-9) ? fitSpeed(s, fixed, path) : vf
    const segs = profile(s, v, path)
    for (const a of m.axes) {
      const d = a.end - a.start
      axes.push(axisPlan(a, segs, d, fastest, trapezoid, Math.abs(d)))
    }
    if (fixed && fastest <= fixed * (1 + 1e-9)) for (const p of axes) padTo(p, fixed)
    return { time: axes.length ? Math.max(...axes.map(p => p.time)) : 0, axes, issues }
  }
  const base = m.axes.map(a => {
    const d = a.end - a.start, s = Math.abs(d), l = limitsOf(a)
    const vf = reachable(s, l)
    return { a, d, s, l, vf, fastest: timeAt(s, vf, l), trapezoid: timeAt(s, reachable(s, { ...l, j: 0 }), { ...l, j: 0 }) }
  })
  for (const b of base) {
    if (b.s > 0 && (![b.s, b.fastest, b.trapezoid].every(Number.isFinite) || b.fastest <= 0 || b.trapezoid <= 0)) {
      issues.push({ level: 'error', kind: 'range', axis: b.a.id, text: `${b.a.name}：行程与限值超出可计算范围` })
    }
  }
  if (issues.some(i => i.level === 'error')) return { time: 0, axes: [], issues }
  const slowest = Math.max(0, ...base.map(b => b.fastest))
  const target = fixed || (m.mode === 'sync' ? slowest : 0)
  for (const b of base) {
    let v = b.vf
    if (target) {
      if (b.fastest > target * (1 + 1e-9)) issues.push({ level: 'error', kind: 'time', axis: b.a.id, text: `${b.a.name}：指定时间 ${round(target, 4)} s 不够，最快需要 ${round(b.fastest, 4)} s` })
      else v = fitSpeed(b.s, target, b.l)
    }
    const p = axisPlan(b.a, profile(b.s, v, b.l), b.d, b.fastest, b.trapezoid)
    if (target && b.fastest <= target * (1 + 1e-9)) padTo(p, target)
    axes.push(p)
  }
  return { time: Math.max(0, ...axes.map(p => p.time)), axes, issues }
}

/** A zero-distance axis (or rounding residue) waits until the common end time. */
function padTo(p: AxisPlan, t: number) {
  const gap = t - p.time
  if (gap > 1e-9 && p.segments.length === 0) { p.segments = [{ dt: gap, a0: 0, j: 0, kind: '静止' }]; p.time = t }
}

// ---------- Sampling ----------

export interface State { p: number; v: number; a: number; j: number }

/** State of one axis at time t (position relative to its start, in the move's direction). */
export function stateAt(p: AxisPlan, t: number): State {
  let pos = 0, v = 0, time = 0
  for (const [index, s] of p.segments.entries()) {
    const end = time + s.dt
    // Allow accumulation roundoff when evaluating the requested final time.
    if (t <= end || (index === p.segments.length - 1 && t <= end + 2 * Number.EPSILON * end)) {
      const x = Math.min(s.dt, Math.max(0, t - time))
      return { p: p.sign * (pos + v * x + s.a0 * x * x / 2 + s.j * x * x * x / 6), v: p.sign * (v + s.a0 * x + s.j * x * x / 2), a: p.sign * (s.a0 + s.j * x), j: p.sign * s.j }
    }
    pos += v * s.dt + s.a0 * s.dt * s.dt / 2 + s.j * s.dt ** 3 / 6
    v += s.a0 * s.dt + s.j * s.dt * s.dt / 2
    time += s.dt
  }
  return { p: p.sign * pos, v: 0, a: 0, j: 0 }
}

/** Every axis sampled every `cycle` ms over the whole plan (end point included). */
export function sample(m: Motion, pl: Plan, cycle = m.cycle) {
  const dt = cycle / 1000
  const n = Math.min(MAX_SAMPLES, Math.floor(pl.time / dt) + 1)
  const t: number[] = []
  for (let k = 0; k < n; k++) t.push(k * dt)
  const last = t.at(-1)!
  if (n > 1 && Math.abs(pl.time - last) <= 2 * Number.EPSILON * pl.time) t[n - 1] = pl.time
  else if (last < pl.time && n < MAX_SAMPLES) t.push(pl.time)
  const axes = pl.axes.map((p, i) => {
    const start = m.axes[i]!.start
    const pos: number[] = [], vel: number[] = [], acc: number[] = []
    for (const tt of t) { const s = stateAt(p, tt); pos.push(start + s.p); vel.push(s.v); acc.push(s.a) }
    return { id: p.id, pos, vel, acc }
  })
  return { t, axes, truncated: t.at(-1)! < pl.time }
}

// ---------- Export ----------

export type ExportFormat = 'params_md' | 'setpoints_csv'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'params_md', label: '运动参数表', vendor: 'MC_MoveAbsolute（博途 / CODESYS）' },
  { key: 'setpoints_csv', label: '设定点 CSV', vendor: 'Excel / 凸轮表' },
]
const fileName = (name: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || '运动规划'
const g = (v: number) => String(Number(v.toPrecision(6)))

export function generate(m: Motion, format: ExportFormat): { filename: string; content: string; warning?: string } {
  const pl = plan(m)
  if (format === 'setpoints_csv') {
    const smp = sample(m, pl)
    const head = ['时间 s', ...m.axes.flatMap(a => [`${a.name} 位置 ${a.unit}`, `${a.name} 速度 ${a.unit}/s`, `${a.name} 加速度 ${a.unit}/s²`])]
    const rows = [head.join(',')]
    smp.t.forEach((t, k) => rows.push([round(t, 6), ...smp.axes.flatMap(x => [round(x.pos[k]!, 6), round(x.vel[k]!, 6), round(x.acc[k]!, 6)])].join(',')))
    const warning = smp.truncated ? `采样已达 ${MAX_SAMPLES.toLocaleString('zh-CN')} 点上限，未包含运动终点。增大采样周期可覆盖全程。` : undefined
    return { filename: fileName(m.name) + '_设定点.csv', content: rows.join('\r\n') + '\r\n', ...(warning ? { warning } : {}) }
  }
  const mode = syncModes.find(x => x.key === m.mode)!
  const lines = [`# ${m.name}：运动参数`, '', m.description, '',
    `${mode.label}，${m.timeMode === 'fixed' ? `指定时间 ${m.duration} s` : '最快'}，总时间 ${g(pl.time)} s。`, '']
  if (pl.issues.length) lines.push(...pl.issues.map(i => `- ${i.level === 'error' ? '错误' : '提醒'}：${i.text}`), '')
  lines.push('## MC_MoveAbsolute 参数', '',
    '| 轴 | Position | Velocity | Acceleration | Deceleration | Jerk | 时间 s |', '| --- | --- | --- | --- | --- | --- | --- |')
  pl.axes.forEach((p, i) => {
    const a = m.axes[i]!
    lines.push(`| ${a.name} | ${g(a.end)} ${a.unit} | ${g(p.vPeak)} | ${g(p.aPeak)} | ${g(p.dPeak)} | ${p.jPeak ? g(p.jPeak) : '0（梯形）'} | ${g(p.time)} |`)
  })
  lines.push('', '速度单位为 位置单位/s，加速度 /s²，jerk /s³。轴从起点静止开始，用上表参数调用 MC_MoveAbsolute 即可复现规划曲线；',
    '博途工艺对象须在“动态 › 加加速度限值”中启用平滑，CODESYS SoftMotion 的 MC_MoveAbsolute 直接使用 Jerk 输入。不同厂家对加加速度曲线的细节处理可能略有差异。', '')
  pl.axes.forEach((p, i) => {
    const a = m.axes[i]!
    lines.push(`## ${a.name} 分段`, '', `距离 ${g(p.distance)} ${a.unit}，最快 ${g(p.fastest)} s，梯形曲线 ${g(p.trapezoid)} s。`, '',
      '| 段 | 时长 s | 起始加速度 | jerk |', '| --- | --- | --- | --- |',
      ...p.segments.map(s => `| ${s.kind} | ${g(s.dt)} | ${g(p.sign * s.a0)} | ${g(p.sign * s.j)} |`), '')
  })
  lines.push('由 HMI Studio 运动规划生成。', '')
  return { filename: fileName(m.name) + '_运动参数.md', content: lines.join('\r\n') }
}

export function nextAxisId(axes: Axis[]) {
  for (let i = 1; ; i++) if (!axes.some(a => a.id === 'a' + i)) return 'a' + i
}

// ---------- Templates ----------

const ax = (id: string, name: string, unit: string, start: number, end: number, vmax: number, amax: number, jerk: number, dmax = amax): Axis =>
  ({ id, name, unit, start, end, vmax, amax, dmax, jerk })

export const templates: { key: string; title: string; hint: string; motion: Motion }[] = [
  { key: 'single', title: '单轴丝杠', hint: '300 mm，500 mm/s，S 曲线',
    motion: { name: '单轴丝杠', description: '丝杠模组 0 → 300 mm，最快到位。', mode: 'independent', timeMode: 'fastest', duration: 1, cycle: 4,
      axes: [ax('a1', 'X', 'mm', 0, 300, 500, 5000, 100_000)] } },
  { key: 'gantry', title: '龙门直线插补', hint: 'X 800 mm、Y 300 mm 走直线',
    motion: { name: '龙门直线插补', description: 'XY 龙门从原点到 (800, 300) 走直线，Y 轴加速度较低。', mode: 'linear', timeMode: 'fastest', duration: 1, cycle: 2,
      axes: [ax('a1', 'X', 'mm', 0, 800, 1000, 8000, 200_000), ax('a2', 'Y', 'mm', 0, 300, 800, 4000, 100_000)] } },
  { key: 'pick', title: '取放同步到达', hint: 'XYZ 三轴同时到位',
    motion: { name: '取放同步到达', description: '取放机构 XYZ 同时到位，减少冲击。', mode: 'sync', timeMode: 'fastest', duration: 1, cycle: 4,
      axes: [ax('a1', 'X', 'mm', 0, 400, 1500, 10000, 300_000), ax('a2', 'Y', 'mm', 0, -150, 1200, 8000, 200_000), ax('a3', 'Z', 'mm', 50, 0, 600, 6000, 150_000)] } },
  { key: 'index', title: '分度转盘定时', hint: '90° 在 0.4 s 内完成',
    motion: { name: '分度转盘定时', description: '转盘每次分度 90°，节拍要求 0.4 s 内完成，速度按时间放慢。', mode: 'independent', timeMode: 'fixed', duration: 0.4, cycle: 2,
      axes: [ax('a1', '转盘', '°', 0, 90, 720, 7200, 150_000)] } },
]
