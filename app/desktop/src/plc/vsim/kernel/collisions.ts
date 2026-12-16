import { keyOf, type Binding, type Collision, type Device, type DeviceState, type SceneVector, type SceneZone, type VSimScene } from './model.ts'
import type { BodyPose } from './rigid.ts'
import {
  add, affinePoint, bindingTransform, composeAffine, cross, dot, drivesSceneNode, localAffine, multiply, subtract, type Affine,
} from './sceneTransform.ts'

const EPSILON = 1e-9
type Axes = [SceneVector, SceneVector, SceneVector]
interface Box { center: SceneVector; axes: Axes; half: SceneVector; extent: SceneVector }
const indices = [0, 1, 2] as const
const magnitude = (v: SceneVector) => Math.hypot(...v)

function projectedRadius(axes: Axes, half: SceneVector, direction: SceneVector) {
  return Math.abs(dot(axes[0], direction)) * half[0] +
    Math.abs(dot(axes[1], direction)) * half[1] + Math.abs(dot(axes[2], direction)) * half[2]
}

export function orientedBox(min: SceneVector, max: SceneVector, world: Affine): Box | undefined {
  const localHalf = multiply(subtract(max, min), .5)
  if (localHalf.some(n => n <= 0)) return
  const [x, y, z] = world.basis
  const xLength = magnitude(x)
  if (xLength <= EPSILON) return
  const first = multiply(x, 1 / xLength)
  const perpendicular = subtract(y, multiply(first, dot(y, first)))
  const yLength = magnitude(perpendicular)
  if (yLength <= EPSILON) return
  const second = multiply(perpendicular, 1 / yLength)
  const third = cross(first, second)
  if (Math.abs(dot(third, z)) <= EPSILON) return
  const axes: Axes = [first, second, third]
  // With scaled ancestors these projections enclose the transformed box even if the axes shear.
  const half: SceneVector = [
    projectedRadius(world.basis, localHalf, first),
    projectedRadius(world.basis, localHalf, second),
    projectedRadius(world.basis, localHalf, third),
  ]
  const extent: SceneVector = [
    projectedRadius(axes, half, [1, 0, 0]),
    projectedRadius(axes, half, [0, 1, 0]),
    projectedRadius(axes, half, [0, 0, 1]),
  ]
  return { center: affinePoint(world, multiply(add(min, max), .5)), axes, half, extent }
}

export function boxesOverlap(a: Box, b: Box) {
  const offset = subtract(b.center, a.center)
  for (const i of indices) if (Math.abs(offset[i]) >= a.extent[i] + b.extent[i] - EPSILON) return false
  const separated = (axis: SceneVector, tolerance: number) =>
    Math.abs(dot(offset, axis)) >= projectedRadius(a.axes, a.half, axis) + projectedRadius(b.axes, b.half, axis) - tolerance
  for (const i of indices) if (separated(a.axes[i], EPSILON) || separated(b.axes[i], EPSILON)) return false
  for (const u of a.axes) for (const v of b.axes) {
    const axis = cross(u, v)
    const lengthSquared = dot(axis, axis)
    if (lengthSquared > EPSILON ** 2 && separated(axis, EPSILON * Math.sqrt(lengthSquared))) return false
  }
  return true
}

function boxCorners(box: Box) {
  return Array.from({ length: 8 }, (_, bits) => {
    let corner = box.center
    for (const i of indices) corner = add(corner, multiply(box.axes[i], bits & (1 << i) ? box.half[i] : -box.half[i]))
    return corner
  })
}

function clipEdge(from: SceneVector, to: SceneVector, against: Box): [SceneVector, SceneVector] | undefined {
  const start = subtract(from, against.center), direction = subtract(to, from)
  let enter = 0, exit = 1
  for (const i of indices) {
    const origin = dot(against.axes[i], start), slope = dot(against.axes[i], direction)
    const limit = against.half[i]
    if (Math.abs(slope) < EPSILON) {
      if (Math.abs(origin) > limit + EPSILON) return
      continue
    }
    const a = (-limit - origin) / slope, b = (limit - origin) / slope
    enter = Math.max(enter, Math.min(a, b))
    exit = Math.min(exit, Math.max(a, b))
    if (enter > exit) return
  }
  return [add(from, multiply(direction, enter)), add(from, multiply(direction, exit))]
}

export function overlapCenter(a: Box, b: Box): SceneVector {
  const vertices: SceneVector[] = []
  for (const [box, against] of [[a, b], [b, a]] as const) {
    const corners = boxCorners(box)
    for (const [index, from] of corners.entries()) for (const i of indices) {
      if (index & (1 << i)) continue
      for (const end of clipEdge(from, corners[index | (1 << i)]!, against) ?? []) {
        if (!vertices.some(v => magnitude(subtract(v, end)) <= EPSILON)) vertices.push(end)
      }
    }
  }
  return vertices.length ? multiply(vertices.reduce(add), 1 / vertices.length) : multiply(add(a.center, b.center), .5)
}

type ReadState = (id: string) => DeviceState | undefined
type Link = {
  id: number; source: SceneZone['chain'][number]; parent?: Link; rest: Affine; dynamic: boolean
  motion?: { binding: Binding; device: Device }; fixedWorld?: Affine
}
type Zone = {
  data: SceneZone; owner: string; ignore: Set<string>; link: Link
  lastMoving?: Link; fixed?: Box
}

function sameChain(a: Zone, b: Zone) {
  if (a.lastMoving && a.lastMoving === b.lastMoving) return true
  if (a.link.parent && a.link.parent === b.link.parent && !a.link.motion && !b.link.motion) return true
  return a.data.chain.some(link => link.id === b.link.id) || b.data.chain.some(link => link.id === a.link.id)
}

export function compileCollisions(scene: VSimScene, devices: Device[]) {
  if (!scene.zones?.length) return
  const bindings = new Map(scene.bindings.map(binding => [binding.node, binding]))
  const byId = new Map(devices.map(device => [keyOf(device.id), device]))
  const links = new Map<number, Link>()
  const free=new Set(scene.spatial?.physics?.bodies.filter(b=>b.mode==='dynamic').map(b=>b.node))
  const zones: Zone[] = []

  for (const data of scene.zones) {
    let parent: Link | undefined, lastMoving: Link | undefined
    for (const source of data.chain) {
      let link = links.get(source.id)
      if (!link) {
        const binding = source.name ? bindings.get(source.name) : undefined
        const device = binding ? byId.get(keyOf(binding.device)) : undefined
        const motion = binding && device && drivesSceneNode(binding, device) ? { binding, device } : undefined
        const rest = localAffine(source)
        link = { id: source.id, source, rest, ...(parent ? { parent } : {}), ...(motion ? { motion } : {}),
          dynamic: !!motion || parent?.dynamic === true || free.has(source.name??'') }
        if (!link.dynamic) link.fixedWorld = parent?.fixedWorld ? composeAffine(parent.fixedWorld, rest) : rest
        links.set(source.id, link)
      }
      parent = link
      if (link.motion) lastMoving = link
    }
    if (!parent) continue
    const fixed = parent.fixedWorld ? orientedBox(data.min, data.max, parent.fixedWorld) : undefined
    zones.push({ data, owner: bindings.get(data.node)?.device || data.device || lastMoving?.motion?.device.id || '',
      ignore: new Set(data.ignore.map(keyOf)), link: parent, ...(lastMoving ? { lastMoving } : {}), ...(fixed ? { fixed } : {}) })
  }

  const pairs: { i: number; j: number; overlap?: Collision }[] = []
  for (const [i, a] of zones.entries()) for (let j = i + 1; j < zones.length; j++) {
    const b = zones[j]!
    const left = keyOf(a.owner), right = keyOf(b.owner)
    if ((left && left === right) || sameChain(a, b) || a.ignore.has(right) || b.ignore.has(left)) continue
    if (a.fixed && b.fixed && !boxesOverlap(a.fixed, b.fixed)) continue
    pairs.push({ i, j })
  }
  if (!pairs.length) return
  const used = new Set(pairs.flatMap(pair => [pair.i, pair.j]))

  return (read: ReadState,rigid?:BodyPose[]) => {
    const cache = new Map<number, Affine>()
    const freePoses=rigid&&new Map(rigid.map(r=>[r.node,localAffine(r)]))
    function worldFor(link: Link): Affine {
      if (link.fixedWorld) return link.fixedWorld
      const pose=freePoses?.get(link.source.name??'')
      if(pose)return pose
      const cached = cache.get(link.id)
      if (cached) return cached
      const motion = link.motion
      const local = motion ? localAffine(bindingTransform(link.source, motion.binding, motion.device, read(motion.device.id))) : link.rest
      const world = link.parent ? composeAffine(worldFor(link.parent), local) : local
      cache.set(link.id, world)
      return world
    }

    const boxes = zones.map((zone, i) => zone.fixed ?? (used.has(i) ? orientedBox(zone.data.min, zone.data.max, worldFor(zone.link)) : undefined))
    const started: Collision[] = [], active: Collision[] = []
    for (const pair of pairs) {
      const a = boxes[pair.i], b = boxes[pair.j]
      if (!a || !b || !boxesOverlap(a, b)) {
        delete pair.overlap
        continue
      }
      if (!pair.overlap) {
        const first = zones[pair.i]!, second = zones[pair.j]!
        pair.overlap = { nodes: [first.data.node, second.data.node],
          devices: [first.owner || first.data.node, second.owner || second.data.node], position: overlapCenter(a, b) }
        started.push(pair.overlap)
      }
      active.push(pair.overlap)
    }
    return { started, active }
  }
}
