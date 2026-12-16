import { describe, expect, it } from 'vitest'
import { analyse, defaultWinder as w, ratioRange, rollAt, winderCode, winderIssue } from '../src/tools/winder.ts'

describe('winder sizing', () => {
  it('works out speed, tension and torque at a diameter', () => {
    const core = rollAt(w, 90)
    expect(core.rollRpm).toBeCloseTo(150 / (Math.PI * 0.09), 6)
    expect(core.motorRpm).toBeCloseTo(core.rollRpm * 5, 6)
    expect(core.tension).toBe(150)
    expect(core.tensionTorque).toBeCloseTo(150 * 0.045 / 5 / 0.95, 6)
    const full = rollAt(w, 600)
    expect(full.tension).toBeCloseTo(105, 6)                    // 30 % taper
    expect(full.mass).toBeCloseTo(910 * 1 * Math.PI / 4 * (0.36 - 0.0081), 3)
    const roll = (910 * Math.PI / 4 * (0.36 - 0.0081)) * (0.36 + 0.0081) / 8 + 0.02
    const alpha = 2.5 / 2 / 0.3
    expect(full.inertia).toBeCloseTo(roll / 25 + 0.0015, 6)
    expect(full.accel - full.steady).toBeCloseTo((roll / 5 / 0.95 + 0.0015 * 5) * (2.5 / 10 / 0.3), 6)
    // At the full roll, deceleration overcomes tension and the roll regenerates.
    expect(full.stop).toBeCloseTo((105 * 0.3 - roll * alpha) * 0.95 / 5 - 0.0015 * alpha * 5 + 0.3, 6)
  })

  it('reflects all roll torque through the gearbox and integrates unwind braking energy', () => {
    const empty = { ...w, core: 100, speed: 60, tension: 4, ratio: 1, coreInertia: 1, accelTime: 1, motorInertia: 0, friction: 0 }
    // Empty mass is zero. r=0.05 m, alpha=1/0.05=20 rad/s², T=(4×0.05+1×20)/η.
    expect(rollAt({ ...empty, efficiency: 50 }, 100).accel).toBeCloseTo(40.4, 12)
    expect(rollAt({ ...empty, efficiency: 90, ratio: 2, motorInertia: 0.01, friction: 0.1 }, 100).accel)
      .toBeCloseTo(20.2 / 2 / 0.9 + 0.01 * 40 + 0.1, 12)
    const unwind = { ...empty, mode: 'unwind' as const, full: 200, width: 100, density: 1, taper: 0, efficiency: 90,
      ratio: 2, motorInertia: 0.01, friction: 0.1, stopTime: 2 }
    const mass = 1000 * 0.1 * Math.PI * (0.2 ** 2 - 0.1 ** 2) / 4
    const roll = 1 + mass * (0.2 ** 2 + 0.1 ** 2) / 8
    // At maximum dia: alpha=-5 roll rad/s², omega=20 motor rad/s, and the speed ramp lasts 2 s.
    const torque = (-4 * 0.1 - 5 * roll) * 0.9 / 2 - 0.01 * 10 + 0.1
    expect(rollAt(unwind, 200).stop).toBeCloseTo(torque, 12)
    expect(analyse(unwind).stopEnergy).toBeCloseTo(-torque * (20 + 0) / 2 * 2, 12)
  })

  it('rejects a motor whose steady torque exceeds its continuous rating', () => {
    const job = { ...w, tension: 150, full: 600, taper: 0, ratio: 5, efficiency: 50, speed: 10,
      ratedTorque: 1, maxTorque: 200, maxSpeed: 1000, ratedSpeed: 1000 }
    // Maximum steady demand is 150×0.3 / (5×0.5) + 0.3 = 18.3 N·m.
    const result = analyse(job)
    expect(result.steadyMax.steady).toBeCloseTo(18.3, 12)
    expect(result.checks.some(c => c.level === 'error' && c.text.includes('额定转矩'))).toBe(true)
    expect(result.checks.some(c => c.level === 'ok')).toBe(false)
    // Even the largest speed-allowed ratio (1000π·0.09/10) fails the continuous check.
    expect(ratioRange(job)).toBeNull()
  })

  it('summarises the roll and passes the default drive', () => {
    const r = analyse(w)
    expect(r.length).toBeCloseTo(Math.PI / 4 * (600 ** 2 - 90 ** 2) / 0.03 / 1000, 6)
    expect(r.layers).toBeCloseTo(8500, 6)
    expect(r.checks[0]!.level).toBe('ok')
    expect(r.regenPower).toBe(0)
    expect(r.checks.some(c => c.level === 'error')).toBe(false)
  })

  it('holds back and regenerates when unwinding', () => {
    const r = analyse({ ...w, mode: 'unwind' })
    const full = r.points.at(-1)!
    expect(full.tensionTorque).toBeCloseTo(-105 * 0.3 / 5 * 0.95, 6)
    expect(full.steady).toBeLessThan(0)
    expect(r.regenPower).toBeGreaterThan(0)
    expect(r.checks.some(c => c.text.includes('持续发电'))).toBe(true)
    expect(r.stopEnergy).toBeGreaterThan(analyse(w).stopEnergy)
  })

  it('flags overspeed, overload and a too-large motor', () => {
    expect(analyse({ ...w, ratio: 10 }).checks.some(c => c.level === 'error' && c.text.includes('最高转速'))).toBe(true)
    expect(analyse({ ...w, maxTorque: 8, stopTime: 0.3 }).checks.some(c => c.level === 'error' && c.text.includes('急停'))).toBe(true)
    expect(analyse({ ...w, ratedTorque: 60, maxTorque: 180 }).checks.some(c => c.text.includes('张力传感器'))).toBe(true)
    // Field weakening: above rated speed the available torque falls.
    const fast = rollAt({ ...w, ratio: 7 }, 90)
    expect(fast.maxAvail).toBeCloseTo(24 * 3000 / fast.motorRpm, 6)
  })

  it('finds the gearbox ratios that work', () => {
    const range = ratioRange(w)!
    expect(range.lo).toBeLessThan(5)
    expect(range.hi).toBeGreaterThan(5)
    expect(range.hi).toBeLessThanOrEqual(4000 / (150 / (Math.PI * 0.09)) + 1e-9)
    expect(range.best).toBeGreaterThanOrEqual(range.lo)
    expect(ratioRange({ ...w, maxTorque: 9, ratedTorque: 1 })).toBeNull()
  })

  it('rejects inputs that make no sense', () => {
    expect(winderIssue(w)).toBeNull()
    expect(winderIssue({ ...w, full: 80 })).toContain('满卷直径')
    expect(winderIssue({ ...w, thickness: 0 })).toContain('材料厚度')
    expect(winderIssue({ ...w, taper: 100 })).toContain('锥度')
  })

  it('writes the function block in both dialects', () => {
    const scl = winderCode('scl', w)
    expect(scl).toContain('FUNCTION_BLOCK "FB_Winder"')
    expect(scl).toContain('Tension : Real := 150.0;')
    expect(scl).toContain('#RollTorque := #RollTorque + #JRoll * #AlphaRoll;')
    expect(scl).toContain('#TorqueSet := #RollTorque / #Ratio / #Eta;')
    expect(scl).toMatch(/BEGIN\n/)
    const st = winderCode('st', { ...w, mode: 'unwind' })
    expect(st).toContain('FUNCTION_BLOCK FB_Winder\nVAR_INPUT')
    expect(st).toContain('Rewind : Bool := FALSE;')
    expect(st).toContain('TorqueSet := RollTorque / Ratio * Eta;')
    expect(st).toContain('TorqueSet := TorqueSet + MotorInertia * AlphaRoll * Ratio + Friction;')
    expect(st).not.toContain('#')
    expect(st).not.toContain('BEGIN')
  })
})
