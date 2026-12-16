import type { Cylinder, Device, DeviceState } from '../plc/vsim/kernel/model.ts'
import { expiryMs, type Frame, type Reading, type Signal } from './source.ts'

export type DriveKind = 'position' | 'command' | 'switch'

type Pose = { state: DeviceState | null; kind: DriveKind; value: number | boolean | null; unit: string;
  warning: string; held: boolean; feedback: Record<string, boolean> }
type Choice = { kind: DriveKind; label: string; unit: string }
type Sample = { frame: Frame; timeMs: number; value: number | boolean }
type Read = { sample: Sample | null; warning: string }
type Command = Sample & { value: boolean }
type Range = { lo: number; hi: number; basis: Frame }
type Known = { pos: number; dir: -1 | 0 | 1; basis: Frame }
type CommandHistory = { range: Range; known: Known | null; held: Known | null; warning: string }

const FORECAST = '等待连续命令确认气缸端点。'
const EPS = 1e-10
const number = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const stamp = (t: number) => Number.isSafeInteger(t) && t >= 0
const positive = (n: number) => number(n) && n > 0
const ordered = (frame: Frame) => Number.isSafeInteger(frame.seq) && frame.seq >= 1 && stamp(frame.timeMs)
const unitOf = (value: string) => value.trim().replace(/％/g, '%')

function choice(device: Device, signal: Signal): Choice | undefined {
  const unit = unitOf(signal.unit)
  if (signal.type === 'bool') {
    if (device.kind === 'sensor' || device.kind === 'signal') return { kind: 'switch', label: '实测开关', unit: '' }
    if (device.kind === 'cylinder' && device.params.solenoid === 'single') {
      return { kind: 'command', label: '单电控命令推演', unit: 'mm' }
    }
  } else {
    if (device.kind === 'cylinder' && (unit === 'mm' || unit === '%')) {
      return { kind: 'position', label: unit === '%' ? '实测行程比例' : '实测行程', unit: 'mm' }
    }
    if (device.kind === 'gripper' && unit === '%') return { kind: 'position', label: '实测闭合比例', unit: '%' }
    if ((device.kind === 'axis' || device.kind === 'follower') && unit === 'mm') {
      return { kind: 'position', label: '实测轴位置', unit: 'mm' }
    }
    if (device.kind === 'conveyor' && unit === 'mm') return { kind: 'position', label: '实测累计位移', unit: 'mm' }
  }
  return undefined
}

export function driveOptions(device: Device, signals: readonly Signal[]): { key: string; kind: DriveKind; label: string }[] {
  return signals.flatMap(signal => {
    const compatible = choice(device, signal)
    return compatible ? [{ key: signal.key, kind: compatible.kind,
      label: `${signal.name && signal.name !== signal.key ? `${signal.name} · ` : ''}${signal.key} · ${compatible.label}` }] : []
  })
}

function readAt(frame: Frame, signal: Signal, ageMs: number): Read {
  const point: Reading | undefined = Object.hasOwn(frame.values, signal.key) ? frame.values[signal.key] : undefined
  if (!ordered(frame)) return { sample: null, warning: '采样帧序号或时间无效。' }
  if (!point) return { sample: null, warning: '该帧缺少映射信号。' }
  if (point.q === 'stale' || frame.timeMs - point.timeMs > ageMs) return { sample: null, warning: '映射信号已过期。' }
  const value = point.value
  const typed = signal.type === 'bool' ? typeof value === 'boolean' : number(value)
    && (signal.type !== 'int' || Number.isSafeInteger(value))
  if (point.q !== 'good' || !typed) return { sample: null, warning: '映射信号的质量或数值无效。' }
  if (!stamp(point.timeMs) || point.timeMs > frame.timeMs) return { sample: null, warning: '映射信号的采样时间无效。' }
  return { sample: { frame, timeMs: point.timeMs, value: value as number | boolean }, warning: '' }
}

function clockIssue(previous: Frame, current: Frame, periodMs: number) {
  if (!ordered(previous) || !ordered(current) || current.seq <= previous.seq || current.timeMs <= previous.timeMs) {
    return '采样帧重复或时间回退。'
  }
  if (current.seq !== previous.seq + 1 || current.timeMs - previous.timeMs > periodMs * 3) return '采样帧有时间或序号缺口。'
  return ''
}

function pointIssue(previous: Sample, current: Sample) {
  if (current.timeMs < previous.timeMs) return '映射信号的采样时间回退。'
  if (current.timeMs === previous.timeMs && current.value !== previous.value) return '同一采样时刻的信号值冲突。'
  return ''
}

function feedback(...signals: [string | undefined, boolean][]) {
  return Object.fromEntries(signals.flatMap(([key, value]) => key ? [[key, value]] : [])) as Record<string, boolean>
}

function fromState(device: Device, selected: Choice, state: DeviceState, value: number | boolean, warning = '', held = false): Pose {
  let tags: Record<string, boolean> = {}
  if (device.kind === 'cylinder' && state.kind === 'cylinder') {
    const band = device.params.sensorBand ?? .02
    tags = feedback([device.retracted, state.pos <= band], [device.extended, state.pos >= 1 - band])
  } else if (device.kind === 'gripper' && state.kind === 'gripper') {
    tags = feedback([device.opened, state.pos === 0], [device.closed, state.pos === 1])
  } else if ((device.kind === 'signal' || device.kind === 'sensor') && (state.kind === 'signal' || state.kind === 'sensor')) {
    tags = feedback([device.input, state.value])
  }
  return { state, kind: selected.kind, value, unit: selected.unit, warning, held, feedback: tags }
}

function none(selected: Pick<Choice, 'kind' | 'unit'>, warning: string): Pose {
  return { state: null, kind: selected.kind, value: null, unit: selected.unit, warning, held: false, feedback: {} }
}

function directState(device: Device, signal: Signal, selected: Choice, sample: Sample) {
  const value = sample.value
  if (typeof value === 'boolean') {
    return (device.kind === 'signal' || device.kind === 'sensor')
      ? fromState(device, selected, { kind: device.kind, value }, value) : null
  }
  if (device.kind === 'cylinder') {
    const stroke = device.params.stroke
    const percent = unitOf(signal.unit) === '%'
    const pos = percent ? value / 100 : value / stroke
    if (pos < 0 || pos > 1) return null
    return fromState(device, selected, { kind: 'cylinder', pos, dir: 0, moving: false }, percent ? pos * stroke : value)
  }
  if (device.kind === 'gripper') {
    return value >= 0 && value <= 100
      ? fromState(device, selected, { kind: 'gripper', pos: value / 100, moving: false, holding: null }, value) : null
  }
  if (device.kind === 'axis' || device.kind === 'follower') {
    if (value < device.params.min || value > device.params.max) return null
    // A measured position cannot establish motion, an external target, or synchronization.
    const state: DeviceState = device.kind === 'axis' ? { kind: 'axis', x: value, target: value, moving: false, done: false }
      : { kind: 'follower', x: value, v: 0, engaged: false, synced: false }
    return fromState(device, selected, state, value)
  }
  if (device.kind === 'conveyor' && Number.isFinite(value / device.params.length)) {
    return fromState(device, selected, { kind: 'conveyor', travel: value, parts: 0, running: false }, value)
  }
  return null
}

function parameters(device: Device, kind: DriveKind) {
  if (device.kind === 'cylinder') {
    const { stroke, tExtend, tRetract, sensorBand = .02 } = device.params
    return positive(stroke) && number(sensorBand) && sensorBand >= 0 && sensorBand < .5
      && (kind !== 'command' || positive(tExtend) && positive(tRetract))
  }
  if (device.kind === 'axis' || device.kind === 'follower') {
    const { min, max } = device.params
    return number(min) && number(max) && max > min && number(max - min)
  }
  if (device.kind === 'conveyor') return positive(device.params.length)
  return true
}

function inWindow(frames: readonly Frame[], index: number, basis: Frame) {
  let low = 0, high = index
  while (low <= high) {
    const middle = Math.floor((low + high) / 2), row = frames[middle]!
    if (row === basis) return true
    if (row.seq < basis.seq) low = middle + 1
    else if (row.seq > basis.seq) high = middle - 1
    else return false
  }
  return false
}

const directCache = new WeakMap<Device, {
  key: string; start: Frame; end: Frame; index: number; sample: Sample | null; pose: Pose | null; result: Pose
}>()
const copyPose = (pose: Pose): Pose => ({ ...pose, state: pose.state && { ...pose.state }, feedback: { ...pose.feedback } })

function followDirect(device: Device, signal: Signal, frames: readonly Frame[], index: number, periodMs: number, picked: Choice) {
  const key = JSON.stringify([signal.key, signal.type, signal.unit, periodMs, device])
  const cached = directCache.get(device)
  const start = frames[0]!, end = frames[index]!
  if (cached?.key === key && cached.start === start && cached.end === end && cached.index === index) return copyPose(cached.result)
  const age = expiryMs(periodMs)
  let first = 0, last = null as Sample | null, saved = null as Pose | null, warning = ''
  if (cached?.key === key && cached.end === frames[index - 1]
      && (cached.start === start || start.seq > cached.start.seq && start.timeMs > cached.start.timeMs)
      && (!cached.sample || inWindow(frames, index, cached.sample.frame))) {
    first = index
    last = cached.sample
    saved = cached.pose
  }

  for (let i = first; i <= index; i++) {
    const frame = frames[i]!, previous = frames[i - 1]
    const { sample, warning: problem } = readAt(frame, signal, age)
    warning = problem
    if (!sample) continue
    const timing = previous ? clockIssue(previous, frame, periodMs) : ''
    if (previous && timing && (frame.timeMs <= previous.timeMs || frame.seq <= previous.seq || sample.timeMs <= previous.timeMs)) {
      warning = timing
      continue
    }
    warning = last ? pointIssue(last, sample) : ''
    if (warning) continue
    const pose = directState(device, signal, picked, sample)
    if (!pose) { warning = '实测值超出设备配置范围。'; continue }
    last = sample
    saved = pose
    if (timing) saved = { ...pose, warning: timing + '已采用新的实测值。' }
  }
  const result = saved ? warning ? { ...saved, held: true, warning: warning + '保持最后有效画面。' } : saved : none(picked, warning)
  directCache.set(device, { key, start, end, index, sample: last, pose: saved, result })
  return copyPose(result)
}

function saturate(value: number) { return value >= 1 - EPS ? 1 : value <= EPS ? 0 : value }

function increment(device: Cylinder, cmd: Command, through: Frame) {
  const duration = device.params[cmd.value ? 'tExtend' : 'tRetract']
  return (cmd.value ? 1 : -1) * Math.min(1, (through.timeMs - cmd.frame.timeMs) / duration)
}

function commandAt(frame: Frame, signal: Signal, age: number) {
  const result = readAt(frame, signal, age)
  return { ...result, sample: result.sample as Command | null }
}

function unknown(basis: Frame): Range { return { lo: 0, hi: 1, basis } }

function exact(range: Range, direction: number): Known | null {
  if (range.hi - range.lo > EPS) return null
  const pos = saturate((range.lo + range.hi) / 2)
  const dir = direction > 0 && pos < 1 ? 1 : direction < 0 && pos > 0 ? -1 : 0
  return { pos, dir, basis: range.basis }
}

function seekCommand(device: Cylinder, signal: Signal, frames: readonly Frame[], index: number, periodMs: number, age: number): CommandHistory {
  let end = index, tail: Range | undefined, warning = ''
  while (end >= 0) {
    const finish = frames[end]!
    const current = commandAt(finish, signal, age)
    if (!current.sample) {
      tail ??= unknown(finish)
      warning ||= current.warning
      end--
      continue
    }
    let right = current.sample, leftIndex = end - 1
    let shift = 0, floor = 0, ceiling = 1, direction = 0
    let range = unknown(finish)
    while (leftIndex >= 0) {
      const frame = frames[leftIndex]!, left = commandAt(frame, signal, age)
      const problem = clockIssue(frame, right.frame, periodMs) || left.warning || (left.sample ? pointIssue(left.sample, right) : '')
      if (problem || !left.sample) {
        warning ||= problem
        break
      }
      const delta = increment(device, left.sample, right.frame)
      if (leftIndex === end - 1) direction = delta
      // Compose the saturated position shifts backwards. Once both initial extremes
      // reach the same position, earlier frames cannot change the selected pose.
      const bound = (v: number) => Math.min(ceiling, Math.max(floor, v))
      const nextFloor = bound(shift), nextCeiling = bound(1 + shift)
      shift += delta
      floor = nextFloor
      ceiling = nextCeiling
      range = { lo: saturate(bound(shift)), hi: saturate(bound(1 + shift)), basis: frame }
      const known = exact(range, direction)
      if (known) return tail ? { range: tail, known: null, held: known, warning }
        : { range, known, held: known, warning: '' }
      right = left.sample
      leftIndex--
    }
    tail ??= range
    end = leftIndex
  }
  return { range: tail ?? unknown(frames[index]!), known: null, held: null, warning: warning || FORECAST }
}

const commandCache = new WeakMap<Cylinder, { key: string; start: Frame; end: Frame; index: number; history: CommandHistory }>()

function followCommand(device: Cylinder, signal: Signal, frames: readonly Frame[], index: number, periodMs: number, selected: Choice) {
  const key = JSON.stringify([signal.key, periodMs, device.params])
  const start = frames[0]!, end = frames[index]!, age = expiryMs(periodMs)
  const cached = commandCache.get(device)
  let history = cached?.key === key && cached.start === start && cached.end === end && cached.index === index
    ? cached.history : undefined
  if (!history && cached?.key === key && cached.end === frames[index - 1]
      && (cached.start === start || start.seq > cached.start.seq && start.timeMs > cached.start.timeMs)) {
    const before = commandAt(cached.end, signal, age), after = commandAt(end, signal, age)
    const { range, held } = cached.history
    const warning = after.warning || before.warning || clockIssue(cached.end, end, periodMs)
      || (before.sample && after.sample ? pointIssue(before.sample, after.sample) : '')
    if (!held || inWindow(frames, index, held.basis)) {
      if (warning || !before.sample || !after.sample) history = { range: unknown(end), known: null, held, warning }
      else {
        const delta = increment(device, before.sample, end)
        const updated = { lo: saturate(range.lo + delta), hi: saturate(range.hi + delta), basis: range.basis }
        const known = exact(updated, delta)
        // A discarded prefix can only have made an unknown range narrower. If it
        // now looks resolved, recheck that the proof is still inside this window.
        if (!known || inWindow(frames, index, known.basis)) history = { range: updated, known, held: known ?? held, warning: known ? '' : FORECAST }
      }
    }
  }
  history ??= seekCommand(device, signal, frames, index, periodMs, age)
  commandCache.set(device, { key, start, end, index, history })
  const result = history.known ?? history.held
  if (!result) return none(selected, history.warning || FORECAST)
  const held = !history.known
  const dir = held ? 0 : result.dir
  return fromState(device, selected, { kind: 'cylinder', pos: result.pos, moving: dir !== 0, dir },
    result.pos * device.params.stroke, held ? `${history.warning || FORECAST} 保持最后可信画面，等待重新同步。` : '', held)
}

export function driveAt(device: Device, signal: Signal, frames: readonly Frame[], index: number, periodMs: number): Pose {
  const selected = choice(device, signal)
  if (!selected) return none({ kind: 'position', unit: '' }, '信号类型或单位与设备驱动方式不匹配。')
  if (!parameters(device, selected.kind)) return none(selected, '设备行程、限位或动作参数无效。')
  if (!Number.isSafeInteger(periodMs) || periodMs < 1 || periodMs > 60000) return none(selected, '标称采样周期无效。')
  if (!Number.isSafeInteger(index) || index < 0 || index >= frames.length) return none(selected, '此位置没有可用采样帧。')
  if (selected.kind === 'command' && device.kind === 'cylinder') return followCommand(device, signal, frames, index, periodMs, selected)
  return followDirect(device, signal, frames, index, periodMs, selected)
}
