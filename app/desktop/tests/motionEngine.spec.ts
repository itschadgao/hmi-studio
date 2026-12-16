import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fitSpeed, generate, normalize, plan, profile, reachable, sample, stateAt, templates, timeAt, totalTime } from '../src/plc/motion/engine.ts'

const fixture = JSON.parse(readFileSync(new URL('../../../hmi/tests/fixtures/motion_cases.json', import.meta.url), 'utf-8'))
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9)

describe('point-to-point motion engine', () => {
  for (const c of fixture.cases) it('reproduces shared case ' + c.name, () => {
    const p = plan(normalize(c.motion))
    expect(p.issues.map(i => i.kind)).toEqual(c.expect.issues)
    expect(close(p.time, c.expect.time)).toBe(true)
    expect(p.axes).toHaveLength(c.expect.axes.length)
    p.axes.forEach((a, i) => {
      const e = c.expect.axes[i]
      for (const k of ['time', 'fastest', 'trapezoid', 'vPeak', 'aPeak', 'dPeak', 'jPeak'] as const) expect(close(a[k], e[k]), `${a.id}.${k}`).toBe(true)
      expect(a.segments.map(s => s.kind)).toEqual(e.segments.map((s: any[]) => s[0]))
      a.segments.forEach((s, k) => { expect(close(s.dt, e.segments[k][1])).toBe(true); expect(close(s.a0, e.segments[k][2])).toBe(true) })
      for (const st of e.states) { const got = stateAt(a, st.t); for (const k of ['p', 'v', 'a', 'j'] as const) expect(close(got[k], st[k]), `${a.id} ${k}@${st.t}`).toBe(true) }
    })
  })

  it('matches the hand-worked seven-segment S-curve', () => {
    // 300 mm, 500 mm/s, 5000 mm/s², 100000 mm/s³: Tj = 0.05 s, Ta = 0.15 s, ramps cover 37.5 mm each, cruise 0.45 s.
    const l = { v: 500, a: 5000, d: 5000, j: 100_000 }
    expect(reachable(300, l)).toBe(500)
    expect(timeAt(300, 500, l)).toBeCloseTo(0.75, 12)
    const segs = profile(300, 500, l)
    expect(segs.map(s => round4(s.dt))).toEqual([0.05, 0.05, 0.05, 0.45, 0.05, 0.05, 0.05])
    const p = plan(templates[0]!.motion).axes[0]!
    expect(stateAt(p, 0.05).p).toBeCloseTo(100_000 * 0.05 ** 3 / 6, 12)
    expect(stateAt(p, 0.15).v).toBeCloseTo(500, 9)
    expect(stateAt(p, 0.15).p).toBeCloseTo(37.5, 9)
    expect(stateAt(p, 0.75).p).toBeCloseTo(300, 9)
    expect(p.trapezoid).toBeCloseTo(0.7, 12)
  })

  it('solves a triangular trapezoid and a fixed-time fit', () => {
    // 6 mm with a = 400, d = 800 and no jerk limit: v²/800 + v²/1600 = 6 → v = √3200.
    const l = { v: 100, a: 400, d: 800, j: 0 }
    expect(reachable(6, l)).toBeCloseTo(Math.sqrt(3200), 9)
    expect(timeAt(6, Math.sqrt(3200), l)).toBeCloseTo(Math.sqrt(3200) / 400 + Math.sqrt(3200) / 800, 9)
    // Fixed 0.5 s at a = d = 400: 6 = v·(0.5 − v/400) → v = 200·(0.5 − √0.19).
    const v = fitSpeed(6, 0.5, { v: 100, a: 400, d: 400, j: 0 })
    expect(v).toBeCloseTo(200 * (0.5 - Math.sqrt(0.19)), 9)
    expect(totalTime(profile(6, v, { v: 100, a: 400, d: 400, j: 0 }))).toBeCloseTo(0.5, 9)
  })

  it('keeps linear interpolation on a straight line and sync axes arriving together', () => {
    const gantry = templates.find(t => t.key === 'gantry')!.motion
    const p = plan(gantry)
    for (const t of [0.1, 0.33, 0.5, 0.9]) {
      const x = stateAt(p.axes[0]!, t).p, y = stateAt(p.axes[1]!, t).p
      expect(y / x).toBeCloseTo(300 / 800, 12)
    }
    // Y limits bound the path: 4000 mm/s² over 300 mm is tighter than 8000 over 800.
    expect(p.axes[1]!.aPeak).toBeCloseTo(4000 * 0.75, 6)
    const pick = plan(templates.find(t => t.key === 'pick')!.motion)
    expect(new Set(pick.axes.map(a => round4(a.time))).size).toBe(1)
    expect(pick.axes.every(a => Math.abs(stateAt(a, pick.time).p - (a.distance)) < 1e-9)).toBe(true)
  })

  it('samples every cycle and exports parameters and setpoints', () => {
    const m = templates.find(t => t.key === 'index')!.motion
    const p = plan(m)
    const s = sample(m, p)
    expect(s.t).toHaveLength(201)
    expect(s.axes[0]!.pos.at(-1)).toBeCloseTo(90, 9)
    const md = generate(m, 'params_md').content
    expect(md).toContain('| 转盘 | 90 °')
    expect(md).toContain('指定时间 0.4 s')
    const csv = generate(m, 'setpoints_csv').content.trim().split('\r\n')
    expect(csv[0]).toBe('时间 s,转盘 位置 °,转盘 速度 °/s,转盘 加速度 °/s²')
    expect(csv).toHaveLength(202)
  })

  it('counts a non-grid endpoint against the 50,000 row limit', () => {
    const m = normalize({ name: 'X', timeMode: 'fixed', duration: 49.9995, cycle: 1,
      axes: [{ id: 'a1', start: 0, end: 1, vmax: 100, amax: 10, dmax: 10, jerk: 0 }] })
    // 0 to 49.999 s inclusive is 50,000 one-ms points, before adding the 49.9995 s endpoint.
    const limited = sample(m, plan(m))
    expect(limited.t).toHaveLength(50_000)
    expect(limited.t.at(-1)).toBeCloseTo(49.999, 9)
    expect(limited.truncated).toBe(true)
    const complete = sample(m, plan(m), 2)
    expect(complete.t.at(-1)).toBeCloseTo(49.9995, 9)
    expect(complete.axes[0]!.pos.at(-1)).toBeCloseTo(1, 12)
    expect(complete.truncated).toBe(false)
    expect(generate(m, 'setpoints_csv').warning).toContain('未包含运动终点')
  })

  it('solves the rest-to-rest triangle with a tiny distance or huge speed limit', () => {
    for (const [end, vmax] of [[1e-120, 100], [1, 1e100]]) {
      const m = normalize({ name: 'X', axes: [{ id: 'a1', start: 0, end, vmax, amax: 10, dmax: 10, jerk: 0 }] })
      const p = plan(m)
      // For equal acceleration/deceleration, v=sqrt(10s) and T=2sqrt(s/10).
      expect(p.time / (2 * Math.sqrt(end! / 10))).toBeCloseTo(1, 12)
      expect(p.axes[0]!.vPeak / Math.sqrt(10 * end!)).toBeCloseTo(1, 12)
      expect(stateAt(p.axes[0]!, p.time).p / end!).toBeCloseTo(1, 12)
    }
  })
})

function round4(v: number) { return Math.round(v * 1e4) / 1e4 }
