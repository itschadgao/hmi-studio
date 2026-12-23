import { expect, it } from 'vitest'
import { hasLine, stationOf, stationTree, type Item } from '../src/projectTree.ts'

const item = (kind: Item['kind'], id: string, parts?: Item['parts']): Item =>
  ({ kind, id, name: id, detail: '', location: '', ...(parts && { parts }) })

it('puts scenes under every station that uses them, leaves its steps to the station and lists the rest apart', () => {
  const items = [item('plc', 'p'), item('sim', 'a', { sequence: 's1', design: 'd1' }), item('sim', 'b', { sequence: 's1', design: '' }),
    item('design', 'd1'), item('design', 'd2'), item('sequence', 's1'), item('sequence', 's2')]
  const { nodes, loose } = stationTree(items)
  expect(nodes.map(node => [node.item.id, node.children.map(part => part.id)])).toEqual([['p', []], ['a', ['d1']], ['b', []]])
  expect(loose.map(part => part.id)).toEqual(['d2', 's2'])
  expect(hasLine(items)).toBe(true)
  expect(stationOf(items, 's1')?.id).toBe('a')
  expect(stationOf(items, 's2')).toBeUndefined()
})

it('keeps a project without stations flat and offers no line for a single one', () => {
  const items = [item('design', 'd1'), item('sequence', 's1')]
  expect(stationTree(items)).toEqual({ nodes: items.map(child => ({ item: child, children: [] })), loose: [] })
  expect(hasLine([item('sim', 'a')])).toBe(false)
})
