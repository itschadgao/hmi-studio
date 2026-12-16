import type { Sequence } from '../sequence/engine.ts'
import { ports } from './kernel/config.ts'
import { deviceNames, keyOf, type Cylinder, type Device, type DeviceKind } from './kernel/model.ts'

export function unusedId(stem: string, used: { id: string }[]) {
  const keys = new Set(used.map(x => keyOf(x.id)))
  let n = 1
  while (keys.has(keyOf(stem + n))) n++
  return stem + n
}

export function newDevice(kind: DeviceKind, rows: Device[]): Device {
  const id = unusedId(kind, rows), name = deviceNames[kind] + ' ' + id.slice(kind.length)
  switch (kind) {
    case 'cylinder': return { kind, id, name, extend: '', params: { solenoid: 'single', tExtend: 400, tRetract: 400, stroke: 100, sensorBand: .02 } }
    case 'gripper': return { kind, id, name, close: '', params: { kind: 'jaw', tClose: 250, tOpen: 250 } }
    case 'conveyor': return { kind, id, name, run: '', params: { speed: 500, length: 1000, partLength: 50, sensors: [], spawn: null, exit: 'remove' } }
    case 'axis': return { kind, id, name, start: '', done: '', target: '', params: { v: 200, a: 800, d: 800, j: 0, min: 0, max: 500 } }
    case 'follower': return { kind, id, name, engage: '', params: { master: { virtual: { speed: 500 } },
      coupling: { mode: 'gear', ratio: 1 }, v: 500, a: 2000, min: 0, max: 500, syncTol: 3 } }
    case 'signal': return { kind, id, name, input: '', params: { mode: 'manual' } }
    case 'sensor': return { kind, id, name, input: '', params: { expr: 'FALSE' } }
    case 'doser': return { kind, id, name, valve: '', params: { conveyor: '', at: 0, tolerance: 20,
      flow: 300, fineFlow: 100, fullAt: 500, afterflow: 0, jitter: 0, attr: 'fill' } }
    case 'labeler': return { kind, id, name, dispense: '', params: { conveyor: '', at: 0, labelLength: 54,
      speed: { follow: 1 }, a: 8000, stock: 40, lowAt: 5, speedTol: 3 } }
  }
}

export function inferCylinders(seq: Sequence, existing: Device[], tableNames?: Set<string>): Cylinder[] {
  const eligible = seq.variables.filter(v => v.type === 'Bool' && (!tableNames || tableNames.has(keyOf(v.name))))
  const inputs = new Map(eligible.filter(v => v.dir === 'input').map(v => [keyOf(v.name), v]))
  const outputs = new Map(eligible.filter(v => v.dir !== 'input').map(v => [keyOf(v.name), v]))
  const used = new Set(existing.flatMap(d => ports(d).map(p => keyOf(p.name ?? ''))))
  const result: Cylinder[] = []
  for (const v of outputs.values()) {
    const stem = /^Y_([A-Za-z0-9_]+)_Ext$/i.exec(v.name)?.[1]
    if (!stem) continue
    const extended = inputs.get(keyOf('X_' + stem + '_Ext'))?.name
    if (!extended || used.has(keyOf(v.name)) || used.has(keyOf(extended))) continue
    const retract = outputs.get(keyOf('Y_' + stem + '_Ret'))?.name
    const retracted = inputs.get(keyOf('X_' + stem + '_Ret'))?.name
    const dual = !!retract && !!retracted && !used.has(keyOf(retract)) && !used.has(keyOf(retracted))
    const boundRetracted = retracted && !used.has(keyOf(retracted)) ? retracted : undefined
    const id = unusedId('Cyl_' + stem.slice(0, 56) + '_', [...existing, ...result])
    result.push({ id, name: stem.replaceAll('_', ' '), kind: 'cylinder', extend: v.name, extended,
      ...(dual ? { retract } : {}), ...(boundRetracted ? { retracted: boundRetracted } : {}),
      params: { solenoid: dual ? 'double' : 'single', tExtend: 400, tRetract: 400, stroke: 100, sensorBand: .02 } })
  }
  return result
}
