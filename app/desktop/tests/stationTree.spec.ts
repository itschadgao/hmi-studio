import { expect, it } from 'vitest'
import { hasLine, ownerOf, stationOf, stationTree, type Item } from '../src/projectTree.ts'

const item = (kind: Item['kind'], id: string, parts?: Item['parts']): Item =>
  ({ kind, id, name: id, detail: '', location: '', ...(parts && { parts }) })

it('leaves the scene and steps to the station that uses them and lists the rest apart', () => {
  const items = [item('plc', 'p'), item('hmi', 'h'), item('docs', 'n'), item('sim', 'a', { sequence: 's1', design: 'd1' }), item('sim', 'b', { sequence: 's1', design: '' }),
    item('design', 'd1'), item('design', 'd2'), item('sequence', 's1'), item('sequence', 's2')]
  const { hmi, plc, stations, nodes, loose } = stationTree(items)
  expect(stations.map(node => node.id)).toEqual(['a', 'b'])
  expect(plc.map(node => node.id)).toEqual(['p'])
  expect(hmi.map(node => node.id)).toEqual(['h'])
  expect(nodes.map(node => node.id)).toEqual(['n'])
  expect(loose.map(part => part.id)).toEqual(['d2', 's2'])
  expect(hasLine(items)).toBe(true)
  expect(stationOf(items, 's1')?.id).toBe('a')
  expect(stationOf(items, 's2')).toBeUndefined()
  expect(ownerOf(items, item('design', 'd1'))?.id).toBe('a')
  expect(ownerOf(items, item('design', 'd2'))).toBeUndefined()
})

it('keeps a project without stations flat apart from its calculation files, and starts the simulation with the first station', () => {
  const items = [item('design', 'd1'), item('sequence', 's1')]
  const pid = item('pid', 'x'), cam = item('cam', 'y')
  expect(stationTree([...items, pid, cam])).toEqual({ hmi: [], plc: [], stations: [], tools: [pid, cam], nodes: items, loose: [] })
  expect(hasLine(items)).toBe(false)
  expect(hasLine([item('sim', 'a')])).toBe(true)
})
