import { describe, expect, it } from 'vitest'
import { defaults } from '../src/tools/process/model.ts'
import { markFields, simulateMarks } from '../src/tools/process/registration.ts'
import { tensionFields, simulateTension, fromWinder } from '../src/tools/process/tension.ts'
import { axisFields, simulateAxes } from '../src/tools/process/coordination.ts'
import { markReport, axisReport, tensionReport, reportCsv } from '../src/tools/process/reports.ts'
import { defaultWinder } from '../src/tools/winder.ts'

const mark = { ...defaults(markFields), initial: 5, pitch: 100, slip: 0, gain: 50, limit: 1,
  delay: 0, compensate: 0, jump: 0, changeAt: 1, speedChange: 0, missing: 0, tolerance: 1, count: 6 }
const web = defaults(tensionFields), axes = defaults(axisFields)

describe('registration by master position', () => {
  it('keeps already produced pieces unchanged and applies the smaller of half the error and 1 mm', () => {
    const r = simulateMarks(mark)
    expect(r.rows.map(p => p.error)).toEqual([5, 4, 3, 2, 1, 0.5])
    expect(r.rows.map(p => p.directError)).toEqual([5, 0, 0, 0, 0, 0])
    expect([r.bad, r.directBad, r.openBad, r.recovery]).toEqual([4, 1, 6, 4])
  })
  it('holds phase on missed marks and outside the acquisition window', () => {
    const r = simulateMarks({ ...mark, missAt: 2, missing: 2, changeAt: 5, jump: 12 })
    expect(r.rows.map(p => p.state)).toEqual(['捕获', '漏标', '漏标', '捕获', '窗口外', '窗口外'])
    expect(r.rows.map(p => p.correction)).toEqual([0, 1, 1, 1, 2, 2])
    expect([r.lost, r.missed, r.recovery]).toEqual([2, 2, null])
    expect(r.rows[1]!.measured).toBeNull()
  })
  it('quantizes absolute encoder travel and changes the delay offset at a speed step', () => {
    // 60 m/min = 1 mm/ms. On piece 2 the uncompensated 2 ms becomes 4 mm.
    const cfg = { ...mark, initial: 0, delay: 2, changeAt: 2, speedChange: 100, gain: 100, limit: 10 }
    expect(simulateMarks(cfg).rows.map(p => p.error)).toEqual([0, -2, -4, -4, -4, -4])
    expect(simulateMarks({ ...cfg, compensate: 2 }).bad).toBe(0)
    // 100.3 mm rounds to 100.5 mm, not to a fraction of the nominal distance.
    expect(simulateMarks({ ...mark, initial: 0.3, resolution: 0.5 }).rows[0]!.measured).toBe(0.5)
  })
  it('adds signed pitch drift once per subsequent piece and supports disabling correction', () => {
    const r = simulateMarks({ ...mark, initial: 0, slip: -1, limit: 0 })
    expect(r.rows.map(p => p.error)).toEqual([0, -1, -2, -3, -4, -5])
    expect(r.bad).toBe(r.openBad)
  })
  it('checks boundaries before allocating samples', () => {
    expect(() => simulateMarks({ ...mark, count: 2001 })).toThrow(/生产/)
    expect(() => simulateMarks({ ...mark, count: 2.5 })).toThrow(/整数/)
    expect(() => simulateMarks({ ...mark, delay: 100 })).toThrow(/跨到/)
    expect(() => simulateMarks({ ...mark, window: 51 })).toThrow(/窗口/)
    expect(() => simulateMarks({ ...mark, slip: NaN })).toThrow(/漂移/)
  })
})

describe('sampled tension feedback', () => {
  it.each([0, 1])('uses the proper efficiency direction at steady preload (%i)', direction => {
    const c = { ...web, direction, taper: 0, tension: 100, start: 200, ratio: 5, efficiency: 80, friction: 0.5 }
    const { closed: r } = simulateTension(c)
    // F r = 10 N m. Rewind drives the load, unwind sends power back to the motor.
    expect(r.rows[0]!.torque).toBeCloseTo(direction ? -10 * 0.8 / 5 + 0.5 : 10 / (5 * 0.8) + 0.5, 10)
    expect(r.rows.at(-1)!.time).toBe(8)
    expect(r.rows.every(row => row.force >= 0 && Number.isFinite(row.force))).toBe(true)
  })
  it.each([0, 1])('conserves material volume including elastic extension and two dancer legs (%i)', direction => {
    const c = { ...web, direction, feedback: 1 }
    const { rows } = simulateTension(c).closed
    const last = rows.find(p => Math.abs(p.time - 3.25) < 1e-9)!
    // 1.5 s ramp + 1.75 s at 2 m/s = 5000 mm. The web remains taut here.
    const extra = (last.force - rows[0]!.force) / c.stiffness + 2 * last.x
    const wound = Math.PI * (last.diameter ** 2 - c.start ** 2) / (4 * c.thickness)
    expect(wound).toBeCloseTo((direction ? -5000 : 5000) + extra, 4)
  })
  it('reproduces the open loop with zero gain and detects a hard stop and a torque limit', () => {
    const r = simulateTension({ ...web, kp: 0 })
    expect(r.closed.rows).toEqual(r.open.rows)
    const dancer = simulateTension({ ...web, feedback: 1, travel: 1 }).closed
    expect(dancer.atStop).toBe(true)
    expect(dancer.maxPosition).toBe(1)
    const limited = simulateTension({ ...web, maxTorque: 2.5 }).closed
    expect(limited.limitedMs).toBeGreaterThan(0)
    expect(limited.rows.every(row => Math.abs(row.torque) <= 2.5)).toBe(true)
    expect(limited.low).toBe(0)
    // Only the last sample of the plateau is in band, too short for the 50 ms confirmation.
    expect(limited.recoveryMs).toBeNull()
  })
  it('tracks a constant setpoint with full inertia compensation and no disturbance', () => {
    const r = simulateTension({ ...web, load: 0, feed: 100, taper: 0, kp: 0 })
    expect(r.open.worst).toBeLessThan(0.05)
  })
  it('uses the correct end of a transferred roll and rejects invalid or excessive runs', () => {
    expect(fromWinder(defaultWinder).start).toBe(defaultWinder.core)
    expect(fromWinder({ ...defaultWinder, mode: 'unwind' }).start).toBe(defaultWinder.full)
    expect(() => simulateTension({ ...web, start: web.full })).toThrow(/卷长/)
    expect(() => simulateTension({ ...web, cycle: 1, hold: 30 })).toThrow(/30000/)
    expect(() => simulateTension({ ...web, motorInertia: 0, coreInertia: 0 })).toThrow(/惯量/)
    expect(() => simulateTension({ ...web, efficiency: 0 })).toThrow(/效率/)
  })
})

describe('three driven nips', () => {
  it('normalizes gear ratios before comparing positions', () => {
    const r = simulateAxes({ ...axes, delayA: 1, delayB: 1, delayC: 1, drag: 0 }).coupled
    expect(r.peak).toBeLessThan(1e-9)
    expect(r.maxTension).toBeCloseTo(axes.tension, 8)
    expect(r.outMs).toBe(0)
    expect(r.rollers[1]!.q).toBeCloseTo(axes.distance, 6)
  })
  it('advances from a common snapshot and uses delayed commands and adjacent span forces', () => {
    const c = { ...axes, accel: 1000, jerk: 0, delayA: 0, delayB: 2, delayC: 2,
      gain: 20, response: 10, stiffness: 5, drag: 0, cross: 0 }
    const r = simulateAxes(c)
    // At 1 ms, v = 1 mm/s, s = 0.0005 mm. The next step reaches 0.1 * (1 + 20 * 0.0005).
    const row = r.coupled.rows[2]!
    expect(row.va).toBeCloseTo(0.101, 12)
    expect(row.vb).toBe(0)
    expect(row.spread).toBeCloseTo(0.101 * 0.001 / 2, 12)
    expect(row.ab).toBeCloseTo(c.tension - 5 * row.spread, 10)
    expect(row.bc).toBe(c.tension)
    expect(r.coupled.peak).toBe(r.independent.peak)
  })
  it('reports command saturation separately from error and limits the planning horizon', () => {
    const r = simulateAxes({ ...axes, vmaxB: 950 })
    expect(r.coupled.rollers[1]!.limitMs).toBeGreaterThan(0)
    expect(r.coupled.outMs).toBeGreaterThan(0)
    expect(r.coupled.rows[r.coupled.peakAt]!.spread).toBe(r.coupled.peak)
    expect(() => simulateAxes({ ...axes, speed: 0.1 })).toThrow(/29 s/)
    expect(() => simulateAxes({ ...axes, ratioA: 0 })).toThrow(/齿轮比/)
  })
})

it('exports every sample with units and preserves a blank reading on a missed mark', () => {
  for (const r of [markReport(defaults(markFields)), tensionReport(web), axisReport(axes)]) {
    const lines = reportCsv(r).split('\r\n')
    expect(lines).toHaveLength(r.rows.length + 1)
    expect(lines[0]).toContain('(')
    expect(lines.every(line => line.split(',').length === Object.keys(r.columns).length)).toBe(true)
    expect(lines.join('')).not.toMatch(/NaN|Infinity|undefined/)
    if (r.x === 'piece') expect(lines[31]).toContain('漏标,,')
  }
})
