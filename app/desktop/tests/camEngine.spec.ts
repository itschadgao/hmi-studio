import { describe, expect, it } from 'vitest'
import {
  curveOrder, diagnose, evalLaw, evaluate, metrics, movePoint, normalize, presets, removeSegment,
  segments, setLaw, splitAt, withCycle, type CamProfile,
} from '../src/plc/cam/engine.ts'
import { generate, plcIdent } from '../src/plc/cam/exports.ts'

const push = () => structuredClone(presets[0]!.profile)

describe('cam motion laws', () => {
  it('start at 0 and end at 1 with derivatives that match the position', () => {
    for (const law of curveOrder.filter(l => l !== 'dwell')) {
      expect(evalLaw(law, 0)[0]).toBeCloseTo(0, 9)
      expect(evalLaw(law, 1)[0]).toBeCloseTo(1, 6)
      for (const t of [0.07, 0.2, 0.5, 0.61, 0.93]) {
        const h = 1e-6
        const [, v, a] = evalLaw(law, t)
        const ds = (evalLaw(law, t + h)[0] - evalLaw(law, t - h)[0]) / (2 * h)
        const dv = (evalLaw(law, t + h)[1] - evalLaw(law, t - h)[1]) / (2 * h)
        expect(ds).toBeCloseTo(v, 3)
        if (law !== 'parabolic' || Math.abs(t - 0.5) > 0.01) expect(dv).toBeCloseTo(a, 2)
      }
    }
  })
  it('keep velocity continuous across the piecewise laws', () => {
    for (const law of ['modified_sine', 'modified_trapezoid'] as const) {
      for (const t of [0.125, 0.375, 0.5, 0.625, 0.875]) {
        expect(evalLaw(law, t - 1e-9)[1]).toBeCloseTo(evalLaw(law, t + 1e-9)[1], 6)
        expect(evalLaw(law, t - 1e-9)[2]).toBeCloseTo(evalLaw(law, t + 1e-9)[2], 4)
      }
    }
    expect(Math.max(...Array.from({ length: 1001 }, (_, i) => Math.abs(evalLaw('modified_sine', i / 1000)[2])))).toBeCloseTo(5.528, 2)
    expect(Math.max(...Array.from({ length: 1001 }, (_, i) => Math.abs(evalLaw('modified_trapezoid', i / 1000)[2])))).toBeCloseTo(4.888, 2)
  })
})

describe('cam profile', () => {
  it('scales derivatives by master speed and reports segments', () => {
    const p = push()
    // Quintic 60°→150° rises 120 mm; at its middle v = h·ω/Δx·1.875 with ω = 360°/s.
    expect(evaluate(p, 105).s).toBeCloseTo(60, 6)
    expect(evaluate(p, 105).v).toBeCloseTo(120 * (360 / 90) * 1.875, 6)
    const segs = segments(p)
    expect(segs).toHaveLength(5)
    expect(segs[1]).toMatchObject({ law: 'quintic', start: 60, end: 150, stroke: 120 })
    expect(segs[1]!.durationMs).toBeCloseTo(250, 6)
  })
  it('passes the smooth preset and flags shocks, open ends and limits', () => {
    expect(diagnose(push()).level).toBe('ok')
    const linear = setLaw(push(), 1, 'linear')
    const result = diagnose(linear)
    expect(result.level).toBe('rigid')
    expect(result.issues.some(i => i.kind === 'rigid' && i.node === 1)).toBe(true)
    const harmonic = diagnose(setLaw(push(), 1, 'harmonic'))
    expect(harmonic.level).toBe('soft')
    // The original editor compared values exactly at 0 and the cycle end, where velocity is always 0.
    const gear = structuredClone(presets[4]!.profile)
    expect(diagnose(gear).issues.some(i => i.message.startsWith('首尾位置不闭合'))).toBe(true)
    const limited: CamProfile = { ...push(), vLimit: 100 }
    expect(metrics(limited).vOver).toBe(true)
    expect(diagnose(limited).issues.some(i => i.message.includes('超过限值'))).toBe(true)
  })
  it('estimates screw thrust and motor torque', () => {
    const m = metrics(push())
    expect(m.travel).toBeCloseTo(120, 3)
    expect(m.thrust!).toBeCloseTo(15 * m.aMax / 1000, 6)
    expect(m.torque).toBeCloseTo(m.thrust! * 0.01 / (2 * Math.PI * 0.9), 9)
  })

  it('takes travel and each derivative peak from the narrowest active span', () => {
    const p: CamProfile = { ...push(), vLimit: 5000, aLimit: 10000, points: [
      { x: 0, y: 0, curve: 'dwell' }, { x: 10.1, y: 0, curve: 'quintic' }, { x: 10.2, y: 100, curve: 'quintic' },
      { x: 10.3, y: 0, curve: 'dwell' }, { x: 360, y: 0, curve: null },
    ] }
    // For quintic, max derivatives are 15/8, 10/sqrt(3), 60. Scale by 100 mm and 360°/s / span.
    const omega = 360 / 0.1, result = metrics(p)
    expect(result.travel).toBe(100)
    expect(result.vMax).toBeCloseTo(100 * 15 / 8 * omega, 6)
    expect(result.aMax / (100 * 10 / Math.sqrt(3) * omega ** 2)).toBeCloseTo(1, 12)
    expect(result.jMax / (100 * 60 * omega ** 3)).toBeCloseTo(1, 12)
    expect(diagnose(p).issues.filter(i => i.message.includes('超过限值'))).toHaveLength(2)
    p.points[2]!.x = 13.1
    p.points[3]!.x = 16.1
    expect(segments(p)[1]!.vMax).toBeCloseTo(100 * 15 / 8 * (360 / 3), 10)
  })

  it('uses exact one-sided limits for a fast smooth joint', () => {
    const p: CamProfile = { ...push(), rpm: 600, vLimit: 0, aLimit: 0, points: [
      { x: 0, y: 0, curve: 'quintic' }, { x: 20, y: 100, curve: 'quintic' },
      { x: 40, y: 200, curve: 'quintic' }, { x: 360, y: 0, curve: null },
    ] }
    // Quintic v and a vanish at both normalized endpoints. All joins, including the cycle seam, are smooth.
    expect(diagnose(p).issues).toEqual([])
    const linear = setLaw(p, 1, 'linear')
    // Linear slope: 100 mm * 3600°/s / 20° = 18,000 mm/s at the join.
    expect(diagnose(linear).issues.find(i => i.node === 1)?.message).toContain('18000 mm/s')
  })

  it('needs calibration to convert pulse acceleration into screw force or direct-drive torque', () => {
    const p = normalize({ ...push(), unit: 'pulse', loadMass: 1, points: [
      { x: 0, y: 0, curve: 'quintic' }, { x: 360, y: 6000, curve: null },
    ] })
    expect(metrics(p)).toMatchObject({ thrust: null, torque: null })
    // One-second quintic: |a| = 6000 × 10/sqrt(3) pulse/s², then divide by 1000 pulse/mm and 1000 mm/m.
    const a = 6000 * 10 / Math.sqrt(3) / 1000
    const m = metrics({ ...p, pulsePerUnit: 1000 })
    expect(m.thrust).toBeCloseTo(a / 1000, 10)
    expect(m.torque).toBeCloseTo(a / 1000 * 0.01 / (2 * Math.PI * 0.9), 12)
    expect(metrics({ ...p, mechType: 'direct', pulsePerUnit: 1000 }).torque).toBeCloseTo(a * Math.PI / 180, 10)
  })
})

describe('cam editing', () => {
  it('keeps nodes ordered and dwells level', () => {
    const moved = movePoint(push(), 2, 400, 90)
    expect(moved.points[2]!.x).toBeCloseTo(219.9, 6)
    expect(moved.points[3]!.y).toBe(90)
    const split = splitAt(push(), 100)!
    expect(split.segment).toBe(1)
    expect(split.profile.points[2]).toMatchObject({ x: 100, curve: 'quintic' })
    expect(split.profile.points[2]!.y).toBeCloseTo(evaluate(push(), 100).s, 2)
    expect(splitAt(push(), 60)).toBeNull()
    const removed = removeSegment(push(), 2)!
    expect(removed.profile.points).toHaveLength(5)
    expect(removed.segment).toBe(1)
    const stretched = withCycle(push(), 720)
    expect(stretched.points.map(p => p.x)).toEqual([0, 120, 300, 440, 640, 720])
  })
  it('normalizes imported files', () => {
    const p = normalize({ name: 'X', cycle: 100, points: [{ x: 50, y: 3, curve: 'nope' }, { x: 5, y: 0, curve: 'linear' }, { x: 99, y: 1, curve: 'dwell' }] })
    expect(p.points.map(pt => pt.x)).toEqual([0, 50, 100])
    expect(p.points.map(pt => pt.curve)).toEqual(['linear', 'quintic', null])
    expect(() => normalize({ points: [] })).toThrow()
  })
})

describe('cam exports', () => {
  const now = new Date(2026, 11, 10, 9, 0)
  it('writes a TIA source with one assignment per sample', () => {
    const p = { ...push(), sampleCount: 5 }
    const scl = generate(p, 'siemens_scl', now)
    expect(scl.filename).toBe('推料凸轮_TIA_Cam.scl')
    expect(scl.content).toContain('DATA_BLOCK "DB_Cam_Cam"')
    expect(scl.content).toContain('Points : Array[0..4] of "UDT_CamPoint_Cam";')
    expect(scl.content.match(/Points\[\d\]\.Master/g)).toHaveLength(5)
    expect(scl.content).toContain('Points[4].Master := 360.0000; Points[4].Slave := 0.0000;')
  })
  it('writes CSV tables and a segment report', () => {
    const p = { ...push(), sampleCount: 3 }
    expect(generate(p, 'twincat_csv').content.split('\r\n')).toEqual(['Master,Slave,SlaveV,SlaveA',
      '0.000000,0.000000,0.000000,0.000000', expect.stringMatching(/^180\.000000,120\.000000,/), '360.000000,0.000000,0.000000,0.000000'])
    expect(generate(p, 'omron_csv').content.split('\r\n')[0]).toBe('Index,Phase,Displacement')
    expect(generate(p, 'vdi_report').content.split('\r\n')).toHaveLength(6)
    expect(JSON.parse(generate(p, 'json').content).points).toHaveLength(6)
  })
  it('makes PLC-safe identifiers', () => {
    expect(plcIdent('Cam 01-A')).toBe('Cam_01_A')
    expect(plcIdent('3号凸轮')).toBe('Cam_3')
  })
})
