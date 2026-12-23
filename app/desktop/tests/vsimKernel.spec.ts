import { describe, expect, it } from 'vitest'
import cases from '../../../hmi/tests/fixtures/vsim_cases.json'
import sample from '../../../hmi/plc_defaults/vsim/pick_place/vsim.json'
import { plan } from '../src/plc/motion/engine.ts'
import { normalize, templates, type Sequence, type StepAction, type Variable } from '../src/plc/sequence/engine.ts'
import { scanFaults, timingFor } from '../src/plc/vsim/kernel/analysis.ts'
import { checkVSim, emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import { Simulation, simulate } from '../src/plc/vsim/kernel/simulation.ts'
import { inferCylinders } from '../src/plc/vsim/deviceDefaults.ts'
import type { Axis, Conveyor, Cylinder, Device, Fault, TraceEvent, VSim } from '../src/plc/vsim/kernel/model.ts'

const source = sample as unknown as VSim
const sampleSeq = templates.find(t => t.key === 'pick-place')!.seq
const base = () => emptyVSim('0123456789ab')
const variable = (name: string, dir: Variable['dir'], type: Variable['type'] = 'Bool'): Variable => ({ name, dir, type, address: '', comment: '' })
const n = (target: string): StepAction => ({ qualifier: 'N', target, value: '' })
function sequence(vars: Variable[], actions: StepAction[] = [], conditions: string[] = [], second: StepAction[] = []): Sequence {
  return normalize({
    name: '测试步序', variables: vars, initial: 's1',
    steps: [{ id: 's1', no: 10, name: '启动', actions }, { id: 's2', no: 20, name: '回程', actions: second }],
    transitions: conditions.map((condition, i) => ({ id: 't' + (i + 1), from: i ? 's2' : 's1', to: i ? 's1' : 's2', condition })),
  })
}
const cylinder: Cylinder = { kind: 'cylinder', id: 'Cyl', name: '气缸', extend: 'Extend', extended: 'Extended', retracted: 'Retracted',
  params: { solenoid: 'single', stroke: 50, tExtend: 100, tRetract: 140, sensorBand: 0 } }
const valves = [variable('Extend', 'output'), variable('Retract', 'output'), variable('Extended', 'input'), variable('Retracted', 'input')]
const io = (events: TraceEvent[], name: string) => events.filter((e): e is Extract<TraceEvent, { type: 'io' }> => e.type === 'io' && e.name === name.toLowerCase())
const configWith = (device: Device): VSim => ({ ...base(), devices: [device] })
function patch(value: any, path: string, replacement: unknown) {
  const fields = path.split('.'), last = fields.pop()!
  for (const field of fields) value = value[field]
  value[last] = replacement
}

describe('shared configuration checks', () => {
  it.each(cases)('$name', ({ edits, issues }) => {
    const data = structuredClone(source)
    for (const [field, replacement] of edits) patch(data, field as string, replacement)
    expect(checkVSim(data, sampleSeq).issues.map(i => [i.kind, i.path])).toEqual(issues)
  })
  it('warns without blocking a run when times look like seconds', () => {
    const data = structuredClone(source)
    patch(data, 'devices.1.params.tExtend', .25)
    expect(checkVSim(data, sampleSeq)).toMatchObject({ errors: 0, warnings: 1, issues: [{ level: 'warn', device: 'CylX' }] })
  })
  it('uses pairs of bound sequence variables and lets the point table narrow the candidates', () => {
    const seq = sequence([variable('Y_cyl_Ext', 'output'), variable('X_cyl_Ext', 'input'), variable('Y_cyl_Ret', 'output'), variable('X_cyl_Ret', 'input')])
    const rows = inferCylinders(seq, [])
    expect(rows[0]).toMatchObject({ extend: 'Y_cyl_Ext', retract: 'Y_cyl_Ret', retracted: 'X_cyl_Ret', params: { solenoid: 'double' } })
    expect(inferCylinders(seq, rows)).toEqual([])
    expect(inferCylinders(seq, [], new Set(['y_cyl_ext', 'x_cyl_ext']))[0]?.params.solenoid).toBe('single')
  })
})

describe('device dynamics', () => {
  it.each(['single', 'double'] as const)('uses previous scan outputs and the stated %s valve times', solenoid => {
    const double = solenoid === 'double'
    const config = configWith({ ...cylinder, ...(double ? { retract: 'Retract' } : {}), params: { ...cylinder.params, solenoid } })
    const seq = sequence(valves, [n('Extend')], ['Extended', 'Retracted'], double ? [n('Retract')] : [])
    const run = simulate(config, seq, { cycles: 1 })
    expect(run.status.stop).toBe('cycles')
    expect(io(run.trace.events, 'Extended').find(p => p.value)?.t).toBe(110)
    expect(io(run.trace.events, 'Retracted').filter(p => p.value).at(-1)?.t).toBe(250)
    expect(run.trace.events.filter(p => p.type === 'step').map(p => p.transition)).toEqual(['t1', 't2'])
    expect(run.trace.keyframes.map(k => k.t)).toEqual([0, 100, 200])
  })
  it('holds a double valve with both coils on and records a single conflict edge', () => {
    const seq = sequence(valves, [n('Extend'), n('Retract')])
    const cfg = configWith({ ...cylinder, retract: 'Retract', params: { ...cylinder.params, solenoid: 'double' } })
    const run = simulate(cfg, seq)
    expect(run.status.states.Cyl).toMatchObject({ pos: 0, moving: false })
    expect(run.status.issues.filter(i => i.kind === 'output_conflict')).toHaveLength(1)
  })
  it('queues spaced parts and never skips a crossed photoeye between two scans', () => {
    const seq = sequence([variable('Run', 'output'), variable('Photo', 'input')], [n('Run')])
    const belt: Conveyor = { kind: 'conveyor', id: 'Belt', name: '输送带', run: 'Run',
      params: { speed: 1000, length: 210, exit: 'stop', partLength: 50, sensors: [{ id: 'PE', at: 165, input: 'Photo' }],
        spawn: { interval: 15, maxParts: 5, jitter: 0 } } }
    const queued = simulate(configWith(belt), seq, { maxMs: 1000 })
    const positions = queued.status.parts.flatMap(p => 's' in p.at ? [p.at.s] : []).sort((a, b) => a - b)
    expect(positions).toHaveLength(5)
    expect(positions.slice(1).every((p, i) => p - positions[i]! >= 50)).toBe(true)
    expect(queued.status.values.photo).toBe(true)
    const crossed = simulate(configWith({ ...belt, params: { ...belt.params, speed: 50000, exit: 'remove' } }), seq, { maxMs: 30 })
    expect(io(crossed.trace.events, 'Photo')).toMatchObject([{ t: 30, value: true }])
    expect(crossed.trace.events.some(e => e.type === 'part' && e.action === 'remove')).toBe(true)
  })
  it('supports reverse travel and stops in the reverse exit queue', () => {
    const seq = sequence([variable('Run', 'output'), variable('Reverse', 'output')], [n('Run'), n('Reverse')])
    const belt: Conveyor = { kind: 'conveyor', id: 'Belt', name: '输送带', run: 'Run', reverse: 'Reverse',
      params: { speed: 1000, length: 150, exit: 'stop', partLength: 50, sensors: [], spawn: { interval: 30, jitter: 0, maxParts: 4 } } }
    const run = simulate(configWith(belt), seq, { maxMs: 500 })
    expect(run.status.parts.map(p => 's' in p.at && p.at.s).sort((a, b) => Number(a) - Number(b))).toEqual([0, 50, 100, 150])
  })
  it('picks and drops the same workpiece only once in each completed cycle', () => {
    const result = simulate(source, sampleSeq, { cycles: 3 })
    expect(result.status.stop).toBe('cycles')
    expect(result.status.issues).toEqual([])
    const parts = result.trace.events.filter((p): p is Extract<TraceEvent, { type: 'part' }> => p.type === 'part')
    const picked = parts.filter(e => e.action === 'pick').map(e => e.part)
    const dropped = parts.filter(e => e.action === 'drop').map(e => e.part)
    expect(dropped).toEqual(picked)
    expect(picked).toHaveLength(3)
    expect(result.status.parts.filter(p => 'free' in p.at)).toHaveLength(3)
  })
  it.each([[undefined, .4], [.6, .7]] as const)('releases after the configured opening threshold %s', (releaseAt, expected) => {
    const cfg = structuredClone(source)
    const grip = cfg.devices.find(d => d.kind === 'gripper')!
    grip.params.tOpen = 100
    if (releaseAt !== undefined) grip.params.releaseAt = releaseAt
    const sim = new Simulation(cfg, sampleSeq, { cycles: 1 }, true)
    let previous = sim.status()
    while (!sim.stopped) {
      sim.tick()
      const current = sim.status()
      const priorGrip = previous.states.Grip
      const nowGrip = current.states.Grip
      if (priorGrip?.kind === 'gripper' && nowGrip?.kind === 'gripper' && priorGrip.holding && !nowGrip.holding) {
        expect(1 - priorGrip.pos).toBeCloseTo(expected - .1)
        expect(1 - nowGrip.pos).toBeCloseTo(expected)
        expect(current.values.x_holding).toBe(false)
        expect(current.parts.find(part => part.id === priorGrip.holding)?.at).toHaveProperty('free')
        const drop = sim.takePlacements().find(item => item.event.action === 'drop')
        expect(drop?.frame.t).toBe(current.t)
        return
      }
      previous = current
    }
    throw new Error('Expected the gripper to release a workpiece')
  })
  it.each([0, 1000])('matches planner time with jerk %d and exposes numeric feedback', j => {
    const axis: Axis = { id: 'Axis', name: '定位轴', kind: 'axis', start: 'Go', target: 'Dest', done: 'Done', actual: 'Pos',
      params: { v: 150, a: 300, d: 400, j, min: 0, max: 200 } }
    const seq = sequence([variable('Go', 'output'), variable('Dest', 'output', 'Real'), variable('Done', 'input'), variable('Pos', 'input', 'Real')],
      [n('Go'), { qualifier: 'P', target: 'Dest', value: '100' }], ['Done', 'TRUE'])
    const expected = plan({ name: '基准', description: '', mode: 'independent', timeMode: 'fastest', duration: 0, cycle: 10,
      axes: [{ id: 'Axis', name: '定位轴', unit: 'mm', start: 0, end: 100, vmax: 150, amax: 300, dmax: 400, jerk: j }] }).time
    const run = simulate(configWith(axis), seq, { cycles: 1 })
    expect(io(run.trace.events, 'Done').find(p => p.value)?.t).toBe(10 + Math.ceil((expected * 1000 - 1e-8) / 10) * 10)
    expect(run.status.states.Axis).toMatchObject({ x: 100, done: true, moving: false })
    expect(simulate(configWith({ ...axis, params: { ...axis.params, max: 90 } }), seq).status.issues.some(i => i.kind === 'axis_limit')).toBe(true)
  })
})

describe('diagnostics and fault injection', () => {
  it('detects a deadlock and names the missing transition input', () => {
    const run = simulate(base(), sequence([variable('Missing', 'input')], [], ['Missing']))
    expect(run.status.stop).toBe('deadlock')
    expect(run.status.t).toBe(1000)
    expect(run.status.issues.map(i => i.kind)).toEqual(['input_missing', 'deadlock'])
    expect(run.status.issues.at(-1)?.waiting?.[0]?.variables).toEqual(['Missing'])
  })
  it('stands still for manual signals in an attended run and still ends when nothing can help', () => {
    const switches = ['Estop', 'Start'].map(id => ({ kind: 'signal', id, name: id, input: 'X_' + id, params: { mode: 'manual' } }) as Device)
    const seq = sequence([variable('X_Estop', 'input'), variable('X_Start', 'input'), variable('Never', 'input')], [], ['X_Estop AND X_Start', 'Never OR NOT X_Estop'])
    const config = { ...base(), devices: switches }
    const unattended = simulate(config, seq).status
    expect(unattended.stop).toBe('deadlock')
    expect(unattended.issues.at(-1)?.text).toContain('手动信号「Estop、Start」为 0')
    const run = new Simulation(config, seq, { attended: true })
    const settle = () => { for (let i = 0; i < 500 && !run.stopped && !run.held; i++) run.tick() }
    settle()
    expect(run.status()).toMatchObject({ stop: null, operator: [{ id: 'Estop' }, { id: 'Start' }] })
    run.setManual('Estop', true)
    settle()
    expect(run.status().operator).toEqual([{ id: 'Start', name: 'Start' }])
    run.setManual('Start', true)
    settle()
    // The emergency stop is already on, so switching it on cannot release this step.
    expect(run.status()).toMatchObject({ stop: 'deadlock', stepNo: 20 })
    expect(run.status().operator).toBeUndefined()
  })
  it('releases a push button after its time and asks for switches first', () => {
    const start = { kind: 'signal', id: 'Start', name: '启动', input: 'X_Start', params: { mode: 'manual', release: 200 } } as Device
    const estop = { kind: 'signal', id: 'Estop', name: '急停', input: 'X_Estop', params: { mode: 'manual' } } as Device
    const inputs = [variable('X_Estop', 'input'), variable('X_Start', 'input')]
    const config = { ...base(), devices: [start, estop] }
    const run = new Simulation(config, sequence(inputs, [], ['X_Start AND X_Estop', 'NOT X_Start']), { attended: true, cycles: 1 })
    const settle = () => { for (let i = 0; i < 500 && !run.stopped && !run.held; i++) run.tick() }
    settle()
    expect(run.status().operator?.map(signal => signal.id)).toEqual(['Estop', 'Start'])
    run.setManual('Estop', true)
    settle()
    run.setManual('Start', true)
    settle()
    // The second step waits for the button to come up again, which nobody has to do.
    expect(run.status()).toMatchObject({ stop: 'cycles', values: { x_start: false, x_estop: true } })
    const edges = run.recentIO().filter(event => event.name.toLowerCase() === 'x_start').map(event => [event.value, event.t])
    expect(edges.map(([value]) => value)).toEqual([true, false])
    expect(Number(edges[1]![1]) - Number(edges[0]![1])).toBe(200)
  })
  it('waits for StepTime, periodic signals, manual commands and delayed followers as configured', () => {
    const timer = simulate(base(), sequence([], [], ['StepTime >= T#1S400MS', 'TRUE']), { cycles: 1 })
    expect(timer.status.stop).toBe('cycles')
    const seq = sequence([variable('Beam', 'input'), variable('Followed', 'input')], [], ['Beam AND Followed', 'TRUE'])
    const pulse: Device = { kind: 'signal', id: 'Pulse', name: '定时输入', input: 'Beam', params: { mode: 'pulse', at: 1400, width: 200, every: 2000 } }
    const follow: Device = { kind: 'signal', id: 'Follower', name: '延时跟随', input: 'Followed', params: { mode: 'follow', expr: 'Pulse.value', delay: 50 } }
    const run = simulate({ ...base(), devices: [follow, pulse] }, seq, { cycles: 1 })
    expect(run.status.stop).toBe('cycles')
    expect(io(run.trace.events, 'Followed').at(0)?.t).toBe(1460)
    const manual = new Simulation(configWith({ ...pulse, params: { mode: 'manual' } }), sequence([variable('Beam', 'input')], [], ['Beam', 'TRUE']), { cycles: 1 })
    manual.setManual('PULSE', true)
    manual.tick(); manual.tick()
    expect(manual.status().cycles).toBe(1)
  })
  it('reports interlock and declared output conflict only when they become active', () => {
    const seq = sequence(valves, [n('Extend'), n('Retract')])
    const result = simulate({ ...base(), interlocks: [
      { id: 'I1', name: '两个阀不得同时开启', never: 'Extend AND Retract' },
      { id: 'I2', name: '伸出期间不得回程', never: 'NOT FALSE AND (Extend OR FALSE)' },
    ] }, seq, { maxMs: 600 })
    expect(result.status.issues.map(i => i.kind)).toEqual(['output_conflict', 'interlock'])
  })
  it.each([
    ['stuck_off', 'X_GripClosed', 30, 'fault'], ['stuck_on', 'X_FeedAtPick', 30, 'fault'],
    ['slow', 'CylZ', 20, 'fault'], ['no_move', 'CylZ', 20, 'fault'], ['no_part', 'Feed', 900, 'alarm'],
  ] as const)('injects %s at scan time and reports the expected step', (kind, target, stepNo, stop) => {
    const fault: Fault = { id: 'case', name: '注入测试', target, kind, expect: 'alarm', factor: 3, alarmSteps: [900] }
    const run = simulate({ ...source, faults: [fault] }, sampleSeq, { fault })
    expect([run.status.stop, run.status.stepNo, run.status.cycles]).toEqual([stop, stepNo, 0])
    if (kind === 'no_move') expect(run.status.states.CylZ).toMatchObject({ pos: 0, moving: false })
    if (kind === 'slow') expect(run.status.states.CylZ).toMatchObject({ moving: true })
  })
  it('marks a suppressed external signal as a deadlock without an alarm', () => {
    const seq = sequence([variable('Beam', 'input')], [], ['Beam', 'TRUE'])
    const fault: Fault = { id: 'case', name: '输入不来', target: 'pulse', kind: 'never', expect: 'alarm' }
    const device: Device = { kind: 'signal', id: 'Pulse', name: '定时输入', input: 'Beam', params: { mode: 'pulse', at: 1400, width: 200, every: 2000 } }
    const report = scanFaults({ ...base(), devices: [device], faults: [fault] }, seq, { cycles: 1 })
    expect(report.baseline?.outcome).toBe('passed')
    expect(report.scenarios[0]).toMatchObject({ outcome: 'deadlock', passed: false, stepNo: 10 })
  })
  it('runs the sample normally and restarts for each of the three saved faults', () => {
    const report = scanFaults(source, sampleSeq)
    expect(report.baseline).toMatchObject({ passed: true, cycles: 10 })
    expect(report.scenarios.map(s => [s.outcome, s.passed, s.stepNo])).toEqual([['alarm', true, 30], ['alarm', true, 20], ['alarm', true, 900]])
    expect(report.coverage.missedSteps).toEqual([])
    expect(report.coverage.missedTransitions).toEqual([])
    expect(report.timing?.steps.find(s => s.no === 30)?.reason).toMatchObject({ devices: ['Grip'] })
  })
})

describe('trace, timing and throughput', () => {
  it('calculates step durations, yields identical traces and truncates only the oldest events', () => {
    const seq = sequence([], [], ['StepTime >= T#90MS', 'StepTime >= T#190MS'])
    const config = base()
    const run = simulate(config, seq, { cycles: 2 })
    const timing = timingFor(config, seq, run)
    expect(timing.steps.map(s => s.mean)).toEqual([100, 200])
    expect(timing.cycle.mean).toBe(300)
    expect(timing.hourly).toBe(12000)
    expect(simulate(source, sampleSeq, { cycles: 2 })).toStrictEqual(simulate(source, sampleSeq, { cycles: 2 }))
    const short = simulate(config, seq, { cycles: 2, traceLimit: 2 })
    expect(short.trace.events).toEqual(run.trace.events.slice(-2))
    expect(short.trace.dropped).toBe(run.trace.events.length - 2)
    expect(short.coverage).toEqual(run.coverage)
  })
  it('simulates 20,000 scans with 20 devices and 50 steps in under one second', () => {
    const steps = Array.from({ length: 50 }, (_, i) => ({ id: 's' + i, no: i + 1, name: '', timeout: 0,
      actions: i % 2 ? [n('Extend'), n('Run')] : [n('Run')] }))
    const seq = normalize({ name: '50 步负载', initial: 's0',
      variables: [variable('Extend', 'output'), variable('Run', 'output')], steps, transitions: steps.map((s, i) => ({
        id: 't' + i, from: s.id, to: steps[(i + 1) % steps.length]!.id, condition: 'StepTime >= T#390MS',
      })) })
    const devices: Device[] = [
      ...Array.from({ length: 10 }, (_, i): Cylinder => ({ ...cylinder, id: 'C' + i, extended: '', retracted: '', params: { ...cylinder.params, tExtend: 250 } })),
      ...Array.from({ length: 10 }, (_, i): Conveyor => ({ kind: 'conveyor', id: 'B' + i, name: '输送带', run: 'Run',
        params: { length: 400, speed: 500, sensors: [], exit: 'remove', spawn: { interval: 900, jitter: 50, maxParts: 3 } } })),
    ]
    const start = performance.now()
    const run = simulate({ ...base(), devices }, seq, { cycles: 10 })
    const elapsed = performance.now() - start
    expect([run.status.cycles, run.status.scans]).toEqual([10, 20000])
    expect(elapsed).toBeLessThan(1000)
  })
})
