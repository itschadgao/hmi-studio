import type { Sequence, Variable } from '../sequence/engine.ts'
import { IDENT } from '../sequence/engine.ts'
import { ports } from './kernel/config.ts'
import { keyOf, type Device, type VSim } from './kernel/model.ts'

type Names = Set<string>
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A free step variable name for a device port, such as Cylinder1_Extended. */
export function signalName(device: Device, port: string, taken: Names) {
  const stem = capital(IDENT.test(device.id) ? device.id : device.kind).slice(0, 40) + '_' + capital(port).slice(0, 18)
  let name = stem
  for (let number = 2; taken.has(keyOf(name)); number++) name = stem + '_' + number
  return name
}

export function takenNames(config: VSim, sequence: Sequence | null): Names {
  return new Set([...(sequence?.variables ?? []).map(row => row.name),
    ...config.devices.flatMap(device => ports(device).map(port => port.name ?? ''))].map(keyOf).filter(Boolean))
}

/** Names every command the device needs and every state it reports. Optional commands stay open. */
export function nameSignals<T extends Device>(device: T, taken: Names): { device: T; names: string[] } {
  const names: string[] = [], used = new Set(taken), fields: Record<string, string> = {}
  for (const port of ports(device)) {
    if (port.name || port.path.startsWith('params.') || port.dir === 'read' && port.optional) continue
    const name = signalName(device, port.path, used)
    used.add(keyOf(name))
    names.push(name)
    fields[port.path] = name
  }
  return { device: { ...device, ...fields }, names }
}

/** Step variables for the generated names that the draft uses and the saved sequence still lacks. */
export function pendingSignals(config: VSim, sequence: Sequence, generated: ReadonlySet<string>): Variable[] {
  const known = new Set(sequence.variables.map(row => keyOf(row.name)))
  return config.devices.flatMap(device => ports(device).flatMap((port): Variable[] => {
    const key = keyOf(port.name ?? '')
    if (!key || known.has(key) || !generated.has(key)) return []
    known.add(key)
    return [{ name: port.name!, type: port.path === 'target' ? 'Real' : port.types[0]!, dir: port.dir === 'read' ? 'output' : 'input',
      comment: device.name, address: '' }]
  }))
}
