// Rough mechanical sums for commissioning: conveyor speed and pneumatic cylinders. Plain formulas, no vendor data.

export const G = 9.80665
/** Atmospheric pressure in MPa, for turning gauge pressure into free air. */
export const ATM = 0.1013

// ---------- Belt and roller ----------

export type PulleyKind = 'drum' | 'timing'
export interface Conveyor {
  kind: PulleyKind
  /** Drum or roller diameter in mm, including the belt thickness if it matters. */
  diameter: number
  teeth: number
  /** Timing belt pitch in mm, e.g. 5 for HTD 5M. */
  pitch: number
  /** Motor revolutions per drum revolution (gearbox ratio times any belt ratio). */
  ratio: number
  ratedHz: number
  /** Motor speed at the rated frequency, from the nameplate, e.g. 1450. */
  ratedRpm: number
}

/** Belt travel per drum revolution in mm. */
export function travelPerRev(c: Conveyor) {
  return c.kind === 'timing' ? c.teeth * c.pitch : Math.PI * c.diameter
}

export type SpeedCol = 'line' | 'motor' | 'hz'
/** Every speed of the drive from any one of them: line in m/min, motor and drum in rpm, frequency in Hz. */
export function conveyorSpeeds(c: Conveyor, col: SpeedCol, value: number) {
  const travel = travelPerRev(c)
  const motor = col === 'motor' ? value
    : col === 'hz' ? value / c.ratedHz * c.ratedRpm
    : value * 1000 / travel * c.ratio
  const drum = motor / c.ratio
  return { line: drum * travel / 1000, motor, drum, hz: motor / c.ratedRpm * c.ratedHz }
}

export function conveyorIssue(c: Conveyor): string | null {
  if (c.kind === 'drum' && !(c.diameter > 0)) return '滚筒直径要大于 0。'
  if (c.kind === 'timing' && !(c.teeth >= 1 && c.pitch > 0)) return '带轮齿数和节距要大于 0。'
  if (!(c.ratio > 0)) return '减速比要大于 0。'
  if (!(c.ratedHz > 0 && c.ratedRpm > 0)) return '额定频率和额定转速要大于 0。'
  return null
}

/** Where the frequency sits for an ordinary induction motor on a VFD. */
export function frequencyZone(hz: number, ratedHz: number): { level: 'ok' | 'warn' | 'error'; text: string } {
  if (hz < 0) return { level: 'error', text: '速度为负，请检查输入' }
  if (hz > ratedHz * 1.2) return { level: 'error', text: `超过额定频率 20% 以上，转矩明显下降，请改减速比或滚筒` }
  if (hz > ratedHz) return { level: 'warn', text: '高于额定频率，进入恒功率区，可用转矩随频率下降' }
  if (hz < 5) return { level: 'warn', text: '低于 5 Hz，普通电机转矩和散热不足，建议加大减速比' }
  if (hz < ratedHz * 0.3) return { level: 'warn', text: '低于额定频率的 30%，长期运行注意电机散热' }
  return { level: 'ok', text: '在常用调速范围内' }
}

// ---------- Pneumatic cylinder ----------

/** Standard bores in mm and the usual rod for each (ISO 15552 from 32 up, common compact cylinders below). */
export const bores = [10, 12, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200] as const
export const rodOf: Record<number, number> = {
  10: 4, 12: 6, 16: 6, 20: 8, 25: 10, 32: 12, 40: 16, 50: 20, 63: 20, 80: 25, 100: 25, 125: 32, 160: 40, 200: 40,
}

export type LoadKind = 'lift' | 'slide' | 'force'
export type Stroke = 'push' | 'pull'
/** Usual ceiling of required / theoretical force: moving loads need margin to accelerate, clamping does not. */
export const loadLimit: Record<LoadKind, number> = { lift: 0.5, slide: 0.5, force: 0.7 }

export const area = (d: number) => Math.PI * d * d / 4

/** Theoretical force in N at a gauge pressure in MPa (1 MPa × 1 mm² = 1 N). */
export function cylinderForce(bore: number, rod: number, pressure: number) {
  return { push: pressure * area(bore), pull: pressure * (area(bore) - area(rod)) }
}

/** Force the cylinder must deliver: lifting a mass, sliding it with friction, or a given force. */
export function requiredForce(kind: LoadKind, mass: number, friction: number, force: number) {
  return kind === 'lift' ? mass * G : kind === 'slide' ? mass * G * friction : force
}

/** The smallest standard bore whose load rate stays within the limit, or null when even 200 mm is not enough. */
export function pickBore(required: number, pressure: number, stroke: Stroke, limit: number) {
  return bores.find(b => {
    const f = cylinderForce(b, rodOf[b]!, pressure)
    return required <= (stroke === 'push' ? f.push : f.pull) * limit
  }) ?? null
}

export interface Motion { stroke: number; speed: number; response: number }
/** One-way time in s: valve response plus stroke at the average speed. */
export const strokeTime = (m: Motion) => m.response / 1000 + m.stroke / m.speed
/** Average speed in mm/s that gives a one-way time, or NaN when the valve alone takes longer. */
export const speedFor = (m: Omit<Motion, 'speed'>, time: number) => {
  const move = time - m.response / 1000
  return move > 0 ? m.stroke / move : NaN
}

export function speedNote(speed: number): { level: 'ok' | 'warn'; text: string } {
  if (speed > 1000) return { level: 'warn', text: '超过 1000 mm/s，普通气缸难以达到，需要大通径阀和高速气缸' }
  if (speed > 500) return { level: 'warn', text: '超过 500 mm/s，需要较大的阀和配管，并确认缓冲能吸收末端冲击' }
  if (speed < 50) return { level: 'warn', text: '低于 50 mm/s，普通气缸容易爬行，考虑低速气缸或气液转换' }
  return { level: 'ok', text: '在普通气缸 50–500 mm/s 的常用范围内' }
}

/** Free air (ANR) in litres for one double stroke: extend fills the full bore, retract the annulus. */
export function airPerCycle(bore: number, rod: number, stroke: number, pressure: number) {
  const volume = (area(bore) + area(bore) - area(rod)) * stroke / 1e6
  return volume * (pressure + ATM) / ATM
}
