// Stop accuracy when a sensor triggers a stop: every delay in the chain turns into travel at the running speed,
// and the spread of those delays (plus braking) is what the stop position scatters by.

export interface Delay { key: string; name: string; min: number; max: number }
export type Response = 'cyclic' | 'interrupt'
export interface StopSetup {
  /** Running speed in mm/s. */
  speed: number
  delays: Delay[]
  /** PLC cycle time in ms. */
  cycle: number
  response: Response
  /** Time to brake from the running speed to standstill, s. */
  decel: number
  /** Scatter of the braking distance, ± percent. */
  spread: number
}

/** Delay the PLC adds, in ms: a cyclic program sees an input up to one cycle late and writes it at the end of the next. */
export function scanDelay(cycle: number, response: Response) {
  return response === 'interrupt' ? { min: 0.05, max: 0.3 } : { min: cycle, max: 2 * cycle }
}

export interface Contribution { key: string; name: string; min: number; max: number; travelMin: number; travelMax: number; share: number }
export interface StopResult {
  /** Overrun past the sensor, mm. */
  min: number
  max: number
  nominal: number
  /** ± repeatability, half the range. */
  repeat: number
  braking: number
  contributions: Contribution[]
}

export function stopRange(s: StopSetup): StopResult {
  const scan = scanDelay(s.cycle, s.response)
  const chain = [...s.delays, { key: 'scan', name: s.response === 'interrupt' ? '硬件中断响应' : 'PLC 扫描周期', ...scan }]
  const braking = s.speed * s.decel / 2
  const brakeLo = braking * (1 - s.spread / 100), brakeHi = braking * (1 + s.spread / 100)
  const at = (ms: number) => s.speed * ms / 1000
  const min = at(chain.reduce((t, d) => t + d.min, 0)) + brakeLo
  const max = at(chain.reduce((t, d) => t + d.max, 0)) + brakeHi
  const range = max - min
  const contributions: Contribution[] = chain.map(d => ({
    key: d.key, name: d.name, min: d.min, max: d.max, travelMin: at(d.min), travelMax: at(d.max),
    share: range > 0 ? at(d.max - d.min) / range : 0,
  }))
  contributions.push({ key: 'brake', name: '制动距离波动', min: NaN, max: NaN, travelMin: brakeLo, travelMax: brakeHi, share: range > 0 ? (brakeHi - brakeLo) / range : 0 })
  return { min, max, nominal: (min + max) / 2, repeat: range / 2, braking, contributions }
}

export function stopIssue(s: StopSetup): string | null {
  if (!(s.speed > 0)) return '速度要大于 0。'
  if (!(s.cycle > 0) && s.response === 'cyclic') return '扫描周期要大于 0。'
  if (!(s.decel >= 0)) return '减速时间不能为负。'
  if (!(s.spread >= 0 && s.spread < 100)) return '制动波动要在 0 到 100% 之间。'
  const bad = s.delays.find(d => !(d.min >= 0 && d.max >= d.min))
  return bad ? `“${bad.name}”的最小值要 ≥ 0，且不大于最大值。` : null
}

/** A deterministic random source, so the same inputs always draw the same histogram. */
function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Simulated stops: every delay uniform between its bounds, the scan wait uniform over one cycle. */
export function simulateStops(s: StopSetup, count = 2000, seed = 1) {
  const rnd = mulberry32(seed)
  const scan = scanDelay(s.cycle, s.response)
  const braking = s.speed * s.decel / 2
  const stops: number[] = []
  for (let i = 0; i < count; i++) {
    let ms = scan.min + (scan.max - scan.min) * rnd()
    for (const d of s.delays) ms += d.min + (d.max - d.min) * rnd()
    stops.push(s.speed * ms / 1000 + braking * (1 + s.spread / 100 * (2 * rnd() - 1)))
  }
  const mean = stops.reduce((a, b) => a + b, 0) / count
  const sd = Math.sqrt(stops.reduce((a, b) => a + (b - mean) ** 2, 0) / count)
  return { stops, mean, sd }
}

export function histogram(values: number[], lo: number, hi: number, bins = 30) {
  const counts = new Array<number>(bins).fill(0)
  const width = (hi - lo) / bins || 1
  for (const v of values) counts[Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / width)))]!++
  return { counts, width }
}

export interface Scenario { key: string; label: string; setup: StopSetup }
/** The usual fixes, each applied alone and then together. */
export function scenarios(s: StopSetup, creep: number): Scenario[] {
  const list: Scenario[] = [{ key: 'now', label: '当前', setup: s }]
  if (s.response === 'cyclic') {
    list.push({ key: 'half', label: `扫描周期减半（${s.cycle / 2} ms）`, setup: { ...s, cycle: s.cycle / 2 } })
    list.push({ key: 'irq', label: '改用硬件中断并直接写输出', setup: { ...s, response: 'interrupt' } })
  }
  const filter = s.delays.find(d => d.key === 'filter')
  // A fixed filter only shifts the stop, which a sensor offset already absorbs; only a varying one costs repeatability.
  if (filter && filter.max > 0.2 && filter.max > filter.min) {
    list.push({ key: 'filter', label: '输入滤波改为 0.2 ms', setup: { ...s, delays: s.delays.map(d => d.key === 'filter' ? { ...d, min: 0.2, max: 0.2 } : d) } })
  }
  if (creep > 0 && creep < 100) {
    const f = creep / 100
    list.push({ key: 'creep', label: `停前降到 ${creep}% 爬行速度`, setup: { ...s, speed: s.speed * f, decel: s.decel * f } })
  }
  if (list.length > 2) list.push({ key: 'all', label: '以上全部', setup: list.slice(1).reduce((acc, x) => ({ ...acc, ...diff(s, x.setup) }), s) })
  return list
}

function diff(base: StopSetup, next: StopSetup): Partial<StopSetup> {
  const out: Partial<StopSetup> = {}
  for (const key of Object.keys(next) as (keyof StopSetup)[]) if (next[key] !== base[key]) (out as Record<string, unknown>)[key] = next[key]
  return out
}

/** Distance needed to slow from the running speed to the creep speed at the same deceleration, mm. */
export function slowdownDistance(s: StopSetup, creep: number) {
  const a = s.decel > 0 ? s.speed / s.decel : Infinity
  const v2 = s.speed * creep / 100
  return (s.speed ** 2 - v2 ** 2) / (2 * a)
}
