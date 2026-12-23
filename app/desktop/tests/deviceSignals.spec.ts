import { expect, it } from 'vitest'
import { newDevice } from '../src/plc/vsim/deviceDefaults.ts'
import { nameSignals, pendingSignals, takenNames } from '../src/plc/vsim/deviceSignals.ts'
import { examples } from '../src/plc/vsim/examples.ts'

const { config, sequence } = examples[0]!

it('names the command and end positions of a new cylinder and skips names in use', () => {
  const draft = { ...config, sequenceId: 'a'.repeat(12) }
  const taken = takenNames(draft, sequence)
  const { device, names } = nameSignals(newDevice('cylinder', draft.devices), taken)
  expect(names).toHaveLength(3)
  expect(new Set([...taken, ...names.map(name => name.toLowerCase())]).size).toBe(taken.size + 3)
  const generated = new Set(names.map(name => name.toLowerCase()))
  const rows = pendingSignals({ ...draft, devices: [...draft.devices, device] }, sequence, generated)
  expect(rows.map(row => [row.name, row.dir, row.type])).toEqual([[names[0], 'output', 'Bool'], [names[1], 'input', 'Bool'], [names[2], 'input', 'Bool']])
  // A deleted device leaves nothing behind.
  expect(pendingSignals(draft, sequence, generated)).toEqual([])
  const again = nameSignals(newDevice('cylinder', draft.devices), new Set([...taken, ...generated]))
  expect(again.names.some(name => names.includes(name))).toBe(false)
})
