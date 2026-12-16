import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalize } from '../src/plc/sequence/engine.ts'
import { examples } from '../src/plc/vsim/examples.ts'
import { scanFaults, timingFor } from '../src/plc/vsim/kernel/analysis.ts'
import { boxesOverlap, compileCollisions, orientedBox, overlapCenter } from '../src/plc/vsim/kernel/collisions.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type {
  Binding, Cylinder, SceneQuaternion, SceneTransform, SceneVector, SceneZone, VSimScene,
} from '../src/plc/vsim/kernel/model.ts'
import { localAffine } from '../src/plc/vsim/kernel/sceneTransform.ts'
import { Simulation, simulate } from '../src/plc/vsim/kernel/simulation.ts'

const transform = (position: SceneVector = [0, 0, 0], rotation: SceneQuaternion = [0, 0, 0, 1]): SceneTransform =>
  ({ position, rotation, scale: [1, 1, 1] })
const cylinder = (id: string): Cylinder => ({
  id, name: id, kind: 'cylinder', extend: 'Y_' + id, params: { solenoid: 'single', tExtend: 80, tRetract: 80, stroke: 150 },
})
const binding = (node: string, device: string): Binding =>
  ({ node, device, axis: 'X', stroke: .15, role: 'rod', motion: 'translate' })
const region = (id: number, device: string, position: SceneVector = [0, 0, 0], parent?: SceneZone['chain'][number]): SceneZone => ({
  node: 'Zone' + id, device, ignore: [], min: [-.04, -.04, -.04], max: [.04, .04, .04],
  chain: [...(parent ? [parent] : []), { id, name: 'Zone' + id, ...transform(position) }],
})
const scene = (zones: SceneZone[], bindings: Binding[] = []): VSimScene => ({ file: 'scene.glb', zones, bindings })

function sampleScene(): VSimScene {
  const file = readFileSync(new URL('../../../hmi/plc_defaults/vsim/pick_place/scene.glb', import.meta.url))
  const { nodes, meshes, accessors } = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString('utf8'))
  const parents = new Map<number, number>()
  for (const [i, node] of nodes.entries()) for (const child of node.children ?? []) parents.set(child, i)
  const bindings: Binding[] = [], zones: SceneZone[] = []
  const deviceIds = new Set(examples[0]!.config.devices.map(device => device.id))
  for (const [i, node] of nodes.entries()) {
    const tag = node.extras ?? {}
    const device = tag.hmi_device
    if (deviceIds.has(device)) bindings.push({ node: node.name, device, role: tag.hmi_role,
      axis: tag.hmi_axis, stroke: tag.hmi_stroke, motion: tag.hmi_motion })
    if (tag.hmi_role !== 'zone') continue
    const { min, max } = accessors[meshes[node.mesh].primitives[0].attributes.POSITION]
    const chain: SceneZone['chain'] = []
    for (let id: number | undefined = i; id !== undefined; id = parents.get(id)) {
      const entry = nodes[id]
      chain.unshift({ id, name: entry.name, position: entry.translation ?? [0, 0, 0],
        rotation: entry.rotation ?? [0, 0, 0, 1], scale: entry.scale ?? [1, 1, 1] })
    }
    zones.push({ node: node.name, device, min, max, chain, ignore: [] })
  }
  return scene(zones, bindings)
}

describe('oriented collision regions', () => {
  it('distinguishes separated rotated boxes from overlapping boxes and locates the overlap', () => {
    const angled = (angle: number, center: SceneVector) => orientedBox([-.9, -.1, -.12], [.9, .1, .12],
      localAffine(transform(center, [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)])))!
    const left = angled(Math.PI / 4, [0, 0, 0])
    const parallel = angled(Math.PI / 4, [0, .32, 0])
    expect(left.extent[1] + parallel.extent[1]).toBeGreaterThan(.32)
    expect(boxesOverlap(left, parallel)).toBe(false)
    const crossing = angled(-Math.PI / 4, [0, 0, 0])
    expect(boxesOverlap(left, crossing)).toBe(true)
    expect(Math.hypot(...overlapCenter(left, crossing))).toBeLessThan(1e-8)
    const a = orientedBox([-1, -1, -1], [1, 1, 1], localAffine(transform()))!
    const b = orientedBox([-1, -1, -1], [1, 1, 1], localAffine(transform([1.5, 0, 0])))!
    expect(overlapCenter(a, b)).toEqual([.75, 0, 0])
    expect(boxesOverlap(a, { ...b, center: [2, 0, 0] })).toBe(false)
  })

  it('excludes device ownership, a common rigid parent chain, and either side of an ignore list', () => {
    const parent = { id: 10, name: 'Fixture', ...transform() }
    const a = region(1, 'Drive'), b = region(2, 'Guard')
    expect(compileCollisions(scene([a, { ...b, device: 'drive' }]), [])).toBeUndefined()
    expect(compileCollisions(scene([region(1, 'Drive', [0, 0, 0], parent), region(2, 'Guard', [0, 0, 0], parent)]), [])).toBeUndefined()
    expect(compileCollisions(scene([a, { ...b, ignore: ['DRIVE'] }]), [])).toBeUndefined()
    expect(compileCollisions(scene([a, b]), [])?.(() => undefined).started).toHaveLength(1)
  })

  it('emits only at transitions into overlap and preserves each onset location', () => {
    const drive = cylinder('X')
    const moving = region(1, 'X', [0, 0, 0], { id: 9, name: 'Rod', ...transform() })
    const guard = region(2, 'Guard', [.15, 0, 0])
    const detect = compileCollisions(scene([moving, guard], [binding('Rod', 'X')]), [drive])!
    const sample = (pos: number) => detect(() => ({ kind: 'cylinder', pos, moving: true, dir: 1 }))
    expect(sample(0).active).toHaveLength(0)
    const first = sample(1).started[0]!
    expect(first.position[0]).toBeCloseTo(.15)
    expect(sample(.9)).toEqual({ started: [], active: [first] })
    expect(sample(0).active).toHaveLength(0)
    expect(sample(1).started).toHaveLength(1)
  })
})

describe('actual take-and-place collision zones', () => {
  const asset = sampleScene()
  it('reports the guard strike in the demo and fails its batch baseline', () => {
    const demo = examples[1]!
    const config = { ...demo.config, scene: asset }
    const simulation = new Simulation(config, demo.sequence, { cycles: 2 }, true)
    while (!simulation.stopped) simulation.tick()
    const result = simulation.result()
    const strikes = result.status.issues.filter(issue => issue.kind === 'collision')
    expect(strikes).toHaveLength(2)
    expect(strikes[0]).toMatchObject({ t: 1400, stepNo: 50, collision: { nodes: ['Grip_Zone', 'Feed_Crossing_Zone'], devices: ['Grip', 'Feed'] } })
    expect(strikes[0]!.collision?.position).toEqual([-0.11800000071525574, 0.6047368267570671, 0.15700000524520874])
    expect(result.trace.keyframes.find(frame => frame.t === strikes[0]!.t)?.collisions).toContainEqual(strikes[0]!.collision)
    expect(simulation.violations).toBe(true)
    expect(scanFaults(config, demo.sequence, { cycles: 1 }).baseline).toMatchObject({ outcome: 'collision', passed: false })
  })

  it('runs 10 normal cycles and three preset faults without strikes, keeping the cycle time', () => {
    const normal = examples[0]!
    const config = { ...normal.config, scene: asset }
    const report = scanFaults(config, normal.sequence, { cycles: 10 })
    expect(report.baseline).toMatchObject({ outcome: 'passed', cycles: 10, issues: [] })
    expect(report.scenarios).toHaveLength(3)
    expect(report.scenarios.every(row => row.outcome === 'alarm' && row.passed && !row.issues.some(issue => issue.kind === 'collision'))).toBe(true)
    const result = simulate(config, normal.sequence, { cycles: 10 })
    expect(timingFor(config, normal.sequence, result).cycle.mean).toBe(3481)
    expect(result).not.toHaveProperty('quality')
  })
})

it('checks 20,000 scans with 20 cylinders, 50 steps and 10 regions in under one second', () => {
  const devices = Array.from({ length: 20 }, (_, i) => cylinder('Cyl' + i))
  const vars = devices.map(device => ({ name: device.extend, dir: 'output', type: 'Bool' }))
  const steps = Array.from({ length: 50 }, (_, i) => ({ id: 's' + i, no: i + 1, name: 'Step ' + i,
    actions: [{ target: devices[i % devices.length]!.extend, qualifier: 'N', value: '' }] }))
  const sequence = normalize({ name: 'Collision load', initial: 's0', variables: vars, steps,
    transitions: steps.map((step, i) => ({ id: 't' + i, from: step.id, to: steps[(i + 1) % steps.length]!.id, condition: 'StepTime >= T#40MS' })) })
  const zones = devices.slice(0, 10).map((device, i) => region(i, device.id, [0, 0, 0],
    { id: i + 100, name: 'Rod' + i, ...transform([i * .12, 0, 0]) }))
  const config = { ...emptyVSim('0123456789ab'), devices, scene: scene(zones, devices.slice(0, 10).map((d, i) => binding('Rod' + i, d.id))) }
  const start = performance.now()
  const result = simulate(config, sequence, { cycles: 200, maxMs: 200_000 })
  const elapsed = performance.now() - start
  expect(result.status.scans).toBe(20_000)
  expect(result.status.issues.some(issue => issue.kind === 'collision')).toBe(true)
  expect(elapsed).toBeLessThan(1000)
})
