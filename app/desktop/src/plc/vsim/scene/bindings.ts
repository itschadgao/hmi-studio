import { ports } from '../kernel/config.ts'
import {
  keyOf, type Binding, type Device, type DeviceKind, type Fault, type Interlock, type RunIssue, type SceneAxis, type SceneRole,
} from '../kernel/model.ts'

export const axes: SceneAxis[] = ['X', 'Y', 'Z', '-X', '-Y', '-Z']
export const roles: Record<SceneRole, string> = {
  rod: '活塞杆', body: '机身', finger_l: '左夹指', finger_r: '右夹指', carriage: '滑台',
  belt: '输送带', sensor: '传感器', attach: '夹持挂点', zone: '干涉区域', path: '输送路径点', spin: '旋转',
}
export const pathOrder = (name: string) => Number(/(\d+)$/.exec(name)?.[1] ?? Infinity)
export const movingRoles = new Set<SceneRole>(['rod', 'finger_l', 'finger_r', 'carriage', 'spin'])

export function inferKind(bindings: readonly Binding[]): DeviceKind | undefined {
  const duties = new Set(bindings.map(binding => binding.role))
  if (duties.has('rod')) return 'cylinder'
  if (duties.has('spin')) return 'labeler'
  if (duties.has('finger_l') || duties.has('finger_r') || duties.has('attach')) return 'gripper'
  if (duties.has('carriage')) return 'axis'
  if (duties.has('belt') || duties.has('path')) return 'conveyor'
  if (duties.has('body')) return 'cylinder'
  if (duties.has('sensor')) return 'sensor'
}

const required: Partial<Record<DeviceKind, SceneRole>> = { cylinder: 'rod', axis: 'carriage', follower: 'carriage', gripper: 'attach', conveyor: 'path' }
const roleKind: Partial<Record<SceneRole, DeviceKind>> = {
  rod: 'cylinder', carriage: 'axis', finger_l: 'gripper', finger_r: 'gripper', attach: 'gripper', path: 'conveyor', belt: 'conveyor',
}

export function bindingProblems(device: Device, bindings: Binding[]): string[] {
  const issues: string[] = []
  const role = required[device.kind]
  if (role && bindings.length && !bindings.some(binding => binding.role === role)) issues.push('缺少' + roles[role])
  const paths = bindings.filter(binding => binding.role === 'path').map(binding => pathOrder(binding.node)).sort((a, b) => a - b)
  if (paths.length && (paths.length < 2 || paths.some((n, i) => n !== i))) issues.push('路径至少需要两个从 000 连续编号的节点')
  if (bindings.filter(binding => binding.role === 'attach').length > 1) issues.push('同一设备应只绑定一个挂点')
  for (const binding of bindings) {
    const kind = roleKind[binding.role]
    if (kind && kind !== device.kind && !(binding.role === 'carriage' && device.kind === 'follower')) {
      issues.push(binding.node + ' · ' + roles[binding.role] + '与设备类型不符')
    }
    if (binding.role === 'spin' && (binding.motion !== 'rotate' || !(device.kind === 'labeler' || device.kind === 'cylinder' && device.params.cut))) {
      issues.push(binding.node + ' · 旋转须绑定切断气缸或贴标头，并选择旋转运动')
    }
  }
  return issues
}

/** Conveyors whose workpieces have no track to ride on in the scene. */
export const beltsWithoutTrack = (devices: Device[], shown: (device: Device) => boolean) =>
  devices.filter(d => d.kind === 'conveyor' && !shown(d)).map(d => d.name)

export function sensorInput(device: Device, node: string): string | undefined {
  const inputs = device.kind === 'conveyor'
    ? device.params.sensors.map(s => ({ name: s.input, label: s.id }))
    : ports(device).filter(p => p.dir === 'write' && p.name)
      .map(p => ({ name: p.name!, label: p.path }))
  const name = keyOf(node)
  const suffix = name.split('_sensor_').at(-1) ?? ''
  return inputs.find(p => keyOf(p.name) === name || keyOf(p.name) === suffix || keyOf(p.label) === suffix)?.name
    ?? (inputs.length === 1 ? inputs[0]?.name : undefined)
}

export function issueDevice(issue: RunIssue, devices: Device[], bindings: Binding[], interlocks: Interlock[], fault?: Fault) {
  const bound = new Set(bindings.map(b => keyOf(b.device)))
  const candidates = devices.filter(d => bound.has(keyOf(d.id)))
  const direct = candidates.find(d => keyOf(d.id) === keyOf(issue.device ?? ''))
  if (direct) return direct
  const fromInput = (names: string[]) => {
    const refs = new Set(names.map(keyOf))
    return candidates.find(d => ports(d).some(p => p.dir === 'write' && !!p.name && refs.has(keyOf(p.name))))
  }
  const waiting = issue.waiting?.flatMap(w => w.variables) ?? []
  if (fault && waiting.some(name => keyOf(name) === keyOf(fault.target))) {
    const failed = fromInput([fault.target])
    if (failed) return failed
  }
  const affected = fromInput(waiting)
  if (affected) return affected
  if (issue.kind === 'interlock' || issue.kind === 'output_conflict') {
    const rule = interlocks.find(item => item.name === issue.text)
    const ids = new Set([...(rule?.never.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\./g) ?? [])].map(match => keyOf(match[1]!)))
    const linked = candidates.find(d => ids.has(keyOf(d.id)))
    if (linked) return linked
  }
  if (fault && ['timeout', 'deadlock'].includes(issue.kind)) {
    return candidates.find(d => keyOf(d.id) === keyOf(fault.target)) ?? fromInput([fault.target])
  }
}
