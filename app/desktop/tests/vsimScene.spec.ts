import { describe, expect, it } from 'vitest'
import { Group, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three'
import sample from '../../../hmi/plc_defaults/vsim/pick_place/vsim.json'
import type { Binding, Keyframe, ScenePlacement, VSim } from '../src/plc/vsim/kernel/model.ts'
import { issueDevice } from '../src/plc/vsim/scene/bindings.ts'
import { activeSensors, bindingTransform, createPartPoses, createRig, pointOnPath, type RigNode } from '../src/plc/vsim/scene/poses.ts'
import { prepareReplay } from '../src/plc/vsim/scene/replay.ts'
import { clonePart, showPart } from '../src/plc/vsim/scene/partAppearance.ts'

const config = sample as unknown as VSim
const cylinder = config.devices.find(device => device.id === 'CylX')!
const vector = (x = 0, y = 0, z = 0) => new Vector3(x, y, z)
const rest = (x = 0, y = 0, z = 0) => ({ position: vector(x, y, z), rotation: new Quaternion(), scale: vector(1, 1, 1) })
const tag = (node: string, device: string, role: Binding['role'], stroke = 0): Binding =>
  ({ node, device, role, stroke, axis: 'X', motion: 'translate' })
const frame = (t: number, pos: number, parts: Keyframe['parts']): Keyframe =>
  ({ t, parts, states: { CylX: { kind: 'cylinder', pos, moving: true, dir: 1 } } })

it('displays liquid height, a defective cap, and a separate quality highlight on a cloned bottle', () => {
  const template = new Group(), original = new MeshBasicMaterial(), defect = new MeshBasicMaterial(), failed = new MeshBasicMaterial()
  const liquid = new Mesh(undefined, original), cap = new Mesh(undefined, original)
  liquid.scale.y = 2
  liquid.userData = { hmi_role: 'fill_level', hmi_axis: 'Y', hmi_stroke: 500, hmi_attr: 'fill' }
  cap.userData.defect_indicator = true
  template.add(liquid, cap)
  const cloned = clonePart(template), pose = { matrix: new Matrix4(), parent: null }
  showPart(cloned, pose, defect, failed)
  expect(cloned.object.children[0]!.visible).toBe(false)
  showPart(cloned, { ...pose, attrs: { fill: 250, ok: false } }, defect, failed)
  expect(cloned.object.children[0]!.scale.y).toBe(1)
  expect((cloned.object.children[1] as Mesh).material).toBe(defect)
  showPart(cloned, { ...pose, attrs: { fill: 515 }, quality: true }, defect, failed)
  expect(cloned.object.children[0]!.scale.y).toBe(2)
  expect(cloned.meshes.every(mesh => mesh.object.material === failed)).toBe(true)
  expect(cap.material).toBe(original)
})

describe('3D state projection', () => {
  it('uses the authored local axis and pose for translation and rotation', () => {
    const pose = rest(1, 2, 3)
    pose.rotation.setFromAxisAngle(vector(0, 1), Math.PI / 2)
    const state = frame(100, .5, []).states.CylX!
    const binding = tag('rod', 'CylX', 'rod', .4)
    const translate = bindingTransform(pose, binding, cylinder, state)
    expect(translate.position.toArray()).toEqual([1, 2, 2.8])
    expect(pose.position.toArray()).toEqual([1, 2, 3])
    const rotate = bindingTransform(rest(), { ...binding, axis: '-Y', motion: 'rotate', stroke: 180 }, cylinder, state)
    const direction = vector(1).applyQuaternion(rotate.rotation)
    expect(direction.x).toBeCloseTo(0)
    expect(direction.z).toBeCloseTo(1)
  })

  it('uses distance along a polyline and orients the workpiece along its current segment', () => {
    const pose = pointOnPath([vector(), vector(1), vector(1, 0, 3)], .5)!
    expect(pose.position.toArray()).toEqual([1, 0, 1])
    const heading = vector(1).applyQuaternion(pose.rotation)
    expect(heading.x).toBeCloseTo(0)
    expect(heading.z).toBeCloseTo(1)
    expect(pointOnPath([vector(), vector()], .5)).toBeUndefined()
  })

  it('retains the pickup pose at the hand and freezes the world pose at release during arbitrary seeks', () => {
    const node = (id: number, name: string, parent: number | null, x = 0, y = 0, z = 0): RigNode =>
      ({ id, name, parent, rest: rest(x, y, z) })
    const nodes = [node(1, 'Feed_path_000', null), node(2, 'Feed_path_001', null, .9),
      node(3, 'Arm', null, .29, .01), node(4, 'Hook', 3, 0, .03)]
    const rig = createRig(nodes, [tag('Feed_path_000', 'Feed', 'path'), tag('Feed_path_001', 'Feed', 'path'),
      tag('Arm', 'CylX', 'rod', .35), tag('Hook', 'Grip', 'attach')], config.devices)
    const pick = frame(100, 0, [{ id: 'P1', at: { held: 'Grip' } }])
    const drop = frame(200, 1, [{ id: 'P1', at: { free: [0, 0, 0] } }])
    const events: ScenePlacement[] = [
      { event: { t: 100, type: 'part', action: 'pick', part: 'P1', device: 'Grip', from: { device: 'Feed', s: 300 } }, frame: pick },
      { event: { t: 200, type: 'part', action: 'drop', part: 'P1', device: 'Grip' }, frame: drop },
    ]
    const positions = createPartPoses(rig, rest(), events)
    const moving = frame(170, .5, pick.parts)
    const later = frame(300, 0, drop.parts)
    const worldAt = (current: Keyframe) => {
      const pose = rig.pose(current.states), part = positions(current, pose).get('P1')!
      const world = part.parent === null ? part.matrix : new Matrix4().multiplyMatrices(pose.world(part.parent), part.matrix)
      return vector().setFromMatrixPosition(world)
    }
    const pickPosition = worldAt(pick)
    expect(pickPosition.x).toBeCloseTo(.3)
    expect(pickPosition.y).toBeCloseTo(0)
    expect(worldAt(later).x).toBeCloseTo(.65)
    expect(worldAt(moving).x).toBeCloseTo(.475)
    expect(worldAt(drop).x).toBeCloseTo(.65)
  })

  it('uses exactly the sampled input, including multiple inputs on one device and a failed switch', () => {
    const bindings = [tag('Feed_sensor_AtPick', 'Feed', 'sensor'), tag('CylX_sensor_Extended', 'CylX', 'sensor'),
      tag('CylX_sensor_Retracted', 'CylX', 'sensor'), tag('Grip_sensor_Closed', 'Grip', 'sensor')]
    const on = activeSensors(bindings, config.devices, { x_feedatpick: true, x_xext: false, x_xret: true, x_gripclosed: false })
    expect([...on]).toEqual(['Feed_sensor_AtPick', 'CylX_sensor_Retracted'])
    const device = issueDevice({
      t: 1730, step: 's30', stepNo: 30, kind: 'timeout', level: 'error', text: '超时',
      waiting: [{ transition: 't3', condition: 'X_GripClosed', variables: ['X_GripClosed'] }],
    }, config.devices, [tag('Grip_Body', 'Grip', 'body')], config.interlocks, config.faults[0])
    expect(device?.id).toBe('Grip')
  })
})

it('interpolates mechanical positions while preserving exact PLC input and part transition times', () => {
  const part = { id: 'P1', at: { device: 'Feed', s: 0 } }
  const a = frame(0, 0, [part])
  const b = frame(100, 1, [{ id: 'P1', at: { held: 'Grip' } }])
  const end = { ...b, t: 120, step: 's2', stepNo: 20, stepTime: 20, scans: 12, cycles: 1, values: { photo: false },
    issues: [], stop: 'cycles' as const, faultName: null, waiting: [], dropped: 0 }
  const replay = prepareReplay({
    trace: { keyframes: [a, b], dropped: 0, events: [
      { type: 'io', t: 40, name: 'photo', previous: false, value: true },
      { type: 'io', t: 100, name: 'photo', previous: true, value: false },
      { type: 'step', t: 100, from: 's1', to: 's2', transition: 'tr', reason: { condition: 'TRUE', variables: [], devices: [] } },
    ] }, initialValues: { photo: false }, cycleTimes: [0, 120], final: end,
  }, 's1', [{ event: { t: 100, type: 'part', action: 'pick', part: 'P1', device: 'Grip', from: { device: 'Feed', s: 300 } }, frame: b }])
  expect(replay.at(39).values.photo).toBe(false)
  expect(replay.at(40).values.photo).toBe(true)
  expect(replay.at(50)).toMatchObject({ states: { CylX: { pos: .5 } }, parts: [{ at: { s: 150 } }], step: 's1' })
  expect(replay.at(100)).toMatchObject({ values: { photo: false }, parts: [{ at: { held: 'Grip' } }], step: 's2' })
  expect(replay.at(120).cycles).toBe(1)
})
