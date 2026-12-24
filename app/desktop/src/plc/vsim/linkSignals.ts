import type { Sequence, Variable, VarType } from '../sequence/engine.ts'
import { ports } from './kernel/config.ts'
import { keyOf, type Device, type VSim } from './kernel/model.ts'

/** One device signal of a station. Ports with the same name share the signal, so they are linked together. */
export interface StationSignal {
  id: string; name: string
  /** What the program does with it: a command is an output of the program, a feedback is an input. */
  dir: 'output' | 'input' | undefined
  types: readonly VarType[]
  places: { device: string; deviceName: string; port: string }[]
  /** A detection point of the 3D scene writes the variable. Its name is set in the scene. */
  fixed?: boolean
}
const REFERENCE = /(?<![\w#.])[A-Za-z_]\w*(?![\w.#])/g
const WORDS = new Set(['and', 'or', 'xor', 'not', 'true', 'false', 'mod', 'steptime'])

const expressions = (config: VSim) => [...config.interlocks.map(row => row.never), ...config.devices.flatMap(device =>
  device.kind === 'sensor' ? [device.params.expr] : device.kind === 'signal' && device.params.mode === 'follow' ? [device.params.expr] : [])]
const isVariableFault = (config: VSim, target: string) => !config.devices.some(device => keyOf(device.id) === keyOf(target))

/** The signals that have to exist in the logic. Optional ports without a signal are left to the device settings. */
export function stationSignals(config: VSim): StationSignal[] {
  const rows = new Map<string, StationSignal>()
  for (const probe of config.scene.spatial?.probes ?? []) for (const [name, type] of [[probe.input, 'Bool'], [probe.analog, 'Real']] as const) {
    if (name && !rows.has(keyOf(name))) rows.set(keyOf(name), { id: keyOf(name), name, dir: 'input', types: [type], fixed: true,
      places: [{ device: '', deviceName: '3D 检测点', port: probe.name }] })
  }
  for (const device of config.devices) for (const port of ports(device)) {
    const name = port.name?.trim() ?? ''
    if (!name && port.optional) continue
    const id = name ? keyOf(name) : '?' + keyOf(device.id) + '|' + port.path
    const place = { device: device.id, deviceName: device.name, port: port.path }
    const known = rows.get(id)
    if (known) { known.types = known.types.filter(type => port.types.includes(type)); known.places.push(place) }
    else rows.set(id, { id, name, dir: port.dir === 'read' ? 'output' : 'input', types: port.types, places: [place] })
  }
  const mention = (name: string) => {
    const id = keyOf(name)
    if (id && !WORDS.has(id) && !rows.has(id)) rows.set(id, { id, name, dir: undefined, types: [], places: [] })
  }
  for (const source of expressions(config)) for (const [name] of source.matchAll(REFERENCE)) mention(name)
  for (const fault of config.faults) if (['stuck_on', 'stuck_off', 'never'].includes(fault.kind) && isVariableFault(config, fault.target)) mention(fault.target)
  return [...rows.values()]
}

export const fits = (signal: StationSignal, variable: Variable) =>
  signal.dir ? (signal.dir === 'input') === (variable.dir === 'input') && signal.types.includes(variable.type) : true

/** Signals whose name already exists in the logic. The rest is for the engineer to choose. */
export function sameNames(signals: readonly StationSignal[], logic: Sequence): Record<string, string> {
  const known = new Map(logic.variables.map(variable => [keyOf(variable.name), variable]))
  return Object.fromEntries(signals.flatMap(signal => {
    const variable = known.get(keyOf(signal.name))
    return variable && fits(signal, variable) ? [[signal.id, variable.name]] : []
  }))
}

function setPort(device: Device, path: string, value: string): Device {
  const match = /^params\.sensors\.(\d+)\.input$/.exec(path)
  if (match && device.kind === 'conveyor') return { ...device, params: { ...device.params,
    sensors: device.params.sensors.map((sensor, index) => index === Number(match[1]) ? { ...sensor, input: value } : sensor) } }
  return { ...device, [path]: value } as Device
}

/** Points the station at `logic` and gives every device port and expression the chosen variable names. */
export function relink(config: VSim, logic: Pick<Sequence, 'steps'> & { id: string }, chosen: Readonly<Record<string, string>>): VSim {
  const signals = stationSignals(config)
  const name = (old: string) => chosen[keyOf(old)] || old
  const swap = (source: string) => source.replace(REFERENCE, match => WORDS.has(keyOf(match)) ? match : name(match))
  let devices = config.devices.map((device): Device => device.kind === 'sensor' ? { ...device, params: { expr: swap(device.params.expr) } }
    : device.kind === 'signal' && device.params.mode === 'follow' ? { ...device, params: { ...device.params, expr: swap(device.params.expr) } } : device)
  for (const signal of signals) for (const place of signal.places) {
    const value = chosen[signal.id]
    if (value) devices = devices.map(device => device.id === place.device ? setPort(device, place.port, value) : device)
  }
  const numbers = new Set(logic.steps.map(step => step.no))
  return { ...config, sequenceId: logic.id, devices,
    interlocks: config.interlocks.map(row => ({ ...row, never: swap(row.never) })),
    faults: config.faults.map(({ alarmSteps, ...fault }) => {
      const kept = alarmSteps?.filter(no => numbers.has(no))
      return { ...fault, target: isVariableFault(config, fault.target) ? name(fault.target) : fault.target, ...(kept?.length ? { alarmSteps: kept } : {}) }
    }) }
}

/** The variables a station needs once it stands alone again. */
export function signalVariables(config: VSim, logic: Sequence): Variable[] {
  const used = new Set(stationSignals(config).map(signal => signal.id))
  return logic.variables.filter(variable => used.has(keyOf(variable.name)))
}
