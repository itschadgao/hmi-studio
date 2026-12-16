import { describe, expect, it } from 'vitest'
import { camCode, camTable, cutterIssue, defaultFlying, defaultRotary, maxLineSpeed, minCutLength, peaks, pitchOf, planCut } from '../src/tools/cutting.ts'
import { commandTable, cornerSpeed, geometry, planPath, speedAt, templates, type PathJob, type PathPlan } from '../src/tools/path.ts'

describe('cut to length', () => {
  it('blends a short cut and ends one knife pitch on', () => {
    const plan = planCut(defaultRotary)
    expect(plan.mode).toBe('short')
    expect(plan.samples.at(-1)!.s).toBeCloseTo(pitchOf(defaultRotary), 2)
    expect(plan.minRatio).toBeCloseTo(1, 6)                                    // never slower than the line on a short cut
    const Ls = Math.PI * 100 * 20 / 360, delta = Math.PI * 100 - 250
    expect(plan.peakRatio).toBeCloseTo(1 + delta / (250 - Ls) * peaks('poly7').v, 2)
    expect(plan.cutsPerMin).toBeCloseTo(60 * 1000 / 250, 6)
  })

  it('slows down for a long cut and stops to wait when it has to', () => {
    const long = planCut({ ...defaultRotary, length: 400 })
    expect(long.mode).toBe('long')
    expect(long.peakRatio).toBeCloseTo(1, 6)
    expect(long.minRatio).toBeGreaterThan(0)
    const stop = planCut({ ...defaultRotary, length: 900 })
    expect(stop.mode).toBe('stop')
    expect(stop.minRatio).toBeCloseTo(0, 6)
    expect(stop.samples.at(-1)!.s).toBeCloseTo(pitchOf(defaultRotary), 2)
    expect(stop.checks.some(c => c.text.includes('停下等待'))).toBe(true)
  })

  it('closes one knife pitch without negative parts from 320 to 700 mm', () => {
    const pitch = 100 * Math.PI, sync = pitch * 20 / 360
    for (let length = 320; length <= 700; length += 5) {
      const job = { ...defaultRotary, length }
      const cut = planCut(job)
      expect(cut.parts.every(p => p.len >= 0), `parts at ${length}`).toBe(true)
      expect(cut.samples.every((p, i, arr) => i === 0 || p.x > arr[i - 1]!.x), `master at ${length}`).toBe(true)
      expect(Math.abs(cut.samples.at(-1)!.s / pitch - 1), `pitch at ${length}`).toBeLessThan(1e-9)
      if (cut.feasible) expect(planCut(job, 4000).feasible).toBe(true)
    }
    const intermediate = planCut({ ...defaultRotary, length: 580 })
    // Two equal ramps at mean speed ratio (1 + minimum)/2 must travel pitch minus sync.
    expect(intermediate.minRatio).toBeCloseTo(2 * (pitch - sync) / (580 - sync) - 1, 12)
    expect(intermediate.parts.map(p => p.kind)).toEqual(['sync', 'ramp', 'ramp', 'sync'])
  })

  it('rides a flying saw along the line and brings it home', () => {
    const plan = planCut(defaultFlying)
    const V = 0.5, La = V * V * peaks('poly7').v / 20 * 1000
    expect(plan.stroke).toBeCloseTo(La + 100, 6)
    expect(plan.samples.at(-1)!.s).toBeCloseTo(0, 3)
    expect(plan.peakAccel).toBeLessThanOrEqual(20 + 1e-6)
    expect(plan.feasible).toBe(true)
    const short = planCut({ ...defaultFlying, length: 250 })
    expect(short.feasible).toBe(false)
    expect(short.checks[0]!.text).toContain('放不下')
    expect(planCut({ ...defaultFlying, stroke: 100 }).checks.some(c => c.text.includes('可用行程'))).toBe(true)
  })

  it('finds the speed and length limits', () => {
    const vmax = maxLineSpeed(defaultFlying)!
    expect(planCut({ ...defaultFlying, speed: vmax }).feasible).toBe(true)
    expect(planCut({ ...defaultFlying, speed: vmax * 1.02 }).feasible).toBe(false)
    const lmin = minCutLength(defaultFlying)!
    expect(planCut({ ...defaultFlying, length: lmin }).feasible).toBe(true)
    expect(planCut({ ...defaultFlying, length: lmin * 0.98 }).feasible).toBe(false)
  })

  it('finds the shortest cuts using speed and torque envelopes on each feasible branch', () => {
    // Seven-degree law: f'(1/2) = 35/16, |f''((5−sqrt(5))/10)| = 16.8/sqrt(5).
    const fv = 35 / 16, fa = 16.8 / Math.sqrt(5)
    const pitch = 100 * Math.PI, sync = pitch / 18, free = pitch - sync
    const rotary = [30, 60, 90].map(speed => ({ ...defaultRotary, speed }))
    rotary.push({ ...defaultRotary, length: 800, maxTorque: 0.2, ratedTorque: 0.1, maxSpeed: 3000 })
    for (const job of rotary) {
      const v = job.speed / 60 * 1000, syncRpm = v / pitch * 60
      const c = (0.012 + 0.0012) / 0.05 * v * v / 1000 * fa
      // With x = L−sync, peak torque = c (free−x)/x² and speed ratio = 1 + fv (free/x−1).
      const expected = sync + Math.max(free / (1 + (job.maxSpeed / syncRpm - 1) / fv),
        2 * free / (1 + Math.sqrt(1 + 4 * job.maxTorque * free / c)))
      const length = minCutLength(job)!
      expect(length).toBeLessThanOrEqual(314.159)
      expect(length).toBeCloseTo(expected, 6)
      const dense = planCut({ ...job, length }, 4000)
      expect(dense.feasible).toBe(true)
      expect(Math.max(...dense.samples.map(p => Math.abs(p.torque)))).toBeLessThanOrEqual(job.maxTorque + 1e-9)
      expect(planCut({ ...job, length: length * 0.99 }).feasible).toBe(false)
    }
    for (const speed of [20, 30, 40]) {
      const job = { ...defaultFlying, speed }
      const v = speed / 60 * 1000, ramp = v * v * fv / 20_000, stroke = 100 + ramp
      // Return distance must allow both |a| <= 20,000 mm/s² and |v_motor| <= 3,000 rpm.
      const expected = 100 + 2 * ramp + Math.max(v * Math.sqrt(stroke * fa / 20_000), v * stroke * fv * 60 / (20 * 3000))
      const length = minCutLength(job)!
      expect(length).toBeCloseTo(expected, 6)
      expect(planCut({ ...job, length }, 4000).feasible).toBe(true)
      expect(planCut({ ...job, length: length * 0.99 }).feasible).toBe(false)
    }
  })

  it('checks inputs and writes the cam table', () => {
    expect(cutterIssue(defaultRotary)).toBeNull()
    expect(cutterIssue({ ...defaultRotary, knives: 2, syncAngle: 200 })).toContain('同步角')
    expect(cutterIssue({ ...defaultFlying, syncLength: 2000 })).toContain('同步长度')
    const plan = planCut(defaultRotary)
    const table = camTable(defaultRotary, plan, 37)
    expect(table).toHaveLength(37)
    expect(table.at(-1)!.master).toBeCloseTo(250, 6)
    expect(table.at(-1)!.slave).toBeCloseTo(360, 2)
    expect(camCode('csv', defaultRotary, plan, 37).split('\n')[0]).toBe('master_mm,slave_deg')
    const st = camCode('st', defaultRotary, plan, 37, 'Knife')
    expect(st).toContain('Knife_Master : ARRAY[0..36] OF REAL := [')
    expect(st).toContain('END_VAR')
  })
})

const job = (patch: Partial<PathJob> = {}): PathJob => ({ ...templates[2]!.job, ...patch })
const plan = (j: PathJob) => planPath(j) as PathPlan

describe('planar path', () => {
  it('builds arcs with the right centre and length', () => {
    const g = geometry(templates[0]!.job)
    if ('error' in g) throw new Error(g.error)
    const arc = g.geo[1]!
    expect(arc.center).toEqual({ x: 190, y: 10 })
    expect(arc.length).toBeCloseTo(Math.PI * 5, 6)
    expect(geometry({ ...templates[0]!.job, segs: [{ kind: 'cw', x: 100, y: 0, r: 20 }] })).toHaveProperty('error')
    const major = geometry({ start: { x: 0, y: 0 }, vmax: 1, accel: 1, corner: 'stop', tolerance: 0, segs: [{ kind: 'ccw', x: 20, y: 0, r: -20 }] })
    if ('error' in major) throw new Error(major.error)
    expect(major.geo[0]!.length).toBeGreaterThan(Math.PI * 20)
  })

  it('resolves a very shallow arc and a coincident-end full circle', () => {
    const start = { x: 0, y: 0 }
    const g = geometry(job({ start, segs: [{ kind: 'ccw', x: 10, y: 0, r: 1e12 }, { kind: 'cw', x: 10, y: 0, r: 5 }] }))
    if ('error' in g) throw new Error(g.error)
    // The angle is 2 asin(5/10¹²), so the arc is approximately 10 mm.
    expect(g.geo[0]!.sweep).toBeGreaterThan(0)
    expect(g.geo[0]!.length).toBeCloseTo(10, 12)
    expect(g.geo[1]!.sweep).toBe(-2 * Math.PI)
    expect(g.geo[1]!.length).toBeCloseTo(2 * Math.PI * 5, 12)
    expect(g.geo[1]!.tin.x).toBeCloseTo(g.geo[0]!.tout.x, 12)
  })

  it('limits corner speed by the tolerance and stops on request', () => {
    const v = cornerSpeed({ x: 1, y: 0 }, { x: 0, y: 1 }, job())
    expect(v).toBeCloseTo(Math.sqrt(3000 * 1 * Math.SQRT1_2 / (1 - Math.SQRT1_2)), 6)
    expect(cornerSpeed({ x: 1, y: 0 }, { x: 1, y: 0 }, job())).toBe(Infinity)
    expect(cornerSpeed({ x: 1, y: 0 }, { x: 0, y: 1 }, job({ corner: 'stop' }))).toBe(0)
    const blended = plan(job()), stopped = plan(job({ corner: 'stop' }))
    expect(stopped.segs.every(s => s.vin === 0 && s.vout === 0)).toBe(true)
    expect(blended.time).toBeLessThan(stopped.time)
    expect(stopped.time).toBeCloseTo(stopped.segs.reduce((t, s) => t + s.time, 0), 9)
  })

  it('keeps arcs within the sideways acceleration and the profile within the path', () => {
    const p = plan({ ...templates[0]!.job, vmax: 1000 })
    const arc = p.segs[1]!
    expect(arc.cap).toBeCloseTo(Math.sqrt(2000 * 10), 6)
    expect(arc.vpeak).toBeLessThanOrEqual(arc.cap + 1e-9)
    for (const s of p.segs) {
      const la = (s.vpeak ** 2 - s.vin ** 2) / 4000, ld = (s.vpeak ** 2 - s.vout ** 2) / 4000
      expect(la + ld).toBeLessThanOrEqual(s.length + 1e-6)
    }
    expect(speedAt(p, 2000, 0)).toBe(0)
    expect(speedAt(p, 2000, p.time)).toBeCloseTo(0, 6)
  })

  it('writes one motion command per segment', () => {
    const p = plan(templates[0]!.job)
    const lines = commandTable(p, templates[0]!.job).trim().split('\n')
    expect(lines).toHaveLength(9)
    expect(lines[2]).toContain('MC_MoveCircularAbsolute,200,10,190,10,10,CCW')
    expect(lines.at(-1)).toContain('buffered_stop')
  })
})
