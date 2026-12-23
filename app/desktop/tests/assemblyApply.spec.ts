import { expect, it } from 'vitest'
import { appliedText, autoBind, sceneParts } from '../src/plc/vsim/assembly/apply.ts'
import { createPart, instrumentProbe } from '../src/plc/vsim/assembly/engine.ts'
import { newDevice } from '../src/plc/vsim/deviceDefaults.ts'
import { examples } from '../src/plc/vsim/examples.ts'
import type { Device } from '../src/plc/vsim/kernel/model.ts'

const device = (kind: Device['kind'], id: string, name = id) => ({ ...newDevice(kind, []), id, name }) as Device
const sequence = examples[0]!.sequence

it('binds parts to devices by id, then name, then the only one of a kind, and leaves the rest alone', () => {
  const parts = [
    createPart('conveyor', [0, 0, 0], { id: 'line', name: '输送' }),
    createPart('pusher', [0, 0, 0], { id: 'push1', name: 'A' }),
    createPart('pusher', [0, 0, 0], { id: 'p9', name: '2号推杆' }),
    createPart('box', [0, 0, 0], { id: 'belt', name: '底座' }),
  ]
  const devices = [device('conveyor', 'belt', '主皮带'), device('cylinder', 'Push1', '1号推杆'), device('cylinder', 'push2', '2号推杆'), device('signal', 'start')]
  const { parts: bound, bound: pairs } = autoBind(parts, devices)
  expect(bound.map(p => p.device)).toEqual(['belt', 'Push1', 'push2', ''])
  expect(pairs).toHaveLength(3)
  expect(parts.every(p => !p.device)).toBe(true)
  // Two equal candidates stay with the operator.
  const twins = [createPart('pusher', [0, 0, 0], { id: 'x' }), createPart('pusher', [0, 0, 0], { id: 'y' })]
  expect(autoBind(twins, devices).bound).toEqual([])
  // A chosen device is kept.
  const chosen = [{ ...parts[1]!, device: 'push2' }]
  expect(autoBind(chosen, devices).parts).toBe(chosen)
})

it('keeps the housing of a probe without a target and reports other mistakes unless lenient', () => {
  const beam = createPart('sensor', [0, 0, 0], { id: 'pe', name: '光电', probe: instrumentProbe('photo') })
  const encoder = createPart('encoder', [0, 0, 0], { id: 'enc', name: '编码器', probe: { ...instrumentProbe('encoder'), target: 'belt' } })
  const belt = createPart('conveyor', [0, 0, 0], { id: 'belt' })
  const quiet = sceneParts([beam, belt], [], sequence)
  expect(quiet.skipped).toEqual(['光电'])
  expect(quiet.parts[0]!.probe).toBeNull()
  expect(() => sceneParts([encoder, belt], [], sequence)).toThrow('编码器')
  expect(sceneParts([encoder, belt], [], sequence, true).skipped).toEqual(['编码器'])
  const lost = { ...belt, device: 'gone' }
  expect(() => sceneParts([lost], [], sequence)).toThrow('绑定已失效')
  expect(sceneParts([lost], [], sequence, true).parts[0]!.device).toBe('')
  expect(appliedText({ name: '分拣线', bound: [{ part: '皮带', device: '主皮带' }], unbound: [], skipped: ['光电'] })).toContain('皮带 → 主皮带')
})
