import { normalize, plan, stateAt } from '../../plc/motion/engine.ts'
import { clamp, field, recovery, validate, type Values } from './model.ts'

// Three driven nips share a virtual line shaft. Positions are compared in material coordinates.
export const axisFields = {
  distance: field('主轴行程', 'mm', 4000, 1, 100000),
  speed: field('主轴线速度', 'm/min', 60, 0.1, 1200),
  accel: field('主轴加减速度', 'mm/s²', 2500, 10, 100000),
  jerk: field('加加速度（0 梯形）', 'mm/s³', 25000, 0, 1e7),
  cross: field('轴间耦合增益', '1/s', 45, 0, 300),
  tolerance: field('轴间允许偏差', 'mm', 1, 0.001, 500),
  gain: field('位置增益', '1/s', 25, 0, 300),
  response: field('速度环时间常数', 'ms', 15, 2, 200),
  tension: field('料段预张力', 'N', 80, 0, 10000),
  stiffness: field('料段刚度', 'N/mm', 2, 0, 200),
  mass: field('单辊等效质量', 'kg', 15, 0.1, 1000),
  drag: field('中辊附加阻力', 'N', 18, 0, 2000),
  ratioA: field('A 电子齿轮比', '', 1, 0.01, 100),
  delayA: field('A 指令延时', 'ms', 1, 0, 500, true),
  vmaxA: field('A 速度上限', 'mm/s', 1500, 1, 1e5),
  amaxA: field('A 加速度上限', 'mm/s²', 6000, 10, 1e6),
  ratioB: field('B 电子齿轮比', '', 1.2, 0.01, 100),
  delayB: field('B 指令延时', 'ms', 6, 0, 500, true),
  vmaxB: field('B 速度上限', 'mm/s', 1800, 1, 1e5),
  amaxB: field('B 加速度上限', 'mm/s²', 7200, 10, 1e6),
  ratioC: field('C 电子齿轮比', '', 1, 0.01, 100),
  delayC: field('C 指令延时', 'ms', 2, 0, 500, true),
  vmaxC: field('C 速度上限', 'mm/s', 1500, 1, 1e5),
  amaxC: field('C 加速度上限', 'mm/s²', 6000, 10, 1e6),
}
export type Coordination = Values<typeof axisFields>

export function simulateAxes(c: Coordination) {
  validate(axisFields, c)
  const master = plan(normalize({ axes: [{ end: c.distance, vmax: c.speed * 1000 / 60, amax: c.accel, dmax: c.accel, jerk: c.jerk }] })).axes[0]
  if (!master || master.time > 29) throw new Error('主轴运动时间超过 29 s，请缩短行程或调高运动限值。')
  const dt = 0.001
  if (dt * Math.sqrt(3 * c.stiffness * 1000 / c.mass) > 0.25) throw new Error('刚度相对辊质量过高，请核对料段刚度与等效质量。')
  const steps = Math.ceil(master.time * 1000)
  const samples = Array.from({ length: steps + 1001 }, (_, i) => stateAt(master, i * dt))
  const axes = (['A', 'B', 'C'] as const).map(id => ({
    id, ratio: c[`ratio${id}`], delay: c[`delay${id}`], maxV: c[`vmax${id}`], maxA: c[`amax${id}`],
  }))
  function run(coupling: number) {
    const rollers = axes.map(a => ({ ...a, q: 0, v: 0, peak: 0, limitMs: 0, peakSpeed: 0 }))
    const [a, b, z] = [rollers[0]!, rollers[1]!, rollers[2]!]
    let peak = 0, peakAt = 0, outMs = 0, slack = false, maxTension = 0
    const rows = []
    for (const [i, target] of samples.entries()) {
      const ab = Math.max(0, c.tension + c.stiffness * (b.q - a.q))
      const bc = Math.max(0, c.tension + c.stiffness * (z.q - b.q))
      const spread = Math.max(a.q, b.q, z.q) - Math.min(a.q, b.q, z.q)
      if (spread > peak) { peak = spread; peakAt = i }
      if (spread > c.tolerance && i > 0) outMs++
      slack ||= c.stiffness > 0 && Math.min(ab, bc) === 0
      maxTension = Math.max(maxTension, ab, bc)
      rows.push({ time: i * dt, master: target.p, speed: target.v, a: a.q - target.p, b: b.q - target.p, c: z.q - target.p,
        va: a.v, vb: b.v, vc: z.v, ab, bc, spread })
      // Snapshot everything before updating any axis so changing traversal order has no effect.
      const center = (a.q + b.q + z.q) / 3
      const load = i >= steps * 0.4 && i < steps * 0.6 ? c.drag : 0
      const forces = [ab - c.tension, bc - ab - load, c.tension - bc]
      for (const [k, r] of rollers.entries()) {
        r.peak = Math.max(r.peak, Math.abs(r.q - target.p))
        r.peakSpeed = Math.max(r.peakSpeed, Math.abs(r.v))
        if (i === samples.length - 1) continue
        const delayed = samples[Math.max(0, i - r.delay)]!
        const request = r.ratio * (delayed.v + c.gain * (delayed.p - r.q) + coupling * (center - r.q))
        const accel = (clamp(request, r.maxV) - r.v) * 1000 / c.response
        const drive = clamp(accel, r.maxA)
        const next = r.v + (drive + r.ratio * forces[k]! * 1000 / c.mass) * dt
        if (Math.abs(request) > r.maxV || Math.abs(accel) > r.maxA) r.limitMs++
        r.q += (r.v + next) * dt / (2 * r.ratio)
        r.v = next
        if (!Number.isFinite(r.q) || Math.abs(r.q) > 1e7) throw new Error('轴位置超出模型范围，请核对电子齿轮比、惯量和刚度。')
      }
    }
    const syncAt = recovery(rows, steps, r => r.spread <= c.tolerance)
    return { rows, rollers, peak, peakAt, outMs, slack, maxTension, recoveryMs: syncAt === null ? null : syncAt - steps }
  }
  return { masterTime: master.time, coupled: run(c.cross), independent: run(0) }
}
