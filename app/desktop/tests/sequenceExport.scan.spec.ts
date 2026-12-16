import { describe, expect, it } from 'vitest'
import {
  check, generate, initSim, scan, templates, type Sequence, type StepAction, type Value, type Variable,
} from '../src/plc/sequence/engine.ts'
import { generate as generateTiming, type TimingChart } from '../src/plc/timing/engine.ts'
import { newBlock } from './support/iecScan.mjs'

const formats = ['siemens_scl', 'codesys_st'] as const
type Dialect = typeof formats[number]
type Inputs = Record<string, Value>

const variable = (name: string, dir: Variable['dir'] = 'input', type: Variable['type'] = 'Bool'): Variable => ({ name, dir, type, comment: '', address: '' })
const action = (qualifier: StepAction['qualifier'], target: string, value = ''): StepAction => ({ qualifier, target, value })
const step = (id: string, no: number, timeout = 0, actions: StepAction[] = []) => ({ id, no, name: id, timeout, comment: '', actions })
const tr = (id: string, from: string, to: string, condition: string) => ({ id, from, to, condition, comment: '' })
const model = (name: string, variables: Variable[], steps: Sequence['steps'], transitions: Sequence['transitions']): Sequence =>
  ({ name, description: '', blockName: 'FB_' + name, initial: steps[0]!.id, variables, steps, transitions })

/** Executes the generated source and compares every output and the timer on every scan. */
function compareScans(seq: Sequence, format: Dialect, inputs: Inputs[], intervals: number[] = []) {
  const chk = check(seq)
  const generated = generate(seq, format)
  expect(generated.help).toContain('StepTime = 0')
  const run = newBlock(generated.content)
  const fields = seq.variables.filter(v => v.dir !== 'input')
  let state = initSim(seq), stamp = 0
  return inputs.map((input, i) => {
    const dt = intervals[i] ?? 100
    if (i > 0) stamp += dt
    for (const v of seq.variables.filter(v => v.dir === 'input')) {
      if (input[v.name] !== undefined) state.values[v.name.toLowerCase()] = input[v.name]!
    }
    state = input.Reset ? initSim(seq, state.values) : scan(seq, chk, state, dt, input.Hold === true)
    const expected = {
      step: seq.steps.find(s => s.id === state.step)?.no, time: state.time, fault: state.fault, faultStep: state.faultStep,
      values: Object.fromEntries(fields.map(v => [v.name, state.values[v.name.toLowerCase()]])),
    }
    const values = run.scan({ Reset: false, Hold: false, ...input }, stamp)
    const actual = { step: values.STEP, time: values.STEPTIME, fault: values.FAULT, faultStep: values.FAULTSTEP,
      values: Object.fromEntries(fields.map(v => [v.name, values[v.name.toUpperCase()]])) }
    expect(actual, `${seq.name}, scan ${i + 1} @ ${stamp} ms`).toEqual(expected)
    return actual
  })
}

const fill = templates.find(t => t.key === 'fill')!.seq
const pickPlace = templates.find(t => t.key === 'pick-place')!.seq
const branch = model('BranchAndActions', [variable('Go'), variable('Alternate'), variable('Back'), variable('Active', 'output'),
  variable('Latch', 'output'), variable('Count', 'static', 'Int')], [step('s1', 10, 0, [action('N', 'Active')]),
  step('s2', 20, 0, [action('S', 'Latch'), action('P', 'Count', 'Count + 1')]), step('s3', 30, 0, [action('R', 'Latch')])],
  [tr('t1', 's1', 's2', 'Go'), tr('t2', 's1', 's3', 'Alternate'), tr('t3', 's2', 's3', 'Back'), tr('t4', 's3', 's1', 'Back')])

describe.each(formats)('%s scan behaviour', format => {
  it('matches every scan of filling, pick-and-place and the branch with N/S/R/P', () => {
    compareScans(fill, format, Array.from({ length: 45 }, (_, k) => ({ Start: true, BottleIn: k % 15 < 10,
      BottleOK: k % 18 < 12, ClampClosed: k % 10 < 8, HeadDown: true, LevelOK: true, HeadUp: true, Hold: k === 5 || k === 6 })))
    compareScans(pickPlace, format, Array.from({ length: 40 }, (_, k) => ({
      ...Object.fromEntries(pickPlace.variables.filter(v => v.dir === 'input').map((v, i) => [v.name, (k + i) % 17 !== 0])), Hold: k > 4 && k < 7,
    })))
    const rows = compareScans(branch, format, [{ Go: true, Alternate: true, Hold: true }, { Go: true, Alternate: true },
      { Go: false, Alternate: false }, { Back: true }, { Back: true }, { Go: false, Back: false, Alternate: true }, {}])
    // Hold delays the choice. Go wins over Alternate, and the single P increment happens on the next scan.
    expect(rows.slice(0, 5).map(s => s.step)).toEqual([10, 20, 20, 30, 10])
    expect(rows.slice(0, 5).map(s => s.values.Latch)).toEqual([false, false, true, true, false])
    expect(rows[2]!.values.Count).toBe(1)
    expect(rows[1]!.values.Active).toBe(false)
  })

  it('starts StepTime at the first active scan and uses elapsed time with variable scan periods', () => {
    const seq = model('Timer', [], [step('s1', 10), step('s2', 20)], [tr('t1', 's1', 's2', 'StepTime >= T#200MS')])
    const result = compareScans(seq, format, [{}, {}, {}, {}, {}], [100, 90, 110, 60, 120])
    // Entry at t=0; the condition first reaches 200 ms on scan 3. Scan 4 enters step 20 at age zero.
    expect(result.map(s => [s.step, s.time])).toEqual([[10, 0], [10, 90], [20, 200], [20, 0], [20, 120]])
  })

  it('gives a transition priority on the exact scan the previous step would time out', () => {
    const seq = model('Timeout', [variable('Go')], [step('s1', 10, 200), step('s2', 20)], [tr('t1', 's1', 's2', 'Go')])
    const due = compareScans(seq, format, [{}, {}, { Go: true }])[2]!
    expect([due.step, due.time, due.fault, due.faultStep]).toEqual([20, 2 * 100, false, 0])
    const staying = compareScans(seq, format, [{}, {}, {}])[2]!
    expect([staying.step, staying.time, staying.fault, staying.faultStep]).toEqual([10, 2 * 100, true, 10])
  })

  it('keeps the initial step and zero outputs while Reset is held', () => {
    const seq = model('ResetCase', [variable('Go'), variable('Count', 'output', 'Int'), variable('Active', 'output')],
      [step('s1', 10, 0, [action('N', 'Active'), action('P', 'Count', 'Count + 1')]), step('s2', 20)], [tr('t1', 's1', 's2', 'Go')])
    const rows = compareScans(seq, format, [{ Go: false }, { Reset: true, Go: true }, { Reset: true }, {}, {}])
    expect(rows.map(s => [s.step, s.values.Count, s.values.Active])).toEqual([
      [10, 1, true], [10, 0, false], [10, 0, false], [20, 1, false], [20, 1, false],
    ])
  })

  it('blocks numeric transitions and mismatched P assignments, and accepts Bool comparisons', () => {
    const seq = model('Types', [variable('Amount', 'input', 'Int'), variable('Ready', 'output'), variable('Count', 'output', 'Int')],
      [step('s1', 10, 0, [action('P', 'Ready', 'Amount'), action('P', 'Count', 'Amount >= 450')]), step('s2', 20)], [tr('t1', 's1', 's2', '1')])
    const chk = check(seq)
    expect(chk.issues.filter(i => i.kind === 'type')).toHaveLength(3)
    expect(chk.issues[0]!.text).toContain('条件需要得到真/假，例如 Amount >= 450')
    expect(generate(seq, format).help).toBe('')
    expect(scan(seq, chk, initSim(seq)).step).toBe('s1')
    seq.steps[0]!.actions = [action('P', 'Ready', 'Amount >= 450'), action('P', 'Count', 'Amount + 1')]
    seq.transitions[0]!.condition = 'Ready'
    const [allowed] = compareScans(seq, format, [{ Amount: 450 }])
    expect(allowed).toMatchObject({ step: 20, values: { Ready: true, Count: 451 } })
  })

  it('drops all timing-chart command outputs in the first fault scan', () => {
    const schedule: TimingChart = { name: 'Two outputs', description: '', blockName: 'FB_TimingFault', targetCycle: 0,
      mechanisms: [{ id: 'm1', name: 'Axis 1', kind: 'axis' }, { id: 'm2', name: 'Axis 2', kind: 'axis' }],
      actions: [{ id: 'Early', label: 'Early', code: 'Early', mechanism: 'm1', duration: 1000, delay: 0, deps: [], zone: '' },
        { id: 'Late', label: 'Late', code: 'Late', mechanism: 'm2', duration: 100, delay: 0, deps: [], zone: '' }] }
    const block = newBlock(generateTiming(schedule, format).content)
    // Both commands start at t=0. With no Done inputs, action 2 times out at max(2×100, 100+1000) ms.
    for (let stamp = 0; stamp <= 1200; stamp += 100) {
      const vars = block.scan({ Start: stamp === 0 }, stamp)
      const faulted = stamp >= 1100
      expect(vars, `timing @ ${stamp} ms`).toMatchObject({ FAULT: faulted, FAULTSTEP: faulted ? 2 : 0,
        EARLY_CMD: !faulted, LATE_CMD: !faulted, BUSY: !faulted, DONE: false })
    }
    expect(generateTiming({ ...schedule, actions: [] }, format)).toMatchObject({ content: '请先添加动作', help: '' })
  })
})
