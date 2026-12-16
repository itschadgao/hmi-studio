// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import html from '../../../examples/技术支持接线识图/index.html?raw'
import { ToolsModule } from '../src/tools/ToolsModule.tsx'
import { heightOf, locate, route, widthOf, wiringCases, wiringText, type Variant } from '../src/tools/wiring/cases.ts'

afterEach(cleanup)
const all = wiringCases.flatMap(c => c.variants.map(v => ({ name: c.title + ' · ' + v.name, v })))
const find = (key: string, variant: string) => wiringCases.find(c => c.key === key)!.variants.find(v => v.key === variant)!

/** Terminals joined by wires alone. Parts such as coils and resistors keep their two sides apart. */
function nets(v: Variant): Set<string>[] {
  const groups: Set<string>[] = []
  for (const w of v.wires) {
    const hit = groups.filter(g => g.has(w.from) || g.has(w.to))
    const merged = new Set([w.from, w.to, ...hit.flatMap(g => [...g])])
    for (const g of hit) groups.splice(groups.indexOf(g), 1)
    groups.push(merged)
  }
  return groups
}
const joined = (v: Variant, a: string, b: string) => nets(v).some(g => g.has(a) && g.has(b))

it.each(all)('$name has no short circuit and one colour per net', ({ v }) => {
  for (const id of ['ps', 'pb']) expect(joined(v, id + '.p', id + '.n')).toBe(false)
  expect(joined(v, 'v.p', 'v.c')).toBe(false)
  for (const net of nets(v)) {
    const colours = new Set(v.wires.filter(w => net.has(w.from)).map(w => w.net))
    expect([...colours]).toHaveLength(1)
    if (net.has('ps.p') || net.has('pb.p')) expect([...colours]).toEqual(['p24'])
    if (net.has('ps.n') || net.has('pb.n')) expect([...colours]).toEqual(['n0'])
  }
})

it.each(all)('$name is drawn without overlaps or wires behind blocks', ({ v }) => {
  const boxes = v.devices.map(d => ({ id: d.id, x1: d.x, y1: d.y, x2: d.x + widthOf(d), y2: d.y + heightOf(d) }))
  for (const a of boxes) {
    expect(a.x2).toBeLessThanOrEqual(704)
    expect(a.y2).toBeLessThanOrEqual(v.height)
    for (const b of boxes) if (a !== b) expect(a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2, a.id + '/' + b.id).toBe(false)
  }
  const owner = nets(v)
  const segments = v.wires.flatMap(w => {
    const points = route(v, w)
    return points.slice(1).map((b, i) => ({ a: points[i]!, b, net: owner.findIndex(g => g.has(w.from)), name: w.from + '>' + w.to }))
  })
  for (const s of segments) {
    expect(s.a[0] === s.b[0] || s.a[1] === s.b[1], s.name + ' is orthogonal').toBe(true)
    const [x1, x2] = [Math.min(s.a[0], s.b[0]), Math.max(s.a[0], s.b[0])], [y1, y2] = [Math.min(s.a[1], s.b[1]), Math.max(s.a[1], s.b[1])]
    for (const box of boxes) expect(x1 < box.x2 && box.x1 < x2 && y1 < box.y2 && box.y1 < y2
      || (y1 === y2 && x1 < box.x2 && box.x1 < x2 && y1 > box.y1 && y1 < box.y2)
      || (x1 === x2 && y1 < box.y2 && box.y1 < y2 && x1 > box.x1 && x1 < box.x2), s.name + ' through ' + box.id).toBe(false)
    for (const t of segments) if (s.net !== t.net) {
      const [tx1, tx2] = [Math.min(t.a[0], t.b[0]), Math.max(t.a[0], t.b[0])], [ty1, ty2] = [Math.min(t.a[1], t.b[1]), Math.max(t.a[1], t.b[1])]
      const along = (y1 === y2 && ty1 === ty2 && y1 === ty1 && x1 <= tx2 && tx1 <= x2) || (x1 === x2 && tx1 === tx2 && x1 === tx1 && y1 <= ty2 && ty1 <= y2)
      expect(along, s.name + ' over ' + t.name).toBe(false)
    }
  }
})

it('connects each circuit the way the manuals show', () => {
  // Manual TS600 p15: PNP puts the supply minus on SS0, NPN puts plus there.
  for (const target of ['plc', 'servo']) {
    expect(joined(find('pnp', target), 'in.c', 'ps.n')).toBe(true)
    expect(joined(find('npn', target), 'in.c', 'ps.p')).toBe(true)
  }
  expect(joined(find('relay', 'npn'), 'out.c', 'ps.n') && joined(find('relay', 'npn'), 'k.a', 'ps.p')).toBe(true)
  expect(joined(find('relay', 'pnp'), 'out.c', 'ps.p') && joined(find('relay', 'pnp'), 'k.b', 'ps.n')).toBe(true)
  // Manual DA180 p53.
  const npn = find('oc', 'npn'), pnp = find('oc', 'pnp'), res = find('oc', 'res')
  expect(['d.pp', 'd.sp'].every(pin => joined(npn, pin, 'ps.p')) && joined(npn, 'd.pn', 'c.y0') && joined(npn, 'c.com', 'ps.n')).toBe(true)
  expect(['d.pn', 'd.sn'].every(pin => joined(pnp, pin, 'ps.n')) && joined(pnp, 'd.pp', 'c.y0') && joined(pnp, 'c.com', 'ps.p')).toBe(true)
  // 24 V must never reach PULS+ without the series resistor in the loop.
  expect(joined(res, 'd.pn', 'c.y0')).toBe(false)
  expect(joined(res, 'r1.a', 'c.y0') && joined(res, 'r1.b', 'd.pn')).toBe(true)
  // Manual GD350 p44: PW is the common of the inputs.
  expect(joined(find('inverter', 'NPN-in'), 'v.w', 'v.p')).toBe(true)
  expect(joined(find('inverter', 'PNP-in'), 'v.w', 'v.c')).toBe(true)
  expect(joined(find('inverter', 'NPN-ext'), 'v.w', 'ps.p')).toBe(true)
  expect(joined(find('inverter', 'PNP-ext'), 'v.w', 'ps.n')).toBe(true)
  // Sample DA200A p32: CN8 takes 24 V on pins 1 and 2 and feeds the brake from 3 and 4.
  const cn8 = find('brake', 'cn8')
  expect(joined(cn8, 'pb.p', 'd.p') && joined(cn8, 'pb.n', 'd.n') && joined(cn8, 'd.bp', 'm.a') && joined(cn8, 'd.bn', 'm.b')).toBe(true)
  // The brake circuit keeps its own supply.
  expect(nets(find('brake', 'brake')).some(g => [...g].some(p => p.startsWith('ps.')) && [...g].some(p => p.startsWith('pb.')))).toBe(false)
})

it('gives every circuit a source and a complete text version', () => {
  for (const c of wiringCases) for (const v of c.variants) {
    expect(v.sources.join()).toMatch(/PDF 第/)
    const text = wiringText(c, v)
    for (const w of v.wires) expect(text).toContain(locate(v, w.to).label)
  }
})

it('switches circuits and variants, and highlights one wire', () => {
  render(<ToolsModule />)
  fireEvent.click(screen.getAllByRole('button', { name: /^接线指导/ })[0]!)
  expect(screen.getByRole('img', { name: /^PNP 传感器，接 TS635 PLC/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^集电极开路脉冲/ }))
  fireEvent.click(screen.getByRole('button', { name: 'NPN，外接限流电阻' }))
  const table = screen.getByRole('table', { name: /^接线表/ })
  expect(table.textContent).toContain('2kΩ')
  const row = within(table).getAllByRole('row')[1]!
  fireEvent.click(row)
  expect(row.getAttribute('aria-selected')).toBe('true')
  expect(document.querySelectorAll('svg [data-active]')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /^差分脉冲/ }))
  expect(document.querySelectorAll('svg [data-active]')).toHaveLength(0)
})

it('opens the isolated model viewer', () => {
  render(<ToolsModule />)
  fireEvent.click(screen.getAllByRole('button', { name: /^接线指导/ })[0]!)
  expect(screen.queryByTitle('机型识图')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '机型识图' }))
  const frame = screen.getByTitle('机型识图')
  expect(frame.getAttribute('src')).toBe('/wiring/index.html')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
})

it('ships only the two approved models and stays offline', () => {
  expect([...html.matchAll(/data-p="([^"]+)"/g)].map(match => match[1])).toEqual(['ts635', 'servo'])
  expect(html).not.toMatch(/IVC1L|GD350|DA180/)
  expect(html).toContain("connect-src 'none'")
  expect(html).not.toMatch(/<script[^>]+src=|https?:|hmiSupport|__TAURI__/i)
})
