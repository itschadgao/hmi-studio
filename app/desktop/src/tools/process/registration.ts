import { clamp, field, recovery, validate, type Values } from './model.ts'

export const markFields = {
  pitch: field('标距', 'mm', 250, 1, 10000),
  speed: field('线速度', 'm/min', 60, 0.1, 1500),
  count: field('连续生产', '件', 100, 2, 2000, true),
  tolerance: field('允许偏差 ±', 'mm', 0.5, 0.001, 1000),
  gain: field('纠偏比例', '%', 80, 0, 200),
  limit: field('每件最大修正', 'mm', 1, 0, 5000),
  changeAt: field('扰动起始件', '件', 30, 1, 2000, true),
  jump: field('接料错位', 'mm', 4, -5000, 5000),
  slip: field('材料滑移（标距漂移）', '%', 0.04, -10, 10),
  speedChange: field('线速度变化', '%', 20, -95, 300),
  missAt: field('漏标起始件', '件', 31, 1, 2000, true),
  missing: field('连续漏标', '件', 2, 0, 2000, true),
  initial: field('初始偏差', 'mm', 1.5, -5000, 5000),
  window: field('捕获窗口 ±', 'mm', 10, 0.001, 5000),
  resolution: field('编码器当量', 'mm/脉冲', 0.05, 0.00001, 100),
  delay: field('检测延时', 'ms', 1.2, 0, 1000),
  compensate: field('延时补偿', 'ms', 1.2, 0, 1000),
}
export type Registration = Values<typeof markFields>

export function simulateMarks(c: Registration) {
  validate(markFields, c)
  if (c.window > c.pitch / 2) throw new Error('捕获窗口的半宽不能超过标距的一半。')
  if (c.limit >= c.pitch || c.tolerance >= c.pitch / 2) throw new Error('每件最大修正须小于标距，允许偏差须小于半个标距。')
  const maxSpeed = c.speed / 60 * (1 + (c.changeAt <= c.count ? Math.max(0, c.speedChange) / 100 : 0))
  if (maxSpeed * c.delay + c.window >= c.pitch) throw new Error('检测可能跨到下一件。请减小线速度、检测延时或捕获窗口。')
  if (c.initial <= -c.pitch || c.pitch * (1 + c.slip / 100) + c.jump + (c.changeAt === 1 ? c.initial : 0) <= 0)
    throw new Error('错位后色标顺序颠倒，请检查标距、初始偏差和接料错位。')

  let offset = c.initial, correction = 0, direct = 0, lost = 0, missed = 0, peak = 0, bad = 0, directBad = 0, openBad = 0
  const rows = []
  for (let piece = 1; piece <= c.count; piece++) {
    if (piece === c.changeAt) offset += c.jump
    if (piece > 1) offset += c.pitch * c.slip / 100
    // m/min divided by 60 gives mm/ms. Quantize the absolute encoder position, not the residual.
    const speed = c.speed * (piece < c.changeAt ? 1 : 1 + c.speedChange / 100)
    const nominal = piece * c.pitch
    const encoder = Math.round((nominal + offset + speed / 60 * c.delay) / c.resolution) * c.resolution
    const measured = encoder - nominal - speed / 60 * c.compensate
    const missing = piece >= c.missAt && piece < c.missAt + c.missing
    const error = offset - correction, directError = offset - direct
    const residual = measured - correction
    const outside = Math.abs(residual) > c.window + 1e-9
    const state = missing ? '漏标' : outside ? '窗口外' : '捕获'
    const delta = state === '捕获' ? clamp(residual * c.gain / 100, c.limit) : 0
    if (missing) missed++
    else if (outside) lost++
    peak = Math.max(peak, Math.abs(error))
    const exceeds = (x: number) => Math.abs(x) > c.tolerance + 1e-9
    if (exceeds(error)) bad++
    if (exceeds(directError)) directBad++
    if (exceeds(offset)) openBad++
    rows.push({ piece, speed, state, raw: offset, error, directError, delta, correction,
      measured: state === '捕获' ? residual : null, bad: exceeds(error) })
    // The current piece has already passed. Each strategy uses its own tracking window.
    correction += delta
    if (!missing && Math.abs(measured - direct) <= c.window + 1e-9) direct = measured
  }
  const k = recovery(rows, c.changeAt - 1, r => !r.bad)
  return { rows, peak, missed, lost, bad, directBad, openBad, recovery: k === null ? null : k + 1 - c.changeAt }
}
