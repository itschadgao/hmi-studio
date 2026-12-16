import { defaultWinder, rollAt, winderIssue, type Winder } from '../winder.ts'
import { choice, clamp, field, recovery, validate, type Values } from './model.ts'

export const tensionFields = {
  direction: choice('卷轴方向', ['收卷', '放卷']),
  feedback: choice('反馈方式', ['张力传感器', '浮辊位置']),
  speed: field('生产线速度', 'm/min', 120, 0.1, 1200),
  start: field('起始卷径', 'mm', 260, 10, 3000),
  tension: field('空卷张力', 'N', 120, 0.1, 50000),
  stiffness: field('料段等效刚度', 'N/mm', 10, 0.01, 1000),
  kp: field('比例增益', 'N·m/N', 0.012, 0, 10),
  ti: field('积分时间（0 关闭）', 'ms', 250, 0, 100000),
  load: field('扰动转矩', 'N·m', 1.2, -1000, 1000),
  accelTime: field('加速时间', 's', 1.5, 0.05, 20),
  hold: field('匀速时间', 's', 4, 0.2, 30),
  stopTime: field('减速时间', 's', 1.5, 0.05, 20),
  cycle: field('控制周期', 'ms', 5, 1, 100, true),
  sensor: field('测量滞后时间常数', 'ms', 5, 0, 500),
  damping: field('速度阻尼', 'N·m·s/rad', 0.25, 0, 10),
  feed: field('惯量前馈', '%', 90, 0, 200),
  travel: field('浮辊单侧行程', 'mm', 20, 0.1, 500),
  spring: field('浮辊刚度', 'N/mm', 3, 0.01, 100),
  drag: field('浮辊阻尼', 'N·s/mm', 0.4, 0.01, 10),
  core: field('空卷直径', 'mm', defaultWinder.core, 10, 3000),
  full: field('满卷直径', 'mm', defaultWinder.full, 10, 3000),
  thickness: field('材料厚度', 'mm', defaultWinder.thickness, 0.001, 10),
  width: field('幅宽', 'mm', defaultWinder.width, 1, 10000),
  density: field('材料密度', 'g/cm³', defaultWinder.density, 0.01, 30),
  taper: field('满卷张力降幅', '%', 10, 0, 99),
  coreInertia: field('卷芯及轴惯量', 'kg·m²', defaultWinder.coreInertia, 0, 1000),
  motorInertia: field('电机与减速机惯量', 'kg·m²', defaultWinder.motorInertia, 0, 100),
  ratio: field('减速比', '', defaultWinder.ratio, 0.1, 1000),
  efficiency: field('传动效率', '%', defaultWinder.efficiency, 1, 100),
  friction: field('电机侧摩擦转矩', 'N·m', defaultWinder.friction, 0, 1000),
  maxTorque: field('最大转矩', 'N·m', defaultWinder.maxTorque, 0.001, 10000),
  ratedSpeed: field('额定转速', 'rpm', defaultWinder.ratedSpeed, 1, 100000),
  maxSpeed: field('最高转速', 'rpm', defaultWinder.maxSpeed, 1, 100000),
}
export type Tension = Values<typeof tensionFields>

export function fromWinder(w: Winder) {
  const { mode, ratedTorque: _rated, ...data } = w
  return { ...data, start: mode === 'rewind' ? w.core : w.full, direction: mode === 'rewind' ? 0 : 1 }
}

export function simulateTension(c: Tension) {
  validate(tensionFields, c)
  const w: Winder = { ...c, mode: c.direction ? 'unwind' : 'rewind', ratedTorque: c.maxTorque }
  const issue = winderIssue(w)
  if (issue) throw new Error(issue)
  if (c.start < c.core || c.start > c.full) throw new Error('起始卷径须位于空卷和满卷直径之间。')
  const stop = c.accelTime + c.hold, duration = stop + c.stopTime + 1
  const disturbance = c.accelTime + c.hold / 4, release = c.accelTime + c.hold / 2
  const v = c.speed / 60, sign = c.direction ? -1 : 1, g = c.ratio, eta = c.efficiency / 100
  const thickness = c.thickness / 1000, k = c.stiffness * 1000
  const available = Math.PI * Math.abs(c.start ** 2 - (c.direction ? c.core : c.full) ** 2) / (4000 * c.thickness)
  if (v * ((c.accelTime + c.stopTime) / 2 + c.hold) >= available)
    throw new Error('剩余卷长不够完成本次加减速，请调整起始卷径或缩短运行时间。')
  if (c.coreInertia + c.motorInertia * g * g <= 0) throw new Error('卷芯和电机惯量不能同时为零。')
  const speedAt = (t: number) => v * Math.max(0, Math.min(1, t / c.accelTime, (stop + c.stopTime - t) / c.stopTime))
  const period = c.cycle / 1000
  if (duration / period > 30000) throw new Error('采样超过 30000 点，请缩短运行时间或加大控制周期。')

  function run(closed: boolean) {
    let radius = c.start / 2000, omega = 0, x = 0, integral = 0, sensed = 0
    const start = rollAt(w, c.start), initial = start.tension
    let elongation = initial / k, force = initial, peak = force, low = force, maxPosition = 0
    let limitedMs = 0, atStop = false, peakRpm = 0, iterations = 0, worst = 0
    const rows = [{ time: 0, target: initial, force, x, diameter: c.start, rpm: 0, speed: 0,
      torque: clamp(start.steady, c.maxTorque), limited: Math.abs(start.steady) > c.maxTorque }]
    for (let n = 0; n * period < duration - 1e-10; n++) {
      const t = n * period, end = Math.min(duration, (n + 1) * period), dt = end - t
      const roll = rollAt(w, radius * 2000)
      const jr = Math.max(c.coreInertia, (roll.inertia - c.motorInertia) * g * g)
      const surface = speedAt(t)
      const alpha = (speedAt(end) - surface) / (dt * radius) - sign * thickness * surface ** 2 / (2 * Math.PI * radius ** 3)
      const ff = alpha * c.feed / 100
      const shaft = sign * roll.tension * radius + jr * ff
      const drive = shaft * (shaft >= 0 ? 1 / eta : eta) / g + c.motorInertia * ff * g + c.friction
      const bias = drive + c.damping * g * (surface / radius - omega)
      const rpm = omega * g * 30 / Math.PI
      const cap = c.maxTorque * Math.min(1, c.ratedSpeed / Math.max(rpm, 1e-10))
      const e = closed ? sensed : 0
      const di = c.ti > 0 ? c.kp * e * dt * 1000 / c.ti : 0
      const demand = bias + sign * (integral + c.kp * e)
      const trial = demand + sign * di
      if (Math.abs(trial) <= cap || trial * sign * di <= 0) integral += di
      const torque = clamp(bias + sign * (integral + c.kp * e), cap)
      const limited = Math.abs(demand) > cap || Math.abs(trial) > cap
      if (limited) limitedMs += dt * 1000
      // Integrate the compliant span faster than the sampled controller. Keep slack as negative elongation.
      const mechanical = 0.1 / (radius * Math.sqrt(k / (jr + c.motorInertia * g * g * eta)))
      const dancer = c.feedback ? 0.2 * c.drag / (c.spring + 4 * c.stiffness) : Infinity
      const sub = Math.max(1, Math.ceil(dt / Math.min(0.001, mechanical, dancer)))
      iterations += sub
      if (iterations > 160000) throw new Error('当前刚度和惯量需要更密的积分步长，请缩短工况或核对单位。')
      const h = dt / sub
      for (let j = 0; j < sub; j++) {
        const mid = t + (j + 0.5) * h
        const load = mid >= disturbance && mid < release ? c.load : 0
        const net = torque - c.friction - sign * load
        const web = sign * force * radius
        // Invert the bidirectional gearbox equation. The sign of roll torque selects the efficiency branch.
        const factor = (jr * net + c.motorInertia * g * web >= 0 ? 1 / eta : eta) / g
        const a = (net - factor * web) / (jr * factor + c.motorInertia * g)
        const next = Math.max(0, omega + a * h)
        const turn = (omega + next) * h / 2
        const dr = sign * thickness * turn / (2 * Math.PI)
        elongation += sign * ((radius + dr / 2) * turn - speedAt(mid) * h)
        omega = next
        radius += dr
        if (radius * 2000 < c.core - 1e-7 || radius * 2000 > c.full + 1e-7)
          throw new Error('模拟中已到卷径边界，请预留更多卷长或降低速度。')
        if (c.feedback) {
          // Overdamped dancer with two web legs. Positive travel releases elastic extension.
          const nextX = clamp(x + (2 * (force - roll.tension) - c.spring * x) * h / c.drag, c.travel)
          atStop ||= Math.abs(nextX) >= c.travel
          maxPosition = Math.max(maxPosition, Math.abs(nextX))
          elongation -= 2 * (nextX - x) / 1000
          x = nextX
        }
        force = Math.max(0, elongation * k)
        const error = c.feedback ? -x * c.spring / 2 : roll.tension - force
        sensed += (error - sensed) * (c.sensor ? -Math.expm1(-h * 1000 / c.sensor) : 1)
        peak = Math.max(peak, force)
        low = Math.min(low, force)
        worst = Math.max(worst, Math.abs(roll.tension - force))
        peakRpm = Math.max(peakRpm, omega * g * 30 / Math.PI)
        if (!Number.isFinite(force + omega + x) || force > 1e8) throw new Error('模型超出计算范围，请检查刚度、负载与控制增益。')
      }
      rows.push({ time: end, target: rollAt(w, radius * 2000).tension, force, x, diameter: radius * 2000,
        rpm: omega * g * 30 / Math.PI, speed: speedAt(end) * 60, torque, limited })
    }
    const cruise = rows.filter(r => r.time >= release && r.time <= stop)
    // A single in-band sample at the end of the plateau cannot establish settling.
    const recovered = recovery(cruise, 0, r => Math.abs(r.force - r.target) <= r.target * 0.05)
    const settled = recovered !== null && cruise.at(-1)!.time - cruise[recovered]!.time >= 0.05 - 1e-10
    return { rows, peak, low, worst, peakRpm, atStop, maxPosition, limitedMs,
      recoveryMs: settled ? (cruise[recovered]!.time - release) * 1000 : null }
  }
  return { closed: run(true), open: run(false), disturbance, release }
}
