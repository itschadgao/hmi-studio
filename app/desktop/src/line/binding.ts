import { plantPorts, type PlantPort } from '../closedLoop/plant.ts'
import { metadata, slotFor } from '../closedLoop/types.ts'
import { newVariable, type Variable } from '../projectVariables/model.ts'
import type { Model, Slot, Station } from './types.ts'

export const linePeriods = [10, 20, 50, 100] as const
export const defaultLinePeriod = 20
export const maxStations = 8
export type Choices = ReadonlyMap<string, Slot | null>
export type StationPorts = { id: string; name: string; ports: PlantPort[]; choices: Choices }

export function scenePorts(model: Model | null) {
  if (!model) return { ports: [], error: '' }
  try { return { ports: plantPorts(model.config, model.sequence, true), error: '' } }
  catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return { ports: [], error: message.replaceAll('隔离闭环', '产线仿真').replaceAll('外部闭环', '产线仿真') }
  }
}

export function sceneStamp(model: Model) {
  return metadata(model.config, model.sequence)
}

export const sameScene = (saved: ReturnType<typeof sceneStamp>, model: Model) => sameStamp(saved, sceneStamp(model))

/** `current` may also be a whole saved station. */
export function sameStamp(saved: ReturnType<typeof sceneStamp>, current: ReturnType<typeof sceneStamp>) {
  return (['vsimId', 'sceneRevision', 'configUpdatedAt', 'sequenceId', 'sequenceUpdatedAt'] as const).every(key => current[key] === saved[key])
}

export const portKey = (port: string) => port.toLowerCase()
export const sameKind = (port: PlantPort, variable: Pick<Variable,'type'|'unit'>) => port.type === variable.type && port.unit === variable.unit

export function stationChoices(station?: Station): Choices {
  return new Map(station?.signals.map(slot => [portKey(slot.port), slot]))
}

export function plannedStation(model: Model, signals: Slot[]): Station {
  return { ...sceneStamp(model), signals }
}

/** Saved feedback ports may stay unbound on purpose, so they are not suggested again. */
export function savedChoices(choices: Choices, ports: PlantPort[]): Choices {
  const skipped = ports.filter(port => port.direction === 'feedback' && !choices.has(portKey(port.port)))
  return skipped.length ? new Map([...choices, ...skipped.map(port => [portKey(port.port), null] as const)]) : choices
}

export const unboundCommands = (ports: PlantPort[], signals: Slot[] = []) =>
  ports.filter(port => port.direction === 'command' && !signals.some(slot => portKey(slot.port) === portKey(port.port)))

export function sameSignals(a: Slot[], b: Slot[]) {
  if (a.length !== b.length) return false
  const other = new Map(b.map(slot => [slot.port, slot]))
  return a.every(slot => {
    const match = other.get(slot.port)
    return match?.id === slot.id && match.name === slot.name && match.type === slot.type &&
      match.unit === slot.unit && match.direction === slot.direction
  })
}

function nextVariable(port: PlantPort, proposedName: string, names: Set<string>, ids: Set<string>) {
  let name = proposedName
  for (let number = 2; names.has(portKey(name)); number++) {
    const suffix = ` ${number}`
    name = proposedName.slice(0, 64 - suffix.length) + suffix
  }
  names.add(portKey(name))
  let variable = newVariable(name, port.type)
  while (ids.has(variable.id)) variable = newVariable(name, port.type)
  ids.add(variable.id)
  return { ...variable, unit: port.unit }
}

export function findLineBindings(stations: StationPorts[], variables: Variable[], create = false) {
  const byId = new Map(variables.map(variable => [variable.id, variable]))
  const byName = new Map<string, Variable[]>()
  for (const variable of variables) {
    const key = portKey(variable.name)
    byName.set(key, [...byName.get(key) ?? [], variable])
  }
  const names = new Set(byName.keys())
  const add: Variable[] = []
  const ids = new Set(byId.keys())
  const reserved = new Set<string>()
  const feedback = new Map<string, { stationId: string; name: string; slot: Slot }>()
  const rows = stations.map(station => ({ ...station, used: new Set<string>(), bound: new Map<string, Slot>() }))

  function bind(row: typeof rows[number], port: PlantPort, item: Variable) {
    const slot = slotFor(item, port.port, port.direction)
    row.used.add(item.id)
    row.bound.set(portKey(port.port), slot)
    reserved.add(item.id)
    if (port.direction === 'feedback') feedback.set(item.id, { stationId: row.id, name: row.name, slot })
  }

  // Reserve explicit choices before suggesting matches for the remaining ports.
  for (const row of rows) {
    for (const port of row.ports) {
      const old = row.choices.get(portKey(port.port))
      if (!old) continue
      const variable = byId.get(old.id)
      if (!variable || row.used.has(variable.id) || !sameKind(port, variable) || old.name !== variable.name ||
        port.direction === 'feedback' && feedback.has(variable.id)) continue
      bind(row, port, variable)
    }
  }

  const seenPorts = new Set<string>()
  for (const [index, row] of rows.entries()) {
    for (const port of row.ports) {
      const key = portKey(port.port)
      const repeated = seenPorts.has(key)
      seenPorts.add(key)
      // A button bound by accident would hold the variable of the operator panel at off.
      if (row.bound.has(key) || port.manual || !create && row.choices.has(key)) continue
      const base = port.port
      const prefix = Array.from(row.name.trim()).slice(0, 24).join('') || `工站 ${index + 1}`
      const qualified = `${prefix} ${port.port}`.slice(0, 64)
      const suggestions = rows.length === 1 ? [base] : repeated ? [qualified] : [base, qualified]
      const matches = (name: string) => (byName.get(portKey(name)) ?? []).filter(item => sameKind(port, item))
      const existing = suggestions.map(matches).find(items => items.length === 1 && !reserved.has(items[0]!.id))
      if (existing) bind(row, port, existing[0]!)
      else if (create) {
        const useQualified = rows.length > 1 && (repeated || names.has(portKey(base)))
        const variable = nextVariable(port, useQualified ? qualified : base.slice(0, 64), names, ids)
        bind(row, port, variable)
        add.push(variable)
      }
    }
  }

  const bindings = new Map(rows.map(({ id, name, ports, bound, used }) => [id, {
    name, signals: ports.flatMap(port => bound.get(portKey(port.port)) ?? []), bound, used,
  }]))
  const connections = rows.flatMap(row => [...row.bound.values()].flatMap(slot => {
    const from = feedback.get(slot.id)
    return slot.direction === 'command' && from && from.stationId !== row.id
      ? [{ from, to: { stationId: row.id, name: row.name, slot } }] : []
  }))
  return { bindings, feedback, connections, add }
}

export function findBindings(ports: PlantPort[], variables: Variable[], choices: Choices, create = false) {
  const id = 'station'
  const result = findLineBindings([{ id, name: '', ports, choices }], variables, create)
  const { signals, bound } = result.bindings.get(id)!
  return { signals, bound, add: result.add }
}
