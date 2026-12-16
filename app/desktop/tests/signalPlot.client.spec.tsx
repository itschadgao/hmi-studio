// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import SignalPlot from '../src/linkscope/SignalPlot.tsx'
import type { Frame, Reading, Signal } from '../src/linkscope/source.ts'

const start = 1797120000000
const signals: Signal[] = [
  { key: 'ScaleA', type: 'real', unit: 'kg', name: '一号秤' },
  { key: 'ScaleB', type: 'real', unit: 'kg', name: '二号秤' },
  { key: 'Offset', type: 'int', unit: 'mm', name: '视觉偏移' },
  { key: 'AtEnd', type: 'bool', unit: '', name: '到位' },
]
const frames: Frame[] = [0, 10, 20, 40, 130, 150].map((ms, index) => {
  const timeMs = start + ms
  const good = (value: number | boolean): Reading => ({ q: 'good', value, timeMs: timeMs - 7 })
  return { seq: [1, 2, 3, 4, 7, 8][index]!, timeMs, values: {
    ScaleA: index === 1 ? { q: 'bad', value: null, timeMs } : good(index + 4),
    ScaleB: index === 2 ? { q: 'stale', value: null, timeMs } : good(index + 10),
    Offset: good(index * 20),
    AtEnd: good(index % 2 === 0),
  } }
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }))
const plot = () => screen.getByRole('group', { name: '示波图逐帧游标' })
const path = (key: string) => plot().querySelector('path[data-signal="' + key + '"]')?.getAttribute('d') ?? ''
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shares the kg scale, separates mm and bool, uses frame time, and breaks curves across gaps', () => {
  render(<SignalPlot frames={frames} signals={signals} periodMs={20} />)
  expect(plot().querySelectorAll('[data-unit="kg"]')).toHaveLength(1)
  expect(plot().querySelectorAll('[data-unit="mm"]')).toHaveLength(1)
  expect(plot().querySelectorAll('[data-unit="开关量"]')).toHaveLength(1)
  expect(screen.getByText('采样缺口 1 处')).toBeTruthy()
  expect(screen.getByText('坏值 1')).toBeTruthy()
  expect(screen.getByText('过期 1')).toBeTruthy()
  expect(path('ScaleA').match(/M/g)).toHaveLength(3)
  expect(path('ScaleB').match(/M/g)).toHaveLength(3)
  expect(path('AtEnd')).toMatch(/H[\d.]+V[\d.]+/)
  const points = [...path('Offset').matchAll(/[ML]([\d.]+),/g)].map(m => Number(m[1]))
  expect(points[1]! - points[0]!).toBeCloseTo(points[2]! - points[1]!, 1)
  expect(points[3]! - points[2]!).toBeCloseTo(2 * (points[1]! - points[0]!), 1)
})

it('reads adjacent frames by keyboard and exposes bad readings without substituting a value', () => {
  render(<SignalPlot frames={frames} signals={signals} periodMs={20} />)
  expect(screen.getByText('第 8 帧')).toBeTruthy()
  fireEvent.keyDown(plot(), { key: 'Home' })
  expect(screen.getByText('第 1 帧')).toBeTruthy()
  fireEvent.keyDown(plot(), { key: 'ArrowRight' })
  expect(screen.getByText('第 2 帧')).toBeTruthy()
  expect(screen.getByText('— · 坏值')).toBeTruthy()
  fireEvent.keyDown(plot(), { key: 'ArrowRight' })
  expect(screen.getByText('第 3 帧')).toBeTruthy()
  expect(screen.getByText('— · 过期')).toBeTruthy()
  fireEvent.keyDown(plot(), { key: 'End' })
  expect(screen.getByText('第 8 帧')).toBeTruthy()
})

it('selects the closest frame by its timestamp when moving the pointer', () => {
  render(<SignalPlot frames={frames} signals={signals} periodMs={20} />)
  const svg = plot()
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 760, height: 250 }))
  const x = 69 + 35 / 150 * (760 - 69 - 18)
  fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientX: x }))
  expect(screen.getByText('第 4 帧')).toBeTruthy()
})

it('zooms to a bounded range and restores the full timestamp interval', () => {
  render(<SignalPlot frames={frames} signals={signals} periodMs={20} />)
  expect(screen.getByText(/^6 帧 ·/)).toBeTruthy()
  click('放大区间')
  expect(screen.getByText(/^3 帧 ·/)).toBeTruthy()
  fireEvent.change(screen.getByRole('slider', { name: '区间起点' }), { target: { value: '1' } })
  expect(screen.getByText(/^5 帧 ·/)).toBeTruthy()
  click('全区间')
  expect(screen.getByText(/^6 帧 ·/)).toBeTruthy()
  expect(screen.getByText('150 ms')).toBeTruthy()
})

it('keeps one reading accessible and represents an empty signal window separately', () => {
  const view = render(<SignalPlot frames={[frames[0]!]} signals={[signals[0]!]} periodMs={20} />)
  expect(screen.getByText('第 1 帧')).toBeTruthy()
  expect((screen.getByRole('button', { name: '放大区间' }) as HTMLButtonElement).disabled).toBe(true)
  view.rerender(<SignalPlot frames={[]} signals={[signals[0]!]} periodMs={20} />)
  expect(screen.getByText('当前采样窗口没有帧。')).toBeTruthy()
})
