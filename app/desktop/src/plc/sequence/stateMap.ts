/** Automatic drawing of a step sequence as a state map. Steps sit in the cells of a grid, layer by layer from the
    initial step, and wrap to the next row of layers like text. Transitions run only in the channels between the cells,
    each on its own track, so a line never passes behind a step. */

export interface MapEdge { id: string; from: string; to: string; text: string }
export interface MapNode { id: string; x: number; y: number }
export interface MapLabel { x: number; y: number; width: number; text: string }
export interface MapRoute { id: string; from: string; to: string; points: [number, number][]; path: string; label: MapLabel | null }
export interface StateMap {
  width: number; height: number; nodeWidth: number; nodeHeight: number
  nodes: MapNode[]; routes: MapRoute[]; start: [number, number] | null
}

type Side = 'L' | 'R' | 'T' | 'B'
type Channel = { axis: 'V' | 'H'; index: number }
type Cell = { col: number; row: number }
type Plan = { edge: MapEdge; from: Side; to: Side; channels: Channel[]; straight: boolean }
type Line = [number, number, number, number]

const sides: Side[] = ['R', 'L', 'T', 'B']
/** Nominal grid pitch, used only to compare candidate routes. */
const PX = 240, PY = 100
export const LABEL_SIZE = 12
const textWidth = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2000 ? LABEL_SIZE : LABEL_SIZE * .58), 0)

function fitText(text: string, room: number) {
  if (textWidth(text) <= room) return text
  let short = ''
  for (const char of text) {
    if (textWidth(short + char + '…') > room) break
    short += char
  }
  return [...short].length >= 3 ? short.trimEnd() + '…' : ''
}

/** Layers of every connected part, the part with the initial step first. */
function layersOf(steps: string[], initial: string, edges: MapEdge[]) {
  const out = new Map<string, string[]>(steps.map(id => [id, []]))
  for (const edge of edges) if (edge.from !== edge.to) out.get(edge.from)!.push(edge.to)
  const state = new Map<string, 'open' | 'done'>(), back = new Set<string>()
  const parts: { order: string[] }[] = []
  for (const root of [...(out.has(initial) ? [initial] : []), ...steps]) {
    if (state.has(root)) continue
    const order: string[] = []
    const stack = [{ id: root, next: 0 }]
    state.set(root, 'open')
    while (stack.length) {
      const top = stack.at(-1)!, target = out.get(top.id)![top.next++]
      if (target === undefined) { state.set(top.id, 'done'); order.push(top.id); stack.pop() }
      else if (state.get(target) === 'open') back.add(top.id + '>' + target)
      else if (!state.has(target)) { state.set(target, 'open'); stack.push({ id: target, next: 0 }) }
    }
    parts.push({ order: order.reverse() })
  }
  return parts.map(({ order }) => {
    const members = new Set(order), rank = new Map(order.map(id => [id, 0])), parents = new Map<string, string[]>()
    for (const id of order) for (const to of out.get(id)!) {
      if (!members.has(to) || back.has(id + '>' + to)) continue
      rank.set(to, Math.max(rank.get(to)!, rank.get(id)! + 1))
      parents.set(to, [...(parents.get(to) ?? []), id])
    }
    const layers: string[][] = []
    for (const id of order) (layers[rank.get(id)!] ??= []).push(id)
    // Keep each branch at the height of the steps it comes from.
    const place = new Map<string, number>()
    for (const layer of layers) {
      const weight = new Map(layer.map(id => {
        const from = (parents.get(id) ?? []).map(parent => place.get(parent)! + (out.get(parent)!.indexOf(id) + 1) / 100)
        return [id, from.length ? from.reduce((a, b) => a + b, 0) / from.length : 0]
      }))
      layer.sort((a, b) => weight.get(a)! - weight.get(b)!)
      layer.forEach((id, i) => place.set(id, layer.length === 1 ? .5 : i / (layer.length - 1)))
    }
    return layers
  })
}

const channelOf = (cell: Cell, side: Side): Channel => side === 'L' ? { axis: 'V', index: cell.col } : side === 'R' ? { axis: 'V', index: cell.col + 1 }
  : side === 'T' ? { axis: 'H', index: cell.row } : { axis: 'H', index: cell.row + 1 }
const nominal = (channel: Channel) => channel.axis === 'V' ? channel.index * PX - PX / 2 : channel.index * PY - PY / 2
const same = (a: Channel, b: Channel) => a.axis === b.axis && a.index === b.index

/** Corner points of a route once every channel and port has a position. */
function corners(start: [number, number], end: [number, number], channels: Channel[], at: (channel: Channel, i: number) => number) {
  const points: [number, number][] = [start]
  channels.forEach((channel, i) => {
    const [x, y] = points.at(-1)!
    points.push(channel.axis === 'V' ? [at(channel, i), y] : [x, at(channel, i)])
  })
  if (channels.length) points.push(channels.at(-1)!.axis === 'V' ? [points.at(-1)![0], end[1]] : [end[0], points.at(-1)![1]])
  points.push(end)
  return points.filter((point, i) => !i || point[0] !== points[i - 1]![0] || point[1] !== points[i - 1]![1])
}
const linesOf = (points: [number, number][]): Line[] => points.slice(1).map((point, i) => [...points[i]!, ...point] as Line)
const crosses = (a: Line, b: Line) => {
  const flat = a[1] === a[3], other = b[1] === b[3]
  if (flat === other) return false
  const [h, v] = flat ? [a, b] : [b, a]
  return v[0] > Math.min(h[0], h[2]) && v[0] < Math.max(h[0], h[2]) && h[1] > Math.min(v[1], v[3]) && h[1] < Math.max(v[1], v[3])
}

function planRoutes(edges: MapEdge[], cells: Map<string, Cell>): Plan[] {
  const plans: Plan[] = [], drawn: Line[] = [], ports = new Map<string, number>(), straights = new Map<string, number>()
  const compareCrossings = edges.length <= 150
  const distance = (edge: MapEdge) => {
    const a = cells.get(edge.from)!, b = cells.get(edge.to)!
    return Math.abs(a.col - b.col) * 2 + Math.abs(a.row - b.row) + (a.row === b.row && Math.abs(a.col - b.col) === 1 ? 0 : 10) + (b.col > a.col ? 0 : .5)
  }
  const center = (cell: Cell, side: Side): [number, number] => [cell.col * PX + (side === 'L' ? -74 : side === 'R' ? 74 : 0), cell.row * PY + (side === 'T' ? -28 : side === 'B' ? 28 : 0)]
  for (const edge of [...edges].sort((a, b) => distance(a) - distance(b))) {
    const a = cells.get(edge.from)!, b = cells.get(edge.to)!
    let best: { plan: Plan; cost: number; lines: Line[] } | undefined
    const consider = (from: Side, to: Side, channels: Channel[], straight: boolean) => {
      const points = corners(center(a, from), center(b, to), channels, nominal), lines = linesOf(points)
      let cost = lines.reduce((sum, [x1, y1, x2, y2]) => sum + Math.abs(x1 - x2) + Math.abs(y1 - y2), 0) + 38 * (points.length - 2)
      cost += 16 * ((ports.get(edge.from + from) ?? 0) + (ports.get(edge.to + to) ?? 0))
      if (compareCrossings) for (const line of lines) for (const other of drawn) if (crosses(line, other)) cost += 45
      if (!best || cost < best.cost - .001) best = { plan: { edge, from, to, channels, straight }, cost, lines }
    }
    const pair = [edge.from, edge.to].sort().join('>')
    if (a.row === b.row && Math.abs(a.col - b.col) === 1 && (straights.get(pair) ?? 0) < 2) {
      consider(b.col > a.col ? 'R' : 'L', b.col > a.col ? 'L' : 'R', [], true)
      straights.set(pair, (straights.get(pair) ?? 0) + 1)
    } else for (const from of sides) for (const to of sides) {
      if (edge.from === edge.to && from === to) continue
      const first = channelOf(a, from), last = channelOf(b, to)
      if (same(first, last)) consider(from, to, [first], false)
      else if (first.axis !== last.axis) consider(from, to, [first, last], false)
      else {
        const between = first.axis === 'V' ? [a.row, a.row + 1, b.row, b.row + 1] : [a.col, a.col + 1, b.col, b.col + 1]
        for (const index of new Set(between)) consider(from, to, [first, { axis: first.axis === 'V' ? 'H' : 'V', index }, last], false)
      }
    }
    const { plan, lines } = best!
    plans.push(plan)
    drawn.push(...lines)
    for (const key of [edge.from + plan.from, edge.to + plan.to]) ports.set(key, (ports.get(key) ?? 0) + 1)
  }
  return plans
}

/** Where each route touches its steps, as an offset from the middle of that side. */
function assignPorts(plans: Plan[], cells: Map<string, Cell>, nodeWidth: number, nodeHeight: number, initial: string) {
  const taken = new Map<string, Set<number>>(), offsets = new Map<Plan, { from: number; to: number }>()
  const use = (key: string, offset: number) => { taken.set(key, (taken.get(key) ?? new Set()).add(offset)); return offset }
  const dy = Math.floor(nodeHeight / 5.5), dx = Math.floor(nodeWidth / 8)
  use(initial + 'L', 0)
  const lanes = new Map<string, Plan[]>()
  for (const plan of plans) if (plan.straight) {
    const key = [plan.edge.from, plan.edge.to].sort().join('>')
    lanes.set(key, [...(lanes.get(key) ?? []), plan])
  }
  for (const group of lanes.values()) group.forEach((plan, i) => {
    const offset = group.length === 1 ? 0 : i ? dy : -dy
    use(plan.edge.from + plan.from, offset); use(plan.edge.to + plan.to, offset)
    offsets.set(plan, { from: offset, to: offset })
  })
  const pick = (id: string, side: Side, toward: number) => {
    const key = id + side, step = side === 'L' || side === 'R' ? dy : dx
    const slots = side === 'L' || side === 'R' ? [2, 1, 0, -1, -2] : [1, 2, 3, 0, -1, -2, -3]
    const order = slots.map(slot => slot * step * (toward < 0 ? -1 : 1))
    return use(key, order.find(offset => !taken.get(key)?.has(offset)) ?? order[0]!)
  }
  for (const plan of plans) if (!plan.straight) {
    const a = cells.get(plan.edge.from)!, b = cells.get(plan.edge.to)!
    const toward = (side: Side, here: Cell, there: Cell, near: Channel | undefined) => side === 'L' || side === 'R'
      ? near?.axis === 'H' ? nominal(near) - here.row * PY : there.row - here.row
      : near?.axis === 'V' ? nominal(near) - here.col * PX : there.col - here.col
    offsets.set(plan, { from: pick(plan.edge.from, plan.from, toward(plan.from, a, b, plan.channels[1])),
      to: pick(plan.edge.to, plan.to, toward(plan.to, b, a, plan.channels.at(-2))) })
  }
  return offsets
}

/** Gives overlapping runs in one channel different tracks. */
function assignTracks(plans: Plan[], cells: Map<string, Cell>, offsets: Map<Plan, { from: number; to: number }>) {
  const runs = new Map<string, { plan: Plan; i: number; low: number; high: number }[]>()
  for (const plan of plans) {
    const a = cells.get(plan.edge.from)!, b = cells.get(plan.edge.to)!, port = offsets.get(plan)!
    plan.channels.forEach((channel, i) => {
      const along = (cell: Cell, offset: number) => channel.axis === 'V' ? cell.row * PY + offset / 2 : cell.col * PX + offset / 2
      const ends = [i ? nominal(plan.channels[i - 1]!) : along(a, port.from), i < plan.channels.length - 1 ? nominal(plan.channels[i + 1]!) : along(b, port.to)]
      const key = channel.axis + channel.index
      runs.set(key, [...(runs.get(key) ?? []), { plan, i, low: Math.min(...ends), high: Math.max(...ends) }])
    })
  }
  const tracks = new Map<Plan, number[]>(plans.map(plan => [plan, []])), counts = new Map<string, number>()
  for (const [key, list] of runs) {
    const ends: number[] = []
    for (const run of list.sort((a, b) => a.low - b.low || a.high - b.high)) {
      let track = ends.findIndex(end => end < run.low - 4)
      if (track < 0) track = ends.length
      ends[track] = run.high
      tracks.get(run.plan)![run.i] = track
    }
    counts.set(key, ends.length)
  }
  return { tracks, counts }
}

function rounded(points: [number, number][], entry: Side) {
  let path = `M${points[0]![0]} ${points[0]![1]}`
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1]!, [x, y] = points[i]!, [nx, ny] = points[i + 1]!
    const radius = Math.min(6, (Math.abs(x - px) + Math.abs(y - py)) / 2, (Math.abs(nx - x) + Math.abs(ny - y)) / 2)
    path += `L${x - Math.sign(x - px) * radius} ${y - Math.sign(y - py) * radius}Q${x} ${y} ${x + Math.sign(nx - x) * radius} ${y + Math.sign(ny - y) * radius}`
  }
  const head = { L: 'm-6-4l6 4l-6 4', R: 'm6-4l-6 4l6 4', T: 'm-4-6l4 6l4-6', B: 'm-4 6l4-6l4 6' }[entry]
  return `${path}L${points.at(-1)!.join(' ')}${head}`
}

function drawGrid(steps: string[], initial: string, edges: MapEdge[], columns: number, room: number, compact: boolean): StateMap {
  const nodeWidth = compact ? 124 : 148, nodeHeight = compact ? 38 : 56
  const cells = new Map<string, Cell>()
  let rows = 0, used = 1
  for (const layers of layersOf(steps, initial, edges)) for (let at = 0; at < layers.length; at += columns) {
    const band = layers.slice(at, at + columns)
    const most = Math.max(...band.map(layer => layer.length)), height = most === 2 && !compact ? 3 : most
    band.forEach((layer, col) => layer.forEach((id, i) => cells.set(id, { col,
      row: rows + (layer.length === 1 ? Math.floor((height - 1) / 2) : Math.round(i * (height - 1) / (layer.length - 1))) })))
    rows += height
    used = Math.max(used, band.length)
  }
  const plans = planRoutes(edges, cells)
  const offsets = assignPorts(plans, cells, nodeWidth, nodeHeight, initial)
  const { tracks, counts } = assignTracks(plans, cells, offsets)
  const count = (axis: 'V' | 'H', index: number) => counts.get(axis + index) ?? 0
  const pitchV = compact ? 8 : 10, pitchH = compact ? 8 : 18, stub = compact ? 13 : 16
  const starts = steps.includes(initial) && cells.get(initial)!.col === 0

  const widths = Array.from({ length: used + 1 }, (_, i) => {
    const lines = count('V', i) * pitchV
    if (!i) return 8 + lines + (starts ? 32 : lines ? stub : 0)
    if (i === used) return lines ? stub + lines + 4 : 8
    return compact ? Math.max(34, stub * 2 + lines) : Math.max(116, stub + lines + 96)
  })
  // Spare room goes to the gaps, where the conditions are written.
  const natural = widths.reduce((a, b) => a + b, 0) + used * nodeWidth
  if (used > 1) for (let i = 1; i < used; i++) widths[i]! += Math.floor(Math.max(0, Math.min(compact ? 24 : 72, (room - natural) / (used - 1))))
  const heights = Array.from({ length: rows + 1 }, (_, i) => {
    const lines = count('H', i) * pitchH
    return !i || i === rows ? lines ? lines + (compact ? 12 : 20) : 10 : Math.max(compact ? 24 : 40, lines + (compact ? 18 : 28))
  })
  const left: number[] = [], top: number[] = [], channelX: number[] = [], channelY: number[] = []
  let x = 0, y = 0
  for (let i = 0; i <= used; i++) { channelX.push(x); x += widths[i]!; left.push(x); if (i < used) x += nodeWidth }
  for (let i = 0; i <= rows; i++) { channelY.push(y); y += heights[i]!; top.push(y); if (i < rows) y += nodeHeight }

  const at = (channel: Channel, track: number) => channel.axis === 'V' ? channelX[channel.index]! + (channel.index ? stub : 8) + track * pitchV
    : channelY[channel.index]! + (compact ? 9 : 19) + track * pitchH
  const port = (id: string, side: Side, offset: number): [number, number] => {
    const cell = cells.get(id)!, nx = left[cell.col]!, ny = top[cell.row]!
    return side === 'L' ? [nx, ny + nodeHeight / 2 + offset] : side === 'R' ? [nx + nodeWidth, ny + nodeHeight / 2 + offset]
      : side === 'T' ? [nx + nodeWidth / 2 + offset, ny] : [nx + nodeWidth / 2 + offset, ny + nodeHeight]
  }
  const nodes = steps.map(id => ({ id, x: left[cells.get(id)!.col]!, y: top[cells.get(id)!.row]! }))
  const drawn = plans.map(plan => {
    const offset = offsets.get(plan)!, own = tracks.get(plan)!
    const points = corners(port(plan.edge.from, plan.from, offset.from), port(plan.edge.to, plan.to, offset.to), plan.channels, (channel, i) => at(channel, own[i]!))
    return { plan, points }
  })
  const labels = compact ? new Map<string, MapLabel>() : placeLabels(drawn.map(({ plan, points }) => ({ edge: plan.edge, points })), nodes, nodeWidth, nodeHeight)
  const byId = new Map(drawn.map(({ plan, points }) => [plan.edge.id, { id: plan.edge.id, from: plan.edge.from, to: plan.edge.to, points,
    path: rounded(points, plan.to), label: labels.get(plan.edge.id) ?? null }]))
  const first = starts ? cells.get(initial)! : undefined
  return { width: x, height: y, nodeWidth, nodeHeight, nodes, routes: edges.map(edge => byId.get(edge.id)!),
    start: first ? [left[0]! - 24, top[first.row]! + nodeHeight / 2] : null }
}

/** Writes each condition along a horizontal run of its line, where nothing else is. */
function placeLabels(routes: { edge: MapEdge; points: [number, number][] }[], nodes: MapNode[], nodeWidth: number, nodeHeight: number) {
  type Box = [number, number, number, number]
  const meets = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
  const solid: Box[] = nodes.map(node => [node.x - 3, node.y - 2, node.x + nodeWidth + 3, node.y + nodeHeight + 2])
  const lines = routes.flatMap(({ points }) => linesOf(points))
  const flat = lines.filter(line => line[1] === line[3]).map(([x1, y1, x2]): Box => [Math.min(x1, x2), y1 - 1, Math.max(x1, x2), y1 + 1])
  const upright = lines.filter(line => line[1] !== line[3]).map(([x1, y1, , y2]): Box => [x1 - 1, Math.min(y1, y2), x1 + 1, Math.max(y1, y2)])
  const labels = new Map<string, MapLabel>()
  for (const { edge, points } of routes) {
    let best: { label: MapLabel; box: Box; score: number } | undefined
    for (const [x1, y1, x2, y2] of linesOf(points)) {
      const length = Math.abs(x2 - x1)
      if (y1 !== y2 || length < 40 || !edge.text) continue
      // A stub that ends in an upright run may only use its own side of it.
      const text = fitText(edge.text, Math.min(length - 10, 190))
      if (!text) continue
      const width = textWidth(text), low = Math.min(x1, x2) + 4, high = Math.max(x1, x2) - 4 - width
      for (const x of new Set([(low + high) / 2, low, high])) for (const above of [true, false]) {
        const base = above ? y1 - 5 : y1 + 14, box: Box = [x - 2, base - 11, x + width + 2, base + 3]
        if (solid.some(other => meets(box, other)) || flat.some(other => meets(box, other))) continue
        const score = [...text].length * 4 + (text === edge.text ? 30 : 0) + (above ? 2 : 0) - upright.filter(other => meets(box, other)).length * 14
        if (!best || score > best.score) best = { label: { x, y: base, width, text }, box, score }
      }
    }
    if (best) { labels.set(edge.id, best.label); solid.push(best.box) }
  }
  return labels
}

/** Above this the conditions leave the drawing, so all steps stay in view. */
export const COMPACT_STEPS = 12

/** Lays out the steps, given in step number order, for a pane of this width. */
export function layoutStates(steps: string[], initial: string, edges: MapEdge[], width: number, compact = false): StateMap {
  const known = new Set(steps), usable = edges.filter(edge => known.has(edge.from) && known.has(edge.to))
  const small = compact || steps.length > COMPACT_STEPS || width < 500
  let columns = Math.max(1, Math.min(10, Math.floor(width / (small ? 158 : 250)) + 1))
  let map = drawGrid(steps, initial, usable, columns, width, small)
  while (map.width > width && columns > 1) map = drawGrid(steps, initial, usable, --columns, width, small)
  return map
}
