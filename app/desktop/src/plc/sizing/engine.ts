/** Servo sizing: mechanism + one motion cycle → motor-side inertia, torque per phase, peak / RMS torque, speed,
 *  power and regeneration, then checks per candidate motor. hmi/backend/sizing_engine.py is a line-by-line port
 *  for agents; hmi/tests/fixtures/sizing_cases.json keeps both in step. */

export type MechKind = 'ballscrew' | 'belt' | 'rack' | 'rotary'
export const mechKinds: { key: MechKind; label: string; unit: 'mm' | '°' }[] = [
  { key: 'ballscrew', label: '丝杠', unit: 'mm' },
  { key: 'belt', label: '同步带', unit: 'mm' },
  { key: 'rack', label: '齿轮齿条', unit: 'mm' },
  { key: 'rotary', label: '转盘', unit: '°' },
]
export interface Mechanism {
  kind: MechKind
  mass: number; angle: number; friction: number; efficiency: number; force: number
  lead: number; screwDiameter: number; screwLength: number
  pulleyDiameter: number; pulleyInertia: number; beltMass: number
  loadInertia: number; frictionTorque: number
}
export interface Drive { ratio: number; gearEfficiency: number; gearInertia: number; couplingInertia: number }
export interface Move { id: string; kind: 'move' | 'dwell'; distance: number; time: number; accel: number }
export interface Motor { id: string; name: string; ratedPower: number; ratedTorque: number; peakTorque: number; ratedSpeed: number; maxSpeed: number; inertia: number }
export interface Sizing {
  name: string; description: string
  mechanism: Mechanism; drive: Drive; moves: Move[]; motors: Motor[]; selected: string
  safety: number; inertiaLimit: number; brake: boolean
}

export const MAX_MOVES = 60, MAX_MOTORS = 20
const G = 9.80665, STEEL = 7850, CM2 = 1e-4, TAU = 2 * Math.PI
export const rpm = (w: number) => w * 60 / TAU
export const round = (v: number, digits = 3) => { const f = 10 ** digits; return Math.round(v * f) / f }
const num = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) ? v : d

export const defaultMechanism: Mechanism = {
  kind: 'ballscrew', mass: 10, angle: 0, friction: 0.05, efficiency: 0.9, force: 0,
  lead: 10, screwDiameter: 16, screwLength: 500, pulleyDiameter: 40, pulleyInertia: 1, beltMass: 0.3, loadInertia: 100, frictionTorque: 0,
}
export const defaultDrive: Drive = { ratio: 1, gearEfficiency: 1, gearInertia: 0, couplingInertia: 0.1 }

export function nextId(prefix: 'v' | 'm', used: { id: string }[]) {
  let n = used.length + 1
  const ids = new Set(used.map(u => u.id))
  while (ids.has(prefix + n)) n++
  return prefix + n
}

export function normalize(raw: any): Sizing {
  const str = (v: unknown, d = '') => typeof v === 'string' ? v : d
  const m = raw?.mechanism ?? {}, d = raw?.drive ?? {}
  const mechanism = Object.fromEntries(Object.entries(defaultMechanism).map(([k, v]) => [k, k === 'kind' ? (mechKinds.some(x => x.key === m.kind) ? m.kind : v) : num(m[k], v as number)])) as unknown as Mechanism
  const drive = Object.fromEntries(Object.entries(defaultDrive).map(([k, v]) => [k, num(d[k], v)])) as unknown as Drive
  return {
    name: str(raw?.name, '新选型'), description: str(raw?.description), mechanism, drive,
    moves: Array.isArray(raw?.moves) ? raw.moves.filter((x: any) => x && typeof x.id === 'string').map((x: any) => ({
      id: x.id, kind: x.kind === 'dwell' ? 'dwell' : 'move', distance: num(x.distance, 0), time: num(x.time, 0), accel: num(x.accel, 0),
    })) : [],
    motors: Array.isArray(raw?.motors) ? raw.motors.filter((x: any) => x && typeof x.id === 'string').map((x: any) => ({
      id: x.id, name: str(x.name, '电机'), ratedPower: num(x.ratedPower, 0), ratedTorque: num(x.ratedTorque, 0), peakTorque: num(x.peakTorque, 0),
      ratedSpeed: num(x.ratedSpeed, 0), maxSpeed: num(x.maxSpeed, 0), inertia: num(x.inertia, 0),
    })) : [],
    selected: str(raw?.selected), safety: num(raw?.safety, 1.5), inertiaLimit: num(raw?.inertiaLimit, 10), brake: raw?.brake === true,
  }
}

// ---------- Calculation ----------

export type PhaseKind = 'acc' | 'const' | 'dec' | 'dwell'
export interface Phase {
  move: number; kind: PhaseKind; t0: number; t1: number  // ms
  w0: number; w1: number; alpha: number                   // motor rad/s, rad/s²
  load: number                                             // N·m at the motor shaft, without the rotor
}
export interface Issue { level: 'error' | 'warn'; kind: string; text: string; move?: number }
export interface MotorCheck {
  id: string; peak: number; rms: number; ratio: number | null; peakMargin: number; rmsMargin: number
  peakPower: number; regenEnergy: number; regenPower: number; ok: boolean; issues: Issue[]
}
export interface Analysis {
  cycle: number; phases: Phase[]
  shaftInertia: number   // kg·cm² at the load shaft
  loadInertia: number    // kg·cm² at the motor shaft, gearbox and coupling included
  maxSpeed: number       // rpm
  peak: number; rms: number   // N·m without the rotor
  peakPower: number; regenEnergy: number; regenPower: number
  minRotor: number       // kg·cm² for the inertia ratio limit
  issues: Issue[]
  motors: MotorCheck[]
  best?: { inertiaRatio: number; speedRatio: number | null }
}

/** Load-shaft radians per distance unit (mm or degree). */
function perUnit(m: Mechanism) {
  if (m.kind === 'ballscrew') return m.lead > 0 ? TAU / (m.lead / 1000) / 1000 : 0
  if (m.kind === 'rotary') return Math.PI / 180
  return m.pulleyDiameter > 0 ? 2 / m.pulleyDiameter : 0
}
/** Metres per load-shaft radian (lever arm) for linear mechanisms. */
function arm(m: Mechanism) {
  if (m.kind === 'ballscrew') return m.lead / 1000 / TAU
  return m.pulleyDiameter / 2000
}

export function shaftInertia(m: Mechanism) {
  if (m.kind === 'ballscrew') {
    const d = m.screwDiameter / 1000, l = m.screwLength / 1000
    return m.mass * arm(m) ** 2 + Math.PI * STEEL * l * d ** 4 / 32
  }
  if (m.kind === 'belt') return (m.mass + m.beltMass) * arm(m) ** 2 + m.pulleyInertia * CM2
  if (m.kind === 'rack') return m.mass * arm(m) ** 2 + m.pulleyInertia * CM2
  return m.loadInertia * CM2
}

/** Steady load torque at the load shaft for direction s (−1, 0 standstill, +1). */
function shaftTorque(m: Mechanism, s: number) {
  if (m.kind === 'rotary') return s * m.frictionTorque
  const rad = m.angle * Math.PI / 180
  const force = s * (m.friction * m.mass * G * Math.cos(rad) + m.force) + m.mass * G * Math.sin(rad)
  return force * arm(m)
}

export function analyze(sz: Sizing): Analysis {
  const { mechanism: m, drive: d } = sz
  const issues: Issue[] = []
  const add = (level: Issue['level'], kind: string, text: string, move?: number) => issues.push({ level, kind, text, ...(move !== undefined ? { move } : {}) })
  const unit = mechKinds.find(k => k.key === m.kind)!.unit
  if (m.kind === 'ballscrew' && m.lead <= 0) add('error', 'mechanism', '导程须大于 0')
  if ((m.kind === 'belt' || m.kind === 'rack') && m.pulleyDiameter <= 0) add('error', 'mechanism', '带轮或齿轮直径须大于 0')
  if (m.efficiency <= 0 || m.efficiency > 1 || d.gearEfficiency <= 0 || d.gearEfficiency > 1) add('error', 'mechanism', '效率须在 0–1 之间且大于 0')
  if (d.ratio <= 0) add('error', 'mechanism', '减速比须大于 0')
  const eta = Math.min(Math.max(m.efficiency * d.gearEfficiency, 1e-6), 1)
  const ratio = d.ratio > 0 ? d.ratio : 1
  const k = perUnit(m) * ratio
  const jShaft = shaftInertia(m)
  const jFixed = (d.gearInertia + d.couplingInertia) * CM2
  const jLoad = jShaft / ratio ** 2
  const phases: Phase[] = []
  let t = 0
  const motorLoad = (s: number, alpha: number) => {
    const demand = jLoad * alpha + shaftTorque(m, s) / ratio
    const moving = s !== 0
    const through = !moving ? demand : demand * s >= 0 ? demand / eta : demand * eta
    return through + jFixed * alpha
  }
  sz.moves.forEach((mv, i) => {
    const n = i + 1
    if (mv.time <= 0) { if (mv.kind === 'move' && mv.distance !== 0) add('error', 'time', `第 ${n} 段时间须大于 0`, i); return }
    if (mv.kind === 'dwell' || mv.distance === 0) {
      const hold = sz.brake ? 0 : motorLoad(0, 0)
      phases.push({ move: i, kind: 'dwell', t0: t, t1: t + mv.time, w0: 0, w1: 0, alpha: 0, load: hold })
      t += mv.time
      return
    }
    let ta = mv.accel
    if (ta <= 0 || ta * 2 > mv.time + 1e-9) {
      add('error', 'accel', `第 ${n} 段加减速时间须大于 0 且不超过时间的一半（${round(mv.time / 2, 1)} ms）`, i)
      ta = Math.min(Math.max(ta, mv.time / 2), mv.time / 2)
    }
    const s = Math.sign(mv.distance)
    const w = mv.distance * k / ((mv.time - ta) / 1000)
    const alpha = w / (ta / 1000)
    const tc = mv.time - 2 * ta
    phases.push({ move: i, kind: 'acc', t0: t, t1: t + ta, w0: 0, w1: w, alpha, load: motorLoad(s, alpha) })
    if (tc > 1e-9) phases.push({ move: i, kind: 'const', t0: t + ta, t1: t + ta + tc, w0: w, w1: w, alpha: 0, load: motorLoad(s, 0) })
    phases.push({ move: i, kind: 'dec', t0: t + ta + tc, t1: t + mv.time, w0: w, w1: 0, alpha: -alpha, load: motorLoad(s, -alpha) })
    t += mv.time
    if (Math.abs(mv.distance) > 0 && Math.abs(w) === 0) add('error', 'mechanism', `第 ${n} 段无法换算到电机转速（${unit}）`, i)
  })
  const cycle = t
  if (!phases.some(p => p.kind !== 'dwell')) add('warn', 'empty', '还没有运动段')
  const stats = (rotor: number) => {
    let peak = 0, sq = 0, peakPower = 0, regen = 0
    for (const p of phases) {
      const torque = p.load + rotor * p.alpha
      const dt = (p.t1 - p.t0) / 1000
      peak = Math.max(peak, Math.abs(torque))
      sq += torque * torque * dt
      peakPower = Math.max(peakPower, Math.abs(torque * p.w0), Math.abs(torque * p.w1))
      const wAvg = (p.w0 + p.w1) / 2
      if (torque * wAvg < 0) regen += Math.abs(torque * wAvg) * dt
    }
    const seconds = cycle / 1000
    return { peak, rms: seconds > 0 ? Math.min(peak, Math.sqrt(sq / seconds)) : 0, peakPower, regen, regenPower: seconds > 0 ? regen / seconds : 0 }
  }
  const base = stats(0)
  const maxSpeed = rpm(Math.max(0, ...phases.map(p => Math.max(Math.abs(p.w0), Math.abs(p.w1)))))
  const loadInertia = (jLoad + jFixed) / CM2
  const limit = sz.inertiaLimit > 0 ? sz.inertiaLimit : 10
  const safety = sz.safety > 0 ? sz.safety : 1
  const motors: MotorCheck[] = sz.motors.map(motor => {
    const st = stats(motor.inertia * CM2)
    const mi: Issue[] = []
    const ratioJ = motor.inertia > 0 ? loadInertia / motor.inertia : null
    const peakMargin = st.peak > 0 ? motor.peakTorque / st.peak : Infinity
    const rmsMargin = st.rms > 0 ? motor.ratedTorque / st.rms : Infinity
    if (peakMargin < safety) mi.push({ level: 'error', kind: 'peak', text: `峰值转矩 ${round(st.peak)} N·m，最大转矩只有 ${round(peakMargin, 2)} 倍余量（要求 ${safety}）` })
    if (maxSpeed > motor.maxSpeed + 1e-9) mi.push({ level: 'error', kind: 'speed', text: `最高转速 ${round(maxSpeed, 0)} rpm 超过电机最高转速 ${motor.maxSpeed} rpm` })
    if (rmsMargin < 1) mi.push({ level: 'error', kind: 'rms', text: `有效转矩 ${round(st.rms)} N·m 超过额定转矩 ${motor.ratedTorque} N·m` })
    else if (rmsMargin < safety) mi.push({ level: 'warn', kind: 'rms', text: `有效转矩 ${round(st.rms)} N·m，额定转矩只有 ${round(rmsMargin, 2)} 倍余量（要求 ${safety}）` })
    else if (maxSpeed > motor.ratedSpeed + 1e-9 && maxSpeed <= motor.maxSpeed) mi.push({ level: 'warn', kind: 'field', text: `最高转速 ${round(maxSpeed, 0)} rpm 超过额定转速 ${motor.ratedSpeed} rpm，高速段可用转矩下降，请对照转矩—转速曲线` })
    if (ratioJ !== null && ratioJ > limit) mi.push({ level: 'warn', kind: 'inertia', text: `惯量比 ${round(ratioJ, 1)} 超过上限 ${limit}，响应和稳定性会变差` })
    return { id: motor.id, peak: st.peak, rms: st.rms, ratio: ratioJ, peakMargin, rmsMargin, peakPower: st.peakPower, regenEnergy: st.regen, regenPower: st.regenPower,
      ok: !mi.some(x => x.level === 'error'), issues: mi }
  })
  const chosen = sz.motors.find(x => x.id === sz.selected)
  let best: Analysis['best']
  if (chosen && chosen.inertia > 0 && jShaft > 0 && motors.find(m => m.id === chosen.id)?.ok && !issues.some(x => x.level === 'error')) {
    const speedRatio = maxSpeed > 0 && chosen.ratedSpeed > 0 ? ratio * chosen.ratedSpeed / maxSpeed : null
    best = { inertiaRatio: Math.sqrt(jShaft / CM2 / chosen.inertia), speedRatio }
  }
  return {
    cycle, phases, shaftInertia: jShaft / CM2, loadInertia, maxSpeed, peak: base.peak, rms: base.rms,
    peakPower: base.peakPower, regenEnergy: base.regen, regenPower: base.regenPower, minRotor: loadInertia / limit, issues, motors,
    ...(best ? { best } : {}),
  }
}

/** Torque of a phase with a motor's rotor included. */
export const phaseTorque = (p: Phase, motor?: Motor) => p.load + (motor ? motor.inertia * CM2 * p.alpha : 0)

// ---------- Export ----------

export type ExportFormat = 'report_md' | 'phases_csv'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'report_md', label: '选型计算书', vendor: 'Markdown 文本' },
  { key: 'phases_csv', label: '分段表 CSV', vendor: 'Excel' },
]
const phaseText: Record<PhaseKind, string> = { acc: '加速', const: '匀速', dec: '减速', dwell: '停顿' }
const csvCell = (v: string | number) => { const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
const fileName = (name: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || '伺服选型'

export function generate(sz: Sizing, format: ExportFormat): { filename: string; content: string } {
  const a = analyze(sz)
  const motor = sz.motors.find(x => x.id === sz.selected)
  if (format === 'phases_csv') {
    const rows: (string | number)[][] = [['段', '相', '开始 ms', '结束 ms', '起始转速 rpm', '结束转速 rpm', '角加速度 rad/s²', '负载转矩 N·m', motor ? `含 ${motor.name} 转矩 N·m` : '电机转矩 N·m']]
    for (const p of a.phases) rows.push([p.move + 1, phaseText[p.kind], round(p.t0, 1), round(p.t1, 1), round(rpm(p.w0), 1), round(rpm(p.w1), 1), round(p.alpha, 1), round(p.load, 4), round(phaseTorque(p, motor), 4)])
    return { filename: fileName(sz.name) + '_分段.csv', content: rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n' }
  }
  const m = sz.mechanism, d = sz.drive
  const kind = mechKinds.find(k => k.key === m.kind)!
  const lines = [`# ${sz.name}：伺服选型计算书`, '', sz.description, '', '## 机构与传动', '', `| 项目 | 数值 |`, `| --- | --- |`, `| 机构 | ${kind.label} |`]
  if (m.kind !== 'rotary') lines.push(`| 负载质量 | ${m.mass} kg |`, `| 安装角度 | ${m.angle}° |`, `| 摩擦系数 | ${m.friction} |`, `| 外部阻力 | ${m.force} N |`)
  if (m.kind === 'ballscrew') lines.push(`| 导程 | ${m.lead} mm |`, `| 丝杠 | Φ${m.screwDiameter} × ${m.screwLength} mm |`)
  if (m.kind === 'belt') lines.push(`| 带轮直径 | ${m.pulleyDiameter} mm |`, `| 带轮惯量 | ${m.pulleyInertia} kg·cm² |`, `| 皮带质量 | ${m.beltMass} kg |`)
  if (m.kind === 'rack') lines.push(`| 齿轮分度圆 | ${m.pulleyDiameter} mm |`, `| 齿轮惯量 | ${m.pulleyInertia} kg·cm² |`)
  if (m.kind === 'rotary') lines.push(`| 负载惯量 | ${m.loadInertia} kg·cm² |`, `| 摩擦转矩 | ${m.frictionTorque} N·m |`)
  lines.push(`| 机械效率 | ${m.efficiency} |`, `| 减速比 | ${d.ratio} |`, `| 减速机效率 | ${d.gearEfficiency} |`, `| 减速机 + 联轴器惯量 | ${round(d.gearInertia + d.couplingInertia)} kg·cm² |`, '')
  lines.push('## 运动', '', '| 段 | 类型 | 距离 | 时间 ms | 加减速 ms |', '| --- | --- | --- | --- | --- |')
  sz.moves.forEach((mv, i) => lines.push(`| ${i + 1} | ${mv.kind === 'dwell' ? '停顿' : '运动'} | ${mv.kind === 'dwell' ? '' : `${mv.distance} ${kind.unit}`} | ${mv.time} | ${mv.kind === 'dwell' ? '' : mv.accel} |`))
  lines.push('', `循环时间 ${round(a.cycle, 1)} ms${sz.brake ? '，停顿时抱闸' : ''}。`, '', '## 需求（不含转子）', '', '| 项目 | 数值 |', '| --- | --- |',
    `| 负载惯量（负载轴） | ${round(a.shaftInertia)} kg·cm² |`, `| 负载惯量（电机轴） | ${round(a.loadInertia)} kg·cm² |`,
    `| 最高转速 | ${round(a.maxSpeed, 0)} rpm |`, `| 峰值转矩 | ${round(a.peak)} N·m |`, `| 有效转矩 | ${round(a.rms)} N·m |`,
    `| 惯量比 ${sz.inertiaLimit} 以内所需转子惯量 | ≥ ${round(a.minRotor)} kg·cm² |`, '')
  if (sz.motors.length) {
    lines.push('## 候选电机', '', `安全系数 ${sz.safety}，惯量比上限 ${sz.inertiaLimit}。`, '',
      '| 电机 | 额定 / 最大转矩 N·m | 额定 / 最高转速 rpm | 转子惯量 kg·cm² | 峰值转矩 | 有效转矩 | 惯量比 | 再生功率 W | 结论 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    sz.motors.forEach((x, i) => {
      const c = a.motors[i]!
      lines.push(`| ${x.name}${x.id === sz.selected ? '（选用）' : ''} | ${x.ratedTorque} / ${x.peakTorque} | ${x.ratedSpeed} / ${x.maxSpeed} | ${x.inertia} | ${round(c.peak)} | ${round(c.rms)} | ${c.ratio === null ? '—' : round(c.ratio, 1)} | ${round(c.regenPower, 1)} | ${c.ok ? (c.issues.length ? '可用，有提醒' : '可用') : '不可用'} |`)
    })
    for (const [i, x] of sz.motors.entries()) for (const issue of a.motors[i]!.issues) lines.push(`- ${x.name}：${issue.text}`)
    lines.push('')
  }
  if (a.best) lines.push(`惯量匹配的最佳减速比约 ${round(a.best.inertiaRatio, 2)}${a.best.speedRatio ? `；最高转速不超过额定转速时，减速比最大 ${round(a.best.speedRatio, 2)}` : ''}。`, '')
  if (a.issues.length) lines.push('## 输入问题', '', ...a.issues.map(i => `- ${i.text}`), '')
  lines.push('由 HMI Studio 伺服选型生成。计算未计入电机转矩—转速曲线和温升，请以厂家样本复核。', '')
  return { filename: fileName(sz.name) + '_选型计算书.md', content: lines.join('\r\n') }
}

// ---------- Templates ----------

/** Typical 3000 rpm low-inertia servo figures, marked as examples: replace them with the catalogue's data. */
export const exampleMotors: Motor[] = [
  { id: 'm1', name: '示例 200 W', ratedPower: 200, ratedTorque: 0.64, peakTorque: 1.91, ratedSpeed: 3000, maxSpeed: 6000, inertia: 0.14 },
  { id: 'm2', name: '示例 400 W', ratedPower: 400, ratedTorque: 1.27, peakTorque: 3.82, ratedSpeed: 3000, maxSpeed: 6000, inertia: 0.26 },
  { id: 'm3', name: '示例 750 W', ratedPower: 750, ratedTorque: 2.39, peakTorque: 7.16, ratedSpeed: 3000, maxSpeed: 6000, inertia: 0.87 },
]
const mv = (id: string, distance: number, time: number, accel: number): Move => ({ id, kind: 'move', distance, time, accel })
const dw = (id: string, time: number): Move => ({ id, kind: 'dwell', distance: 0, time, accel: 0 })
const base = (patch: Partial<Sizing>): Sizing => ({
  name: '', description: '', mechanism: { ...defaultMechanism }, drive: { ...defaultDrive }, moves: [], motors: structuredClone(exampleMotors),
  selected: 'm2', safety: 1.5, inertiaLimit: 10, brake: false, ...patch,
})

export const templates: { key: string; title: string; hint: string; sizing: Sizing }[] = [
  {
    key: 'screw', title: '丝杠水平模组', hint: '20 kg，导程 20，300 mm 往返',
    sizing: base({ name: '丝杠水平模组', description: '水平丝杠模组，负载 20 kg，300 mm 往返，各停 300 ms。',
      mechanism: { ...defaultMechanism, kind: 'ballscrew', mass: 20, lead: 20, screwDiameter: 16, screwLength: 600 },
      moves: [mv('v1', 300, 600, 100), dw('v2', 300), mv('v3', -300, 600, 100), dw('v4', 300)] }),
  },
  {
    key: 'vertical', title: '丝杠竖直轴', hint: '8 kg 上下 150 mm，重力常在',
    sizing: base({ name: '丝杠竖直轴', description: '竖直丝杠，负载 8 kg，上升 150 mm、停顿、下降。停顿时不抱闸。',
      mechanism: { ...defaultMechanism, kind: 'ballscrew', mass: 8, angle: 90, lead: 10, screwDiameter: 15, screwLength: 400 },
      moves: [mv('v1', 150, 500, 120), dw('v2', 400), mv('v3', -150, 500, 120), dw('v4', 400)], selected: 'm2' }),
  },
  {
    key: 'belt', title: '同步带横移', hint: '5 kg，带轮 Φ40，800 mm 快速往返',
    sizing: base({ name: '同步带横移', description: '同步带横移，负载 5 kg，800 mm 往返，减速比 3。',
      mechanism: { ...defaultMechanism, kind: 'belt', mass: 5, pulleyDiameter: 40, pulleyInertia: 1.6, beltMass: 0.4, friction: 0.05 },
      drive: { ratio: 3, gearEfficiency: 0.95, gearInertia: 0.05, couplingInertia: 0 },
      moves: [mv('v1', 800, 700, 150), dw('v2', 200), mv('v3', -800, 700, 150), dw('v4', 200)] }),
  },
  {
    key: 'rotary', title: '分度转盘', hint: 'Φ400 10 kg，90° 分度，减速比 10',
    sizing: base({ name: '分度转盘', description: '转盘 Φ400 mm、10 kg 加夹具，每次 90°，减速比 10。',
      mechanism: { ...defaultMechanism, kind: 'rotary', loadInertia: 2400, frictionTorque: 1 },
      drive: { ratio: 10, gearEfficiency: 0.9, gearInertia: 0.2, couplingInertia: 0 },
      moves: [mv('v1', 90, 500, 150), dw('v2', 500)], selected: 'm3' }),
  },
]
