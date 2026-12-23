import type { Value } from '../../sequence/engine.ts'
import type { CamProfile } from '../../cam/engine.ts'

export const DEFAULT_SCAN_MS = 10
export const DEFAULT_CYCLES = 10
export const DEFAULT_RUN_MS = 600_000
export const MAX_RUN_MS = 3_600_000
export const TRACE_LIMIT = 500_000
export const DEFAULT_RELEASE_AT = .3
export const PART_DEPARTURE_MS = 260

interface DeviceBase { id: string; name: string }
export interface ConveyorSite { conveyor: string; at: number; tolerance: number }
export interface Defect { attr: string; rate: number }
/** Where a cylinder pushes parts off a belt. Parts leave as rejects unless the site sorts good parts. */
export interface PushSite extends ConveyorSite { use?: 'sort' }
export interface CutSite { strip: string; carriage?: string; at: number }
export interface PartSpawn { mode?: undefined; interval: number; jitter: number; maxParts: number; defects?: Defect[] }
export interface StripSpawn { mode: 'strip'; outfeed?: string }

export interface Cylinder extends DeviceBase {
  kind: 'cylinder'; extend: string; retract?: string; extended?: string; retracted?: string
  params: {
    solenoid: 'single' | 'double'; tExtend: number; tRetract: number; stroke: number
    sensorBand?: number; reject?: PushSite; cut?: CutSite
  }
}
export interface Gripper extends DeviceBase {
  kind: 'gripper'; close: string; open?: string; closed?: string; opened?: string; part?: string
  params: {
    kind: 'jaw' | 'vacuum'; tClose: number; tOpen: number; releaseAt?: number
    pickFrom?: { device: string; at: number; tolerance: number }
    dropTo?: { device: string; at: number }
  }
}
export interface Conveyor extends DeviceBase {
  kind: 'conveyor'; run: string; reverse?: string
  params: {
    speed: number; length: number; partLength?: number; exit: 'remove' | 'stop'
    sensors: { id: string; at: number; input: string; when?: string }[]
    spawn: PartSpawn | StripSpawn | null
  }
}
export interface Axis extends DeviceBase {
  kind: 'axis'; start: string; target: string; home?: string; done: string; busy?: string; actual?: string
  params: { v: number; a: number; d: number; j: number; min: number; max: number }
}
export interface CamSnapshot { id: string; name: string; profile: CamProfile }
export type Coupling = { mode: 'gear'; ratio: number } | { mode: 'cam'; masterCycle: number; cam: CamSnapshot | null }
export interface Follower extends DeviceBase {
  kind: 'follower'; engage: string; inSync?: string; actual?: string; home?: string
  params: {
    master: { conveyor: string } | { virtual: { speed: number } }
    coupling: Coupling
    min: number; max: number; syncTol: number; v: number; a: number
  }
}
export type Signal = DeviceBase & { kind: 'signal'; input: string; params:
  /** With `release`, a manual signal is a push button that drops back after this many milliseconds. */
  { mode: 'manual'; release?: number } | { mode: 'pulse'; at: number; width: number; every: number } | { mode: 'follow'; expr: string; delay: number } }
export interface Sensor extends DeviceBase { kind: 'sensor'; input: string; params: { expr: string } }
export interface Doser extends DeviceBase {
  kind: 'doser'; valve: string; fine?: string; full?: string; amount?: string
  params: ConveyorSite & { flow: number; fineFlow?: number; fullAt: number; afterflow: number; jitter: number; attr?: string }
}
export type LabelSpeed = { follow: number } | { fixed: number }
export interface Labeler extends DeviceBase {
  kind: 'labeler'; dispense: string; gap?: string; low?: string; ready?: string
  params: { conveyor: string; at: number; labelLength: number; speed: LabelSpeed; a: number; stock: number; lowAt: number; speedTol: number }
}
export type Device = Cylinder | Gripper | Conveyor | Axis | Follower | Signal | Sensor | Doser | Labeler
export type DeviceKind = Device['kind']

export interface Interlock { id: string; name: string; never: string }
export interface QualityRule { id: string; name: string; expr: string }
export interface Fault {
  id: string; name: string; kind: 'stuck_off' | 'stuck_on' | 'slow' | 'no_move' | 'no_part' | 'never' | 'defect_rate' | 'no_label'
  target: string; factor?: number; attr?: string; rate?: number; from?: number; expect: 'alarm' | 'any'; alarmSteps?: number[]
}
export type SceneRole = 'rod' | 'body' | 'finger_l' | 'finger_r' | 'carriage' | 'belt' | 'sensor' | 'attach' | 'zone' | 'path' | 'spin'
export type SceneAxis = 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
export type SceneVector = [number, number, number]
export type SceneQuaternion = [number, number, number, number]
export interface SceneTransform { position: SceneVector; rotation: SceneQuaternion; scale: SceneVector }
export interface SceneZone {
  node: string; device: string; min: SceneVector; max: SceneVector; ignore: string[]
  chain: (SceneTransform & { id: number; name?: string })[]
}
export interface Binding {
  node: string; device: string; role: SceneRole; axis: SceneAxis
  stroke: number; motion: 'translate' | 'rotate'; scale?: number
}
export interface CameraPose { position: SceneVector; target: SceneVector }
export interface VSimScene {
  file: 'scene.glb' | null; bindings: Binding[]; camera?: CameraPose; zones?: SceneZone[]
  spatial?: import('./spatial.ts').SpatialScene
}
export interface VSim {
  name: string; description: string; sequenceId: string; scanMs: number; seed: number
  devices: Device[]; interlocks: Interlock[]; faults: Fault[]
  quality?: QualityRule[]; scene: VSimScene; updatedAt?: string
}

export type PartAttributes = Record<string, Value>
export interface Part {
  id: string; at: { device: string; s: number } | { held: string } | { free: [number, number, number] }; attrs?: PartAttributes
}
export interface PartDeparture { t: number; part: Part; device: string; action: 'reject' | 'quality' }
export interface QualityRow {
  part: string; t: number; exit: 'output' | 'reject' | 'sort'; attrs: PartAttributes; failed: string[]; falseReject?: true
}
export interface QualityReport {
  produced: number; qualified: number; rejected: number; falseRejected: number
  rules: { id: string; name: string; failures: number }[]
  attributes: Record<string, { count: number; min: number; max: number; mean: number }>
  rows: QualityRow[]; summary?: string
}
export type DeviceState =
  | { kind: 'cylinder'; pos: number; moving: boolean; dir: -1 | 0 | 1; turns?: number; syncError?: true }
  | { kind: 'gripper'; pos: number; moving: boolean; holding: string | null }
  | { kind: 'conveyor'; running: boolean; parts: number; travel: number; stock?: number }
  | { kind: 'axis'; x: number; moving: boolean; target: number; done: boolean }
  | { kind: 'follower'; x: number; v: number; engaged: boolean; synced: boolean }
  | { kind: 'doser'; flowing: boolean; amount: number }
  | { kind: 'labeler'; dispensing: boolean; left: number; v: number; fed: number; missed?: true }
  | { kind: 'signal' | 'sensor'; value: boolean }
export type StateOf<K extends DeviceKind> = Extract<DeviceState, { kind: K }> |
  (K extends 'signal' | 'sensor' ? Extract<DeviceState, { value: boolean }> : never)
export type Values = Readonly<Record<string, Value>>
export type IssueKind =
  | 'parameter' | 'reference' | 'expression' | 'sequence' | 'input_missing'
  | 'deadlock' | 'timeout' | 'output_conflict' | 'interlock' | 'axis_limit' | 'collision'
  | 'quality' | 'false_reject' | 'spill' | 'sync' | 'label_miss'
export interface CheckIssue { kind: IssueKind; level: 'error' | 'warn'; text: string; path?: string; device?: string }
export interface CheckResult { issues: CheckIssue[]; errors: number; warnings: number }
export interface Waiting { transition: string; condition: string; variables: string[] }
export interface Collision {
  nodes: [string, string]; devices: [string, string]; position: SceneVector
}
export interface RunIssue extends CheckIssue { t: number; step: string; stepNo: number; waiting?: Waiting[]; collision?: Collision; part?: string }
export interface WaitReason { variables: string[]; devices: string[]; condition: string }
interface PartEvent { t: number; type: 'part'; part: string; device: string }
export type PlacementEvent = PartEvent & ({ action: 'pick'; from: { device: string; s: number } } | { action: 'drop' })
export type TraceEvent =
  | { t: number; type: 'step'; from: string; to: string; transition: string; reason: WaitReason }
  | { t: number; type: 'io'; name: string; value: Value; previous: Value }
  | { t: number; type: 'device'; device: string; moving: boolean; startedAt?: number }
  | PlacementEvent | PartEvent & { action: 'spawn' | 'remove' | 'reject' | 'label' }
  | { t: number; type: 'issue'; issue: RunIssue }
export interface Keyframe {
  t: number; states: Record<string, DeviceState>; parts: Part[]; collisions?: Collision[]; departures?: PartDeparture[]
  readings?: import('./spatial.ts').Reading[]
  rigid?: import('./rigid.ts').BodyPose[]
}
export interface ScenePlacement { event: PlacementEvent; frame: Keyframe }
export interface Trace { events: TraceEvent[]; keyframes: Keyframe[]; dropped: number }
export type StopReason = 'cycles' | 'duration' | 'stopped' | 'deadlock' | 'fault' | 'alarm'
export interface RunOptions { cycles?: number; maxMs?: number; fault?: Fault; traceLimit?: number
  /** Someone can operate the manual signals, so waiting for one is not a deadlock. */
  attended?: boolean }
export interface ManualWait { id: string; name: string }
export interface RunStatus extends Keyframe {
  step: string; stepNo: number; stepTime: number; scans: number; cycles: number; values: Values
  issues: RunIssue[]; stop: StopReason | null; faultName: string | null; waiting: Waiting[]; dropped: number
  /** Set while an attended run stands still for manual signals. */
  operator?: ManualWait[]
}
export interface Coverage { steps: string[]; transitions: string[]; missedSteps: string[]; missedTransitions: string[] }
export interface RunResult {
  status: RunStatus; trace: Trace; initialValues: Values; cycleTimes: number[]; coverage: Coverage; collided?: boolean
  /** The program has rules but no transitions: it is judged by its whole run, not by cycles. */
  continuous?: boolean; quality?: QualityReport
}

export const deviceNames: Record<DeviceKind, string> = {
  cylinder: '气缸', gripper: '夹爪 / 吸盘', conveyor: '输送带', axis: '定位轴', follower: '跟随轴',
  signal: '外部信号', sensor: '虚拟传感器', doser: '计量 / 灌装阀', labeler: '贴标头',
}
export const issueNames: Record<IssueKind, string> = {
  parameter: '参数不合理', reference: '引用错误', expression: '表达式错误', sequence: '逻辑检查', input_missing: '输入无来源',
  deadlock: '死锁', timeout: '步超时', output_conflict: '输出冲突', interlock: '互锁违反', axis_limit: '轴目标超限', collision: '干涉',
  quality: '质量超差', false_reject: '误剔除', spill: '灌装溢料', sync: '追剪失步', label_miss: '空出标',
}
export const faultNames: Record<Fault['kind'], string> = {
  stuck_off: '输入常断', stuck_on: '输入常通', slow: '设备变慢', no_move: '设备卡死', no_part: '输送带不来料', never: '外部信号缺失',
  defect_rate: '来料不良率变化', no_label: '标签用完',
}
export const stopNames: Record<StopReason, string> = {
  cycles: '达到循环数', duration: '达到仿真时限', stopped: '已停止', deadlock: '死锁', fault: '步序超时', alarm: '进入报警步',
}
export const keyOf = (key: string) => key.trim().toLowerCase()
export const partSpawn = (spawn: Conveyor['params']['spawn']): PartSpawn | undefined =>
  spawn && spawn.mode !== 'strip' ? spawn : undefined
export const isViolation = (kind: IssueKind) => ['interlock', 'output_conflict', 'axis_limit', 'collision', 'quality', 'spill', 'sync', 'label_miss'].includes(kind)
export const signalIsMotion = (state: DeviceState) => 'moving' in state ? state.moving : state.kind === 'conveyor' ? state.running :
  state.kind === 'follower' || state.kind === 'labeler' ? state.v !== 0 : state.kind === 'doser' && state.flowing
export const sensorFields: Record<DeviceKind, readonly string[]> = {
  cylinder: ['pos', 'moving', 'dir'], gripper: ['pos', 'moving', 'holding'], conveyor: ['running', 'parts', 'travel'],
  axis: ['x', 'moving', 'target', 'done'], follower: ['x', 'v', 'engaged', 'synced'],
  signal: ['value'], sensor: ['value'], doser: ['flowing', 'amount'],
  labeler: ['dispensing', 'left', 'v'],
}
