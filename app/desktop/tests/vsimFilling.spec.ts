import { describe, expect, it } from 'vitest'
import { examples } from '../src/plc/vsim/examples.ts'
import { scanFaults } from '../src/plc/vsim/kernel/analysis.ts'
import { compileVSim } from '../src/plc/vsim/kernel/config.ts'
import type { Fault } from '../src/plc/vsim/kernel/model.ts'
import { simulate } from '../src/plc/vsim/kernel/simulation.ts'

const normal = examples.find(sample => sample.key === 'filling')!
const delayed = examples.find(sample => sample.key === 'filling-delay')!

describe('filling line', () => {
  it('fills ten cycles with deterministic inspection and no false rejects', () => {
    const { config, sequence } = normal
    const run = simulate(config, sequence)
    expect(run.status).toMatchObject({ cycles: 10, t: 31_590, stop: 'cycles', issues: [] })
    expect(run.quality).toBeDefined()
    const quality = run.quality!
    expect(quality.produced + quality.rejected).toBe(10)
    expect(quality).toMatchObject({ rejected: 4, produced: 6, qualified: 6 })
    expect(quality.falseRejected).toBe(0)
    expect(quality.qualified).toBe(quality.produced)
    expect(quality.rows.every(row => row.exit === 'reject' ? row.attrs.ok === false : row.attrs.ok === true)).toBe(true)
    expect(quality.attributes.fill?.mean).toBeCloseTo(502.5, 5)
    expect(quality.rows.filter(row => row.exit === 'output').map(row => row.attrs.fill)).toEqual(Array(6).fill(502.5))
    expect(simulate(config, sequence).quality).toEqual(quality)
  })

  it('adds one fine-flow scan when PLC closes on the next scan', () => {
    const sequence = { ...delayed.sequence, transitions: delayed.sequence.transitions.map(row =>
      row.id === 't65' ? { ...row, condition: 'TRUE' } : row) }
    const baseline = simulate(normal.config, normal.sequence, { cycles: 1 }).quality!
    const late = simulate(delayed.config, sequence, { cycles: 1 }).quality!
    expect(late.attributes.fill!.mean - baseline.attributes.fill!.mean).toBeCloseTo(100 * .01, 9)
  })

  it('fails the delayed close demonstration and catches bypassed inspection in the fault scan', () => {
    const demo = simulate(delayed.config, delayed.sequence)
    expect(demo.quality?.rows.filter(row => row.exit === 'output').map(row => row.attrs.fill)).toEqual(Array(6).fill(523.5))
    expect(demo.status.issues.some(issue => issue.kind === 'quality' && issue.text.includes('灌装量'))).toBe(true)
    const report = scanFaults(normal.config, normal.sequence)
    const [inspection, level, flow, empty] = report.scenarios
    expect(inspection).toMatchObject({ id: 'inspection_on', outcome: 'issues', passed: false })
    expect(inspection?.issues.some(issue => issue.kind === 'quality' && issue.text.includes('瓶身检验'))).toBe(true)
    expect(level).toMatchObject({ id: 'level_off', outcome: 'alarm', passed: true, stepNo: 60 })
    expect(empty).toMatchObject({ id: 'no_bottle', outcome: 'alarm', passed: true, stepNo: 10 })
    expect(flow).toMatchObject({ outcome: 'passed', passed: true })
    expect(flow?.quality?.produced).toBe(flow?.quality?.qualified)
    expect(flow?.cycleMs).toBeGreaterThan(report.baseline!.cycleMs)
  })

  it('rejects invalid positions, flow, attributes, and out-of-scope references', () => {
    const { config, sequence } = normal
    const devices = config.devices.map(device => device.kind === 'doser'
      ? { ...device, params: { ...device.params, flow: -1, conveyor: 'Missing' } } : device)
    const check = compileVSim({ ...config, devices, quality: [{ id: 'unknown', name: '未知', expr: 'Part.unknown' }],
      interlocks: [{ id: 'wrong_scope', name: '不适用', never: 'Part.ok' }] }, sequence)
    expect(check.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'parameter', path: 'devices.Doser.params.flow' }),
      expect.objectContaining({ kind: 'reference', path: 'devices.Doser.params.conveyor' }),
      expect.objectContaining({ kind: 'reference', path: 'quality.unknown.expr' }),
      expect.objectContaining({ kind: 'reference', path: 'interlocks.wrong_scope.never' }),
    ]))
    const scoped = { ...sequence, transitions: sequence.transitions.map(row => row.id === 't10' ? { ...row, condition: 'Part.ok' } : row) }
    expect(compileVSim(config, scoped).issues).toContainEqual(expect.objectContaining({ kind: 'reference', path: 'sequenceId' }))
  })

  it('grades a part released into an independent output position', () => {
    const sample = examples[0]!
    const run = simulate({ ...sample.config, quality: [{ id: 'rule', name: '出口检查', expr: 'FALSE' }] }, sample.sequence, { cycles: 1 })
    expect(run.quality).toMatchObject({ produced: 1, qualified: 0, rejected: 0, rows: [{ part: 'P1', exit: 'output', failed: ['rule'] }] })
    expect(run.status.issues).toContainEqual(expect.objectContaining({ kind: 'quality', part: 'P1', device: 'Grip' }))
  })

  it('overrides a declared defect rate and gates the photoeye on that part attribute', () => {
    const fault: Fault = { id: 'bad_stock', name: '全部不良', kind: 'defect_rate', target: 'Feed', attr: 'ok', rate: 1, expect: 'any' }
    const run = simulate({ ...normal.config, faults: [fault] }, normal.sequence, { fault })
    expect(run.status.cycles).toBe(10)
    expect(run.quality).toMatchObject({ produced: 0, rejected: 10, falseRejected: 0 })
    expect(run.trace.events.some(event => event.type === 'io' && event.name === 'bottleok' && event.value)).toBe(false)
    expect(run.quality?.rows.every(row => row.exit === 'reject' && row.attrs.ok === false)).toBe(true)
  })

  it('counts parts pushed into a sorting chute as output', () => {
    const fault: Fault = { id: 'reject_good', name: '检验常断', kind: 'stuck_off', target: 'BottleOK', expect: 'any' }
    const devices = normal.config.devices.map(device => device.kind === 'cylinder' && device.params.reject
      ? { ...device, params: { ...device.params, reject: { ...device.params.reject, use: 'sort' as const } } } : device)
    const sorted = simulate({ ...normal.config, devices, quality: normal.config.quality!.filter(rule => rule.id === 'bottle_ok'), faults: [fault] },
      normal.sequence, { cycles: 1, fault })
    expect(sorted.quality).toMatchObject({ produced: 1, qualified: 1, rejected: 0, falseRejected: 0, rows: [{ exit: 'sort', failed: [] }] })
    expect(sorted.status.issues.filter(issue => issue.kind === 'false_reject')).toEqual([])
  })

  it('records false rejects as warnings and samples flow variation reproducibly', () => {
    const fault: Fault = { id: 'reject_good', name: '检验常断', kind: 'stuck_off', target: 'BottleOK', expect: 'any' }
    const rejected = simulate({ ...normal.config, quality: normal.config.quality!.filter(rule => rule.id === 'bottle_ok'), faults: [fault] },
      normal.sequence, { cycles: 1, fault })
    expect(rejected.quality).toMatchObject({ rejected: 1, falseRejected: 1, rows: [{ attrs: { ok: true }, falseReject: true }] })
    expect(rejected.status.issues).toContainEqual(expect.objectContaining({ kind: 'false_reject', level: 'warn' }))

    const devices = normal.config.devices.map(device => device.kind === 'doser' ? { ...device, params: { ...device.params, jitter: 8 } } : device)
    const varied = { ...normal.config, devices }
    const first = simulate(varied, normal.sequence).quality!
    expect(first).toEqual(simulate(varied, normal.sequence).quality)
    expect(first.attributes.fill!.min).toBeLessThan(first.attributes.fill!.max)
  })

  it('reports spills both when opening over an empty belt and when moving a bottle under an open valve', () => {
    const empty = simulate(normal.config, { ...normal.sequence, initial: 's50' })
    expect(empty.status.issues).toContainEqual(expect.objectContaining({ kind: 'spill', level: 'error', text: expect.stringContaining('无工件时开阀') }))
    const moving = { ...normal.sequence, steps: normal.sequence.steps.map(step => step.id === 's50'
      ? { ...step, actions: [...step.actions, { qualifier: 'N' as const, target: 'FeedRun', value: '' }] } : step) }
    const run = simulate(normal.config, moving, { cycles: 1 })
    expect(run.status.issues).toContainEqual(expect.objectContaining({ kind: 'spill', part: 'P1', text: expect.stringContaining('灌装中工件离开') }))
  })
})
