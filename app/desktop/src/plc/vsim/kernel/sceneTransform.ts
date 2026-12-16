import type { Binding, Device, DeviceState, SceneAxis, SceneQuaternion, SceneTransform, SceneVector } from './model.ts'

export const add = (a: SceneVector, b: SceneVector): SceneVector => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const subtract = (a: SceneVector, b: SceneVector): SceneVector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const multiply = (a: SceneVector, k: number): SceneVector => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: SceneVector, b: SceneVector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: SceneVector, b: SceneVector): SceneVector =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unitInterval = (f: number) => Math.min(1, Math.max(0, f))

const axes: Record<SceneAxis, SceneVector> = {
  X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1], '-X': [-1, 0, 0], '-Y': [0, -1, 0], '-Z': [0, 0, -1],
}
export const axisVector = (axis: SceneAxis): SceneVector => axes[axis]

export function rotate([x, y, z, w]: SceneQuaternion, a: SceneVector): SceneVector {
  const xyz: SceneVector = [x, y, z]
  const twice = multiply(cross(xyz, a), 2)
  return add(a, add(multiply(twice, w), cross(xyz, twice)))
}

function jointRotation([x, y, z, w]: SceneQuaternion, axis: SceneVector, degrees: number): SceneQuaternion {
  const half = degrees * Math.PI / 360
  const [a, b, c] = multiply(axis, Math.sin(half)), d = Math.cos(half)
  return [w * a + x * d + y * c - z * b, w * b - x * c + y * d + z * a,
    w * c + x * b - y * a + z * d, w * d - x * a - y * b - z * c]
}

export function drivesSceneNode(binding: Binding, device: Device) {
  return binding.stroke !== 0 && (
    binding.role === 'rod' && device.kind === 'cylinder' ||
    (binding.role === 'finger_l' || binding.role === 'finger_r') && device.kind === 'gripper' ||
    binding.role === 'carriage' && (device.kind === 'axis' || device.kind === 'follower') ||
    binding.role === 'belt' && device.kind === 'conveyor' ||
    binding.role === 'spin' && binding.motion === 'rotate' && (device.kind === 'labeler' || device.kind === 'cylinder' && !!device.params.cut)
  )
}

export function bindingDistance(binding: Binding, device: Device, state?: DeviceState): number {
  let value = 0
  if ((binding.role === 'rod' && state?.kind === 'cylinder') ||
      ((binding.role === 'finger_l' || binding.role === 'finger_r') && state?.kind === 'gripper')) value = state.pos
  if (binding.role === 'carriage' && (device.kind === 'axis' || device.kind === 'follower')) {
    const { min, max } = device.params
    const position = state?.kind === 'axis' || state?.kind === 'follower' ? state.x : Math.max(min, Math.min(max, 0))
    value = max > min ? binding.scale === undefined ? unitInterval((position - min) / (max - min)) : (position - min) * binding.scale : 0
  }
  if (binding.role === 'belt' && device.kind === 'conveyor' && state?.kind === 'conveyor') value = state.travel / device.params.length
  if (binding.role === 'spin' && binding.motion === 'rotate' && state?.kind === 'cylinder') value = state.turns ?? 0
  if (binding.role === 'spin' && binding.motion === 'rotate' && device.kind === 'labeler' && state?.kind === 'labeler') {
    value = state.fed / device.params.labelLength
  }
  return value * binding.stroke
}

export function bindingTransform(rest: SceneTransform, binding: Binding, device: Device, state?: DeviceState): SceneTransform {
  return moveTransform(rest,binding.axis,binding.motion,bindingDistance(binding, device, state))
}

export function moveTransform(rest:SceneTransform,direction:SceneAxis,motion:Binding['motion'],distance:number):SceneTransform {
  if (!distance) return rest
  const axis = axisVector(direction)
  if (motion === 'rotate') return { ...rest, rotation: jointRotation(rest.rotation, axis, distance) }
  return { ...rest, position: add(rest.position, multiply(rotate(rest.rotation, axis), distance)) }
}

type Basis = [SceneVector, SceneVector, SceneVector]
export interface Affine { position: SceneVector; basis: Basis }

export function localAffine(transform: SceneTransform): Affine {
  const { position, rotation, scale } = transform
  return { position, basis: [
    multiply(rotate(rotation, axes.X), scale[0]),
    multiply(rotate(rotation, axes.Y), scale[1]),
    multiply(rotate(rotation, axes.Z), scale[2]),
  ] }
}

function linear([a, b, c]: Basis, [x, y, z]: SceneVector): SceneVector {
  return [a[0] * x + b[0] * y + c[0] * z, a[1] * x + b[1] * y + c[1] * z, a[2] * x + b[2] * y + c[2] * z]
}

export function affinePoint(transform: Affine, point: SceneVector): SceneVector {
  return add(transform.position, linear(transform.basis, point))
}

export function composeAffine(parent: Affine, child: Affine): Affine {
  return { position: affinePoint(parent, child.position), basis: [
    linear(parent.basis, child.basis[0]), linear(parent.basis, child.basis[1]), linear(parent.basis, child.basis[2]),
  ] }
}
