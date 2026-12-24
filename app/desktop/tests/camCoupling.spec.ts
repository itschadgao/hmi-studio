import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { check, coupled, couplingStart, defaultCoupling, platformValues, rawPhase, tappetSpans, tappetWindow } from '../src/plc/cam/coupling.ts'
import { evaluate, metrics, normalize, presets, withCycle, type CamCoupling, type CamProfile, type CamTappet } from '../src/plc/cam/engine.ts'
import { generate } from '../src/plc/cam/exports.ts'

const preset = (key: string, coupling?: Partial<CamCoupling>, tappets?: Partial<CamTappet>[]): CamProfile => ({
  ...structuredClone(presets.find(p => p.key === key)!.profile),
  ...(coupling && { coupling: { ...defaultCoupling, ...coupling } }),
  ...(tappets && { tappets: tappets.map((t, i) => ({ track: i + 1, name: '', mode: 'phase' as const, on: 0, off: 0, duration: 50, leadOn: 0, leadOff: 0, ...t })) }),
})
const push = (coupling?: Partial<CamCoupling>, tappets?: Partial<CamTappet>[]) => preset('push', coupling, tappets)

describe('cam coupling', () => {
  it('reads the phase from the master position, or counts it from the coupling point', () => {
    const absolute = push({ masterStart: 400, phaseOffset: 30 })
    expect(coupled(absolute, 435)).toMatchObject({ state: 'running', phase: 105, turn: 0 })
    expect(coupled(absolute, 435).s).toBeCloseTo(60, 6)
    const relative = push({ masterMode: 'relative', masterStart: 400 })
    expect(coupled(relative, 505).phase).toBeCloseTo(105, 9)
    expect(coupled(relative, 399)).toMatchObject({ state: 'waiting', s: 0, v: 0 })
  })
  it('scales speed by both factors and acceleration by the square of the master factor', () => {
    const p = push({ masterScale: 2, slaveScale: -0.5, slaveOffset: 10 }), plain = evaluate(p, 100), at = coupled(p, 50)
    expect(at.phase).toBe(100)
    expect(at.s).toBeCloseTo(-0.5 * plain.s + 10, 9)
    expect(at.v).toBeCloseTo(-plain.v, 9)
    expect(at.a).toBeCloseTo(-2 * plain.a, 9)
    // The derivative of the position over real time agrees: 60 rpm is 360° of the master per second.
    const h = 1e-4
    expect((coupled(p, 50 + h).s - coupled(p, 50 - h).s) / (2 * h / 360)).toBeCloseTo(at.v, 2)
    expect(metrics(p).vMax).toBeCloseTo(metrics(push()).vMax, 6)
    expect(metrics(p).aMax).toBeCloseTo(metrics(push()).aMax * 2, 6)
    expect(metrics(p).travel).toBeCloseTo(60, 9)
  })
  it('lets a relative slave carry on from cycle to cycle, and an absolute one return', () => {
    const knife = preset('rotary_knife', { slaveMode: 'relative', slaveStart: 15 })
    expect(coupled(knife, 0).s).toBe(15)
    expect(coupled(knife, 360).s).toBeCloseTo(375, 9)
    expect(coupled(knife, 720).s).toBeCloseTo(735, 9)
    expect(coupled(preset('rotary_knife', {}), 360).s).toBe(0)
    expect(check(knife).issues.some(i => i.message.startsWith('首尾位置'))).toBe(false)
  })
  it('stops at the end of a single run and refuses a start outside the cam', () => {
    const once = preset('gear_clutch', { periodic: false })
    expect(coupled(once, 500)).toMatchObject({ state: 'done', phase: 360, s: 300, v: 0 })
    const outside = push({ periodic: false, masterStart: 400 })
    expect(coupled(outside, 450).state).toBe('waiting')
    expect(check(outside)).toMatchObject({ level: 'setup' })
  })
  it('reports the jump and the slave speed at the coupling point', () => {
    const p = push({ masterStart: 180 })
    expect(couplingStart(p)).toMatchObject({ valid: true, phase: 180, target: 120, jump: 120 })
    expect(check(p).level).toBe('rigid')
    expect(check(push({ masterStart: 180, slaveStart: 120 })).level).toBe('ok')
    const moving = check(push({ masterStart: 105, slaveStart: 60 }))
    expect(moving.level).toBe('notice')
    expect(moving.issues[0]!.message).toContain('900 mm/s')
  })
  it('gives each platform the numbers for its own formula', () => {
    for (const coupling of [{ phaseOffset: 30, masterScale: 2, slaveOffset: 5, slaveScale: 3 },
      { masterMode: 'relative', slaveMode: 'relative', masterStart: 77, slaveStart: 12, phaseOffset: -20, masterScale: 0.5 }] as Partial<CamCoupling>[]) {
      const p = push(coupling), v = platformValues(p), c = p.coupling!
      const relM = c.masterMode === 'relative' ? c.masterStart : 0, relS = c.slaveMode === 'relative' ? c.slaveStart : 0
      for (const master of [80, 100, 140]) {
        const phase = rawPhase(p, master), slave = coupled({ ...p, coupling: { ...c, periodic: true } }, master)
        expect(v.codesys.masterScaling * (master - relM) + v.codesys.masterOffset).toBeCloseTo(phase, 5)
        expect((master - v.siemens.masterOffset) / v.siemens.masterScaling).toBeCloseTo(phase, 5)
        expect((master - relM + v.beckhoff.masterOffset) / v.beckhoff.masterScaling).toBeCloseTo(phase, 5)
        if (phase >= 0 && phase < 360) {
          const s = evaluate(p, phase).s
          expect(v.siemens.slaveScaling * s + v.siemens.slaveOffset).toBeCloseTo(slave.s, 5)
          expect(v.codesys.slaveScaling * s + v.codesys.slaveOffset + relS).toBeCloseTo(slave.s, 5)
        }
      }
    }
  })
  it('keeps settings through import and a new master cycle, and leaves old profiles alone', () => {
    expect(normalize(push())).not.toHaveProperty('coupling')
    const p = push({ phaseOffset: 90 }, [{ on: 90, off: 180 }])
    expect(normalize(JSON.parse(generate(p, 'json').content))).toEqual(normalize(p))
    expect(withCycle(p, 720)).toMatchObject({ coupling: { phaseOffset: 180 }, tappets: [{ on: 180, off: 360 }] })
    expect(normalize({ ...push(), coupling: { masterScale: 0, slaveScale: 0 } }).coupling).toMatchObject({ masterScale: 0.001, slaveScale: 1 })
  })
})

describe('tappets', () => {
  it('takes the lead times off at the rated speed and wraps past 0°', () => {
    // 60 rpm: 0.36° per ms.
    const p = push({}, [{ on: 100, off: 200, leadOn: 50, leadOff: 20 }, { on: 350, off: 10 }, { mode: 'time', on: 90, duration: 100 }])
    expect(tappetWindow(p, p.tappets![0]!)).toMatchObject({ on: 82, span: expect.closeTo(110.8, 9) })
    expect(tappetSpans(p, p.tappets![1]!, 0, 720)).toEqual([{ from: 0, to: 10 }, { from: 350, to: 370 }, { from: 710, to: 720 }])
    expect(coupled(p, 100).tappets).toEqual([true, false, true])
    expect(coupled(p, 130).tappets).toEqual([true, false, false])
    expect(tappetWindow(push({}, [{ on: 0, off: 360 }]), p.tappets![0]!).span).toBeGreaterThan(0)
  })
  it('does not start a timed pulse when coupled in its middle', () => {
    const p = push({ masterStart: 100, slaveStart: 65 }, [{ mode: 'time', on: 90, duration: 100 }])
    expect(tappetSpans(p, p.tappets![0]!, 0, 500)).toEqual([{ from: 450, to: 486 }])
  })
  it('flags windows that cannot work', () => {
    const issues = (tappets: Partial<CamTappet>[], coupling: Partial<CamCoupling> = {}) => check(push(coupling, tappets)).issues.map(i => i.kind + i.message)
    expect(issues([{ on: 50, off: 50 }])[0]).toContain('setup挺杆 1在当前转速下不会接通')
    expect(issues([{ on: 50, off: 51 }])[0]).toContain('只接通 2.78 ms')
    expect(issues([{ on: 300, off: 20 }], { periodic: false })[0]).toContain('跨过 0°')
    expect(issues([{ on: 10, off: 100 }, { track: 1, on: 90, off: 120 }])[0]).toContain('接通区重叠')
    expect(issues([{ on: 10, off: 90 }, { track: 1, on: 90, off: 120 }])).toEqual([])
  })
})

/** Runs the body of the generated ST block, one call per PLC cycle. */
function runBlock(source: string) {
  const block = source.slice(source.indexOf('FUNCTION_BLOCK'), source.indexOf('END_FUNCTION_BLOCK'))
  const body = block.slice(block.lastIndexOf('END_VAR') + 7)
  const names = [...block.matchAll(/^ {4}(\w+) : (\w+);/gm)].map(m => [m[1]!, m[2]!] as const)
  const js = body.replace(/\/\/.*$/gm, '')
    .replace(/(\w+)\(IN := (\w+), PT := T#(\d+)ms\);/g, 'pulse(m.$1, m.$2, $3);')
    .replace(/DINT_TO_LREAL\(LREAL_TO_DINT\(/g, 'nearest((').replace(/IF (.+?) THEN (.+?); END_IF;/g, 'if ($1) { $2; }')
    .replace(/:=/g, '=').replace(/\bAND\b/g, '&&').replace(/\bOR\b/g, '||')
    .replace(/(?<![\w.])(?!if\b|nearest\b|pulse\b|m\b)([A-Za-z]\w*)/g, 'm.$1')
  let now = 0
  const m: Record<string, any> = Object.fromEntries(names.map(([name, type]) => [name, type === 'TP' ? { Q: false, start: -1, IN: false } : type === 'LREAL' ? 0 : false]))
  const pulse = (t: any, IN: boolean, pt: number) => { if (IN && !t.IN && !t.Q) t.start = now; t.IN = IN; t.Q = t.start >= 0 && now - t.start < pt }
  const step = new Function('m', 'pulse', 'nearest', js) as (...args: unknown[]) => void
  return (ms: number, inputs: Record<string, unknown>) => { now = ms; Object.assign(m, inputs); step(m, pulse, Math.round); return m }
}

describe('generated coupling code', () => {
  it.each([
    ['absolute', {}], ['relative with offset and scaling', { masterMode: 'relative', masterStart: 123, phaseOffset: -40, masterScale: 2 }],
    ['single run', { periodic: false }],
  ] as [string, Partial<CamCoupling>][])('switches the tappets like the page does: %s', (_name, coupling) => {
    const p = push(coupling, [{ on: 100, off: 200, leadOn: 30, leadOff: 10, name: '喷胶阀' }, { on: 250, off: 300 },
      { track: 2, on: 40, off: 60 }, { mode: 'time', on: 220, duration: 60, leadOn: 5 },
      ...(coupling.periodic === false ? [] : [{ on: 340, off: 15 }])])
    const call = runBlock(generate(p, 'codesys_st').content)
    const start = p.coupling!.masterStart
    let wrong = 0
    for (let ms = 0; ms <= 2000; ms++) {
      const master = start + ms * 0.36
      const m = call(ms, { Enable: true, MasterPosition: master, MasterVelocity: 360, MasterStart: start })
      const on = coupled(p, master).tappets
      const tracks = [on[0], on[1] || on[2], on[3], ...(on.length > 4 ? [on[4]] : [])]
      if ([m.Track1, m.Track2, m.Track4 ?? m.Track3, ...(on.length > 4 ? [m.Track5] : [])].some((value, i) => value !== tracks[i])) wrong++
    }
    // A timed pulse starts one 1 ms call after the exact position, so its edges may differ by a call or two.
    expect(wrong).toBeLessThanOrEqual(12)
    expect(Object.keys(call(2001, { Enable: false })).length).toBeGreaterThan(5)
    expect(call(2002, { Enable: false })).toMatchObject({ Track1: false, Track2: false })
  })
  it('writes the coupling into the CODESYS call and the Siemens notes, with SCL local names marked', () => {
    const p = push({ masterMode: 'relative', slaveMode: 'relative', masterStart: 45, phaseOffset: 30, masterScale: 2 }, [{ on: 10, off: 20, name: 'a*)b' }, { mode: 'time', on: 5 }])
    const st = generate(p, 'codesys_st').content, scl = generate(p, 'siemens_scl').content
    expect(st).toContain('Periodic := TRUE, MasterAbsolute := FALSE, SlaveAbsolute := FALSE,')
    expect(st).toContain('MasterOffset := 30.0, SlaveOffset := 0.0, MasterScaling := 2.0, SlaveScaling := 1.0,')
    expect(st).toContain('StartMode := MC_STARTMODE.relative,')
    expect(scl).toContain('MasterOffset := 30.0, MasterScaling := 0.5, SlaveOffset := 0.0, SlaveScaling := 1.0, ApplicationMode := 2')
    expect(scl).toContain('#phase := 2.0 * (#MasterPosition - #MasterStart) + 30.0;')
    expect(scl).toContain('#pulse2(IN := #trigger, PT := T#50ms);')
    expect(scl).toContain('pulse2 : TP_TIME;')
    expect(scl).not.toContain('a*)b')
    // A cam without coupling exports as before.
    expect(generate(push(), 'codesys_st').content).not.toContain('MasterOffset')
    expect(generate(push(), 'siemens_scl').content).not.toContain('FUNCTION_BLOCK')
  })
  it('lists the platform parameters and tappets as a table', () => {
    const rows = generate(push({ phaseOffset: 30, masterScale: 2 }, [{ on: 10, off: 100, name: '喷胶,阀' }]), 'coupling_csv').content.split('\r\n')
    expect(rows.find(r => r.startsWith('相位偏移'))).toBe('相位偏移 / MasterOffset,30,30,-15,15')
    expect(rows.at(-1)).toBe('1,1,"喷胶,阀",相位,10,100,,0,0,10,125')
  })
})

// The backend port has to give the same answers; hmi/tests/test_plc_cams.py reads this file.
it('matches the reference shared with the backend', () => {
  const file = new URL('../../../hmi/tests/cam_coupling_reference.json', import.meta.url)
  const cases = [push({}), push({ masterStart: 180, slaveScale: -1.5, masterScale: 1.25, phaseOffset: 12.5 }), preset('rotary_knife', { slaveMode: 'relative', slaveStart: 15, slaveOffset: 2 }),
    push({ periodic: false, masterStart: 400 }), push({ periodic: false, masterStart: 10 }, [{ on: 5, off: 2 }, { on: 1, off: 90, leadOn: 40 }]),
    push({ masterMode: 'relative', masterStart: 105, phaseOffset: 105, slaveStart: 60 }, [{ on: 0, off: 360 }, { on: 10, off: 11, name: '拍照' }, { track: 2, on: 350, off: 12 }, { on: 40, off: 40 }, { mode: 'time', on: 3, duration: 2000 }]),
    preset('gear_clutch', undefined, [{ mode: 'time', on: 200, duration: 80, leadOn: 700 }])]
  const reference = cases.map(profile => {
    const { level, issues } = check(profile), m = metrics(profile), start = couplingStart(profile)
    return { profile, level, issues, metrics: [m.travel, m.vMax, m.aMax, m.jMax], start: [start.valid, start.phase, start.target, start.v],
      tappets: (profile.tappets ?? []).map(t => { const w = tappetWindow(profile, t); return [w.on, w.span, w.ms] }) }
  })
  if (process.env.UPDATE_CAM_REFERENCE) writeFileSync(file, JSON.stringify(reference, null, 1) + '\n')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(reference)))
})
