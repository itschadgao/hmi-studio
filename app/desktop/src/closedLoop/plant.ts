import { identifiers, type Sequence, type Value, type VarType } from '../plc/sequence/engine.ts'
import { compileCollisions } from '../plc/vsim/kernel/collisions.ts'
import { compileVSim, ports } from '../plc/vsim/kernel/config.ts'
import { Machines } from '../plc/vsim/kernel/devices.ts'
import { test } from '../plc/vsim/kernel/expressions.ts'
import { issueNames, keyOf, type Fault, type RunIssue, type VSim } from '../plc/vsim/kernel/model.ts'
import { controlsFor, RigidWorld } from '../plc/vsim/kernel/physics.ts'
import type { BodyPose } from '../plc/vsim/kernel/rigid.ts'
import { compileSpace, type Reading, type SpatialScene, type Station } from '../plc/vsim/kernel/spatial.ts'
import type { SceneFrame } from '../plc/vsim/scene/types.ts'

export interface PlantPort {
  port: string
  type: 'bool' | 'int' | 'real'
  unit: string
  direction: 'command' | 'feedback'
  name: string
  /** Written by a manual signal such as a push button. An external program normally supplies it. */
  manual?: true
}

export interface PlantFrame {
  frame: SceneFrame
  feedback: Record<string, Value>
  issues: string[]
}

const wireTypes: Record<VarType, PlantPort['type']> = { Bool: 'bool', Int: 'int', DInt: 'int', Real: 'real', Time: 'int' }

function probeUnit(probe: Station, spatial: SpatialScene) {
  if (probe.kind === 'weight') return 'kg'
  if (probe.kind !== 'encoder') return 'mm'
  if (probe.measure === 'pulses') return '脉冲'
  const rotary = spatial.targets.some(target => target.id === probe.target && target.motion === 'rotate')
  return (rotary ? '°' : 'mm') + (probe.measure === 'speed' ? '/s' : '')
}

function preparePlant(config: VSim, sequence: Sequence, allowPhysics: boolean) {
  if (!allowPhysics && config.scene.spatial?.physics) throw new Error('隔离闭环暂不支持刚体物理场景')
  const checks = compileVSim(config, sequence)
  const invalid = checks.issues.find(issue => issue.level === 'error')
  if (invalid) throw new Error(invalid.text)

  const variables = new Map(sequence.variables.map(variable => [keyOf(variable.name), variable]))
  const catalog = new Map<string, PlantPort>()
  function add(name: string, direction: PlantPort['direction'], unit: string, manual = false) {
    const key = keyOf(name), variable = variables.get(key)
    if (!variable || variable.dir !== (direction === 'command' ? 'output' : 'input'))
      throw new Error('隔离闭环端口“' + name + '”须是逻辑' + (direction === 'command' ? '输出' : '输入'))
    if (variable.name.length > 96) throw new Error('隔离闭环端口名最长 96 字符')
    const old = catalog.get(key)
    if (unit && old?.unit && old.unit !== unit) throw new Error('端口“' + variable.name + '”绑定了多个不同单位')
    catalog.set(key, { port: variable.name, name: variable.name, type: wireTypes[variable.type], unit: unit || old?.unit || '', direction,
      ...(manual ? { manual } : {}) })
  }

  for (const device of config.devices) {
    for (const port of ports(device)) {
      if (!keyOf(port.name ?? '')) continue
      if (device.kind === 'cylinder' && port.path === 'retract' && device.params.solenoid === 'single') continue
      const linear = (device.kind === 'axis' || device.kind === 'follower') && ['target', 'actual'].includes(port.path)
      add(port.name!, port.dir === 'read' ? 'command' : 'feedback', linear ? 'mm' : '',
        device.kind === 'signal' && device.params.mode === 'manual')
    }
  }
  const spatial = config.scene.spatial
  for (const probe of spatial?.probes ?? []) {
    if (keyOf(probe.input)) add(probe.input, 'feedback', '')
    if (keyOf(probe.analog)) {
      // A configured spatial override changes the source and engineering unit of this input.
      if (probe.replace) catalog.delete(keyOf(probe.analog))
      add(probe.analog, 'feedback', probeUnit(probe, spatial!))
    }
  }
  function addExpressionPorts(label: string, refs: Iterable<string>, feedback: boolean) {
    let readsCommand = false, readsPlant = false
    for (const ref of refs) {
      const key = keyOf(ref)
      if (key.includes('.')) { readsPlant = true; continue }
      const dir = variables.get(key)?.dir
      if (dir === 'output') {
        const unit = variables.get(key)?.type === 'Time' ? 'ms' : ''
        add(ref, 'command', unit)
        readsCommand = true
      } else if (dir === 'input' && catalog.get(key)?.direction === 'feedback') readsPlant = true
      else throw new Error(label + '引用了外部闭环无来源的变量“' + ref + '”')
    }
    if (feedback && readsCommand && !readsPlant) throw new Error(label + '须从机构状态或传感器取反馈')
  }
  for (const [device, expr] of checks.expressions) addExpressionPorts(device.name, identifiers(expr), true)
  for (const lock of checks.interlocks) addExpressionPorts(lock.name, identifiers(lock.expr), false)
  if (!catalog.size) throw new Error('还没有可绑定的设备信号，请先添加设备并选择它的输入输出')
  return { checks, catalog: sequence.variables.flatMap(variable => catalog.get(keyOf(variable.name)) ?? []) }
}

/** Preserve the sequence spelling and order in the wire catalog. */
export function plantPorts(config: VSim, sequence: Sequence, allowPhysics = false): PlantPort[] {
  return preparePlant(config, sequence, allowPhysics).catalog
}

function isValue(port: PlantPort, value: unknown): value is Value {
  if (port.type === 'bool') return typeof value === 'boolean'
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  return port.type === 'real' || Number.isSafeInteger(value)
}

export function createPlant(config: VSim, sequence: Sequence, periodMs: number, faultId?: string, allowPhysics = false) {
  if (![10, 20, 50, 100].includes(periodMs)) throw new Error('交换周期须为 10、20、50 或 100 ms')
  config = structuredClone(config)
  const { checks, catalog } = preparePlant(config, sequence, allowPhysics)
  const commands = catalog.filter(port => port.direction === 'command')
  const feedbackPorts = catalog.filter(port => port.direction === 'feedback')
  function configuredFault(id: string | undefined) {
    if (id === undefined) return undefined
    const fault = config.faults.find(item => item.id === id)
    if (!fault) throw new Error('找不到要注入的故障')
    if (['stuck_off', 'stuck_on', 'never'].includes(fault.kind)) {
      const target = keyOf(fault.target)
      if (!feedbackPorts.some(port => keyOf(port.port) === target) &&
        !(fault.kind === 'never' && config.devices.some(device => device.kind === 'signal' && keyOf(device.id) === target)))
        throw new Error('所选故障未关联可交换的模型反馈')
    }
    return fault
  }
  let selectedFault = configuredFault(faultId)
  const layout = config.scene.spatial
  const physics = layout?.physics
  const machines = new Machines(config.devices, config.seed, checks, new Set(physics?.grips.map(grip => keyOf(grip.device))))
  const readDevice = (id: string) => machines.state(id)
  const spatial = layout && compileSpace(layout, config.scene.bindings, config.devices)
  const collisions = compileCollisions(config.scene, config.devices)
  const names = new Map(config.devices.map(device => [keyOf(device.id), device.name]))
  let faultAt = selectedFault ? selectedFault.from ?? 0 : Infinity
  const activeFault = (t: number) => t >= faultAt ? selectedFault : undefined
  const values: Record<string, Value> = Object.create(null)
  for (const port of catalog) values[keyOf(port.port)] = port.type === 'bool' ? false : 0
  let t = 0, unavailable = false
  const controls = layout && physics && controlsFor(layout.links, physics, config.scene.bindings, config.devices)
  const world = physics && controls ? new RigidWorld(physics, controls(readDevice)) : undefined
  let rigid: BodyPose[] | undefined, readings: Reading[] = []
  let activeCollisions: NonNullable<SceneFrame['collisions']> = []
  const sampleScene = () => {
    readings = spatial?.sample(t, readDevice, machines.workpieces(), rigid) ?? []
    activeCollisions = collisions?.(readDevice, rigid).active ?? []
  }
  const dispose = () => {
    unavailable = true
    world?.dispose()
  }
  const issues = new Set<string>()
  const collisionIssues = () => {
    for (const hit of activeCollisions)
      issues.add(hit.devices.map(id => names.get(keyOf(id)) ?? id).join('与') + '的干涉区域重叠')
  }
  const readIO = (fault?: Fault) => {
    machines.inputs(values, t, 0, fault, readings)
    const read = machines.reader(values, 0)
    for (const lock of checks.interlocks) {
      if (test(lock.expr, read)) issues.add(issueNames[lock.outputs ? 'output_conflict' : 'interlock'] + '：' + lock.name)
    }
    collisionIssues()
  }
  const capture = (): PlantFrame => {
    const feedback = Object.fromEntries(feedbackPorts.map(port => {
      const value = values[keyOf(port.port)]
      if (!isValue(port, value)) throw new Error('模型反馈“' + port.port + '”的类型或数值无效')
      return [port.port, value]
    }))
    return { frame: { ...machines.snapshot(t), step: '', cycles: 0, values: { ...values }, readings, collisions: activeCollisions,
      ...(rigid ? { rigid } : {}) },
      feedback, issues: [...issues] }
  }
  let current: PlantFrame
  try {
    rigid = world?.snapshot()
    sampleScene()
    readIO(activeFault(0))
    current = capture()
  } catch (error) {
    dispose()
    throw error
  }
  const problem = (kind: RunIssue['kind'], detail: string, device: string, _key: string, part?: string): RunIssue => {
    issues.add(issueNames[kind] + '：' + detail)
    return { kind, text: detail, level: kind === 'false_reject' ? 'warn' : 'error', t, step: '', stepNo: 0, device,
      ...(part ? { part } : {}) }
  }
  const commandNames = new Set(commands.map(port => port.port))
  return {
    dispose,
    snapshot: (): PlantFrame => structuredClone(current),
    setFault(id?: string): PlantFrame {
      if (unavailable) throw new Error('模型计算已中止，须重新启动')
      const next = configuredFault(id)
      if (next !== selectedFault) {
        const previous = activeFault(t)
        selectedFault = next
        faultAt = next ? t + (next.from ?? 0) : Infinity
        const active = activeFault(t)
        if (active !== previous) {
          // Refresh feedback at the current position without advancing or resampling the plant.
          issues.clear()
          readIO(active)
          current = capture()
        }
      }
      return structuredClone(current)
    },
    step(input: Record<string, Value>): PlantFrame {
      if (unavailable) throw new Error('模型计算已中止，须重新启动')
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('软 PLC 未返回完整命令')
      for (const name of Object.keys(input))
        if (!commandNames.has(name)) throw new Error('收到未发布的命令“' + name + '”')
      for (const port of commands) {
        if (!Object.hasOwn(input, port.port)) throw new Error('缺少命令“' + port.port + '”')
        if (!isValue(port, input[port.port])) throw new Error('命令“' + port.port + '”的类型或数值无效')
      }
      for (const port of commands) values[keyOf(port.port)] = input[port.port]!
      issues.clear()
      const next = t + periodMs
      try {
        while (t < next) {
          const begin = t
          // Split at a timed fault so only subsequent motion uses the altered parameters.
          t = Math.min(next, t + config.scanMs, t < faultAt ? faultAt : Infinity)
          machines.advance(values, t, t - begin, activeFault(begin), () => {}, problem)
          if (world && controls && physics) {
            rigid = world.advance(t - begin, controls(readDevice))
            for (const grip of physics.grips) machines.setHeld(grip.device, world.holding(grip.id))
          }
          sampleScene()
          readIO(activeFault(t))
        }
        current = capture()
        return structuredClone(current)
      } catch (error) {
        dispose()
        throw error
      }
    },
  }
}

export interface PlantTrial {
  passed: boolean
  cycles: number
  elapsedMs: number
  message: string
  checks: { name: string; passed: boolean; detail: string }[]
}

/** Scan the sample external controller against the exact plant used by the exchange. */
export function runTrial(config: VSim, sequence: Sequence, periodMs: number, faultId?: string): PlantTrial {
  let current: PlantFrame | undefined, cycles = 0
  const result = (message: string, checks: PlantTrial['checks']): PlantTrial =>
    ({ passed: checks.every(check => check.passed), cycles, elapsedMs: current?.frame.t ?? 0, message, checks })
  try {
    const plant = createPlant(config, sequence, periodMs, faultId)
    current = plant.snapshot()
    const catalog = plantPorts(config, sequence)
    const commandPorts = catalog.filter(port => port.direction === 'command')
    const feedbackPorts = new Map(catalog.filter(port => port.direction === 'feedback').map(port => [keyOf(port.port), port.port]))
    const cylinder = config.devices.find(device => device.kind === 'cylinder' && device.params.solenoid === 'single' &&
      keyOf(device.retracted ?? '') === 'home' && keyOf(device.extended ?? '') === 'atend')
    const command = commandPorts[0], home = feedbackPorts.get('home'), end = feedbackPorts.get('atend')
    const seen = feedbackPorts.get('seen'), weight = feedbackPorts.get('weightkg'), offset = feedbackPorts.get('offsetmm')
    const inspecting = sequence.variables.some(variable => variable.dir === 'input' &&
      ['seen', 'weightkg', 'offsetmm'].includes(keyOf(variable.name)))
    if (cylinder?.kind !== 'cylinder' || commandPorts.length !== 1 || command?.type !== 'bool' ||
      keyOf(command.port) !== keyOf(cylinder.extend) || !home || !end || (inspecting && !(seen && weight && offset)))
      throw new Error('本机验收需要一台带 Home 和 AtEnd 反馈的单电控气缸，检重工位还需 Seen、WeightKg 和 OffsetMM')

    const fault = config.faults.find(item => item.id === faultId)
    const extendsBy = cylinder.params.tExtend + 1000
    const returnsBy = cylinder.params.tRetract + 1000
    const verifyBy = 1200, holdMs = 200
    const cycleBound = extendsBy + verifyBy + returnsBy + 4 * periodMs
    const budget = Math.min(600_000, (fault?.from ?? 0) + 3 * cycleBound)
    let phase: 'home' | 'extend' | 'inspect' | 'return' = 'home'
    let since = 0, stableAt: number | undefined, alarm = '', cyclesAfterFault = 0
    const initial = current.feedback
    const modelIssues = new Set(current.issues)
    const expectedInitial = (port: string, value: boolean) => {
      if (fault && (fault.from ?? 0) === 0 && keyOf(fault.target) === keyOf(port)) {
        if (fault.kind === 'stuck_on') return true
        if (fault.kind === 'stuck_off') return false
      }
      return value
    }
    while (current.frame.t <= budget) {
      const { feedback, frame: { t } } = current
      const inspectionOK = !inspecting || feedback[seen!] === true && Number(feedback[weight!]) >= 2.3 &&
        Number(feedback[weight!]) <= 2.7 && Math.abs(Number(feedback[offset!])) <= 5
      const clear = !inspecting || feedback[seen!] === false && Number(feedback[weight!]) < .01
      if (phase === 'home' || phase === 'return') {
        if (feedback[home] === true && feedback[end] === false && clear) {
          if (phase === 'return') {
            cycles++
            if (fault && t >= (fault.from ?? 0)) cyclesAfterFault++
          }
          phase = 'extend'
          since = t
        } else if (t - since >= returnsBy) alarm = '等待 Home 及检测区清空超时'
      }
      if (phase === 'extend') {
        if (feedback[end] === true && feedback[home] === false) { phase = 'inspect'; since = t; stableAt = undefined }
        else if (t - since >= extendsBy) alarm = '等待 AtEnd 超时'
      }
      if (phase === 'inspect') {
        if (feedback[end] === true && feedback[home] === false && inspectionOK) stableAt ??= t
        else stableAt = undefined
        if (stableAt !== undefined && t - stableAt >= holdMs) { phase = 'return'; since = t }
        else if (t - since >= verifyBy) alarm = '等待视觉、重量及偏差确认超时'
      }
      if (alarm || modelIssues.size || (!fault ? cycles >= 2 : cyclesAfterFault >= 2) || t + periodMs > budget) break
      current = plant.step({ [command.port]: phase === 'extend' || phase === 'inspect' })
      for (const issue of current.issues) modelIssues.add(issue)
    }
    const checks: PlantTrial['checks'] = [
      { name: '初始气缸反馈', passed: initial[home] === expectedInitial(home, true) && initial[end] === expectedInitial(end, false),
        detail: `${home}=${initial[home]}，${end}=${initial[end]}` },
      { name: '模型诊断', passed: !modelIssues.size, detail: [...modelIssues].join('；') || '无模型诊断' },
    ]
    if (!fault) {
      const completed = cycles >= 2 && !alarm
      checks.push({ name: `${periodMs} ms 外部软 PLC 循环`, passed: completed,
        detail: alarm || `已完成 ${cycles} 次送料与原位复归` })
      return result(checks.every(check => check.passed) ? '正常闭环通过' : '正常闭环未通过', checks)
    }
    const injected = current.frame.t >= (fault.from ?? 0)
    const passed = injected && (fault.expect === 'any' || !!alarm)
    checks.push({ name: fault.name, passed, detail: !injected ? '在验收时限内未到达注入时间' :
      alarm || `故障注入后仍完成 ${cyclesAfterFault} 次复归且未触发控制器超时` })
    return result(checks.every(check => check.passed) ? '故障闭环符合预期' : '故障闭环未通过', checks)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return result(message, [{ name: '闭环验收条件', passed: false, detail: message }])
  }
}
