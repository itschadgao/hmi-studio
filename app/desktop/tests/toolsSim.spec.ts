import { describe, expect, it } from 'vitest'
import { scenarios, simulateStops, slowdownDistance, stopIssue, stopRange, type StopSetup } from '../src/tools/stopping.ts'
import { alternatives, charTime, frameGap, framesOf, linkIssue, pollCycle, type Link, type Station } from '../src/tools/modbus.ts'

const stop: StopSetup = {
  speed: 500, cycle: 10, response: 'cyclic', decel: 0.1, spread: 3,
  delays: [
    { key: 'sensor', name: '传感器', min: 0.5, max: 1 },
    { key: 'filter', name: '滤波', min: 6.4, max: 6.4 },
    { key: 'output', name: '输出', min: 0.1, max: 0.5 },
    { key: 'actuator', name: '变频器', min: 2, max: 8 },
  ],
}

describe('stop accuracy', () => {
  it('turns the delay chain and braking into an overrun range', () => {
    const r = stopRange(stop)
    // delays 9 + scan 10…20 ms = 19…35.9 ms at 500 mm/s, braking 25 mm ± 3 %
    expect(r.min).toBeCloseTo(9.5 + 24.25, 9)
    expect(r.max).toBeCloseTo(17.95 + 25.75, 9)
    expect(r.repeat).toBeCloseTo(4.975, 9)
    const scan = r.contributions.find(c => c.key === 'scan')!
    expect(scan.share).toBeCloseTo(5 / 9.95, 9)
    expect(r.contributions.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1, 9)
  })

  it('compares the usual fixes', () => {
    const rows = scenarios(stop, 20)
    expect(rows.map(r => r.key)).toEqual(['now', 'half', 'irq', 'creep', 'all'])
    expect(scenarios({ ...stop, delays: stop.delays.map(d => d.key === 'filter' ? { ...d, min: 3.2 } : d) }, 20).some(r => r.key === 'filter')).toBe(true)
    expect(stopRange(rows.find(r => r.key === 'irq')!.setup).repeat).toBeCloseTo((33.85 - 28.775) / 2, 9)
    expect(stopRange(rows.find(r => r.key === 'creep')!.setup).repeat).toBeCloseTo(0.875, 9)
    const all = rows.find(r => r.key === 'all')!.setup
    expect(all.response).toBe('interrupt')
    expect(all.speed).toBe(100)
    expect(slowdownDistance(stop, 20)).toBeCloseTo(24, 9)
  })

  it('simulates stops inside the computed range, the same way every time', () => {
    const r = stopRange(stop)
    const a = simulateStops(stop), b = simulateStops(stop)
    expect(a.stops).toEqual(b.stops)
    expect(Math.min(...a.stops)).toBeGreaterThanOrEqual(r.min)
    expect(Math.max(...a.stops)).toBeLessThanOrEqual(r.max)
    expect(a.mean).toBeCloseTo(r.nominal, 0)
    expect(stopIssue({ ...stop, delays: [{ key: 'x', name: '坏', min: 3, max: 1 }] })).toContain('坏')
  })
})

const rtu: Link = { protocol: 'rtu', baud: 9600, parity: 'none', stopBits: 1, slaveDelay: 10, pollGap: 5, timeout: 500, retries: 1, maxRegs: 120, tcpLatency: 1 }
const st = (id: string, regs: number, regBlocks: number, writes = 0, offline = false): Station =>
  ({ id, name: id, regs, regBlocks, bits: 0, bitBlocks: 0, writes, offline })
const plant = [st('v1', 6, 2, 2), st('v2', 6, 2, 2), st('v3', 6, 2, 2), st('t', 4, 1), st('m', 20, 4)]

describe('modbus polling', () => {
  it('times RTU characters and frame gaps', () => {
    expect(charTime(rtu)).toBeCloseTo(10 / 9.6, 12)
    expect(charTime({ ...rtu, parity: 'even' })).toBeCloseTo(11 / 9.6, 12)
    expect(frameGap(rtu)).toBeCloseTo(3.5 * 10 / 9.6, 12)
    expect(frameGap({ ...rtu, baud: 38400 })).toBe(1.75)
  })

  it('splits reads into frames by address range and frame size', () => {
    // A 5+1 split gives responses 5+2×5 and 5+2×1 bytes, and a write of two registers.
    expect(framesOf(st('a', 6, 2, 2), rtu).map(f => [f.request, f.response])).toEqual([[8, 15], [8, 7], [13, 8]])
    expect(framesOf(st('b', 300, 1), rtu).map(f => f.response)).toEqual([245, 245, 125])
    expect(framesOf({ ...st('c', 0, 0), bits: 20, bitBlocks: 1 }, rtu)[0]!.response).toBe(8)
    // 250 registers in two ranges can be 249+1, requiring ceil(249/125)+1 frames.
    const worst = pollCycle([st('d', 250, 2)], { ...rtu, maxRegs: 125 })
    expect(worst.frames).toBe(3)
    expect(worst.stations[0]!.bytes).toBe(3 * (8 + 5) + 2 * 250)
  })

  it('adds up one round, and the usual fixes', () => {
    const c = 10 / 9.6, g = 2 * 3.5 * c, fixed = g + 15
    const vfd = 2 * (19 * c + fixed) + (21 * c + fixed)
    const expected = 3 * vfd + (21 * c + fixed) + 4 * (23 * c + fixed)
    expect(pollCycle(plant, rtu).total).toBeCloseTo(expected, 9)
    expect(expected).toBeCloseTo(614.1667, 3)
    const alt = alternatives(plant, rtu)
    expect(alt.find(a => a.key === 'merge')!.cycle).toBeCloseTo(399.1667, 3)
    expect(alt.find(a => a.key === 'baud')!.label).toContain('19200')
  })

  it('charges an offline station its timeouts', () => {
    const cycle = pollCycle([st('t', 4, 1, 0, true)], rtu)
    expect(cycle.total).toBeCloseTo(2 * 8 * 10 / 9.6 + 1000 + 5, 9)
    const retries = pollCycle([st('t', 4, 1, 0, true)], { ...rtu, retries: 2 })
    expect(retries.frames).toBe(1 + 2)
    expect(retries.stations[0]!.bytes).toBe((1 + 2) * 8) // 8-byte read request, no responses
    expect(alternatives([st('t', 4, 1, 0, true)], rtu).some(a => a.key === 'online')).toBe(true)
    expect(linkIssue(rtu, [st('x', 1.5, 1)])).toContain('x')
  })

  it('treats TCP as round trip plus slave time', () => {
    const t = pollCycle([st('t', 4, 1)], { ...rtu, protocol: 'tcp' }).total
    expect(t).toBeGreaterThan(16)
    expect(t).toBeLessThan(16.1)
  })
})
