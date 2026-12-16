import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { analyze, codeNames, createsLoop, generate, normalize, removeAction, removeMechanism, templates } from '../src/plc/timing/engine.ts'

const fixture = JSON.parse(readFileSync(new URL('../../../hmi/tests/fixtures/timing_cases.json', import.meta.url), 'utf-8'))

describe('timing engine', () => {
  for (const c of fixture.cases) it('schedules shared case ' + c.name, () => {
    const result = analyze(normalize(c.chart))
    expect(result.cycle).toBe(c.expect.cycle)
    for (const [id, [start, end]] of Object.entries(c.expect.times as Record<string, [number, number]>)) {
      expect([result.times[id]!.start, result.times[id]!.end]).toEqual([start, end])
    }
    expect(Object.keys(result.times).filter(id => result.times[id]!.critical).sort()).toEqual(c.expect.critical)
    for (const [id, slack] of Object.entries(c.expect.slack as Record<string, number>)) expect(result.times[id]!.slack).toBe(slack)
    expect(result.issues.map(i => i.kind)).toEqual(c.expect.issues)
  })

  it('reports the loop path and refuses to generate code for it', () => {
    const chart = normalize(fixture.cases[2].chart)
    expect(analyze(chart).issues.find(i => i.kind === 'loop')!.text).toContain('甲 一 → 甲 二 → 甲 一')
    expect(generate(chart, 'siemens_scl').content).toContain('请先在“诊断”中修正')
    expect(createsLoop(chart, 'a3', 'a3')).toBe(true)
  })

  it('keeps templates free of errors and edits consistent', () => {
    for (const t of templates) expect(analyze(t.chart).issues.filter(i => i.level === 'error')).toEqual([])
    const pick = templates.find(t => t.key === 'pick')!.chart
    expect(analyze(pick).cycle).toBe(2750)
    expect(createsLoop(pick, 'a2', 'a9')).toBe(true)
    expect(createsLoop(pick, 'a9', 'a2')).toBe(false)
    expect(removeAction(pick, 'a4').actions.find(a => a.id === 'a5')!.deps).toEqual([])
    expect(removeMechanism(pick, 'm2').actions).toHaveLength(5)
  })

  it('generates a TIA SCL and a CODESYS ST step block', () => {
    const pick = templates.find(t => t.key === 'pick')!.chart
    const scl = generate(pick, 'siemens_scl')
    expect(scl.filename).toBe('FB_PickPlace.scl')
    expect(scl.content).toContain('FUNCTION_BLOCK "FB_PickPlace"')
    expect(scl.content).toContain('DelayTimer : Array[1..9] of TON_TIME;')
    expect(scl.content).toContain('#DelayTimer[5](IN := #Running AND NOT #Started[5] AND #Started[4], PT := T#150MS);')
    expect(scl.content).toContain('#RunTimer[5](IN := #Running AND #Started[5] AND NOT #Finished[5], PT := T#1600MS);')
    expect(scl.content).toContain('(#A05_Done OR #Simulate AND #RunTimer[5].ET >= T#600MS)')
    expect(scl.content.trimEnd().endsWith('END_FUNCTION_BLOCK')).toBe(true)
    const st = generate(pick, 'codesys_st').content
    expect(st).toContain('FUNCTION_BLOCK FB_PickPlace')
    expect(st).toContain('DelayTimer : Array[1..9] of TON;')
    expect(st).not.toContain('#Running')
    expect(st).toContain('DelayTimer[5](IN := Running AND NOT Started[5] AND Started[4], PT := T#150MS);')
    const csv = generate(pick, 'csv').content.split('\r\n')
    expect(csv[1]).toBe('1,A01,来料,等待来料,0,200,200,0,,0,是,')
    expect(csv[5]).toContain('A04开始')
  })

  it('names actions by their own code when it is a unique identifier', () => {
    const chart = normalize(fixture.cases[1].chart)
    chart.actions[1]!.code = 'press'
    chart.actions[2]!.code = '退回'
    expect([...codeNames(chart, ['a1', 'a2', 'a3']).values()]).toEqual(['Press', 'A02', 'A03'])
  })
})
