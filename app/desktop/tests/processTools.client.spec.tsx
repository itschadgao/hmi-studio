// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ToolsModule } from '../src/tools/ToolsModule.tsx'
import { MotionModule } from '../src/plc/motion/MotionModule.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const open = (name: string) => fireEvent.click(within(screen.getByRole('navigation', { name: '工具列表' }))
  .getByRole('button', { name: new RegExp('^' + name) }))
const button = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const input = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
const type = (name: string, value: string) => fireEvent.change(input(name), { target: { value } })
const group = (name: string) => fireEvent.click(screen.getByText(name, { selector: 'summary' }))

it('imports cut length, keeps details open when retyping, and remembers per-tool values', () => {
  render(<ToolsModule />)
  open('定长切断')
  button('追剪（滑台往复）')
  type('切长', '1050')
  button('带入色标纠偏')
  expect(input('标距').value).toBe('1050')
  expect(input('线速度').value).toBe('30')
  group('接料、变速与漏标')
  type('接料错位', '')
  expect(screen.getByRole('alert').textContent).toContain('接料错位')
  type('接料错位', '2')
  expect(input('接料错位').closest('details')?.open).toBe(true)
  type('接料错位', '27')
  expect(screen.getByText(/已冻结对应修正/)).toBeTruthy()
  open('张力闭环')
  open('色标纠偏')
  expect(input('标距').value).toBe('1050')
  open('定长切断')
  expect(input('切长').value).toBe('1050')
})

it('imports unwind setup, switches to a dancer, and flags the travel limit', () => {
  render(<ToolsModule />)
  open('收放卷与张力')
  button('放卷')
  type('线速度', '130')
  button('带入张力闭环')
  expect(input('起始卷径').value).toBe('600')
  expect(input('生产线速度').value).toBe('130')
  expect(screen.getByRole('status').textContent).toMatch(/闭环最大偏差 [\d.]+ N，仅前馈时为 [\d.]+ N/)
  button('浮辊触限')
  expect(screen.getByText(/浮辊已到行程边界/)).toBeTruthy()
  fireEvent.click(within(screen.getByRole('group', { name: '曲线选择' })).getByRole('button', { name: '浮辊位置' }))
  expect(screen.getByRole('img', { name: /浮辊位置曲线/ })).toBeTruthy()
  button('收卷扰动')
  expect(screen.getByRole('img', { name: /张力曲线/ })).toBeTruthy()
})

it('moves the trace cursor, changes comparison, and copies the full trace instead of visible rows', async () => {
  const writeText = vi.fn(async (_data: string) => {})
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    render(<MotionModule initial="axes" />)
    button('速度限幅')
    expect(screen.getByText(/B 轴指令限幅/)).toBeTruthy()
    button('料段张力')
    const cursor = screen.getByRole('slider')
    fireEvent.change(cursor, { target: { value: '50' } })
    expect(cursor.getAttribute('aria-valuetext')).toContain('0.05 s')
    expect(within(screen.getByRole('table', { name: '采样明细' })).getAllByRole('row')).toHaveLength(8)
    button('复制全部 CSV')
    expect(await screen.findByText('已复制')).toBeTruthy()
    expect(writeText.mock.calls[0]![0].split('\r\n')).toHaveLength(Number(cursor.getAttribute('max')) + 2)
    type('主轴行程', 'x')
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('行程')
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
