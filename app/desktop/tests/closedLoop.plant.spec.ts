import { readFileSync } from 'node:fs'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createPlant, plantPorts, runTrial, type PlantFrame } from '../src/closedLoop/plant.ts'
import { normalize } from '../src/plc/sequence/engine.ts'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'
import { checkingCell } from '../src/plc/vsim/assembly/factoryExamples.ts'
import { Assets, exportGLB } from '../src/plc/vsim/assembly/geometry.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { Binding, SceneZone, VSim } from '../src/plc/vsim/kernel/model.ts'
import type { SpatialScene } from '../src/plc/vsim/kernel/spatial.ts'

const sequenceId = '1234567890ab'
const checking = checkingSequence()
let checkingScene: VSim['scene']

beforeAll(async () => {
  const bank = new Assets()
  vi.spyOn(bank, 'load').mockImplementation(async part => {
    const file = readFileSync(new URL('../src/plc/vsim/assembly/models/' + part.kind + '.glb', import.meta.url))
    const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer
    return (await new GLTFLoader().parseAsync(bytes, '')).scene
  })
  // The exporter uses FileReader for Blob conversion. Keep the actual layout, GLB and port tags intact.
  vi.stubGlobal('FileReader', class {
    result: ArrayBuffer | null = null
    onloadend?: () => void
    async readAsArrayBuffer(blob: Blob) {
      this.result = await blob.arrayBuffer()
      this.onloadend?.()
    }
  })
  try {
    const glb = await exportGLB(checkingCell(true).parts, bank, checkingConfig(sequenceId).devices, sequenceId)
    const bytes = Buffer.from(await glb.arrayBuffer())
    const data = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')) as {
      scene: number
      scenes: { extras: { studioAssembly: string; studioSpatial: SpatialScene } }[]
      nodes: { name: string; extras?: { hmi_device?: string; hmi_role: Binding['role']; hmi_axis: Binding['axis']
        hmi_stroke: number; hmi_motion: Binding['motion'] } }[]
    }
    const metadata = data.scenes[data.scene]!.extras
    expect(metadata.studioAssembly).toBe(sequenceId)
    expect(metadata.studioSpatial.origin).toBe(sequenceId)
    const bindings: Binding[] = data.nodes.flatMap(({ name, extras }) => extras?.hmi_device
      ? [{ node: name, device: extras.hmi_device, role: extras.hmi_role, axis: extras.hmi_axis,
        stroke: extras.hmi_stroke, motion: extras.hmi_motion }] : [])
    expect(bindings.some(binding => binding.device === 'Transfer' && binding.role === 'rod')).toBe(true)
    checkingScene = { file: 'scene.glb', bindings, spatial: metadata.studioSpatial }
  } finally {
    vi.unstubAllGlobals()
    bank.dispose()
  }
})

function checkingPlant() {
  return { ...checkingConfig(sequenceId), scene: structuredClone(checkingScene) }
}

function cylinderOnly() {
  const config = checkingConfig(sequenceId)
  config.devices[0] = { kind: 'cylinder', id: 'Transfer', name: '送料缸', extend: 'FeedBox', extended: 'AtEnd', retracted: 'Home',
    params: { solenoid: 'single', stroke: 100, tExtend: 110, tRetract: 80, sensorBand: 0 } }
  config.faults = []
  const sequence = normalize({ initial: 'idle', variables: checking.variables.slice(0, 3),
    steps: [{ id: 'idle', no: 10, timeout: 1, actions: [] }], transitions: [] })
  return { config, sequence }
}

describe('external plant with the real checking cell GLB', () => {
  it('publishes only physical model ports and assembles the initial feedback before the first scan', () => {
    const config = checkingPlant()
    const sequence = { ...checking, variables: [...checking.variables, { ...checking.variables[0]!, name: 'Unused' }] }
    expect(plantPorts(config, sequence).map(({ port, type, unit, direction }) => [port, type, unit, direction])).toEqual([
      ['FeedBox', 'bool', '', 'command'], ['Home', 'bool', '', 'feedback'], ['AtEnd', 'bool', '', 'feedback'],
      ['Seen', 'bool', '', 'feedback'], ['WeightKg', 'real', 'kg', 'feedback'], ['OffsetMM', 'real', 'mm', 'feedback'],
    ])
    const plant = createPlant(config, sequence, 20)
    const initial = plant.snapshot()
    expect(initial).toMatchObject({ feedback: { Home: true, AtEnd: false, Seen: false, WeightKg: 0, OffsetMM: -1 },
      frame: { t: 0, step: '', values: { home: true, feedbox: false }, states: { Transfer: { pos: 0 } } } })
    const first = plant.step({ FeedBox: true })
    expect(first).toMatchObject({ feedback: { Home: false, AtEnd: false, Seen: false, WeightKg: 0 },
      frame: { t: 20, values: { feedbox: true }, states: { Transfer: { pos: .008 } } } })
    expect(first.feedback).not.toHaveProperty('FeedBox')
    expect(initial.frame.t).toBe(0)
  })

  it('runs three 20 ms cycles from measured feedback while ignoring all built-in steps and actions', () => {
    const config = checkingPlant()
    const sequence = { ...checking, steps: checking.steps.map(step => ({ ...step, timeout: 1, actions: [] })), transitions: [] }
    const plant = createPlant(config, sequence, 20)
    let state = plant.snapshot(), command = true, cycles = 0, readyAt: number | undefined
    for (let count = 0; count < 1000 && cycles < 3; count++) {
      const { Home, AtEnd, Seen, WeightKg, OffsetMM } = state.feedback
      if (command && AtEnd) {
        expect(Seen).toBe(true)
        expect(WeightKg).toBe(2.5)
        expect(Math.abs(Number(OffsetMM))).toBeLessThan(5)
        readyAt ??= state.frame.t
        if (state.frame.t - readyAt >= 200) command = false
      } else if (!command && Home) {
        expect(state.feedback).toMatchObject({ AtEnd: false, Seen: false, WeightKg: 0 })
        cycles++
        command = true
        readyAt = undefined
        if (cycles === 3) break
      }
      state = plant.step({ FeedBox: command })
      expect(state.issues).toEqual([])
    }
    expect(cycles).toBe(3)
    expect(state.frame.t).toBe(15_600)
    expect(runTrial(config, checking, 20)).toMatchObject({ passed: true, cycles: 2, elapsedMs: 10_400 })
  })

  it('injects the lost camera fault even though the geometric sensor still detects the box', () => {
    const config = checkingPlant()
    const plant = createPlant(config, checking, 20, 'lost')
    let state: PlantFrame = plant.snapshot()
    for (let count = 0; count < 125; count++) state = plant.step({ FeedBox: true })
    expect(state.feedback).toMatchObject({ Home: false, AtEnd: true, Seen: false, WeightKg: 2.5 })
    expect(state.frame.readings?.find(reading => reading.kind === 'vision')).toMatchObject({ raw: true, active: true })
    expect(runTrial(config, checking, 20, 'lost')).toMatchObject({ passed: true, cycles: 0, elapsedMs: 3700,
      checks: expect.arrayContaining([expect.objectContaining({ passed: true, detail: expect.stringContaining('超时') })]) })
    expect(runTrial(config, checking, 20, 'lost')).toEqual(runTrial(config, checking, 20, 'lost'))
  })
})

describe('plant scan integrity', () => {
  it('rejects incomplete or wrong-type commands without changing state', () => {
    const { config, sequence } = cylinderOnly()
    const plant = createPlant(config, sequence, 20)
    const snapshot = plant.snapshot()
    expect(() => plant.step({})).toThrow(/缺少命令/)
    expect(() => plant.step({ FeedBox: 1 })).toThrow(/类型/)
    expect(() => plant.step({ FeedBox: true, Home: false })).toThrow(/未发布/)
    expect(() => plant.step({ feedbox: true })).toThrow(/未发布/)
    expect(plant.snapshot()).toEqual(snapshot)
    expect(runTrial(config, sequence, 20)).toMatchObject({ passed: true, cycles: 2, elapsedMs: 800 })
  })

  it('splits an exchange at the exact configured fault time and preserves the previous snapshot', () => {
    const { config, sequence } = cylinderOnly()
    config.faults.push({ id: 'jam', name: '送料卡住', kind: 'no_move', target: 'Transfer', from: 15, expect: 'alarm' })
    const plant = createPlant(config, sequence, 20, 'jam')
    const initial = plant.snapshot()
    const second = plant.step({ FeedBox: true })
    expect(second.frame.t).toBe(20)
    expect(second.frame.states.Transfer).toMatchObject({ pos: 15 / 110, moving: false })
    second.feedback.AtEnd = true
    expect(plant.snapshot().feedback.AtEnd).toBe(false)
    expect(initial.frame.states.Transfer).toMatchObject({ pos: 0 })
    expect(plant.step({ FeedBox: true }).frame.states.Transfer).toMatchObject({ pos: 15 / 110 })
    expect(runTrial(config, sequence, 20, 'jam')).toMatchObject({ passed: true, cycles: 0, elapsedMs: 1120 })
  })

  it('checks declared interlocks and reports collisions even when overlap clears within the same exchange', () => {
    const { config, sequence } = cylinderOnly()
    sequence.variables.push({ ...sequence.variables[0]!, name: 'GuardOpen' })
    config.interlocks.push({ id: 'guard', name: '防护门联锁', never: 'FeedBox AND GuardOpen' })
    const zone = (id: number, x: number, device: string): SceneZone => ({
      node: 'Zone' + id, device, min: [-.002, -.002, -.002], max: [.002, .002, .002], ignore: [],
      chain: [{ id, name: 'Zone' + id, position: [x, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] }],
    })
    config.scene.bindings = [{ node: 'Zone1', device: 'Transfer', role: 'rod', axis: 'X', stroke: .11, motion: 'translate' }]
    config.scene.zones = [zone(1, 0, 'Transfer'), zone(2, .01, 'Guard')]
    const plant = createPlant(config, sequence, 20)
    expect(plant.snapshot().frame.collisions).toEqual([])
    expect(plant.step({ FeedBox: true, GuardOpen: true })).toMatchObject({ issues: [
      expect.stringContaining('防护门联锁'), expect.stringContaining('干涉区域重叠'),
    ], frame: { collisions: [] } })
    expect(plant.step({ FeedBox: true, GuardOpen: false }).issues).toEqual([])
  })

  it('rejects unsupported rigid bodies, internal sources and feedback that just reads the command', () => {
    const { config, sequence } = cylinderOnly()
    expect(() => createPlant(config, sequence, 16)).toThrow(/交换周期/)
    expect(() => createPlant(config, sequence, 20, 'missing')).toThrow(/故障/)
    expect(runTrial(checkingConfig(sequenceId), checking, 20)).toMatchObject({ passed: false })
    sequence.variables[0]!.dir = 'static'
    expect(() => plantPorts(config, sequence)).toThrow(/步序输出/)
    sequence.variables[0]!.dir = 'output'
    sequence.variables.push({ ...sequence.variables[1]!, name: 'Echo' })
    config.devices.push({ id: 'EchoSensor', name: '空反馈', kind: 'sensor', input: 'Echo', params: { expr: 'FeedBox' } })
    expect(() => plantPorts(config, sequence)).toThrow(/须从机构状态或传感器取反馈/)
    const rigid = checkingPlant()
    rigid.scene.spatial!.physics = { floor: true, gravity: 9.81, bodies: [], grips: [] }
    expect(() => plantPorts(rigid, checking)).toThrow(/刚体/)
  })
})

it('drives a positioned axis by command edge and picks and drops conveyor workpieces with the jaw', () => {
  const sequence = normalize({ initial: 'idle', steps: [{ id: 'idle', no: 10 }], variables: [
    { name: 'BeltRun', dir: 'output', type: 'Bool' }, { name: 'CloseJaw', dir: 'output', type: 'Bool' },
    { name: 'StartMove', dir: 'output', type: 'Bool' }, { name: 'Position', dir: 'output', type: 'Int' },
    { name: 'MoveDone', dir: 'input', type: 'Bool' }, { name: 'ActualMM', dir: 'input', type: 'Real' },
    { name: 'AtPick', dir: 'input', type: 'Bool' }, { name: 'JawClosed', dir: 'input', type: 'Bool' },
    { name: 'Holding', dir: 'input', type: 'Bool' },
  ] })
  const config = emptyVSim(sequenceId)
  config.devices = [
    { kind: 'conveyor', id: 'Belt', name: '输送带', run: 'BeltRun',
      params: { speed: 200, length: 200, exit: 'stop', spawn: { interval: 1000, jitter: 0, maxParts: 1 },
        sensors: [{ id: 'Pick', at: 40, input: 'AtPick' }] } },
    { kind: 'gripper', id: 'Jaw', name: '夹爪', close: 'CloseJaw', closed: 'JawClosed', part: 'Holding',
      params: { kind: 'jaw', tClose: 50, tOpen: 50, pickFrom: { device: 'Belt', at: 40, tolerance: 25 } } },
    { kind: 'axis', id: 'Lift', name: '定位轴', start: 'StartMove', target: 'Position', done: 'MoveDone', actual: 'ActualMM',
      params: { v: 100, a: 1000, d: 1000, j: 0, min: 0, max: 100 } },
  ]
  const plant = createPlant(config, sequence, 20)
  const command = { BeltRun: true, CloseJaw: false, StartMove: true, Position: 40 }
  expect(() => plant.step({ ...command, Position: 1.5 })).toThrow(/类型/)
  expect(() => plant.step({ ...command, Position: Infinity })).toThrow(/数值/)
  let state = plant.step(command)
  expect(state.feedback).toMatchObject({ MoveDone: false, ActualMM: expect.any(Number), Holding: false })
  expect(Number(state.feedback.ActualMM)).toBeGreaterThan(0)
  expect(Number(state.feedback.ActualMM)).toBeLessThan(40)
  for (let i = 1; i < 10; i++) state = plant.step(command)
  expect(state.feedback.AtPick).toBe(true)
  for (let i = 0; i < 3; i++) state = plant.step({ ...command, BeltRun: false, CloseJaw: true })
  expect(state.feedback).toMatchObject({ JawClosed: true, Holding: true, AtPick: false })
  expect(state.frame.parts).toEqual([expect.objectContaining({ at: { held: 'Jaw' } })])
  for (let i = 0; i < 35; i++) state = plant.step({ ...command, BeltRun: false, Position: 100 })
  expect(state.feedback).toMatchObject({ MoveDone: true, ActualMM: 40, JawClosed: false, Holding: false })
  expect(state.frame.parts).toEqual([expect.objectContaining({ at: { free: [0, 0, 0] } })])
})
