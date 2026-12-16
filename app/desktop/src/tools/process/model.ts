// Numeric limits also bound the amount of work per interactive update.
export interface Setting {
  label: string; unit: string; initial: number; min: number; max: number; integer: boolean
  choices?: readonly string[]
}
export type Settings = Record<string, Setting>
export type Values<S extends Settings> = { [K in keyof S]: number }
export function field(label: string, unit: string, initial: number, min: number, max: number, integer = false): Setting {
  return { label, unit, initial, min, max, integer }
}
export function choice(label: string, choices: string[], initial = 0): Setting {
  return { ...field(label, '', initial, 0, choices.length - 1, true), choices }
}
export function defaults<S extends Settings>(schema: S) {
  return Object.fromEntries(Object.entries(schema).map(([k, f]) => [k, f.initial])) as Values<S>
}
export function validate<S extends Settings>(schema: S, values: Values<S>) {
  for (const [k, f] of Object.entries(schema)) {
    const v = values[k]!
    if (!Number.isFinite(v) || v < f.min || v > f.max || (f.integer && !Number.isInteger(v))) {
      throw new Error(f.label + '需为 ' + f.min + ' 至 ' + f.max + ' 之间的' + (f.integer ? '整数' : '数值') + '。')
    }
  }
}
export const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v))

/** Earliest sample in the final uninterrupted in-band interval, or null if it never recovers. */
export function recovery<T>(rows: T[], start: number, inside: (r: T) => boolean) {
  let n = rows.length
  while (n > start && inside(rows[n - 1]!)) n--
  return n < rows.length ? n : null
}
