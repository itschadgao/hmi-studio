import { describe, expect, it } from 'vitest'
import {
  check, generate, initSim, normalize, renameVariable, ruleCode, scan, templates, type Rule, type Sequence, type Value,
} from '../src/plc/sequence/engine.ts'
import { createReport } from '../src/plc/vsim/kernel/analysis.ts'
import { checkVSim, emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import { Simulation, simulate } from '../src/plc/vsim/kernel/simulation.ts'
import type { Device, VSim } from '../src/plc/vsim/kernel/model.ts'
import { newBlock } from './support/iecScan.mjs'

const formats = ['siemens_scl', 'codesys_st'] as const
const variable = (name: string, dir: 'input' | 'output' | 'static', comment = '') => ({ name, dir, type: 'Bool', comment, address: '' })
const rule = (id: string, output: string, mode: Rule['mode'], on: string, off = '', time = 0, limit = 0) => ({ id, output, mode, on, off, time, limit, comment: '' })
const start = { id: 's1', no: 10, name: '初始' }
const model = (names: { in: string; out: string; static?: string }, rules: unknown[], more: object = {}): Sequence => normalize({ name: '规则', blockName: 'FB_Rules', initial: 's1',
  variables: [...names.in.split(' ').map(n => variable(n, 'input')), ...names.out.split(' ').map(n => variable(n, 'output')),
    ...(names.static ?? '').split(' ').filter(Boolean).map(n => variable(n, 'static'))],
  steps: [start], transitions: [], rules, ...more })

/** Runs the generated text beside the simulator and compares every written variable on every scan. */
function compare(seq: Sequence, format: typeof formats[number], rows: Record<string, Value>[], intervals: number[] = []) {
  const chk = check(seq), generated = generate(seq, format)
  expect(chk.issues.filter(i => i.level === 'error')).toEqual([])
  const block = newBlock(generated.content), written = seq.variables.filter(v => v.dir !== 'input')
  let state = initSim(seq), stamp = 0
  return rows.map((row, i) => {
    const dt = intervals[i] ?? 100
    if (i) stamp += dt
    for (const [name, value] of Object.entries(row)) if (name.toLowerCase() in state.values) state.values[name.toLowerCase()] = value
    state = row.Reset ? initSim(seq, state.values) : scan(seq, chk, state, dt, row.Hold === true)
    const actual = block.scan({ Reset: false, Hold: false, ...row }, stamp)
    const expected = Object.fromEntries(written.map(v => [v.name, state.values[v.name.toLowerCase()]]))
    expect(Object.fromEntries(written.map(v => [v.name, actual[v.name.toUpperCase()]])), `scan ${i + 1} @ ${stamp} ms`).toEqual(expected)
    return expected
  })
}

describe.each(formats)('always-on rules in %s', format => {
  it('switches, latches with the break condition first, delays and counts like the simulator', () => {
    const seq = model({ in: 'A B Clr', out: 'Follow Keep Late Full' }, [rule('r1', 'Follow', 'direct', 'A AND NOT B'), rule('r2', 'Keep', 'latch', 'A', 'B'),
      rule('r3', 'Late', 'delay', 'A OR B', '', 250), rule('r4', 'Full', 'count', 'A OR B', 'Clr', 0, 2)])
    const rows = compare(seq, format, [{ A: true, Clr: false, B: false }, { A: true }, { A: false }, { A: true, B: true }, { A: false, B: false }, { A: true }, { A: true }, { A: true }, { A: true },
      { A: true, Clr: true }, { A: true, Clr: false }, { A: false }, { A: true }, { Reset: true }, { A: true }, { A: false }], [100, 100, 100, 100, 100, 100, 90, 110, 60])
    expect(rows.map(r => r.Keep).slice(0, 5)).toEqual([true, true, true, false, false])
    expect(rows.map(r => r.Late).slice(5, 9)).toEqual([false, false, false, true])
    expect(rows.map(r => r.Full).slice(0, 11)).toEqual([false, false, false, true, true, true, true, true, true, false, false])
    expect(rows[13]).toEqual({ Follow: false, Keep: false, Late: false, Full: false })
  })
  it('runs without a state machine when there are no steps to write', () => {
    const seq = templates.find(t => t.key === 'logic')!.seq
    const { content, help } = generate(seq, format)
    expect(content).not.toMatch(/\bCASE\b|\bStep\b|\bHold\b|StepTimer/)
    expect(help).not.toContain('Hold')
    const ok = { EStopOk: true, DriveFault: false, FeedPe: true, StopPb: false, ResetPb: false, StartPb: false }
    const rows = compare(seq, format, [{ ...ok, EStopOk: false }, ok, { ...ok, StartPb: true }, { ...ok, ResetPb: true }, { ...ok, StartPb: true }, ok, { ...ok, FeedPe: false },
      { ...ok, FeedPe: false }, { ...ok, DriveFault: true }], [100, 100, 100, 100, 100, 100, 100, 10_000])
    expect(rows.map(r => r.MotorRun)).toEqual([false, false, false, false, true, true, true, true, false])
    expect(rows.map(r => r.YellowLamp)).toEqual([false, false, false, false, false, false, false, true, false])
    expect(rows.at(-1)).toMatchObject({ RedLamp: true, GreenLamp: false })
  })
  it('runs before the chart in the same scan and keeps running during Hold and a step timeout', () => {
    const seq = model({ in: 'Go Off', out: 'Lamp Work', static: 'Allowed' }, [rule('r1', 'Allowed', 'latch', 'Go', 'Off'), rule('r2', 'Lamp', 'direct', 'Work')], {
      steps: [start, { id: 's2', no: 20, name: '工作', timeout: 200, actions: [{ qualifier: 'N', target: 'Work', value: '' }] }],
      transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'Allowed' }] })
    const rows = compare(seq, format, [{ Go: false, Off: false }, { Go: true, Hold: true }, {}, {}, {}, {}, {}, { Off: true, Go: false }])
    // The transition uses Allowed from this scan; the lamp follows the chart's output one scan later.
    expect(rows.map(r => [r.Allowed, r.Work, r.Lamp])).toEqual([[false, false, false], [true, false, false], [true, true, false],
      [true, true, true], [true, true, true], [true, true, true], [true, true, true], [false, true, true]])
  })
  it('names its timers and counters clear of the variables', () => {
    const seq = model({ in: 'A', out: 'Out Out_Timer Out_Count' }, [rule('r1', 'Out', 'delay', 'A', '', 1000), rule('r2', 'Out_Timer', 'count', 'A', '', 0, 3)])
    const { content } = generate(seq, format)
    expect(content).toMatch(/Out_Timer2 : TON/)
    expect(content).toMatch(/Out_Timer_Count : D(Int|INT)/)
    compare(seq, format, [{ A: true }, { A: false }, { A: true }, { A: false }, { A: true }])
  })
})

describe('rule edits', () => {
  it('keeps rules through normalizing and renames them with their variables', () => {
    expect(normalize({ steps: [start] }).rules).toEqual([])
    const seq = model({ in: 'A B', out: 'Out' }, [rule('r1', 'Out', 'latch', 'A AND NOT AB_', 'B'), { id: 'x', mode: 'other' }])
    expect(seq.rules).toHaveLength(1)
    expect(renameVariable(renameVariable(seq, 'A', 'Go'), 'Out', 'Lamp').rules![0]).toMatchObject({ output: 'Lamp', on: 'Go AND NOT AB_', off: 'B' })
  })
  it('reports a doubly written output in words and leaves broken rules out of the program', () => {
    const seq = model({ in: 'A', out: 'Out' }, [rule('r1', 'Out', 'direct', 'A'), rule('r2', 'Out', 'direct', 'NOT A')])
    seq.variables[1]!.comment = '主皮带运行'
    const chk = check(seq)
    expect(chk.issues.map(i => i.text)).toEqual(['重复写输出：「主皮带运行」同时由常驻逻辑第 1 条和第 2 条写入，后执行的会覆盖前面的。请只留一处'])
    expect(ruleCode(seq, chk, true)).toEqual(['// 1 主皮带运行（直通）', '#Out := #A;'])
    expect(generate(seq, 'siemens_scl').help).toBe('')
  })
})

describe('rules in a station', () => {
  const signal = (id: string, params: object): Device => ({ id, name: id, kind: 'signal', input: id, params } as unknown as Device)
  const station = (devices: Device[]): VSim => ({ ...emptyVSim('0123456789ab'), devices })
  const manual = (id: string) => signal(id, { mode: 'manual', initial: false })

  it('runs to the time limit without reporting a deadlock and passes', () => {
    const seq = model({ in: 'A', out: 'Out' }, [rule('r1', 'Out', 'delay', 'NOT A', '', 3000)])
    const config = station([manual('A')])
    expect(checkVSim(config, seq).errors).toBe(0)
    const run = simulate(config, seq, { maxMs: 5000 })
    expect(run.status).toMatchObject({ stop: 'duration', values: { out: true } })
    expect(createReport(config, seq, run).baseline).toMatchObject({ outcome: 'passed', passed: true })
  })
  it('reports an input of a rule that nothing drives', () => {
    const issues = checkVSim(station([]), model({ in: 'A', out: 'Out' }, [rule('r1', 'Out', 'direct', 'A')])).issues
    expect(issues).toMatchObject([{ kind: 'input_missing', text: '常驻逻辑使用的输入“A”没有设备或信号来源' }])
  })
  it('asks only for the signals that clear a latched fault, not for the stop button', () => {
    const chart = { steps: [start, { id: 's2', no: 20, name: '工作' }], transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'RunOk' }] }
    const seq = model({ in: 'Go Stop Clear Safe', out: 'RunOk', static: 'Bad' }, [rule('r1', 'Bad', 'latch', 'NOT Safe', 'Clear AND Safe'),
      rule('r2', 'RunOk', 'latch', 'Go AND NOT Bad', 'Stop OR Bad')], chart)
    const sim = new Simulation(station(['Go', 'Stop', 'Clear', 'Safe'].map(manual)), seq, { attended: true })
    while (!sim.held && !sim.stopped && sim.time < 5000) sim.tick()
    expect(sim.status().operator?.map(o => o.id)).toEqual(['Go', 'Clear', 'Safe'])
    sim.stop()
  })
  it('waits for a running delay and then asks for the switch a rule needs', () => {
    const chart = { steps: [start, { id: 's2', no: 20, name: '工作' }], transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'Ready AND Allowed' }] }
    const seq = model({ in: 'Go', out: 'Ready Allowed' }, [rule('r1', 'Ready', 'delay', 'NOT Go OR Go', '', 4000), rule('r2', 'Allowed', 'latch', 'Go')], chart)
    const sim = new Simulation(station([manual('Go')]), seq, { attended: true })
    while (!sim.held && !sim.stopped && sim.time < 20_000) sim.tick()
    expect(sim.time).toBeGreaterThan(4000)
    expect(sim.status().operator).toEqual([{ id: 'Go', name: 'Go' }])
    sim.setManual('Go', true)
    for (let i = 0; i < 5; i++) sim.tick()
    expect(sim.step).toBe('s2')
    sim.stop()
  })
})
