import { readFileSync } from 'node:fs'
import { beforeAll, expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createPlant, plantPorts } from '../src/closedLoop/plant.ts'
import { plannedStation, scenePorts } from '../src/line/binding.ts'
import { createLineEngine } from '../src/line/engine.ts'
import type { Model, Values } from '../src/line/types.ts'
import { assemble, Assets } from '../src/plc/vsim/assembly/geometry.ts'
import { liftStation, physicsConfig, physicsSequence } from '../src/plc/vsim/assembly/physicsExample.ts'
import type { SceneVector, SceneZone } from '../src/plc/vsim/kernel/model.ts'
import { loadPhysics } from '../src/plc/vsim/kernel/physics.ts'

const id = '1234567890ab'
let model: Model

beforeAll(async () => {
  await loadPhysics()
  const config = { ...physicsConfig(id), id, updatedAt: 'date' }
  const sequence = { ...physicsSequence(), id, created_at: 'date', updated_at: 'date' }
  const drawing = liftStation(), bank = new Assets()
  try {
    vi.spyOn(bank, 'load').mockImplementation(async part => {
      const bytes = readFileSync(new URL(`../src/plc/vsim/assembly/models/${part.kind}.glb`, import.meta.url))
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      return (await new GLTFLoader().parseAsync(buffer, '')).scene
    })
    const view = await assemble(drawing.parts, bank, config.devices, drawing.physics)
    try {
      config.scene = { file: 'scene.glb', spatial: view.spatial!, bindings: [] }
      view.scene.traverse(object => {
        const data = object.userData
        if (data.hmi_device) config.scene.bindings.push({ node: object.name, device: data.hmi_device, role: data.hmi_role,
          motion: data.hmi_motion ?? 'translate', stroke: data.hmi_stroke ?? 0, axis: data.hmi_axis ?? 'X' })
      })
    } finally {
      view.dispose()
    }
  } finally {
    bank.dispose()
  }
  model = { config, sequence }
})

it('exposes the real lift fixture ports to line binding while preserving legacy restrictions', () => {
  const { config, sequence } = model
  expect(() => plantPorts(config, sequence)).toThrow(/刚体/)
  expect(() => createPlant(config, sequence, 20)).toThrow(/刚体/)
  const { ports, error } = scenePorts(model)
  expect(error).toBe('')
  expect(ports.map(slot => [slot.port, slot.direction])).toEqual([
    ['CloseJaw', 'command'], ['Raise', 'command'], ['HasPart', 'feedback'], ['Closed', 'feedback'], ['Opened', 'feedback'],
    ['Up', 'feedback'], ['Down', 'feedback'], ['Landed', 'feedback'],
  ])
})

it('picks and drops the real fixture part, updating line feedback and collisions from its rigid pose', () => {
  const station = structuredClone(model)
  const initial = createPlant(station.config, station.sequence, 20, undefined, true)
  const part = initial.snapshot().frame.rigid![0]!
  initial.dispose()

  const zone = (index: number, node: string, device: string, position: SceneVector): SceneZone => ({
    node, device, ignore: [], min: [-.01, -.015, -.01], max: [.01, .015, .01],
    chain: [{ id: index, name: node, position, scale: [1, 1, 1], rotation: [0, 0, 0, 1] }],
  })
  const [x, y, z] = part.position
  station.config.scene.zones = [zone(1, part.node, 'Workpiece', [x, y, z]), zone(2, 'GuardZone', 'Guard', [x, y + .1, z])]
  const slots = scenePorts(station).ports.map((port, index) => ({ ...port, id: index.toString(16).padStart(12, '0') }))
  const key = (port: string) => slots.find(slot => slot.port === port)!.id
  const sample = (value: boolean): Values[string] => ({ value, q: 'good', timeMs: Date.now() })
  const line = createLineEngine({ periodMs: 20, stations: [plannedStation(station, slots)] }, [station],
    { [key('CloseJaw')]: sample(false), [key('Raise')]: sample(false) })
  let live = line.snapshot()
  const frame = () => live.stations[0]!.frame
  const currentPart = () => frame().rigid![0]!
  const read = (port: string) => live.values[key(port)]?.value
  const advance = (count: number, changes: Values) => {
    live = line.tick(changes)
    for (let i = 1; i < count; i++) live = line.tick({})
    expect(live.paused).toBe(false)
  }

  expect(frame().collisions).toEqual([])
  expect(read('HasPart')).toBe(false)
  advance(15, { [key('CloseJaw')]: sample(true) })
  expect(read('HasPart')).toBe(true)
  expect(currentPart().heldBy).toBe('取料夹爪')
  advance(23, { [key('Raise')]: sample(true) })
  expect(currentPart().position[1]).toBeGreaterThan(y + .08)
  expect(frame().collisions).toContainEqual(expect.objectContaining({ nodes: [part.node, 'GuardZone'] }))
  expect(live.issues.some(issue => issue.includes('干涉区域重叠'))).toBe(true)
  advance(25, {})
  expect(currentPart().center[1]).toBeGreaterThan(.30)
  expect(read('Up')).toBe(true)
  expect(read('Landed')).toBe(false)
  advance(9, { [key('CloseJaw')]: sample(false) })
  expect(read('HasPart')).toBe(false)
  expect(currentPart().heldBy).toBe('')
  expect(currentPart().velocity[1]).toBeLessThan(-.3)
  expect(read('Landed')).toBe(false)
  advance(30, {})
  expect(frame().readings?.find(reading => reading.input === 'Landed')?.active).toBe(true)
  expect(read('Landed')).toBe(true)
  expect(currentPart().contacts).toContain('接料承台')
})
