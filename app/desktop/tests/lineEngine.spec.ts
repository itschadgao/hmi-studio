import { describe, expect, it, vi } from 'vitest'
import { createPlant, plantPorts } from '../src/closedLoop/plant.ts'
import { plannedStation } from '../src/line/binding.ts'
import { createLineEngine } from '../src/line/engine.ts'
import type { Model, Plan, Values } from '../src/line/types.ts'
import { normalize } from '../src/plc/sequence/engine.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { SceneZone } from '../src/plc/vsim/kernel/model.ts'
import { newProbe } from '../src/plc/vsim/kernel/spatial.ts'

const sampleTime = 1_799_999_999_000
const good = (value: number | boolean, timeMs = sampleTime): Values[string] => ({ q: 'good', value, timeMs })

function cylinder(id = '123456789abc'): Model {
  const sequence = { ...normalize({ initial: 'idle', steps: [{ id: 'idle', no: 10 }], variables: [
    { name: 'Extend', type: 'Bool', dir: 'output' },
    { name: 'Home', type: 'Bool', dir: 'input' },
    { name: 'AtEnd', type: 'Bool', dir: 'input' },
  ] }), id, created_at: 'date', updated_at: 'date' }
  const config = { ...emptyVSim(id), id, updatedAt: 'date', name: '送料工站' }
  config.devices.push({ kind: 'cylinder', id: 'Slide', name: '滑台', extend: 'Extend', retracted: 'Home', extended: 'AtEnd',
    params: { solenoid: 'single', stroke: 100, tExtend: 80, tRetract: 80, sensorBand: 0 } })
  return { sequence, config }
}

function fixture(model = cylinder()) {
  const signals = plantPorts(model.config, model.sequence).map((port, index) =>
    ({ ...port, id: model.config.id.slice(0, 8) + index.toString(16).padStart(4, '0') }))
  const plan: Plan = { periodMs: 20, stations: [plannedStation(model, signals)] }
  const id = (port: string) => signals.find(signal => signal.port === port)!.id
  return { model, plan, id, engine: (initial: Values = { [id('Extend')]: good(false) }) => createLineEngine(plan, [model], initial) }
}

describe('line engine', () => {
  it('publishes the equipment initial state and uses project variable identities for commands and feedback', () => {
    const { id, engine } = fixture()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(sampleTime + 1)
    try {
      const line = engine({ [id('Extend')]: good(false), [id('Home')]: good(false) })
      const initial = line.snapshot()
      expect(initial).toMatchObject({ ticks: 0, timeMs: 0, paused: false, stations: [{ frame: { t: 0 } }],
        values: { [id('Home')]: good(true, sampleTime + 1), [id('AtEnd')]: good(false, sampleTime + 1) } })
      expect(initial.values).not.toHaveProperty('Home')
      clock.mockReturnValue(sampleTime + 2)
      const first = line.tick({ [id('Extend')]: good(true) })
      expect(first).toMatchObject({ ticks: 1, timeMs: 20, stations: [{ frame: { t: 20, values: { extend: true } } }],
        values: { [id('Extend')]: good(true), [id('Home')]: good(false, sampleTime + 2), [id('AtEnd')]: good(false, sampleTime + 1) } })
      expect(initial.values[id('Home')]!.value).toBe(true)
      first.values[id('Home')]!.value = true
      expect(line.snapshot().values[id('Home')]!.value).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps external feedback until the next real model transition and counts complete physical round trips', () => {
    const { id, engine } = fixture()
    const line = engine()
    const external = good(true, sampleTime - 10)
    line.tick({ [id('AtEnd')]: external })
    expect(line.tick({}).values[id('AtEnd')]).toEqual(external)
    const command = { [id('Extend')]: good(true), [id('AtEnd')]: good(false) }
    expect(line.tick(command).stations[0]!.cycles).toBe(0)
    for (let count = 0; count < 2; count++) expect(line.tick({}).values[id('AtEnd')]).toEqual(good(false))
    expect(line.tick({}).values[id('AtEnd')]).toMatchObject({ q: 'good', value: true })
    line.tick({ [id('Extend')]: good(false) })
    line.tick({})
    line.tick({})
    const returned = line.tick({})
    expect(returned).toMatchObject({ ticks: 10, timeMs: 200, stations: [{ cycles: 1, frame: { cycles: 1 } }] })
    expect(returned.events).toContainEqual({ at: 200, text: '送料工站 · 完成第 1 次往返。' })
    expect(line.tick({}).stations[0]!.cycles).toBe(1)
  })

  it('locks on a bad, missing or malformed command until a valid explicit resume', () => {
    const { id, engine } = fixture()
    const command = id('Extend'), feedback = id('Home')
    for (const initial of [{}, { [command]: { q: 'bad', value: null, timeMs: sampleTime } } as Values,
      { [command]: good(1) }, { [command]: good(false, 0) }]) {
      const line = engine(initial)
      const stopped = line.tick({})
      expect(stopped).toMatchObject({ ticks: 0, paused: true, reason: expect.stringContaining('Extend'),
        values: { [feedback]: { q: 'stale', value: null } } })
      expect(line.control({ op: 'resume' })).toEqual(stopped)
      expect(line.tick({ [command]: good(true) })).toMatchObject({ ticks: 0, paused: true })
      expect(line.control({ op: 'resume' })).toMatchObject({ ticks: 0, paused: false, reason: '',
        values: { [feedback]: { q: 'good', value: true } } })
      expect(line.tick({})).toMatchObject({ ticks: 1, values: { [feedback]: { q: 'good', value: false } } })
    }
  })

  it('supports write injection without a scan and single-steps only when paused', () => {
    const { id, engine } = fixture()
    const line = engine()
    expect(() => line.control({ op: 'step' })).toThrow(/暂停/)
    line.control({ op: 'pause' })
    const command = { [id('Extend')]: good(true) }
    expect(line.update(command)).toMatchObject({ ticks: 0, paused: true, values: command })
    expect(line.tick({})).toMatchObject({ ticks: 0, paused: true })
    expect(line.control({ op: 'step' })).toMatchObject({ ticks: 1, timeMs: 20, paused: true, stations: [{ frame: { t: 20 } }] })
    expect(line.tick({})).toMatchObject({ ticks: 1, paused: true })
    for (let count = 0; count < 300; count++) {
      line.control({ op: 'resume' })
      line.control({ op: 'pause' })
    }
    const view = line.snapshot()
    expect(view.events).toHaveLength(256)
    expect(view.events[0]!.at).toBe(20)
  })

  it('passes interlock and collision diagnostics to the station and rolling event trace', () => {
    const model = cylinder()
    model.config.interlocks.push({ id: 'guard', name: '防护门联锁', never: 'Extend' })
    const zone = (id: number, x: number, device: string): SceneZone => ({
      node: 'Zone' + id, device, min: [-.002, -.002, -.002], max: [.002, .002, .002], ignore: [],
      chain: [{ id, name: 'Zone' + id, position: [x, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] }],
    })
    model.config.scene.bindings = [{ node: 'Zone1', device: 'Slide', role: 'rod', axis: 'X', stroke: .08, motion: 'translate' }]
    model.config.scene.zones = [zone(1, 0, 'Slide'), zone(2, .02, 'Guard')]
    const { engine, id } = fixture(model)
    const line = engine()
    const view = line.tick({ [id('Extend')]: good(true) })
    expect(view.paused).toBe(false)
    expect(view.stations[0]!.issues).toEqual(expect.arrayContaining([expect.stringContaining('防护门联锁'), expect.stringContaining('干涉')]))
    expect(view.events.map(event => event.text)).toEqual(expect.arrayContaining([expect.stringContaining('防护门联锁'), expect.stringContaining('干涉')]))
  })
})

function connected(reverse = false) {
  const upstream = cylinder()
  upstream.config.name = '检重工站'
  const downstream = cylinder('222222222222')
  downstream.config.name = '光电定位工站'
  downstream.sequence.variables[0]!.name = 'Push'
  downstream.sequence.variables[2]!.name = 'AtMark'
  const slide = downstream.config.devices[0]!
  if (slide.kind !== 'cylinder') throw new Error('测试工站缺少气缸。')
  slide.extend = 'Push'
  slide.extended = 'AtMark'
  const source = fixture(upstream), destination = fixture(downstream)
  const from = source.plan.stations[0]!, to = destination.plan.stations[0]!
  const handshake = from.signals.find(slot => slot.port === 'AtEnd')!
  to.signals[0] = { ...handshake, port: 'Push', direction: 'command' }
  const plan = { ...source.plan, stations: reverse ? [to, from] : [from, to] }
  const start = source.id('Extend')
  const line = createLineEngine(plan, reverse ? [downstream, upstream] : [upstream, downstream], { [start]: good(false) })
  return { line, start, handshake: handshake.id, upstream: upstream.config.id, downstream: downstream.config.id }
}

describe('multiple line stations', () => {
  it('excludes startup idle time while retaining the transfer delay in the line cycle', () => {
    const {line,start}=connected()
    for(let i=0;i<125;i++)line.tick({})
    for(let i=0;i<8;i++)line.tick({[start]:good(true)})
    for(let i=0;i<5;i++)line.tick({[start]:good(false)})
    expect(line.snapshot().line).toMatchObject({cycles:1,lastCycleMs:260,avgCycleMs:260})
    expect(line.snapshot().timeMs).toBe(2760)
  })
  it.each([false, true])('uses one shared input image with either station order (%s)', reverse => {
    const { line, start, handshake, upstream, downstream } = connected(reverse)
    line.tick({ [start]: good(true) })
    for (let count = 0; count < 3; count++) line.tick({})
    const arrived = line.snapshot()
    expect(arrived.values[handshake]).toMatchObject({ q: 'good', value: true })
    expect(arrived.stations.find(station => station.id === downstream)?.frame.values.push).toBe(false)
    expect(arrived.line?.links).toEqual([{ id: handshake, from: upstream, to: downstream, changes: 0, at: 0 }])
    const followed = line.tick({})
    expect(followed.stations.find(station => station.id === downstream)?.frame.values.push).toBe(true)
    expect(followed.line?.links).toEqual([{ id: handshake, from: upstream, to: downstream, changes: 1, at: 100 }])
    expect(followed.events).toContainEqual({ at: 100, text: '检重工站 → 光电定位工站 · 握手「AtEnd」开' })
  })

  it('waits for the last counting station and calculates model-time cycle statistics', () => {
    const { line, start, upstream, downstream } = connected()
    let completeAt = 0
    for (let cycle = 1; cycle <= 2; cycle++) {
      line.tick({ [start]: good(true) })
      for (let count = 1; count < (cycle === 1 ? 8 : 10); count++) line.tick({})
      line.tick({ [start]: good(false) })
      for (let count = 0; count < 3; count++) line.tick({})
      const waiting = line.snapshot()
      expect(waiting.line?.cycles).toBe(cycle - 1)
      expect(waiting.stations.find(station => station.id === upstream)).toMatchObject({ cycles: cycle, countable: true })
      expect(waiting.stations.find(station => station.id === downstream)).toMatchObject({ cycles: cycle - 1, countable: true })
      const complete = line.tick({})
      const elapsed = cycle === 1 ? 260 : 300
      completeAt += elapsed
      expect(complete.line).toMatchObject({ cycles: cycle, lastCycleMs: elapsed, avgCycleMs: completeAt / cycle })
      expect(complete.stations.find(station => station.id === downstream)).toMatchObject({ cycles: cycle,
        lastCycleMs: elapsed, avgCycleMs: completeAt / cycle })
    }
  })

  it('validates all linked commands before advancing any station and requires a fresh valid write after link failure', () => {
    const { line, handshake } = connected()
    const blocked = line.tick({ [handshake]: { q: 'stale', value: null, timeMs: sampleTime } })
    expect(blocked).toMatchObject({ paused: true, ticks: 0,
      reason: expect.stringContaining('检重工站 → 光电定位工站'), stations: [{ frame: { t: 0 } }, { frame: { t: 0 } }] })
    expect(line.control({ op: 'resume' })).toEqual(blocked)
    expect(line.tick({ [handshake]: good(true) })).toMatchObject({ paused: true, ticks: 0 })
    expect(line.control({ op: 'resume' })).toMatchObject({ paused: false, ticks: 0 })
    expect(line.tick({}).stations[1]!.frame.values.push).toBe(true)
  })

  it('uses a single cylinder’s physical end points when named feedback is unavailable', () => {
    const model = cylinder()
    model.sequence.variables[1]!.name = 'Retracted'
    model.sequence.variables[2]!.name = 'Extended'
    const slide = model.config.devices[0]!
    if (slide.kind !== 'cylinder') throw new Error('测试工站缺少气缸。')
    slide.retracted = 'Retracted'
    slide.extended = 'Extended'
    const { engine, id } = fixture(model)
    const line = engine()
    line.tick({ [id('Extend')]: good(true) })
    for (let count = 0; count < 3; count++) line.tick({})
    line.tick({ [id('Extend')]: good(false) })
    for (let count = 0; count < 3; count++) line.tick({})
    expect(line.snapshot()).toMatchObject({ stations: [{ cycles: 1, countable: true, lastCycleMs: 160, avgCycleMs: 160 }],
      line: { cycles: 1, lastCycleMs: 160, avgCycleMs: 160 } })
  })

  it('runs eight stations and excludes a conveyor with no round-trip signal from the cycle barrier', () => {
    const models = Array.from({ length: 8 }, (_, index) => cylinder(index.toString(16).padEnd(12, '0')))
    const conveyor = models[7]!
    conveyor.sequence.variables.splice(1)
    conveyor.config.devices = [{ kind: 'conveyor', id: 'Belt', name: '输送带', run: 'Extend',
      params: { speed: 100, length: 100, exit: 'stop', spawn: null, sensors: [] } }]
    const fixtures = models.map(fixture)
    const plan = { periodMs: 20, stations: fixtures.map(item => item.plan.stations[0]!) }
    const commands = (value: boolean) => Object.fromEntries(fixtures.map(item => [item.id('Extend'), good(value)]))
    const line = createLineEngine(plan, models, commands(true))
    for (let count = 0; count < 4; count++) line.tick({})
    line.tick(commands(false))
    for (let count = 0; count < 3; count++) line.tick({})
    const complete = line.snapshot()
    expect(complete.stations.map(station => station.frame.t)).toEqual(Array(8).fill(160))
    expect(complete.stations.map(station => station.countable)).toEqual([...Array(7).fill(true), false])
    expect(complete.line).toMatchObject({ cycles: 1, lastCycleMs: 160 })
  })

  it('rounds only millimeter sensor noise, preserving explicit small writes', () => {
    const model = cylinder()
    model.sequence.variables.push({ name: 'Offset', dir: 'input', type: 'Real', comment: '', address: '' })
    model.config.scene.spatial = {
      links: [
        { node: 'eye', parent: '', position: [0, .2, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] },
        { node: 'box', parent: '', position: [3e-17, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] },
      ],
      probes: [{ ...newProbe('vision'), id: 'eye', node: 'eye', name: '视觉', axis: '-Y', offset: [0, 0, 0],
        target: 'box', analog: 'Offset', items: false }],
      targets: [{ id: 'box', node: 'box', name: '箱', min: [-.01, -.01, -.01], max: [.01, .01, .01], motion: 'fixed', mass: 1 }],
    }
    const raw = createPlant(model.config, model.sequence, 20).snapshot().feedback.Offset
    expect(Math.abs(Number(raw))).toBeGreaterThan(0)
    expect(Math.abs(Number(raw))).toBeLessThan(1e-10)
    const { id, engine } = fixture(model)
    const line = engine()
    expect(line.snapshot()).toMatchObject({ stations: [{ frame: { values: { offset: 0 }, readings: [{ value: 0, unit: 'mm' }] } }],
      values: { [id('Offset')]: { q: 'good', value: 0 } } })
    const manual = good(-3e-14)
    line.update({ [id('Offset')]: manual })
    expect(line.tick({}).values[id('Offset')]).toEqual(manual)
  })
})

describe('runtime controls', () => {
  it('forces commands and feedback immediately while preserving the latest input and model readings underneath', () => {
    const { id, engine } = fixture()
    const command = id('Extend'), feedback = id('Home')
    const line = engine()
    const forced = line.control({ op: 'force', id: command, value: true })
    expect(forced).toMatchObject({ ticks: 0, values: { [command]: { q: 'good', value: true } }, forces: { [command]: true } })
    line.control({ op: 'force', id: feedback, value: true })
    const manual = good(false, sampleTime + 42)
    const running = line.tick({ [command]: manual })
    expect(running).toMatchObject({ values: { [command]: { value: true }, [feedback]: { value: true } },
      stations: [{ frame: { states: { Slide: { pos: .25 } } } }] })
    expect(line.control({ op: 'force', id: feedback, value: null })).toMatchObject({
      values: { [feedback]: { q: 'good', value: false } }, forces: { [command]: true } })
    expect(line.control({ op: 'force', id: command, value: null })).toMatchObject({ values: { [command]: manual }, forces: {} })
    expect(line.tick({}).stations[0]!.frame.states.Slide).toMatchObject({ pos: 0 })
  })

  it('reveals a bad shadow on release and waits for a good write and manual resume', () => {
    const { id, engine } = fixture()
    const command = id('Extend'), feedback = id('Home')
    const line = engine()
    line.control({ op: 'force', id: command, value: true })
    const bad = { q: 'bad', value: null, timeMs: sampleTime + 11 } as const
    expect(line.tick({ [command]: bad })).toMatchObject({ paused: false, ticks: 1, values: { [command]: { value: true } } })
    const released = line.control({ op: 'force', id: command, value: null })
    expect(released).toMatchObject({ paused: true, ticks: 1, forces: {},
      values: { [command]: bad, [feedback]: { q: 'stale', value: null } } })
    expect(line.control({ op: 'resume' })).toEqual(released)
    expect(line.tick({ [command]: good(false) })).toMatchObject({ paused: true, ticks: 1 })
    expect(line.control({ op: 'resume' })).toMatchObject({ paused: false })
  })

  it('halts before scanning on command edges and keeps a feedback breakpoint reason after a single step', () => {
    const { id, engine } = fixture()
    const command = id('Extend'), feedback = id('Home')
    const line = engine()
    line.control({ op: 'breakpoint', point: { id: command, test: 'rise' } })
    const beforeScan = line.update({ [command]: good(true) })
    expect(beforeScan).toMatchObject({ paused: true, ticks: 0, timeMs: 0, reason: expect.stringContaining('触发断点') })
    line.control({ op: 'resume' })
    expect(line.update({ [command]: good(true, sampleTime + 1) })).toMatchObject({ paused: false })
    line.control({ op: 'pause' })
    line.control({ op: 'breakpoint', point: { id: feedback, test: 'fall' } })
    const afterScan = line.control({ op: 'step' })
    expect(afterScan).toMatchObject({ paused: true, ticks: 1, timeMs: 20, reason: expect.stringContaining('下降沿') })
    expect(afterScan.stations[0]!.frame.states.Slide).toMatchObject({ pos: .25 })
    line.control({ op: 'resume' })
    expect(line.tick({})).toMatchObject({ ticks: 2, paused: false })
    const removed = line.control({ op: 'breakpoint', point: null })
    expect(removed.breakpoint).toBeNull()
    expect(removed.events.filter(event => event.text.includes('触发断点')).map(event => event.at)).toEqual([0, 20])
  })

  it('detects numeric threshold crossings in both directions without repeating within the same range', () => {
    const model = cylinder()
    model.sequence.variables.push({ name: 'Level', dir: 'output', type: 'Real', address: '', comment: '' })
    model.config.interlocks.push({ id: 'level', name: '液位上限', never: 'Level > 1000' })
    const { id, engine } = fixture(model)
    const level = id('Level'), command = id('Extend')
    const line = engine({ [command]: good(false), [level]: good(4.5) })
    line.control({ op: 'breakpoint', point: { id: level, test: 'gte', value: 5 } })
    expect(line.tick({ [level]: good(5) })).toMatchObject({ paused: true, ticks: 0, reason: expect.stringContaining('达到或超过5') })
    line.control({ op: 'resume' })
    expect(line.tick({ [level]: good(6) })).toMatchObject({ paused: false, ticks: 1 })
    line.control({ op: 'breakpoint', point: { id: level, test: 'lte', value: 5 } })
    expect(line.tick({ [level]: good(4) })).toMatchObject({ paused: true, ticks: 1, reason: expect.stringContaining('降至或低于5') })
    line.control({ op: 'resume' })
    line.control({ op: 'breakpoint', point: { id: level, test: 'change' } })
    expect(line.tick({ [level]: good(4, sampleTime + 1) })).toMatchObject({ paused: false, ticks: 2 })
    expect(line.control({ op: 'force', id: level, value: 4.01 })).toMatchObject({ paused: true, ticks: 2, reason: expect.stringContaining('变化') })
  })

  it('injects and clears independent faults on the existing stations and honors relative model-time delay', () => {
    const source = cylinder(), destination = cylinder('222222222222')
    source.config.faults.push({ id: 'jam', name: '卡滞', kind: 'no_move', target: 'Slide', from: 15, expect: 'alarm' })
    destination.config.faults.push({ id: 'end', name: '到位常开', kind: 'stuck_on', target: 'AtEnd', expect: 'alarm' })
    const a = fixture(source), b = fixture(destination)
    const line = createLineEngine({ periodMs: 20, stations: [...a.plan.stations, ...b.plan.stations] }, [source, destination],
      { [a.id('Extend')]: good(true), [b.id('Extend')]: good(false) })
    line.tick({})
    const inject = (station: Model, faultId: string) => line.control({ op: 'fault', station: station.config.id, faultId })
    const first = inject(source, 'jam')
    expect(first).toMatchObject({ ticks: 1, timeMs: 20, stations: [{ frame: { states: { Slide: { pos: .25 } } } }, {}] })
    const second = inject(destination, 'end')
    expect(second).toMatchObject({ ticks: 1, faults: { [source.config.id]: 'jam', [destination.config.id]: 'end' },
      values: { [b.id('AtEnd')]: { value: true } } })
    const active = line.tick({})
    expect(active.stations[0]!.frame.states.Slide).toMatchObject({ pos: .4375, moving: false })
    expect(active.events).toContainEqual({ at: 35, text: '送料工站 · 故障「卡滞」已生效。' })
    line.control({ op: 'pause' })
    expect(inject(destination, '')).toMatchObject({ ticks: 2, paused: true, values: { [b.id('AtEnd')]: { value: false } },
      faults: { [source.config.id]: 'jam' } })
    const cleared = inject(source, '')
    expect(cleared.faults).toEqual({})
    expect(cleared.events).toContainEqual({ at: 40, text: '送料工站 · 已解除故障「卡滞」。' })
    expect(line.control({ op: 'step' }).stations[0]!.frame.states.Slide).toMatchObject({ pos: .6875, moving: true })
  })

  it('rejects invalid control targets, condition types, and values without changing the live state', () => {
    const { id, engine, model } = fixture()
    const line = engine(), initial = line.snapshot(), command = id('Extend')
    expect(() => line.control({ op: 'force', id: 'unbound', value: true })).toThrow(/已绑定/)
    expect(() => line.control({ op: 'force', id: command, value: 1 })).toThrow(/类型/)
    expect(() => line.control({ op: 'breakpoint', point: { id: command, test: 'gte', value: 1 } })).toThrow(/断点条件/)
    expect(() => line.control({ op: 'breakpoint', point: { id: command, test: 'change', value: 1 } })).toThrow(/断点条件/)
    expect(() => line.control({ op: 'fault', station: model.config.id, faultId: 'not-configured' })).toThrow(/没有此故障/)
    expect(line.snapshot()).toEqual(initial)
  })
})
