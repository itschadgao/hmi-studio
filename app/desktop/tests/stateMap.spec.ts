import { describe, expect, it } from 'vitest'
import { layoutStates, type MapEdge, type StateMap } from '../src/plc/sequence/stateMap.ts'

const edge = (from: number, to: number, i = 0): MapEdge => ({ id: `t${from}-${to}-${i}`, from: 's' + from, to: 's' + to, text: '启动按钮 且 非 故障' })
const steps = (n: number) => Array.from({ length: n }, (_, i) => 's' + (i + 1))
const node = (map: StateMap, id: number) => map.nodes.find(n => n.id === 's' + id)!

/** No line behind a step, no label on a step or on another label, everything inside the drawing. */
function sound(map: StateMap, edges: MapEdge[]) {
  expect(map.routes.map(r => r.id)).toEqual(edges.map(e => e.id))
  const { nodeWidth: w, nodeHeight: h } = map
  map.nodes.forEach((a, i) => map.nodes.slice(i + 1).forEach(b => expect(Math.abs(a.x - b.x) >= w || Math.abs(a.y - b.y) >= h).toBe(true)))
  const boxes: number[][] = []
  for (const route of map.routes) {
    route.points.slice(1).forEach(([x2, y2], i) => {
      const [x1, y1] = route.points[i]!
      expect(x1 === x2 || y1 === y2).toBe(true)
      for (const x of [x1, x2]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(map.width) }
      for (const y of [y1, y2]) { expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(map.height) }
      for (const n of map.nodes) expect(Math.max(x1, x2) > n.x && Math.min(x1, x2) < n.x + w && Math.max(y1, y2) > n.y && Math.min(y1, y2) < n.y + h,
        `${route.id} behind ${n.id}`).toBe(false)
    })
    if (route.label) {
      const { x, y, width } = route.label, box = [x, y - 10, x + width, y + 2]
      for (const other of [...boxes, ...map.nodes.map(n => [n.x, n.y, n.x + w, n.y + h])])
        expect(box[0]! < other[2]! && other[0]! < box[2]! && box[1]! < other[3]! && other[1]! < box[3]!).toBe(false)
      boxes.push(box)
    }
  }
}

describe('state map', () => {
  it('draws the sorting line from left to right with both ejectors behind the running step', () => {
    const edges = [edge(1, 2), edge(2, 3), edge(2, 4), edge(2, 1), edge(3, 2), edge(4, 2)]
    const map = layoutStates(steps(4), 's1', edges, 800)
    sound(map, edges)
    expect(node(map, 1).x).toBeLessThan(node(map, 2).x)
    expect(node(map, 1).y).toBe(node(map, 2).y)
    expect(node(map, 3).x).toBe(node(map, 4).x)
    expect(node(map, 3).y).toBeLessThan(node(map, 2).y)
    expect(node(map, 4).y).toBeGreaterThan(node(map, 2).y)
    expect(map.width).toBeLessThanOrEqual(800)
    expect(map.routes.every(route => route.label)).toBe(true)
  })
  it('wraps a long sequence instead of growing sideways', () => {
    const edges = [...Array.from({ length: 29 }, (_, i) => edge(i + 1, i + 2)), edge(30, 1), edge(12, 28), edge(20, 5)]
    const map = layoutStates(steps(30), 's1', edges, 800)
    sound(map, edges)
    expect(map.width).toBeLessThanOrEqual(800)
    expect(map.height).toBeLessThan(700)
  })
  it('keeps unreachable steps, loops on one step and parallel transitions', () => {
    const edges = [edge(1, 2), edge(1, 2, 1), edge(1, 2, 2), edge(2, 2), edge(3, 2)]
    const map = layoutStates(steps(4), 's1', edges, 800)
    sound(map, edges)
    expect(node(map, 3).y).toBeGreaterThan(node(map, 1).y)
    expect(layoutStates(['a'], 'a', [], 300).nodes).toHaveLength(1)
    expect(layoutStates([], '', [], 300).nodes).toEqual([])
  })
  it('ignores transitions to steps that no longer exist', () =>
    expect(layoutStates(steps(2), 's1', [edge(1, 2), edge(1, 9)], 800).routes).toHaveLength(1))
  it('never runs a line behind a step, whatever the graph', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 120; round++) {
      const n = 2 + random(26), edges = Array.from({ length: n + random(n) }, (_, i) => edge(1 + random(n), 1 + random(n), i))
      sound(layoutStates(steps(n), 's1', edges, [340, 620, 800, 1200][random(4)]!), edges)
    }
  })
  it('stays quick at the size limit', () => {
    const edges = Array.from({ length: 400 }, (_, i) => edge(1 + i % 200, 1 + (i * 7 + (i % 3 ? 1 : 40)) % 200, i))
    const start = performance.now()
    sound(layoutStates(steps(200), 's1', edges, 800), edges)
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
