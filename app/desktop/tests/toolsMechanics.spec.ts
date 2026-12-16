import { describe, expect, it } from 'vitest'
import {
  airPerCycle, conveyorIssue, conveyorSpeeds, cylinderForce, frequencyZone, pickBore, requiredForce, speedFor, speedNote, strokeTime,
  travelPerRev, type Conveyor,
} from '../src/tools/mechanics.ts'

const drum: Conveyor = { kind: 'drum', diameter: 100, teeth: 0, pitch: 0, ratio: 20, ratedHz: 50, ratedRpm: 1450 }

describe('belt and roller', () => {
  it('converts line speed, motor speed and frequency both ways', () => {
    const s = conveyorSpeeds(drum, 'line', 20)
    expect(s.drum).toBeCloseTo(20000 / (Math.PI * 100), 9)
    expect(s.motor).toBeCloseTo(1273.2395, 3)
    expect(s.hz).toBeCloseTo(43.9048, 3)
    const back = conveyorSpeeds(drum, 'hz', s.hz)
    expect(back.line).toBeCloseTo(20, 9)
    expect(conveyorSpeeds(drum, 'motor', 1450).hz).toBeCloseTo(50, 12)
    expect(conveyorSpeeds(drum, 'hz', 1).line).toBeCloseTo(1450 / 50 / 20 * Math.PI * 100 / 1000, 12)
  })

  it('uses teeth times pitch for a timing pulley and checks the inputs', () => {
    expect(travelPerRev({ ...drum, kind: 'timing', teeth: 30, pitch: 5 })).toBe(150)
    expect(conveyorIssue({ ...drum, diameter: 0 })).toContain('滚筒直径')
    expect(conveyorIssue({ ...drum, ratio: NaN })).toContain('减速比')
    expect(conveyorIssue(drum)).toBeNull()
  })

  it('flags frequencies outside the usual range', () => {
    expect(frequencyZone(40, 50).level).toBe('ok')
    expect(frequencyZone(55, 50).level).toBe('warn')
    expect(frequencyZone(65, 50).level).toBe('error')
    expect(frequencyZone(3, 50).text).toContain('5 Hz')
    expect(frequencyZone(12, 50).text).toContain('30%')
  })
})

describe('pneumatic cylinder', () => {
  it('computes theoretical force and the required force', () => {
    const f = cylinderForce(40, 16, 0.5)
    expect(f.push).toBeCloseTo(0.5 * Math.PI * 1600 / 4, 9)
    expect(f.pull).toBeCloseTo(0.5 * Math.PI * (1600 - 256) / 4, 9)
    expect(requiredForce('lift', 20, 0, 0)).toBeCloseTo(196.133, 3)
    expect(requiredForce('slide', 20, 0.3, 0)).toBeCloseTo(58.84, 2)
    expect(requiredForce('force', 0, 0, 500)).toBe(500)
  })

  it('picks the smallest standard bore within the load limit', () => {
    expect(pickBore(196.133, 0.5, 'push', 0.5)).toBe(32) // ø25 gives 245 N × 50% = 123 N; ø32 gives 402 N × 50% = 201 N
    expect(pickBore(196.133, 0.5, 'pull', 0.5)).toBe(40) // ø32 pulls (804 − 113) × 0.5 = 346 N, 50% is 173 N: short
    expect(pickBore(1e6, 0.5, 'push', 0.5)).toBeNull()
  })

  it('estimates stroke time, speed and air', () => {
    expect(strokeTime({ stroke: 100, speed: 200, response: 20 })).toBeCloseTo(0.52, 12)
    expect(speedFor({ stroke: 100, response: 20 }, 0.6)).toBeCloseTo(100 / 0.58, 9)
    expect(speedFor({ stroke: 100, response: 20 }, 0.01)).toBeNaN()
    expect(speedNote(200).level).toBe('ok')
    expect(speedNote(600).level).toBe('warn')
    expect(speedNote(30).text).toContain('爬行')
    const volume = (Math.PI * 1600 / 4 + Math.PI * (1600 - 256) / 4) * 100 / 1e6
    expect(airPerCycle(40, 16, 100, 0.5)).toBeCloseTo(volume * 0.6013 / 0.1013, 9)
  })
})
