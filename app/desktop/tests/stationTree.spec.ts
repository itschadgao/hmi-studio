import { expect, it } from 'vitest'
import { hasLine, ownerOf, stationOf, stationTree, type Item } from '../src/projectTree.ts'

const item = (kind: Item['kind'], id: string, parts?: Item['parts']): Item =>
  ({ kind, id, name: id, detail: '', location: '', ...(parts && { parts }) })

it('leaves the scene and steps to the station that uses them and lists the rest apart', () => {
  const items = [item('plc', 'p'), item('sim', 'a', { sequence: 's1', design: 'd1' }), item('sim', 'b', { sequence: 's1', design: '' }),
    item('design', 'd1'), item('design', 'd2'), item('sequence', 's1'), item('sequence', 's2')]
  const { nodes, loose } = stationTree(items)
  expect(nodes.map(node => node.id)).toEqual(['p', 'a', 'b'])
  expect(loose.map(part => part.id)).toEqual(['d2', 's2'])
  expect(hasLine(items)).toBe(true)
  expect(stationOf(items, 's1')?.id).toBe('a')
  expect(stationOf(items, 's2')).toBeUndefined()
  expect(ownerOf(items, item('design', 'd1'))?.id).toBe('a')
  expect(ownerOf(items, item('design', 'd2'))).toBeUndefined()
})

it('keeps a project without stations flat and offers no line for a single one', () => {
  const items = [item('design', 'd1'), item('sequence', 's1')]
  expect(stationTree(items)).toEqual({ nodes: items, loose: [] })
  expect(hasLine([item('sim', 'a')])).toBe(false)
})
