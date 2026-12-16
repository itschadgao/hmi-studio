import { describe, expect, it } from 'vitest'
import { masterSpeed, sample } from '../src/plc/cam/engine.ts'
import { normalize } from '../src/plc/sequence/engine.ts'
import { examples } from '../src/plc/vsim/examples.ts'
import { scanFaults } from '../src/plc/vsim/kernel/analysis.ts'
import { compileVSim } from '../src/plc/vsim/kernel/config.ts'
import { Machines } from '../src/plc/vsim/kernel/devices.ts'
import { FollowingAxis } from '../src/plc/vsim/kernel/followers.ts'
import type { Cylinder, Device, Fault, Follower, TraceEvent } from '../src/plc/vsim/kernel/model.ts'
import { QUALITY_ROW_LIMIT, QualityLog } from '../src/plc/vsim/kernel/quality.ts'
import { Simulation, simulate } from '../src/plc/vsim/kernel/simulation.ts'

const normal = examples.find(item => item.key === 'flying-saw')!
const early = examples.find(item => item.key === 'flying-saw-early')!
const carriage = normal.config.devices.find(d => d.kind === 'follower') as Follower
const { coupling } = carriage.params
if (coupling.mode !== 'cam' || !coupling.cam) throw new Error('Missing flying-saw cam')
const { profile } = coupling.cam
const cycle = coupling.masterCycle

describe('flying saw and following axis', () => {
  it('catches ten finished lengths after the trim and finds the preset faults', () => {
    const { config, sequence } = normal
    const run = simulate(config, sequence)
    expect(run.status).toMatchObject({ t: 23_960, cycles: 10, issues: [], stop: 'cycles' })
    expect(run.quality).toMatchObject({ produced: 10, qualified: 10, rejected: 0, summary: '料头 1 段' })
    expect(run.quality?.rows).toHaveLength(10)
    for (const row of run.quality!.rows) expect(row.attrs.length).toBeCloseTo(1000, 9)
    expect(run.trace.events.filter(e => e.type === 'part' && e.action === 'spawn')).toHaveLength(10)
    expect(run.trace.events.filter(e => e.type === 'part' && e.action === 'remove').every(e => e.device === 'Outfeed')).toBe(true)
    const report = scanFaults(config, sequence)
    expect(report.baseline?.passed).toBe(true)
    const [overspeed, noBlade, noSync] = report.scenarios
    expect(overspeed).toMatchObject({ passed: false, outcome: 'issues', quality: { produced: 10, qualified: 10 } })
    expect(overspeed!.issues[0]).toMatchObject({ kind: 'sync', t: 2700, stepNo: 50, text: expect.stringContaining('99.31%（2.700 s）') })
    expect(overspeed!.issues.filter(i => i.kind === 'sync')).toHaveLength(11)
    for (const result of [noBlade, noSync]) expect(result).toMatchObject({ passed: true, stop: 'alarm', stepNo: 90 })
    const stopped: Fault = { id: 'stopped', name: '材料线停机', kind: 'no_move', target: 'Material',
      from: 2400, expect: 'alarm', alarmSteps: [90] }
    expect(simulate({ ...config, faults: [stopped] }, sequence, { fault: stopped }).status).toMatchObject({ stop: 'alarm', stepNo: 90 })
  })

  it('captures early contact and retains the peak error through the retract stroke', () => {
    const simulation = new Simulation(early.config, early.sequence, {}, true)
    while (!simulation.stopped) simulation.tick()
    const run = simulation.result()
    const sync = run.status.issues.filter(i => i.kind === 'sync')
    expect(sync[0]).toMatchObject({ level: 'error', kind: 'sync', t: 120, stepNo: 30, device: 'Saw' })
    expect(sync.find(i => i.t === 3350)?.text).toContain('489.78%（3.680 s）')
    expect(run.trace.keyframes.find(f => f.t === 120)?.states.Saw).toMatchObject({ syncError: true, turns: expect.any(Number) })
    expect(run.trace.keyframes.find(f => f.t === 700)?.states.Saw).not.toHaveProperty('syncError')
    expect(run.quality?.rows[0]).toMatchObject({ attrs: { length: 705 }, failed: ['cut_length'] })
    expect(simulation.violations).toBe(true)
  })

  it('keeps cut length stable when the second cut is one scan later inside the sync window', () => {
    function cutLengths(tracking: boolean, delay: number) {
      const { config, sequence } = normal
      const devices = config.devices.map(device => {
        if (device.kind !== 'cylinder' || tracking) return device
        const { carriage: _removed, ...cut } = device.params.cut!
        return { ...device, params: { ...device.params, cut } } satisfies Cylinder
      })
      const machines = new Machines(devices, config.seed, compileVSim({ ...config, devices }, sequence))
      const events: TraceEvent[] = [], failures: string[] = []
      for (let t = 10; t <= 4900; t += 10) {
        const down = t > 2560 && t <= 2730 || t > 4560 + delay && t <= 4730 + delay
        machines.advance({ feedrun: true, outrun: true, engage: true, lowersaw: down }, t, 10, undefined,
          event => events.push(event), kind => { failures.push(kind); return undefined })
      }
      const part = machines.snapshot(4900).parts[0]
      return { length: part?.attrs?.length as number, failures, events }
    }
    const onTime = cutLengths(true, 0), late = cutLengths(true, 10)
    expect(onTime.length).toBeCloseTo(1000, 9)
    expect(late.length).toBeCloseTo(1000, 9)
    expect(late.events[0]!.t - onTime.events[0]!.t).toBe(10)
    const fixed = cutLengths(false, 10)
    expect(fixed.length).toBe(1005)
    expect(fixed.failures).toEqual(['sync', 'sync'])
  })

  it('compares 720 cam positions against sample() and converts velocity with the actual master speed', () => {
    const drive = new FollowingAxis(carriage)
    const positions = sample(profile, 'position')
    const velocities = sample(profile, 'velocity')
    const logLimit = () => { throw new Error('unexpected limit') }
    drive.advance({ travel: cycle / 2, speed: 500 }, true, false, .01, logLimit)
    expect(drive.state).toMatchObject({ x: 0, v: 0, engaged: false })
    for (const [index, { x, y }] of positions.entries()) {
      drive.advance({ travel: cycle + (x / profile.cycle) * cycle, speed: 500 }, true, false, .01, logLimit)
      expect(Math.abs(drive.state.x - y)).toBeLessThan(1e-9)
      const expected = velocities[index]!.y / masterSpeed(profile) * (500 / cycle * profile.cycle)
      expect(Math.abs(drive.state.v - expected)).toBeLessThan(1e-9)
    }
  })

  it('waits for a moving virtual master even when the carriage is idle for more than one second', () => {
    const seq = normalize({ name: '等待虚拟主轴', initial: 'wait',
      variables: [{ name: 'Engage', dir: 'output', type: 'Bool' }, { name: 'InSync', dir: 'input', type: 'Bool' }],
      steps: [{ id: 'wait', no: 10, name: '等待', actions: [{ target: 'Engage', qualifier: 'N' }] },
        { id: 'done', no: 20, name: '同步' }],
      transitions: [{ id: 'ready', from: 'wait', to: 'done', condition: 'InSync' },
        { id: 'next', from: 'done', to: 'wait', condition: 'TRUE' }],
    })
    const { actual: _actual, ...drive } = carriage
    const result = simulate({ ...normal.config, devices: [{ ...drive, params: { ...drive.params, master: { virtual: { speed: 500 } } } }],
      faults: [], quality: [] }, seq, { cycles: 1 })
    expect(result.status).toMatchObject({ stop: 'cycles', cycles: 1, issues: [] })
    expect(result.status.t).toBeGreaterThan(2000)
  })

  it('ramps the gear to 500 mm/s in 250 ms with 62.5 mm travel, then holds and returns', () => {
    const config: Follower = { ...carriage, params: { ...carriage.params, syncTol: 1,
      master: { virtual: { speed: 500 } }, coupling: { mode: 'gear', ratio: 1 } } }
    const drive = new FollowingAxis(config)
    const limits: number[] = [], limit = (x: number) => limits.push(x)
    for (let scans = 0; scans < 24; scans++) drive.advance(undefined, true, false, .01, limit)
    expect(drive.state).toMatchObject({ v: 480, synced: false })
    drive.advance(undefined, true, false, .01, limit)
    expect(drive.state).toMatchObject({ v: 500, engaged: true, synced: true })
    expect(drive.state.x).toBeCloseTo(62.5, 10)
    drive.advance(undefined, false, false, .01, limit)
    expect(drive.state).toMatchObject({ v: 0, engaged: false, synced: false })
    expect(drive.state.x).toBeCloseTo(62.5, 10)
    for (let i = 0; i < 100; i++) drive.advance(undefined, false, true, .01, limit)
    expect(drive.state).toMatchObject({ x: 0, v: 0 })
    expect(limits).toEqual([])
    const short = new FollowingAxis({ ...config, params: { ...config.params, max: 60 } })
    for (let i = 0; i < 32; i++) short.advance(undefined, true, false, .01, limit)
    expect(short.state).toMatchObject({ x: 60, v: 0, engaged: false, synced: false })
    expect(limits).toHaveLength(1)
  })

  it('uses the saved cam snapshot and continues aggregating after the quality detail limit', () => {
    const original = simulate(normal.config, normal.sequence)
    const saved = JSON.parse(JSON.stringify(normal.config))
    const report = simulate(saved, normal.sequence)
    expect(report.quality).toEqual(original.quality)
    const log = new QualityLog([{ id: 'good', name: '切长', expr: 'Part.length >= 1000',
      expression: { k: 'bin', op: '>=', l: { k: 'var', name: 'Part.length' }, r: { k: 'lit', v: 1000 } }, attrs: ['length'] }])
    const part = (id: number, length: number) => ({ id: 'P' + id, at: { device: 'Outfeed', s: 0 }, attrs: { length } })
    for (let i = 0; i < QUALITY_ROW_LIMIT; i++) log.record(part(i, 1000), 'output', i)
    log.record(part(QUALITY_ROW_LIMIT, 998), 'output', QUALITY_ROW_LIMIT)
    log.record(part(QUALITY_ROW_LIMIT + 1, 1000), 'reject', QUALITY_ROW_LIMIT + 1)
    log.recordTrim()
    const quality = log.report()
    expect(quality.rows).toHaveLength(10_000)
    expect(quality.rows.at(-1)?.part).toBe('P9999')
    expect(quality).toMatchObject({ produced: 10_001, qualified: 10_000, rejected: 1, falseRejected: 1,
      summary: '料头 1 段', rules: [{ failures: 1 }], attributes: { length: { count: 10_001, min: 998, max: 1000 } } })
  })

  it('simulates 20,000 scans with 20 devices, four followers and 50 steps in under one second', () => {
    const steps = Array.from({ length: 50 }, (_, i) => ({ id: 's' + i, no: i + 1, name: '测试步', timeout: 0,
      actions: [{ target: 'Engage', qualifier: 'N', value: '' }] }))
    const seq = normalize({ name: '跟随轴性能', blockName: 'FB_Bench', initial: 's0',
      variables: [{ name: 'Engage', dir: 'output', type: 'Bool' }], steps, transitions: steps.map((step, i) =>
        ({ id: 't' + i, from: step.id, to: steps[(i + 1) % steps.length]!.id, condition: 'StepTime >= T#390MS' })) })
    const axes: Follower[] = Array.from({ length: 4 }, (_, i) => ({
      kind: 'follower', id: 'Axis' + i, name: '跟随轴 ' + i, engage: 'Engage',
      params: { ...carriage.params, max: 1e6, master: { virtual: { speed: 500 + i * 10 } },
        coupling: i % 2 ? { mode: 'gear', ratio: 1 } : coupling },
    }))
    const devices: Device[] = [...axes, ...Array.from({ length: 16 }, (_, i): Cylinder => ({
      kind: 'cylinder', id: 'Cyl' + i, name: '测试气缸 ' + i, extend: 'Engage',
      params: { solenoid: 'single', stroke: 100, tExtend: 160, tRetract: 110 },
    }))]
    const start = performance.now()
    const result = simulate({ ...normal.config, devices, faults: [], quality: [] }, seq, { cycles: 100, maxMs: 200_000 })
    const elapsed = performance.now() - start
    expect(result.status).toMatchObject({ scans: 20_000, issues: [] })
    expect(result.coverage.steps).toHaveLength(50)
    expect(elapsed).toBeLessThan(1000)
  })
})
