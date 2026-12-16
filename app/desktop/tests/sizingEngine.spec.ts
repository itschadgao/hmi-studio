import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { analyze, generate, normalize, phaseTorque, rpm, templates } from '../src/plc/sizing/engine.ts'

const fixture = JSON.parse(readFileSync(new URL('../../../hmi/tests/fixtures/sizing_cases.json', import.meta.url), 'utf-8'))
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-12, Math.abs(b) * 1e-9)

describe('servo sizing engine', () => {
  for (const c of fixture.cases) it('calculates shared case ' + c.name, () => {
    const a = analyze(normalize(c.sizing))
    for (const key of ['cycle', 'shaftInertia', 'loadInertia', 'maxSpeed', 'peak', 'rms', 'peakPower', 'regenEnergy'] as const) {
      expect(close(a[key], c.expect[key]), key).toBe(true)
    }
    expect(a.phases).toHaveLength(c.expect.phases)
    expect(a.issues.map(i => i.kind)).toEqual(c.expect.issues)
    expect(a.motors.map(m => m.issues.map(i => i.kind))).toEqual(c.expect.motors.map((m: any) => m.issues))
    expect(a.motors.map(m => m.ok)).toEqual(c.expect.motors.map((m: any) => m.ok))
    expect(a.best ?? null).toEqual(c.expect.best)
  })

  it('matches hand figures for the horizontal screw module', () => {
    const sz = templates.find(t => t.key === 'screw')!.sizing
    const a = analyze(sz)
    expect(a.maxSpeed).toBeCloseTo(1800, 6)
    const lead = 0.02, arm = lead / (2 * Math.PI)
    const jShaft = 20 * arm ** 2 + Math.PI * 7850 * 0.6 * 0.016 ** 4 / 32
    expect(a.shaftInertia).toBeCloseTo(jShaft / 1e-4, 9)
    // Acceleration of the first move: inertia through the 0.9 efficiency, friction on top, coupling direct.
    const alpha = 1800 / 60 * 2 * Math.PI / 0.1
    const accel = (jShaft * alpha + 0.05 * 20 * 9.80665 * arm) / 0.9 + 0.1e-4 * alpha
    expect(a.phases[0]!.load).toBeCloseTo(accel, 9)
    const m2 = sz.motors.find(m => m.id === 'm2')!
    expect(phaseTorque(a.phases[0]!, m2)).toBeCloseTo(accel + 0.26e-4 * alpha, 9)
    expect(rpm(a.phases[0]!.w1)).toBeCloseTo(1800, 6)
    // Deceleration hands power back: the load torque is multiplied by the efficiency, not divided.
    expect(a.phases[2]!.load).toBeCloseTo((-jShaft * alpha + 0.05 * 20 * 9.80665 * arm) * 0.9 - 0.1e-4 * alpha, 9)
  })

  it('holds a vertical axis against gravity unless braked', () => {
    const sz = structuredClone(templates.find(t => t.key === 'vertical')!.sizing)
    const hold = analyze(sz).phases.find(p => p.kind === 'dwell')!.load
    expect(hold).toBeCloseTo(8 * 9.80665 * 0.01 / (2 * Math.PI), 9)
    sz.brake = true
    expect(analyze(sz).phases.find(p => p.kind === 'dwell')!.load).toBe(0)
  })

  it('treats RMS overload as a failure and missing rotor data as unknown', () => {
    const sz = normalize({ name: '静止垂直轴', mechanism: { kind: 'ballscrew', mass: 1, angle: 90, lead: 10, screwLength: 0 },
      drive: { ratio: 1 }, moves: [{ id: 'd1', kind: 'dwell', time: 1 }], safety: 1.5, selected: 'A' })
    // Static torque = mg × (lead/(2π)). A single dwell with no brake has RMS equal to that constant torque.
    const demand = 9.80665 * (0.01 / (2 * Math.PI))
    for (const [margin, level] of [[1 / 2.18, 'error'], [1, 'warn'], [1.2, 'warn']] as const) {
      sz.motors = [{ id: 'A', name: 'A', ratedPower: 0, ratedTorque: margin * demand, peakTorque: 1, ratedSpeed: 1000, maxSpeed: 3000, inertia: 1 }]
      const result = analyze(sz), m = result.motors[0]!
      expect(m.rms).toBeCloseTo(demand, 12)
      expect(m.rmsMargin).toBeCloseTo(margin, 12)
      expect(m.issues.find(i => i.kind === 'rms')?.level).toBe(level)
      expect(m.ok).toBe(level !== 'error')
      expect(Boolean(result.best)).toBe(level !== 'error')
    }
    sz.motors[0]!.inertia = 0
    expect(analyze(sz).motors[0]!.ratio).toBeNull()
    expect(generate(sz, 'report_md').content).toContain(' | — | ')
  })

  it('writes a report and a phase table', () => {
    const sz = templates.find(t => t.key === 'screw')!.sizing
    const report = generate(sz, 'report_md').content
    expect(report).toContain('# 丝杠水平模组：伺服选型计算书')
    expect(report).toContain('| 示例 400 W（选用） |')
    expect(report).toContain('- 示例 200 W：惯量比 17.4 超过上限 10')
    expect(report).toContain('惯量匹配的最佳减速比约 2.99')
    const csv = generate(sz, 'phases_csv').content.split('\r\n')
    expect(csv[0]).toContain('含 示例 400 W 转矩 N·m')
    expect(csv[1]!.startsWith('1,加速,0,100,0,1800,')).toBe(true)
    expect(csv).toHaveLength(10)
  })
})
