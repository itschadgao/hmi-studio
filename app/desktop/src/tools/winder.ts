// Winder and unwinder sizing: roll build-up, constant-surface-speed motor speed, tension with taper,
// inertia compensation and the motor checks that follow. SI units inside; inputs use the units on the form.
import { realLiteral } from './convert.ts'

export type WindMode = 'rewind' | 'unwind'
export interface Winder {
  mode: WindMode
  thickness: number   // mm
  width: number       // mm
  density: number     // g/cm³
  core: number        // mm, empty roll (core outside diameter)
  full: number        // mm, full roll
  coreInertia: number // kg·m², core and shaft at the roll
  speed: number       // m/min, line speed
  accelTime: number   // s, 0 → line speed
  stopTime: number    // s, line speed → 0 on an emergency stop
  tension: number     // N, at the core
  taper: number       // %, tension drop at the full roll
  ratio: number       // motor : roll
  efficiency: number  // %, gearbox
  friction: number    // N·m at the motor shaft
  motorInertia: number // kg·m², motor and gearbox at the motor shaft
  ratedTorque: number; maxTorque: number // N·m
  ratedSpeed: number; maxSpeed: number   // rpm
}

export const materials: { key: string; label: string; density: number; thickness: number }[] = [
  { key: 'bopp', label: 'BOPP 薄膜', density: 0.91, thickness: 0.03 },
  { key: 'pe', label: 'PE 薄膜', density: 0.92, thickness: 0.05 },
  { key: 'pet', label: 'PET 薄膜', density: 1.38, thickness: 0.025 },
  { key: 'paper', label: '纸', density: 0.8, thickness: 0.1 },
  { key: 'nonwoven', label: '无纺布', density: 0.15, thickness: 0.3 },
  { key: 'alu', label: '铝箔', density: 2.7, thickness: 0.02 },
  { key: 'copper', label: '铜箔', density: 8.96, thickness: 0.012 },
]

export const defaultWinder: Winder = {
  mode: 'rewind', thickness: 0.03, width: 1000, density: 0.91, core: 90, full: 600, coreInertia: 0.02,
  speed: 150, accelTime: 10, stopTime: 2, tension: 150, taper: 30,
  ratio: 5, efficiency: 95, friction: 0.3, motorInertia: 0.0015,
  ratedTorque: 8, maxTorque: 24, ratedSpeed: 3000, maxSpeed: 4000,
}

/** The first input that makes the calculation meaningless, or null. */
export function winderIssue(w: Winder): string | null {
  const positive: [keyof Winder, string][] = [
    ['thickness', '材料厚度'], ['width', '幅宽'], ['density', '密度'], ['core', '空卷直径'], ['full', '满卷直径'],
    ['speed', '线速度'], ['accelTime', '加速时间'], ['stopTime', '急停时间'], ['tension', '张力'], ['ratio', '减速比'],
    ['efficiency', '传动效率'], ['ratedTorque', '额定转矩'], ['maxTorque', '最大转矩'], ['ratedSpeed', '额定转速'], ['maxSpeed', '最高转速'],
  ]
  for (const [key, name] of positive) {
    const v = w[key] as number
    if (!Number.isFinite(v) || v <= 0) return `${name}需要是大于 0 的数字。`
  }
  for (const [key, name] of [['coreInertia', '卷芯惯量'], ['friction', '摩擦转矩'], ['motorInertia', '电机惯量'], ['taper', '锥度']] as [keyof Winder, string][]) {
    const v = w[key] as number
    if (!Number.isFinite(v) || v < 0) return `${name}需要是不小于 0 的数字。`
  }
  if (w.full <= w.core) return '满卷直径需要大于空卷直径。'
  if (w.taper >= 100) return '锥度需要小于 100%。'
  if (w.efficiency > 100) return '传动效率不能超过 100%。'
  if (w.maxTorque < w.ratedTorque) return '最大转矩不能小于额定转矩。'
  if (w.maxSpeed < w.ratedSpeed) return '最高转速不能小于额定转速。'
  return null
}

export interface RollPoint {
  diameter: number      // mm
  tension: number       // N
  rollRpm: number
  motorRpm: number
  mass: number          // kg of material on the roll
  inertia: number       // kg·m² at the motor shaft, everything included
  tensionTorque: number // N·m at the motor: tension through the gearbox (negative = held back when unwinding)
  steady: number        // N·m, constant line speed
  accel: number         // N·m, line accelerating
  stop: number          // N·m, emergency stop
  ratedAvail: number    // N·m continuous available at this motor speed
  maxAvail: number      // N·m peak available at this motor speed
  power: number         // W at the motor, steady (negative = regenerating)
}

const mm = (v: number) => v / 1000

/** Everything at one roll diameter (mm). */
export function rollAt(w: Winder, diameter: number): RollPoint {
  const k = (diameter - w.core) / (w.full - w.core)
  const tension = w.tension * (1 - w.taper / 100 * k)
  const d = mm(diameter), d0 = mm(w.core), r = d / 2
  const v = w.speed / 60
  const rollRpm = w.speed / (Math.PI * d)
  const motorRpm = rollRpm * w.ratio
  const mass = w.density * 1000 * mm(w.width) * Math.PI / 4 * (d * d - d0 * d0)
  const rollInertia = mass * (d * d + d0 * d0) / 8 + w.coreInertia
  const inertia = rollInertia / w.ratio ** 2 + w.motorInertia
  const eff = w.efficiency / 100
  // Torque is positive in the turning direction, so the roll torque's sign is also the power-flow direction.
  const tensionAtRoll = (w.mode === 'rewind' ? 1 : -1) * tension * r
  const through = (torque: number) => (torque >= 0 ? torque / eff : torque * eff) / w.ratio
  const torqueAtMotor = (alpha: number) => through(tensionAtRoll + rollInertia * alpha) + w.motorInertia * alpha * w.ratio + w.friction
  const tensionTorque = through(tensionAtRoll)
  const steady = torqueAtMotor(0)
  const omega = motorRpm * 2 * Math.PI / 60
  const weaken = motorRpm > w.ratedSpeed ? w.ratedSpeed / motorRpm : 1
  return {
    diameter, tension, rollRpm, motorRpm, mass, inertia, tensionTorque, steady,
    accel: torqueAtMotor(v / (w.accelTime * r)), stop: torqueAtMotor(-v / (w.stopTime * r)),
    ratedAvail: w.ratedTorque * weaken, maxAvail: w.maxTorque * weaken, power: steady * omega,
  }
}

export const diameters = (w: Winder, steps: number) =>
  Array.from({ length: steps + 1 }, (_, i) => w.core + (w.full - w.core) * i / steps)

export interface Check { level: 'ok' | 'warn' | 'error'; text: string }
export interface WinderResult {
  points: RollPoint[]     // fine samples for charts
  length: number          // m of material on a full roll
  layers: number
  windTime: number        // min at line speed
  fullMass: number        // kg
  buildUp: number         // full / core
  torqueRange: number     // largest / smallest tension torque
  peak: RollPoint & { case: 'accel' | 'stop'; value: number }
  steadyMax: RollPoint
  regenPower: number      // W, largest steady regeneration (unwinding) or 0
  stopEnergy: number      // J returned to the drive during an emergency stop from full speed at the full roll
  checks: Check[]
}

const fmt = (v: number, digits = 1) => Number(v.toFixed(digits)).toString()

export function analyse(w: Winder, samples = 60): WinderResult {
  const points = diameters(w, samples).map(d => rollAt(w, d))
  const core = points[0]!, full = points.at(-1)!
  const length = Math.PI / 4 * (w.full ** 2 - w.core ** 2) / w.thickness / 1000
  let peak = { ...core, case: 'accel' as const, value: core.accel } as WinderResult['peak']
  for (const p of points) {
    for (const c of ['accel', 'stop'] as const) {
      if (Math.abs(p[c]) / p.maxAvail > Math.abs(peak.value) / peak.maxAvail) peak = { ...p, case: c, value: p[c] }
    }
  }
  const steadyMax = points.reduce((a, p) => Math.abs(p.steady) / p.ratedAvail > Math.abs(a.steady) / a.ratedAvail ? p : a, core)
  const tensionTorques = points.map(p => Math.abs(p.tensionTorque))
  const regenPower = Math.max(0, ...points.map(p => -p.power))
  // Constant braking torque at the full roll; integrate torque times the linear speed ramp down to zero.
  const omega = full.motorRpm * 2 * Math.PI / 60
  const stopEnergy = Math.max(0, -full.stop * omega * w.stopTime / 2)

  const checks: Check[] = []
  if (core.motorRpm > w.maxSpeed) {
    checks.push({ level: 'error', text: `空卷时电机要转 ${fmt(core.motorRpm, 0)} rpm，超过最高转速 ${fmt(w.maxSpeed, 0)} rpm：减小减速比或降低线速度。` })
  } else if (core.motorRpm > w.ratedSpeed) {
    checks.push({ level: 'warn', text: `空卷时电机 ${fmt(core.motorRpm, 0)} rpm，进入弱磁区，可用转矩按额定转速 / 实际转速下降（已计入）。` })
  }
  const peakName = peak.case === 'accel' ? '加速' : '急停'
  if (Math.abs(peak.value) > peak.maxAvail) {
    checks.push({ level: 'error', text: `${peakName}时卷径 ${fmt(peak.diameter, 0)} mm 需要 ${fmt(Math.abs(peak.value), 2)} N·m，超过此转速下最大转矩 ${fmt(peak.maxAvail, 2)} N·m。` })
  }
  if (Math.abs(steadyMax.steady) > steadyMax.ratedAvail) {
    checks.push({ level: 'error', text: `匀速时卷径 ${fmt(steadyMax.diameter, 0)} mm 需要 ${fmt(Math.abs(steadyMax.steady), 2)} N·m，超过可持续的额定转矩 ${fmt(steadyMax.ratedAvail, 2)} N·m，电机会过热。` })
  }
  const minTension = Math.min(...tensionTorques)
  if (minTension < 0.05 * w.ratedTorque) {
    checks.push({ level: 'warn', text: `最小张力转矩只有额定转矩的 ${fmt(minTension / w.ratedTorque * 100)}%，开环转矩控制下摩擦和转矩精度会占大头：建议加张力传感器闭环，或选小一号电机、增大减速比。` })
  }
  if (w.full / w.core > 10) checks.push({ level: 'warn', text: `卷径比 ${fmt(w.full / w.core)}，转速和转矩范围都很宽，空卷附近卷径计算误差较大。` })
  if (w.mode === 'unwind' && regenPower > 0) {
    checks.push({ level: 'warn', text: `放卷匀速时电机持续发电约 ${fmt(regenPower / 1000, 2)} kW，需要制动电阻、能量回馈单元或与收卷共直流母线。` })
  }
  if (!checks.some(c => c.level === 'error')) {
    checks.unshift({ level: 'ok', text: `电机转速和转矩在整个卷径范围内够用，峰值出现在${peakName}、卷径 ${fmt(peak.diameter, 0)} mm（最大转矩的 ${fmt(Math.abs(peak.value) / peak.maxAvail * 100)}%）。` })
  }
  return {
    points, length, layers: (w.full - w.core) / (2 * w.thickness), windTime: length / w.speed, fullMass: full.mass,
    buildUp: w.full / w.core, torqueRange: Math.max(...tensionTorques) / Math.max(minTension, 1e-9),
    peak, steadyMax, regenPower, stopEnergy, checks,
  }
}

/** Gearbox ratios (motor : roll) that pass the speed and torque checks, scanned on a fine log grid. */
export function ratioRange(w: Winder): { lo: number; hi: number; best: number } | null {
  let lo: number | undefined, hi = 0, best = 0, margin = -Infinity
  for (let i = 1; i <= 200; i *= 1.01) {
    const r = analyse({ ...w, ratio: i })
    if (r.checks.some(c => c.level === 'error')) continue
    lo ??= i
    hi = i
    // Prefer the ratio with the most headroom left in torque and speed at its worst point.
    const m = Math.min(1 - Math.abs(r.peak.value) / r.peak.maxAvail, 1 - Math.abs(r.steadyMax.steady) / r.steadyMax.ratedAvail,
      1 - r.points[0]!.motorRpm / w.maxSpeed)
    if (m > margin) { margin = m; best = i }
  }
  return lo === undefined ? null : { lo, hi, best }
}

/** A function block that computes the diameter from line and motor speed and gives the torque set point. */
export function winderCode(lang: 'scl' | 'st', w: Winder, name = 'FB_Winder') {
  const scl = lang === 'scl'
  const v = (n: string) => scl ? '#' + n : n
  const R = realLiteral
  const inputs: [string, string, string][] = [
    ['Enable', 'Bool', ''], ['Reset', 'Bool', ''], ['Rewind', 'Bool', w.mode === 'rewind' ? 'TRUE' : 'FALSE'],
    ['LineSpeed', 'Real', ''], ['LineAccel', 'Real', ''], ['MotorSpeed', 'Real', ''],
    ['Tension', 'Real', R(w.tension)], ['Taper', 'Real', R(w.taper)],
    ['CoreDia', 'Real', R(w.core)], ['FullDia', 'Real', R(w.full)], ['Thickness', 'Real', R(w.thickness)],
    ['Width', 'Real', R(w.width)], ['Density', 'Real', R(w.density)], ['CoreInertia', 'Real', R(w.coreInertia)],
    ['Ratio', 'Real', R(w.ratio)], ['Efficiency', 'Real', R(w.efficiency)], ['Friction', 'Real', R(w.friction)],
    ['MotorInertia', 'Real', R(w.motorInertia)], ['RatedTorque', 'Real', R(w.ratedTorque)],
    ['HoldSpeed', 'Real', R(Math.max(1, Math.round(w.speed * 0.05)))], ['FilterTime', 'Real', '0.5'], ['CycleTime', 'Real', '0.01'],
  ]
  const notes: Record<string, string> = {
    Enable: 'calculate the diameter', Reset: 'diameter back to core (rewind) or full (unwind)', Rewind: 'TRUE rewind, FALSE unwind',
    LineSpeed: 'm/min, actual line speed', LineAccel: 'm/s2, line speed ramp (+ accelerating, - braking)', MotorSpeed: 'rpm, actual winder motor speed',
    Tension: 'N at the core', Taper: '% tension drop at the full roll', CoreDia: 'mm', FullDia: 'mm', Thickness: 'mm', Width: 'mm',
    Density: 'g/cm3', CoreInertia: 'kg.m2 core and shaft', Ratio: 'motor : roll', Efficiency: '% gearbox', Friction: 'N.m at the motor',
    MotorInertia: 'kg.m2 motor and gearbox', RatedTorque: 'N.m', HoldSpeed: 'm/min, diameter held below this line speed',
    FilterTime: 's, diameter filter', CycleTime: 's, call interval of this block',
  }
  const outputs: [string, string, string][] = [
    ['Diameter', 'Real', 'mm'], ['TensionSet', 'Real', 'N, tension after taper'],
    ['TorqueSet', 'Real', 'N.m at the motor, + in the turning direction'], ['TorquePercent', 'Real', '% of rated torque'], ['Done', 'Bool', 'roll full (rewind) or empty (unwind)'],
  ]
  const locals = ['dRaw', 'dNew', 'dStep', 'k', 'r', 'dm', 'd0', 'mass', 'JRoll', 'AlphaRoll', 'RollTorque', 'Eta'].map(n => [n, 'Real'] as const)
  const decl = (items: readonly (readonly [string, string, string?])[]) => items.map(([n, t, x]) => {
    const init = x && !x.includes(' ') && !/^[a-z%]/i.test(x) || x === 'TRUE' || x === 'FALSE' ? x : ''
    const note = notes[n] ?? (init ? '' : x ?? '')
    return `      ${n} : ${t}${init ? ' := ' + init : ''};${note ? '   // ' + note : ''}`
  }).join('\n')
  const body = `// Diameter from line and motor speed, held at low speed where the ratio is unreliable.
IF ${v('Reset')} OR NOT ${v('Init')} THEN
   IF ${v('Rewind')} THEN ${v('Diameter')} := ${v('CoreDia')}; ELSE ${v('Diameter')} := ${v('FullDia')}; END_IF;
   ${v('Init')} := TRUE;
END_IF;
IF ${v('Enable')} AND ABS(${v('MotorSpeed')}) > 1.0 AND ABS(${v('LineSpeed')}) >= ${v('HoldSpeed')} THEN
   ${v('dRaw')} := ABS(${v('LineSpeed')}) * 1000.0 * ${v('Ratio')} / (3.14159265 * ABS(${v('MotorSpeed')}));
   ${v('dRaw')} := LIMIT(${v('CoreDia')}, ${v('dRaw')}, ${v('FullDia')});
   ${v('dNew')} := ${v('Diameter')} + (${v('dRaw')} - ${v('Diameter')}) * ${v('CycleTime')} / (${v('FilterTime')} + ${v('CycleTime')});
   // A roll grows (rewind) or shrinks (unwind) by two thicknesses a turn; allow twice that.
   ${v('dStep')} := 4.0 * ${v('Thickness')} * ABS(${v('MotorSpeed')}) / ${v('Ratio')} / 60.0 * ${v('CycleTime')};
   IF ${v('Rewind')} THEN
      ${v('Diameter')} := LIMIT(${v('Diameter')}, ${v('dNew')}, ${v('Diameter')} + ${v('dStep')});
   ELSE
      ${v('Diameter')} := LIMIT(${v('Diameter')} - ${v('dStep')}, ${v('dNew')}, ${v('Diameter')});
   END_IF;
END_IF;

// Tension with taper: falls linearly from the core to the full roll.
${v('k')} := (${v('Diameter')} - ${v('CoreDia')}) / (${v('FullDia')} - ${v('CoreDia')});
${v('TensionSet')} := ${v('Tension')} * (1.0 - ${v('Taper')} / 100.0 * ${v('k')});

// Inertia at the roll shaft.
${v('r')} := ${v('Diameter')} / 2000.0;
${v('dm')} := ${v('Diameter')} / 1000.0;
${v('d0')} := ${v('CoreDia')} / 1000.0;
${v('mass')} := ${v('Density')} * ${v('Width')} * 3.14159265 / 4.0 * (${v('dm')} * ${v('dm')} - ${v('d0')} * ${v('d0')});
${v('JRoll')} := ${v('mass')} * (${v('dm')} * ${v('dm')} + ${v('d0')} * ${v('d0')}) / 8.0 + ${v('CoreInertia')};
${v('AlphaRoll')} := ${v('LineAccel')} / ${v('r')};

// Apply efficiency according to the direction of net power at the roll.
${v('RollTorque')} := ${v('TensionSet')} * ${v('r')};
IF NOT ${v('Rewind')} THEN ${v('RollTorque')} := -${v('RollTorque')}; END_IF;
${v('RollTorque')} := ${v('RollTorque')} + ${v('JRoll')} * ${v('AlphaRoll')};
${v('Eta')} := ${v('Efficiency')} / 100.0;
IF ${v('RollTorque')} >= 0.0 THEN
   ${v('TorqueSet')} := ${v('RollTorque')} / ${v('Ratio')} / ${v('Eta')};
ELSE
   ${v('TorqueSet')} := ${v('RollTorque')} / ${v('Ratio')} * ${v('Eta')};
END_IF;
${v('TorqueSet')} := ${v('TorqueSet')} + ${v('MotorInertia')} * ${v('AlphaRoll')} * ${v('Ratio')} + ${v('Friction')};
${v('TorquePercent')} := ${v('TorqueSet')} / ${v('RatedTorque')} * 100.0;
IF ${v('Rewind')} THEN
   ${v('Done')} := ${v('Diameter')} >= ${v('FullDia')} - 2.0 * ${v('Thickness')};
ELSE
   ${v('Done')} := ${v('Diameter')} <= ${v('CoreDia')} + 2.0 * ${v('Thickness')};
END_IF;`
  const indented = scl ? body.split('\n').map(l => l ? '   ' + l : l).join('\n') : body
  const head = `// ${name}: winder diameter and torque set point (HMI Studio 收放卷与张力)
// Mass uses Density (g/cm3) * Width (mm) directly: g/cm3 * mm * m2 gives kg.`
  const varBlock = `   VAR_INPUT
${decl(inputs)}
   END_VAR
   VAR_OUTPUT
${decl(outputs)}
   END_VAR
   VAR
      Init : Bool;
${decl(locals)}
   END_VAR`
  return scl
    ? `${head}\nFUNCTION_BLOCK "${name}"\n{ S7_Optimized_Access := 'TRUE' }\nVERSION : 0.1\n${varBlock}\n\nBEGIN\n${indented}\nEND_FUNCTION_BLOCK\n`
    : `${head}\nFUNCTION_BLOCK ${name}\n${varBlock.replace(/^ {3}/gm, '')}\n\n${indented}\nEND_FUNCTION_BLOCK\n`
}
