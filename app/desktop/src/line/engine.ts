import { createPlant, type PlantFrame } from '../closedLoop/plant.ts'
import type { Value } from '../closedLoop/types.ts'
import { formatValue, goodValue, qualityNames } from '../projectVariables/model.ts'
import { maxStations, portKey } from './binding.ts'
import type { LineControl, LineEvent, LineView, Model, Plan, Probe, Slot, Values } from './types.ts'

const eventLimit = 256
const zeroToleranceMM = 1e-10

type CyclePosition = 'home' | 'out' | undefined
type GoodReading = { q: 'good'; value: Value; timeMs: number }
const probeLabels = { rise: '上升沿', fall: '下降沿', change: '变化', gte: '达到或超过', lte: '降至或低于' }

function cyclePosition(model: Model, feedback: Slot[], initial: PlantFrame): ((frame: PlantFrame) => CyclePosition) | undefined {
  const named = (name: string) => feedback.find(signal => signal.type === 'bool' && portKey(signal.port) === name)?.port
  const home = named('home'), end = named('atend') ?? named('atmark')
  if (home && end) return ({ feedback }) => feedback[home] === true && feedback[end] === false ? 'home' :
    feedback[end] === true && feedback[home] === false ? 'out' : undefined

  const mechanisms = model.config.devices.filter(device => device.kind === 'cylinder' || device.kind === 'gripper' || device.kind === 'axis')
  if (mechanisms.length !== 1) return undefined
  const device = mechanisms[0]!
  const origin = initial.frame.states[device.id]
  return ({ frame }) => {
    const state = frame.states[device.id]
    if (!state) return undefined
    if (state.kind === 'cylinder' || state.kind === 'gripper') return state.pos === 0 ? 'home' : state.pos === 1 ? 'out' : undefined
    if (state.kind === 'axis' && origin?.kind === 'axis' && state.done && !state.moving) return state.x === origin.x ? 'home' : 'out'
    return undefined
  }
}

function cleanMeasurements(frame: PlantFrame, millimeterPorts: Map<string, string>) {
  let values: Record<string, Value> | undefined
  for (const reading of frame.frame.readings ?? []) {
    if (reading.unit !== 'mm' || Math.abs(reading.value) >= zeroToleranceMM) continue
    reading.value = 0
    const key = portKey(reading.analog)
    const port = millimeterPorts.get(key)
    if (!port) continue
    const value = frame.feedback[port]
    if (typeof value !== 'number' || Math.abs(value) >= zeroToleranceMM) continue
    frame.feedback[port] = 0
    values ??= { ...frame.frame.values }
    values[key] = 0
  }
  if (values) frame.frame.values = values
  return frame
}

function attachStation(model: Model, signals: Slot[], periodMs: number) {
  const plant = createPlant(model.config, model.sequence, periodMs, undefined, true)
  const commands = signals.filter(signal => signal.direction === 'command')
  const feedback = signals.filter(signal => signal.direction === 'feedback')
  const millimeterPorts = new Map(feedback.filter(slot => slot.unit === 'mm' && slot.type === 'real').map(slot => [portKey(slot.port), slot.port]))
  const current = cleanMeasurements(plant.snapshot(), millimeterPorts)
  const position = cyclePosition(model, feedback, current)
  return { id: model.config.id, name: model.config.name, plant, commands, feedback, millimeterPorts,
    current, position, cycles: 0, homeSeen: position?.(current) === 'home', reachedEnd: false,
    lastCompleted: 0, lastCycleMs: 0, fault: '', faultAt: null as number | null,
    configuredFaults: new Map(model.config.faults.map(item => [item.id, item])) }
}

export function createLineEngine(plan: Plan, models: Model[], initial: Values) {
  if (!plan.stations.length || plan.stations.length > maxStations || models.length !== plan.stations.length)
    throw new Error(`联合运行需配置 1 至 ${maxStations} 个工站及其模型。`)
  const periodMs = plan.periodMs
  const stations = plan.stations.map((station, index) => attachStation(models[index]!, station.signals, periodMs))
  const countable = stations.filter(station => station.position)
  const completedThisRound = new Set<string>()
  const values: Values = structuredClone(initial)
  const events: LineEvent[] = []
  const invalidated = new Map<string, Values[string]>()
  const forces = new Map<string, GoodReading>()
  const drivers = new Map(stations.flatMap(station => station.feedback.map(slot => [slot.id, station] as const)))
  const consumers = new Map<string, string[]>()
  const slots = new Map<string, Slot>()
  const links = stations.flatMap((station, index) => station.commands.flatMap(slot => {
    slots.set(slot.id, slot)
    const names = consumers.get(slot.id) ?? []
    names.push(station.name)
    consumers.set(slot.id, names)
    const source = drivers.get(slot.id)
    return source && source.id !== station.id ? [{ slot, index, from: source.id, to: station.id,
      label: `${source.name} → ${station.name}`, changes: 0, at: 0, value: undefined as Value | undefined }] : []
  }))
  for (const station of stations) for (const slot of station.feedback) slots.set(slot.id, slot)
  let ticks = 0, paused = false, reason = '', blocked = false, failed = false
  let lineCycles = 0, lineLastCompleted = 0, lineLastCycleMs = 0
  // Share the first departure as the cycle origin. An idle preview is not a production cycle.
  let origin: number | undefined
  let breakpoint: Probe | null = null

  function record(text: string, at = ticks * periodMs) {
    events.push({ at, text })
    if (events.length > eventLimit) events.shift()
  }

  function snapshot(): LineView {
    return structuredClone({ ticks, timeMs: ticks * periodMs, paused, reason, events,
      values: forces.size ? { ...values, ...Object.fromEntries(forces) } : values,
      stations: stations.map(({ id, current, cycles, position, lastCycleMs, lastCompleted }) =>
        ({ id, frame: { ...current.frame, cycles }, cycles, issues: current.issues, countable: !!position,
        lastCycleMs, avgCycleMs: cycles ? (lastCompleted - (origin ?? 0)) / cycles : 0 })),
      line: { cycles: lineCycles, lastCycleMs: lineLastCycleMs, avgCycleMs: lineCycles ? (lineLastCompleted - (origin ?? 0)) / lineCycles : 0,
        links: links.map(({ slot, from, to, changes, at }) => ({ id: slot.id, from, to, changes, at })) },
      issues: stations.flatMap(({ name, current }) => current.issues.map(issue => name + ' · ' + issue)),
      forces: Object.fromEntries([...forces].map(([id, reading]) => [id, reading.value])),
      faults: Object.fromEntries(stations.filter(station => station.fault).map(({ id, fault }) => [id, fault])), breakpoint })
  }

  function signalLabel(id: string) {
    const station = drivers.get(id)?.name ?? consumers.get(id)?.join('、')
    return `${station} · 「${slots.get(id)!.name}」`
  }

  function breakpointValue() {
    if (!breakpoint) return undefined
    const { id } = breakpoint
    const reading = forces.get(id) ?? values[id]
    if (reading?.q === 'good' && goodValue(slots.get(id)!.type, reading.value) &&
      Number.isSafeInteger(reading.timeMs) && reading.timeMs > 0) return reading.value
    return undefined
  }

  function checkBreakpoint(before: Value | undefined) {
    if (!breakpoint || before === undefined) return false
    const after = breakpointValue()
    if (after === undefined || after === before) return false
    const { id, test, value } = breakpoint
    const hit = test === 'change' || test === 'rise' && after === true || test === 'fall' && after === false ||
      test === 'gte' && Number(before) < value! && Number(after) >= value! ||
      test === 'lte' && Number(before) > value! && Number(after) <= value!
    if (!hit) return false
    paused = true
    reason = `${signalLabel(id)} · 触发断点（${probeLabels[test]}${value === undefined ? '' : value}，${formatValue(before)} → ${formatValue(after)}）。`
    record(reason)
    return true
  }

  function recordSignal(id: string, reading: Values[string], source: string) {
    const old = values[id], slot = slots.get(id)
    if (!slot || forces.has(id) || old?.q === reading.q && (slot.type === 'real' || old.value === reading.value)) return
    const station = drivers.get(id)?.name ?? consumers.get(id)?.join('、')
    const summary = reading.q === 'good' ? formatValue(reading.value) : qualityNames[reading.q]
    record(`${station} · ${slot.name} ${summary}（${source}）`)
  }

  function applyChanges(changes: Values) {
    const before = breakpointValue()
    for (const [id, reading] of Object.entries(changes)) {
      recordSignal(id, reading, '运行值写入')
      values[id] = { ...reading }
      invalidated.delete(id)
    }
    if (!paused) checkBreakpoint(before)
  }

  function invalidateFeedback() {
    const timeMs = Date.now()
    for (const id of drivers.keys()) {
      const previous = values[id]
      if (previous?.q === 'bad' || previous?.q === 'stale') continue
      if (previous) invalidated.set(id, previous)
      values[id] = { q: 'stale', value: null, timeMs }
    }
  }

  function pauseFor(message: string) {
    if (reason !== message) record(message)
    paused = true
    reason = message
  }

  function readInputs() {
    const inputs: Record<string, Value>[] = []
    for (const station of stations) {
      const input: Record<string, Value> = Object.create(null)
      for (const { id, port, type, name } of station.commands) {
        const reading = forces.get(id) ?? invalidated.get(id) ?? values[id]
        const value = reading?.value, quality = reading?.q ?? 'missing'
        const invalid = (text: string) => {
          const source = drivers.get(id)
          const label = source && source.id !== station.id ? `${source.name} → ${station.name}` : station.name
          return { problem: `${label} · 命令「${name}」${text}，更新后请手动继续。` }
        }
        if (quality !== 'good') return invalid(qualityNames[quality])
        const time = reading?.timeMs ?? 0
        if (!goodValue(type, value) || !Number.isSafeInteger(time) || time <= 0) return invalid('类型、数值或样本时间无效')
        input[port] = value
      }
      inputs.push(input)
    }
    return { inputs }
  }

  function ready() {
    if (failed) return undefined
    const scan = readInputs()
    if ('problem' in scan) {
      if (!blocked) invalidateFeedback()
      blocked = true
      pauseFor(scan.problem)
      return undefined
    }
    for (const [id, reading] of invalidated) values[id] = reading
    invalidated.clear()
    blocked = false
    return scan.inputs
  }

  function setForce(id: string, value: Value | null) {
    const slot = slots.get(id), previous = forces.get(id)
    if (!slot || value !== null && !goodValue(slot.type, value)) throw new Error('强制值与已绑定变量类型不匹配。')
    const before = breakpointValue()
    if (value === null) {
      if (!forces.delete(id)) return
      const underlying = values[id]
      const summary = underlying?.q === 'good' ? formatValue(underlying.value) : qualityNames[underlying?.q ?? 'missing']
      record(`${signalLabel(id)} · 已解除强制，当前值 ${summary}。`)
      if (!blocked && consumers.has(id) && (!underlying || underlying.q !== 'good' || !goodValue(slot.type, underlying.value) ||
        !Number.isSafeInteger(underlying.timeMs) || underlying.timeMs <= 0)) ready()
    } else {
      if (previous?.value === value) return
      forces.set(id, { q: 'good', value, timeMs: Date.now() })
      record(`${signalLabel(id)} · 已强制为 ${formatValue(value)}。`)
    }
    if (!paused) checkBreakpoint(before)
  }

  function setBreakpoint(point: Probe | null) {
    if (point === null) {
      if (breakpoint) record(`${signalLabel(breakpoint.id)} · 已解除断点。`)
      breakpoint = null
      return
    }
    const slot = slots.get(point?.id)
    const { test, value } = point ?? {}
    const edge = value === undefined && (test === 'change' || slot?.type === 'bool' && (test === 'rise' || test === 'fall'))
    const threshold = slot?.type !== 'bool' && (test === 'gte' || test === 'lte') && typeof value === 'number' && Number.isFinite(value)
    if (!slot || !(edge || threshold)) throw new Error('无效的断点条件，请检查变量类型和触发值。')
    breakpoint = { ...point }
    record(`${signalLabel(point.id)} · 已设置断点（${probeLabels[point.test]}${value === undefined ? '' : value}）。`)
  }

  function publishFeedback(station: typeof stations[number], next: PlantFrame, timeMs: number) {
    for (const { id, port } of station.feedback) {
      const value = next.feedback[port]!
      if (value !== station.current.feedback[port]) {
        const reading = { q: 'good', value, timeMs } as const
        if (blocked && invalidated.has(id)) {
          // A simulated sensor change can repair its shadow, while the paused line still exposes stale feedback.
          invalidated.set(id, reading)
        } else {
          recordSignal(id, reading, '模型反馈')
          values[id] = reading
        }
      }
    }
    for (const issue of next.issues) {
      if (!station.current.issues.includes(issue)) record(station.name + ' · ' + issue)
    }
  }

  function setFault(stationId: string, id: string) {
    const station = stations.find(item => item.id === stationId)
    const fault = station?.configuredFaults.get(id)
    if (!station || id !== '' && !fault) throw new Error('该工站没有此故障。')
    if (id === station.fault) return
    const before = breakpointValue()
    const previous = station.configuredFaults.get(station.fault)
    const next = cleanMeasurements(station.plant.setFault(fault?.id), station.millimeterPorts)
    station.fault = id
    station.faultAt = null
    if (previous) record(`${station.name} · 已解除故障「${previous.name}」。`)
    if (fault) {
      const delay = fault.from ?? 0
      record(`${station.name} · 已注入故障「${fault.name}」${delay ? `，${delay} ms 后生效` : ''}。`)
      if (delay) station.faultAt = ticks * periodMs + delay
    }
    publishFeedback(station, next, Date.now())
    station.current = next
    if (!paused) checkBreakpoint(before)
  }

  function scan(inputs: Record<string, Value>[]) {
    const before = breakpointValue()
    let frames: PlantFrame[]
    try {
      // Every model consumes the same pre-scan image before any feedback becomes visible.
      frames = stations.map((station, index) => cleanMeasurements(station.plant.step(inputs[index]!), station.millimeterPorts))
    } catch (error) {
      failed = true
      invalidateFeedback()
      pauseFor('模型计算已中止，请重新启动仿真。' + (error instanceof Error ? ' ' + error.message : ''))
      return
    }
    ticks++
    const elapsed = ticks * periodMs
    const due = stations.filter(station => station.faultAt !== null && station.faultAt <= elapsed)
      .sort((a, b) => a.faultAt! - b.faultAt!)
    for (const station of due) {
      record(`${station.name} · 故障「${station.configuredFaults.get(station.fault)!.name}」已生效。`, station.faultAt!)
      station.faultAt = null
    }
    for (const link of links) {
      const value = inputs[link.index]![link.slot.port]!
      if (link.value !== undefined && value !== link.value) {
        link.changes++
        link.at = elapsed
        if (link.slot.type !== 'real') record(`${link.label} · 握手「${link.slot.name}」${formatValue(value)}`)
      }
      link.value = value
    }
    const timeMs = Date.now()
    for (const [index, station] of stations.entries()) {
      const next = frames[index]!
      publishFeedback(station, next, timeMs)
      const position = station.position?.(next)
      if (origin === undefined && station.homeSeen && position !== 'home') origin = elapsed - periodMs
      if (position === 'out' && station.homeSeen) station.reachedEnd = true
      if (position === 'home') {
        station.homeSeen = true
        if (station.reachedEnd) {
          station.reachedEnd = false
          station.cycles++
          station.lastCycleMs = elapsed - (station.lastCompleted || origin || 0)
          station.lastCompleted = elapsed
          completedThisRound.add(station.id)
          record(`${station.name} · 完成第 ${station.cycles} 次往返。`)
        }
      }
      station.current = next
    }
    if (countable.length && completedThisRound.size === countable.length) {
      completedThisRound.clear()
      lineCycles++
      lineLastCycleMs = elapsed - (lineLastCompleted || origin || 0)
      lineLastCompleted = elapsed
      record(`联合运行 · 完成第 ${lineCycles} 次循环，节拍 ${lineLastCycleMs} ms。`)
    }
    return checkBreakpoint(before)
  }

  const timeMs = Date.now()
  record('已启动仿真。')
  for (const station of stations) {
    for (const { id, port } of station.feedback) values[id] = { q: 'good', value: station.current.feedback[port]!, timeMs }
    for (const issue of station.current.issues) record(station.name + ' · ' + issue)
  }
  for (const link of links) link.value = values[link.slot.id]?.value ?? undefined

  return {
    snapshot,
    update(changes: Values) {
      applyChanges(changes)
      return snapshot()
    },
    tick(changes: Values) {
      applyChanges(changes)
      if (!paused) {
        const inputs = ready()
        if (inputs) scan(inputs)
      }
      return snapshot()
    },
    control(control: LineControl) {
      switch (control.op) {
        case 'pause':
          if (!paused) pauseFor('已手动暂停。')
          break
        case 'resume':
          if (paused && ready()) {
            paused = false
            reason = ''
            record('已继续运行。')
          }
          break
        case 'step': {
          if (!paused) throw new Error('请暂停仿真后再单拍。')
          const inputs = ready()
          if (inputs) {
            const hit = scan(inputs)
            if (!failed && !hit) {
              reason = '已完成单拍。'
              record(reason)
            }
          }
          break
        }
        case 'force':
          setForce(control.id, control.value)
          break
        case 'breakpoint':
          setBreakpoint(control.point)
          break
        case 'fault':
          setFault(control.station, control.faultId)
          break
        default:
          throw new Error('未知调试操作。')
      }
      return snapshot()
    },
  }
}
