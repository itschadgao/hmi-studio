import { expect, it } from 'vitest'
import { examples } from '../src/plc/vsim/examples.ts'
import { checkVSim } from '../src/plc/vsim/kernel/config.ts'
import { keyOf } from '../src/plc/vsim/kernel/model.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import { newProbe } from '../src/plc/vsim/kernel/spatial.ts'
import { relink, sameNames, signalVariables, stationSignals } from '../src/plc/vsim/linkSignals.ts'

it.each(examples.map(row => [row.config.name, row] as const))('renames every reference of %s so that it runs on a program with other names', (_, { config, sequence }) => {
  const signals = stationSignals(config)
  const swap = (source: string) => source.replace(/(?<![\w#.])[A-Za-z_]\w*(?![\w.#])/g, name => sequence.variables.some(row => keyOf(row.name) === keyOf(name)) ? name + '_New' : name)
  const program = { ...sequence, id: 'b'.repeat(12), variables: sequence.variables.map(row => ({ ...row, name: row.name + '_New' })),
    steps: sequence.steps.map(step => ({ ...step, actions: step.actions.map(action => ({ ...action, target: swap(action.target) })) })),
    transitions: sequence.transitions.map(row => ({ ...row, condition: swap(row.condition) })), rules: [] }
  expect(sameNames(signals, program)).toEqual({})
  const errors = (value: typeof config, logic: typeof sequence) => checkVSim({ ...value, scene: { ...value.scene, spatial: undefined } } as typeof config, logic).issues.filter(issue => issue.level === 'error').map(issue => issue.text)
  expect(errors(config, sequence)).toEqual([])
  const names = Object.fromEntries(signals.filter(row => row.name && sequence.variables.some(item => keyOf(item.name) === row.id)).map(row => [row.id, row.name + '_New']))
  const next = relink(config, program, names)
  expect(next.sequenceId).toBe(program.id)
  expect(errors(next, program)).toEqual([])
  expect(signalVariables(next, program).length).toBeGreaterThan(0)
})

it('keeps the names of 3D detection points, which are set in the scene', () => {
  const base = emptyVSim('a'.repeat(12))
  const config = { ...base, scene: { ...base.scene, spatial: { probes: [{ ...newProbe('photo' as never), id: 'p', name: '到位光电', node: '', input: 'AtMark', analog: '' }], targets: [] } } } as unknown as typeof base
  const [signal] = stationSignals(config)
  expect(signal).toMatchObject({ name: 'AtMark', fixed: true, dir: 'input', types: ['Bool'] })
})
