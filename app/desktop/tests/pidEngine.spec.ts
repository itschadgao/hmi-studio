import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { generate, identify, normalize, parseSeries, rules, simulate, templates, type PidLoop } from '../src/plc/pid/engine.ts'

const fixture = JSON.parse(readFileSync(new URL('../../../hmi/tests/fixtures/pid_cases.json', import.meta.url), 'utf-8'))
const close = (a: number | null, b: number | null) => a === null || b === null ? a === b : Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9)

const base = (patch: Partial<PidLoop> = {}): PidLoop => normalize({
  name: 'T', process: { kind: 'fopdt', gain: 2, t1: 5, t2: 0, deadTime: 1 },
  controller: { kp: 0, ti: 0, td: 0, n: 10, b: 1, dOnPv: true, ts: 0.1, outMin: -100, outMax: 100 },
  scenario: { pv0: 0, u0: 0, setpoint: 0, stepAt: 0, disturbance: 1, disturbanceAt: 0, noise: 0, duration: 20 }, ...patch,
})

describe('PID tuning engine', () => {
  for (const c of fixture.cases) it('reproduces shared case ' + c.name, () => {
    const s = simulate(normalize(c.loop))
    expect(s.issues.map(i => i.kind)).toEqual(c.expect.issues)
    expect(s.trace.t).toHaveLength(c.expect.length)
    for (const [k, v] of Object.entries(c.expect.metrics)) expect(typeof v === 'number' ? close((s.metrics as any)[k], v) : (s.metrics as any)[k] === v, k).toBe(true)
    for (const p of c.expect.samples) for (const k of ['t', 'sp', 'pv', 'pvTrue', 'u']) expect(close((s.trace as any)[k][p.i], p[k]), `${k}[${p.i}]`).toBe(true)
    expect(rules(normalize(c.loop)).map(r => r.key)).toEqual(c.expect.rules.map((r: any) => r.key))
  })

  it('reproduces the exact open-loop FOPDT step with dead time', () => {
    // Kp = 0 holds the output at the operating point; the disturbance is a unit input step at t = 0.
    const s = simulate(base())
    const at = (t: number) => s.trace.pvTrue[Math.round(t / 0.1)]!
    expect(at(0.9)).toBe(0)
    for (const t of [2, 6, 15]) expect(at(t)).toBeCloseTo(2 * (1 - Math.exp(-(t - 1) / 5)), 9)
  })

  it('ramps an integrating process at K per unit input', () => {
    const s = simulate(base({ process: { kind: 'integrating', gain: 0.5, t1: 0, t2: 0, deadTime: 2 } }))
    expect(s.trace.pvTrue[Math.round(10 / 0.1)]).toBeCloseTo(0.5 * 8, 9)
  })

  it('leaves the P-only offset of 1/(1 + K·Kp)', () => {
    const loop = base({ controller: { kp: 1.5, ti: 0, td: 0, n: 10, b: 1, dOnPv: false, ts: 0.1, outMin: -100, outMax: 100 } })
    loop.scenario = { ...loop.scenario, setpoint: 10, stepAt: 1, disturbance: 0, duration: 80 }
    const s = simulate(loop)
    expect(s.trace.pvTrue.at(-1)).toBeCloseTo(10 * 3 / 4, 6)
    expect(s.issues.map(i => i.kind)).toEqual(['offset'])
  })

  it('applies a proportional step on the first scan from the pre-step bias', () => {
    const loop = base()
    loop.process = { kind: 'fopdt', gain: 1, t1: 2, t2: 0, deadTime: 0 }
    loop.controller.kp = 1
    loop.scenario = { ...loop.scenario, disturbance: 0, setpoint: 1, duration: 2 }
    const s = simulate(loop)
    // U(0) = Kp × (SP−PV0) = 1. Over 0.1 s of held input, PV = 1−exp(−0.1/2).
    expect(s.trace.u[0]).toBe(1)
    expect(s.trace.pvTrue[1]).toBeCloseTo(1 - Math.exp(-0.05), 12)
    loop.scenario.stepAt = 1
    expect(simulate(loop).trace.u.slice(0, 11)).toEqual([...Array(10).fill(0), 1])
  })

  it('integrates a constant absolute error over whole and fractional intervals', () => {
    const loop = base()
    loop.scenario = { ...loop.scenario, disturbance: 0, setpoint: 9, duration: 2 }
    // 21 sample nodes cover 20 full intervals; a fractional tail is held at the final error.
    expect(simulate(loop).metrics.iae).toBeCloseTo(9 * 2, 12)
    loop.scenario.duration = 2.04
    expect(simulate(loop).metrics.iae).toBeCloseTo(9 * 2.04, 12)
  })

  it('counts scans with blocked integral at the output limit', () => {
    const loop = base()
    loop.controller = { ...loop.controller, kp: 1, ti: 1, b: 0, outMax: 10 }
    loop.scenario = { ...loop.scenario, disturbance: 0, u0: 10, setpoint: 20, duration: 2 }
    // b=0 keeps proportional demand zero. Each scan requests 10 + 1×0.1×20 = 12, then restores U=10.
    const s = simulate(loop)
    expect(s.trace.u.every(u => u === 10)).toBe(true)
    expect(s.metrics.saturated).toBe(1)
    expect(s.issues.some(i => i.kind === 'saturated')).toBe(true)
    loop.controller.ti = 0
    expect(simulate(loop).metrics.saturated).toBe(0)
  })

  it('uses only initial history for a delay longer than the entire view', () => {
    const loop = base()
    loop.process.deadTime = 86_400
    loop.controller.ts = 1e-16
    loop.scenario.duration = 2e-15
    // No input reaches the plant during the 20 intervals; no delay-sized allocation is needed.
    const s = simulate(loop)
    expect(s.trace.t).toHaveLength(21)
    expect(s.trace.pvTrue.every(pv => pv === 0)).toBe(true)
  })

  it('matches the held-input solution for distinct, equal and nearly equal poles', () => {
    for (const t2 of [0.4, 1, 1 + 1e-10]) {
      const s = simulate(base({ process: { kind: 'sopdt', gain: 1, t1: 1, t2, deadTime: 0 } }))
      // At t=1: distinct poles give 1−(T1 e^(−t/T1)−T2 e^(−t/T2))/(T1−T2).
      // The equal-pole limit is 1−(1+t/T1)e^(−t/T1), also valid within 1e−9 for the near pair.
      const expected = t2 < 0.9 ? 1 - (Math.exp(-1) - t2 * Math.exp(-1 / t2)) / (1 - t2) : 1 - 2 * Math.exp(-1)
      expect(s.trace.pvTrue[10]).toBeCloseTo(expected, 9)
    }
  })

  it('starts bumplessly at the operating point and respects the output limits', () => {
    const loop = templates.find(t => t.key === 'oven')!.loop
    const s = simulate(loop)
    expect(s.trace.u[0]).toBe(loop.scenario.u0)
    expect(s.trace.pvTrue.slice(0, 10).every(v => v === loop.scenario.pv0)).toBe(true)
    expect(Math.max(...s.trace.u)).toBeLessThanOrEqual(100)
    expect(Math.min(...s.trace.u)).toBeGreaterThanOrEqual(0)
    expect(s.metrics.saturated).toBeGreaterThan(0)
    // Conditional integration keeps the overshoot small despite saturating for the whole rise.
    expect(s.metrics.overshoot).toBeLessThan(10)
    expect(s.metrics.unstable).toBe(false)
  })

  it('adds the same noise on every run', () => {
    const loop = templates.find(t => t.key === 'flow')!.loop
    expect(simulate(loop).trace.pv).toEqual(simulate(loop).trace.pv)
    expect(simulate(loop).trace.pv[5]).not.toBe(simulate(loop).trace.pvTrue[5])
  })

  it('computes the textbook tuning rules', () => {
    const loop = base({ process: { kind: 'fopdt', gain: 2, t1: 10, t2: 0, deadTime: 2 } })
    const r = Object.fromEntries(rules(loop).map(x => [x.key, x.gains]))
    expect(r['zn-pid']).toEqual({ kp: 1.2 * 10 / 4, ti: 4, td: 1 })
    expect(r['zn-pi']!.kp).toBeCloseTo(0.9 * 10 / 4, 12)
    expect(r['simc']).toEqual({ kp: 10 / (2 * 4), ti: 10, td: 0 })
    expect(r['lambda']).toEqual({ kp: 10 / (2 * 4), ti: 10, td: 0 })
    // SIMC series PID for a second-order process, converted to the ideal form.
    const so = Object.fromEntries(rules(base({ process: { kind: 'sopdt', gain: 1, t1: 8, t2: 2, deadTime: 1 } })).map(x => [x.key, x.gains]))
    const kc = 8 / 2, ti = 8, td = 2
    expect(so['simc']!.kp).toBeCloseTo(kc * (1 + td / ti), 12)
    expect(so['simc']!.ti).toBeCloseTo(ti + td, 12)
    expect(so['simc']!.td).toBeCloseTo(ti * td / (ti + td), 12)
  })

  it('identifies a first-order step test by the two-point method', () => {
    const r = identify(parseSeries(fixture.identify.text), 10, 3)
    expect(r).toEqual(fixture.identify.expect)
    if ('error' in r) throw new Error(r.error)
    expect(r.t1).toBeCloseTo(15, 0)
    expect(r.deadTime).toBeCloseTo(2, 0)
    expect(r.gain).toBeCloseTo(2, 1)
    expect(identify(parseSeries('0,1\n1,1'), 0, 1)).toEqual({ error: '数据少于 10 行' })
  })

  it('generates PID blocks that follow the simulated algorithm', () => {
    const loop = templates.find(t => t.key === 'oven')!.loop
    const scl = generate(loop, 'siemens_scl').content
    expect(scl).toMatch(/^FUNCTION_BLOCK "FB_PID_Oven"/)
    expect(scl).toContain('#DPart := #Tf / (#Tf + #Cycle) * #DPart + #Kp * #Td / (#Tf + #Cycle) * (#X - #XPrev);')
    expect(scl).toContain('Kp : Real := 6.0;')
    const st = generate(loop, 'codesys_st').content
    expect(st).not.toMatch(/#[A-Za-z]/)
    expect(st).toContain('Kp : REAL := 6.0;')
    const md = generate(loop, 'params_md').content
    expect(md).toContain(`| GAIN | ${6 * 200 / 100} |`)
    expect(md).toContain('| TI | T#80000MS |')
    const csv = generate(loop, 'trace_csv').content
    expect(csv.split('\r\n')[0]).toBe('时间 s,设定值 °C,PV °C,PV 无噪声 °C,输出 %')
    expect(csv.trim().split('\r\n')).toHaveLength(2402)
  })
})
