import { expect, it } from 'vitest'
import { appliedText, autoBind, sceneParts } from '../src/plc/vsim/assembly/apply.ts'
import { createPart, instrumentProbe } from '../src/plc/vsim/assembly/engine.ts'
import { beltSections } from '../src/plc/vsim/assembly/placement.ts'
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
  expect(appliedText({ name: '分拣线', bound: [{ part: '皮带', device: '主皮带' }], unbound: [], skipped: ['光电'], hiddenParts: ['主皮带'] })).toMatch(/皮带 → 主皮带.*输送带「主皮带」没有对应的输送机模型/)
})

it('joins butted belt sections, fixed or not, to one conveyor and leaves distant ones alone', () => {
  const section = (id: string, x: number, z = 0) => createPart('conveyor', [x, 0, z], { id, name: id, joint: 'fixed', stroke: 0, moving: '' })
  const line = [section('belt3', -4), section('belt', -1211.5), section('belt2', -607.75), section('belt4', 599.75), section('belt5', 1203.5)]
  const main = device('conveyor', 'belt', '主皮带')
  expect(autoBind([...line, section('spare', 0, 2000)], [main]).parts.map(p => p.device)).toEqual(['belt', 'belt', 'belt', 'belt', 'belt', ''])
  // Without a matching id the whole line still belongs to the only conveyor.
  expect(autoBind(line, [device('conveyor', 'main', '输送')]).bound).toHaveLength(5)
  // A second conveyor without a model may own the other sections, so nothing is guessed.
  expect(autoBind(line, [main, device('conveyor', 'infeed', '进料')]).bound).toHaveLength(1)
  const order = beltSections(autoBind(line, [main]).parts)
  expect(['belt', 'belt2', 'belt3', 'belt4', 'belt5'].map(id => order.get(id)!.index)).toEqual([0, 1, 2, 3, 4])
  expect(order.get('belt')!.start).toBe(0)
  expect(order.get('belt5')!.end).toBe(1)
  expect(order.get('belt3')!.start).toBeCloseTo((2 * 603.75) / (4 * 603.75 + 528))
})
