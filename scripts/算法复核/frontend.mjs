import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Load the single static JSON import as a module without changing the application source.
registerHooks({ load(url, context, next) {
  if (url.endsWith('/hmi/plc_defaults/vsim/pick_place/sequence.json')) {
    return { format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8').replace(/^\uFEFF/, ''), shortCircuit: true }
  }
  return next(url, context)
} })

export const cam = await import('../../app/desktop/src/plc/cam/engine.ts')
export const motion = await import('../../app/desktop/src/plc/motion/engine.ts')
export const sizing = await import('../../app/desktop/src/plc/sizing/engine.ts')
export const pid = await import('../../app/desktop/src/plc/pid/engine.ts')
export const sequence = await import('../../app/desktop/src/plc/sequence/engine.ts')
export const timing = await import('../../app/desktop/src/plc/timing/engine.ts')
export const convert = await import('../../app/desktop/src/tools/convert.ts')
export const mechanics = await import('../../app/desktop/src/tools/mechanics.ts')
export const stopping = await import('../../app/desktop/src/tools/stopping.ts')
export const winder = await import('../../app/desktop/src/tools/winder.ts')
export const cutting = await import('../../app/desktop/src/tools/cutting.ts')
export const path = await import('../../app/desktop/src/tools/path.ts')
export const modbus = await import('../../app/desktop/src/tools/modbus.ts')

export function jsonNumber(_key, value) {
  return typeof value === 'number' && !Number.isFinite(value) ? { $number: String(value) } : value
}
