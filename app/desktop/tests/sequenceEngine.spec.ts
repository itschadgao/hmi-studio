import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { check, emit, evaluate, generate, initSim, normalize, parse, scan, templates, type Sequence } from '../src/plc/sequence/engine.ts'

const fixture = JSON.parse(readFileSync(new URL('../../../hmi/tests/fixtures/sequence_cases.json', import.meta.url), 'utf-8'))

describe('sequence engine', () => {
  for (const c of fixture.cases) it('checks shared case ' + c.name, () => {
    expect(check(normalize(c.sequence)).issues.map(i => i.kind)).toEqual(c.kinds)
  })

  it('parses, prints and evaluates ST expressions', () => {
    const e = parse('NOT a & (b OR c) AND P >= 2.5 OR StepTime > T#1M30S')
    expect(emit(e, id => '#' + id)).toBe('NOT #a AND (#b OR #c) AND #P >= 2.5 OR #StepTime > T#1M30S')
    const env: Record<string, boolean | number> = { a: false, b: false, c: true, P: 2.5, StepTime: 0 }
    expect(evaluate(e, id => env[id])).toBe(true)
    expect(evaluate(parse('StepTime > T#1M30S'), () => 90_001)).toBe(true)
    expect(emit(parse('a - (b - c)'), id => id)).toBe('a - (b - c)')
    expect(emit(parse('(a - b) - c'), id => id)).toBe('a - b - c')
    for (const bad of ['', 'a AND', '(a', 'a b', 'T#5X', 'a $ b']) expect(() => parse(bad), bad).toThrow(SyntaxError)
  })

  it('flags syntax, N/S conflicts and outputs that are never reset', () => {
    const seq = normalize(fixture.cases[0].sequence)
    seq.transitions[0]!.condition = 'Start AND'
    seq.steps[0]!.actions.push({ qualifier: 'S', target: 'Motor', value: '' })
    const kinds = check(seq).issues.map(i => i.kind)
    expect(kinds).toEqual(['syntax', 'conflict', 'latched'])
  })

  it('simulates the filling template step by step', () => {
    const seq = templates.find(t => t.key === 'fill')!.seq
    const chk = check(seq)
    expect(chk.issues).toEqual([])
    let s = initSim(seq)
    const set = (k: string, v: boolean) => { s = { ...s, values: { ...s.values, [k.toLowerCase()]: v } } }
    const no = () => seq.steps.find(x => x.id === s.step)!.no
    s = scan(seq, chk, s)
    expect(no()).toBe(10)
    set('Start', true); set('BottleIn', true); set('BottleOK', true)
    s = scan(seq, chk, s)
    expect(no()).toBe(20)
    s = scan(seq, chk, s)
    expect([s.values.clamp, s.values.running]).toEqual([true, true])
    set('ClampClosed', true); s = scan(seq, chk, s); expect(no()).toBe(30)
    s = scan(seq, chk, s); expect(s.values.headlower).toBe(true)
    // Held: no transition while Hold is on.
    set('HeadDown', true); s = scan(seq, chk, s, 100, true); expect(no()).toBe(30)
    s = scan(seq, chk, s); expect(no()).toBe(40)
    // Timeout after 15 s in the filling step.
    for (let i = 0; i < 151; i++) s = scan(seq, chk, s)
    expect([s.fault, s.faultStep, no()]).toEqual([true, 40, 40])
    s = initSim(seq, s.values)
    expect([s.fault, s.values.start, s.values.clamp]).toEqual([false, true, false])
  })

  it('generates SCL and ST state machines and the HMI tables', () => {
    const seq = templates.find(t => t.key === 'fill')!.seq
    const scl = generate(seq, 'siemens_scl').content
    expect(scl).toContain('FUNCTION_BLOCK "FB_Filling"')
    expect(scl).toContain('CASE #Step OF')
    expect(scl).toContain('IF #Start AND #BottleIn AND #BottleOK THEN')
    expect(scl).toContain('ELSIF #Start AND #BottleIn AND NOT #BottleOK THEN')
    expect(scl).toContain('#Count := #Count + 1;')
    expect(scl).toContain('#HeadLower := #Step = 30 OR #Step = 40;')
    expect(scl).toContain('IF #StepTime >= T#15000MS AND #Step = 40 AND NOT #Fault THEN #Fault := TRUE; #FaultStep := 40; END_IF;')
    const st = generate(seq, 'codesys_st').content
    expect(st).toContain('FUNCTION_BLOCK FB_Filling')
    expect(st).not.toMatch(/#[A-Za-z_]/)
    expect(st).toContain('StepTimer : TON;')
    expect(generate(seq, 'steps_csv').content.split('\r\n')[1]).toBe('10,等待来瓶,')
    expect(generate(seq, 'alarms_csv').content).toContain('1,20,灌装工位：20 夹紧 超时（3 s）')
    const broken: Sequence = { ...seq, initial: 'nope' }
    expect(generate(broken, 'siemens_scl').content).toContain('请先在“检查”中修正')
  })
})
