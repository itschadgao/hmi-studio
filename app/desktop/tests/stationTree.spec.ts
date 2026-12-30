import { expect, it } from 'vitest'
import { hasLine, ownerOf, ownScene, plcOf, stationTree, unusedScenes, type Item } from '../src/projectTree.ts'

const item = (kind: Item['kind'], id: string, parts?: Item['parts']): Item =>
  ({ kind, id, name: id, detail: '', location: '', ...(parts && { parts }) })

it('leaves the scene to its station, leaves unused scenes out and keeps the logic with the PLC projects', () => {
  const items = [item('plc', 'p'), item('hmi', 'h'), item('docs', 'n'), item('sim', 'a', { sequence: 's1', design: 'd1' }), item('sim', 'b', { sequence: 's1', design: '' }),
    item('design', 'd1'), item('design', 'd2'), item('sequence', 's1'), item('sequence', 's2')]
  const { hmi, plc, logic, stations, scenes, nodes } = stationTree(items)
  expect(stations.map(node => node.id)).toEqual(['a', 'b'])
  expect(plc.map(node => node.id)).toEqual(['p'])
  expect(hmi.map(node => node.id)).toEqual(['h'])
  expect(nodes.map(node => node.id)).toEqual(['n'])
  expect(scenes).toEqual([])
  expect(unusedScenes(items).map(node => node.id)).toEqual(['d2'])
  expect(logic.map(node => node.id)).toEqual(['s1', 's2'])
  expect(hasLine(items)).toBe(true)
  expect(ownerOf(items, item('design', 'd1'))?.id).toBe('a')
  expect(ownerOf(items, item('design', 'd2'))).toBeUndefined()
})

it('lists the scenes as the simulation while there is no station, and starts the simulation with the first station', () => {
  const items = [item('design', 'd1')], logic = item('sequence', 's1')
  const pid = item('pid', 'x'), cam = item('cam', 'y')
  expect(stationTree([...items, logic, pid, cam])).toEqual({ hmi: [], plc: [], logic: [logic], stations: [], scenes: items, tools: [pid, cam], nodes: [] })
  expect(hasLine(items)).toBe(false)
  expect(hasLine([item('sim', 'a')])).toBe(true)
})

it('offers the scene of a station for deletion only when no other station shows it', () => {
  const a = item('sim', 'a', { sequence: '', design: 'd1' }), b = item('sim', 'b', { sequence: '', design: 'd1' })
  const c = item('sim', 'c', { sequence: '', design: 'd2' }), empty = item('sim', 'e', { sequence: '', design: '' })
  const items = [a, b, c, empty, item('design', 'd1'), item('design', 'd2')]
  expect(ownScene(items, a)).toBeUndefined()
  expect(ownScene(items, c)?.id).toBe('d2')
  expect(ownScene(items, empty)).toBeUndefined()
})

it('lists logic under the PLC project chosen for it, and under the only one when none is', () => {
  const one = item('plc', 'p1'), two = item('plc', 'p2')
  expect(plcOf([one, two], 'p2')).toBe(two)
  expect(plcOf([one, two], '')).toBeUndefined()
  expect(plcOf([one, two], 'gone')).toBeUndefined()
  expect(plcOf([one], undefined)).toBe(one)
  expect(plcOf([], undefined)).toBeUndefined()
})
