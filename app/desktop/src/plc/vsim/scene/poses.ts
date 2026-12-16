import { Matrix4, Quaternion, Vector3 } from 'three'
import {
  PART_DEPARTURE_MS, keyOf, type Binding, type Device, type DeviceState, type Keyframe, type Part, type PartAttributes, type ScenePlacement, type Values,
} from '../kernel/model.ts'
import { axisVector, bindingTransform as transformBinding, drivesSceneNode, unitInterval } from '../kernel/sceneTransform.ts'
import { pathOrder, sensorInput } from './bindings.ts'

export interface Transform { position: Vector3; rotation: Quaternion; scale: Vector3 }
export interface RigNode { id: number; parent: number | null; name?: string; rest: Transform; strip?: true }

const UPSTREAM = new Vector3(1, 0, 0)
export function bindingTransform(rest: Transform, binding: Binding, device: Device, state?: DeviceState): Transform {
  const original = { position: rest.position.toArray(), rotation: rest.rotation.toArray(), scale: rest.scale.toArray() }
  const pose = transformBinding(original, binding, device, state)
  if (pose === original) return rest
  return { position: new Vector3(...pose.position), rotation: new Quaternion(...pose.rotation), scale: rest.scale }
}

export function pointOnPath(points: readonly Vector3[], ratio: number) {
  const edges = points.slice(1).map((to, i) => {
    const from = points[i]!
    return { from, to, length: from.distanceTo(to) }
  }).filter(edge => edge.length > 1e-9)
  if (!edges.length) return undefined
  let distance = unitInterval(ratio) * edges.reduce((total, edge) => total + edge.length, 0)
  for (const [i, edge] of edges.entries()) {
    if (distance <= edge.length || i === edges.length - 1) {
      const position = edge.from.clone().lerp(edge.to, unitInterval(distance / edge.length))
      const direction = edge.to.clone().sub(edge.from).normalize()
      return { position, rotation: new Quaternion().setFromUnitVectors(UPSTREAM, direction) }
    }
    distance -= edge.length
  }
}

export function activeSensors(bindings: readonly Binding[], devices: readonly Device[], values: Values) {
  const byId = new Map(devices.map(device => [keyOf(device.id), device]))
  return new Set(bindings.flatMap(binding => {
    const device = byId.get(keyOf(binding.device))
    const input = device && binding.role === 'sensor' ? sensorInput(device, binding.node) : undefined
    return input && values[keyOf(input)] === true ? [binding.node] : []
  }))
}

export function createRig(nodes: readonly RigNode[], bindings: readonly Binding[], devices: readonly Device[]) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const byDevice = new Map(devices.map(device => [keyOf(device.id), device]))
  const bound = new Map(bindings.map(binding => [binding.node, binding]))
  const paths = new Map<string, RigNode[]>()
  const attach = new Map<string, RigNode>()
  const rejectRods = new Map<string, { node: RigNode; binding: Binding }>()
  const animated: { node: RigNode; binding: Binding; device: Device }[] = []
  const stock: { node: RigNode; device: Extract<Device, { kind: 'conveyor' }>; axis: 'x' | 'y' | 'z' }[] = []
  for (const node of nodes) {
    const binding = node.name ? bound.get(node.name) : undefined
    if (!binding) continue
    const key = keyOf(binding.device), device = byDevice.get(key)
    if (!device) continue
    if (binding.role === 'path') {
      const points = paths.get(key) ?? []
      points.push(node); paths.set(key, points)
    }
    if (binding.role === 'attach' && !attach.has(key)) attach.set(key, node)
    if (binding.role === 'rod' && binding.motion === 'translate' && device.kind === 'cylinder' && device.params.reject && !rejectRods.has(key)) {
      rejectRods.set(key, { node, binding })
    }
    if (drivesSceneNode(binding, device)) animated.push({ node, binding, device })
    if (node.strip && device.kind === 'conveyor' && device.params.spawn?.mode === 'strip') {
      const axis = binding.axis.slice(-1).toLowerCase() as 'x' | 'y' | 'z'
      stock.push({ node, device, axis })
    }
  }
  for (const points of paths.values()) points.sort((a, b) => pathOrder(a.name!) - pathOrder(b.name!) || a.name!.localeCompare(b.name!))

  function pose(states: Keyframe['states']) {
    const local = new Map(animated.map(({ node, binding, device }) =>
      [node.id, bindingTransform(node.rest, binding, device, states[device.id])] as const))
    for (const { node, device, axis } of stock) {
      const state = states[device.id]
      const transform = local.get(node.id) ?? node.rest
      const scale = transform.scale.clone()
      scale[axis] *= state?.kind === 'conveyor' && state.stock !== undefined ? unitInterval(state.stock / device.params.length) : 1
      local.set(node.id, { ...transform, scale })
    }
    const worldMatrices = new Map<number, Matrix4>()
    function world(id: number): Matrix4 {
      const previous = worldMatrices.get(id)
      if (previous) return previous
      const node = byId.get(id)!
      const transform = local.get(id) ?? node.rest
      const matrix = new Matrix4().compose(transform.position, transform.rotation, transform.scale)
      if (node.parent !== null) matrix.premultiply(world(node.parent))
      worldMatrices.set(id, matrix)
      return matrix
    }
    return { local, world }
  }
  return { pose, paths, attach, byDevice, rejectRods }
}

export interface PartPose { matrix: Matrix4; parent: number | null; attrs?: PartAttributes; quality?: true }

export function createPartPoses(rig: ReturnType<typeof createRig>, template: Pick<Transform, 'rotation' | 'scale'> & { length?: number },
  placements: readonly ScenePlacement[]) {
  function along(belt: string, s: number, pose: ReturnType<typeof rig.pose>): Matrix4 | undefined {
    const key = keyOf(belt), device = rig.byDevice.get(key), path = rig.paths.get(key)
    if (device?.kind !== 'conveyor' || !path) return
    const waypoints = path.map(node => new Vector3().setFromMatrixPosition(pose.world(node.id)))
    const sampled = pointOnPath(waypoints, s / device.params.length)
    if (!sampled) return
    return new Matrix4().compose(sampled.position, sampled.rotation.multiply(template.rotation), template.scale)
  }
  const rest = new Matrix4().compose(new Vector3(), template.rotation, template.scale)
  const history = new Map<string, { t: number; action: 'pick' | 'drop'; pose: PartPose }[]>()
  for (const { event, frame } of placements) {
    const hand = rig.attach.get(keyOf(event.device))
    if (!hand) continue
    const snapshots = history.get(event.part) ?? []
    const world = rig.pose(frame.states).world(hand.id)
    if (event.action === 'pick') {
      const source = along(event.from.device, event.from.s, rig.pose(frame.states))
      const matrix = source ? world.clone().invert().multiply(source) : rest
      snapshots.push({ t: event.t, action: 'pick', pose: { matrix, parent: hand.id } })
    } else {
      const held = snapshots.at(-1)?.pose.matrix ?? rest
      snapshots.push({ t: event.t, action: 'drop', pose: { matrix: world.clone().multiply(held), parent: null } })
    }
    history.set(event.part, snapshots)
  }

  return (frame: Keyframe, pose: ReturnType<typeof rig.pose>) => {
    const parts = new Map<string, PartPose>()
    function unscaledPart(part: Part): PartPose | undefined {
      const at = part.at
      const snapshot = history.get(part.id)?.findLast(event => event.t <= frame.t)
      if ('device' in at) {
        const matrix = along(at.device, at.s, pose)
        return matrix ? { matrix, parent: null } : undefined
      }
      if ('held' in at) {
        const hand = rig.attach.get(keyOf(at.held))
        return hand ? snapshot?.action === 'pick' ? snapshot.pose : { matrix: rest, parent: hand.id } : undefined
      }
      const matrix = snapshot?.action === 'drop' ? snapshot.pose.matrix : rest.clone().setPosition(new Vector3(...at.free))
      return { matrix, parent: null }
    }
    function placePart(part: Part): PartPose | undefined {
      const display = unscaledPart(part), length = part.attrs?.length
      return display && template.length && typeof length === 'number' && length > 0
        ? { ...display, matrix: display.matrix.clone().scale(new Vector3(length / template.length, 1, 1)) }
        : display
    }
    for (const part of frame.parts) {
      const display = placePart(part)
      if (display) parts.set(part.id, part.attrs ? { ...display, attrs: part.attrs } : display)
    }
    for (const departure of frame.departures ?? []) {
      const elapsed = frame.t - departure.t
      if (elapsed < 0 || elapsed >= PART_DEPARTURE_MS) continue
      const part = departure.part, display = parts.get(part.id) ?? placePart(part)
      if (!display) continue
      const attrs = part.attrs ? { attrs: part.attrs } : {}
      if (departure.action === 'quality') {
        parts.set(part.id, { ...display, ...attrs, quality: true })
      } else {
        const key = keyOf(departure.device), rod = rig.rejectRods.get(key), device = rig.byDevice.get(key)
        const direction = rod ? new Vector3(...axisVector(rod.binding.axis)).transformDirection(pose.world(rod.node.id))
          .multiplyScalar(Math.sign(rod.binding.stroke) || 1) : new Vector3(0, 0, 1).transformDirection(display.matrix)
        const stroke = device?.kind === 'cylinder' ? device.params.stroke / 1000 : .12
        const offset = stroke * (1 - (1 - elapsed / PART_DEPARTURE_MS) ** 2)
        const position = new Vector3().setFromMatrixPosition(display.matrix).addScaledVector(direction, offset)
        parts.set(part.id, { ...display, ...attrs, matrix: display.matrix.clone().setPosition(position) })
      }
    }
    return parts
  }
}
