// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MotionModule } from '../src/plc/motion/MotionModule.tsx'
import { templates, type Motion } from '../src/plc/motion/engine.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })
if (!('ResizeObserver' in globalThis)) {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const tpl = (key: string) => structuredClone(templates.find(t => t.key === key)!.motion)

function backend(motion: Motion = tpl('gantry'), licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const stored = { id: 'abc123abc123', ...motion, created_at: '', updated_at: '2026-12-11T10:00:00' }
  const summary = { id: stored.id, name: stored.name, mode: stored.mode, axes: stored.axes.length, time: 0.965, description: '', updated_at: stored.updated_at }
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/motions' && method === 'GET') return reply({ motions: [summary], folder: 'C:\\data\\plc\\motions' })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\motions\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/motions/') && method === 'GET') return reply(stored)
    if (input.startsWith('/api/hmi/plc/motions/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-11T10:01:00' })
    return reply({})
  }))
  return calls
}
const saved = (calls: ReturnType<typeof backend>) => calls.filter(c => c.method === 'POST' && c.url.endsWith('/abc123abc123')).at(-1)?.body
const commit = (name: string, value: string) => {
  const box = screen.getByRole('textbox', { name })
  fireEvent.change(box, { target: { value } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('motion planning editor', () => {
  it('shows the curves and every axis against its limits', async () => {
    backend()
    render(<MotionModule />)
    await screen.findByRole('img', { name: '位置、速度和加速度曲线，总时间 965 ms' })
    const rows = within(screen.getByRole('table', { name: '各轴结果' })).getAllByRole('row').slice(1)
    expect(rows.map(r => r.cells[0]!.textContent)).toEqual(['X', 'Y'])
    expect(rows[1]!.cells[4]!.textContent).toBe('3000 / 4000') // Y acceleration bounded by the straight line
    expect(screen.getByRole('button', { name: '可行' })).toBeTruthy()
    fireEvent.click(within(rows[1]!).getByRole('button', { name: '选择轴 Y' }))
    expect(screen.getByRole('tab', { name: '轴 Y' })).toBeTruthy()
  })

  it('switches to synchronised arrival and saves', async () => {
    const calls = backend()
    render(<MotionModule />)
    await screen.findByRole('img', { name: /总时间 965 ms/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('tab', { name: '规划' }))
    fireEvent.click(screen.getByRole('radio', { name: /^同步到达/ }))
    // X sets the time either way; Y now follows its own S-curve instead of the straight line's 375 mm/s.
    expect(screen.getByRole('img', { name: /总时间 965 ms/ })).toBeTruthy()
    const y = within(screen.getByRole('table', { name: '各轴结果' })).getAllByRole('row')[2]!
    expect(y.cells[3]!.textContent).not.toBe('375 / 800')
    expect(y.cells[2]!.textContent).toBe('965')
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved(calls)?.mode).toBe('sync'))
  })

  it('reports a fixed time that is too short', async () => {
    backend(tpl('index'))
    render(<MotionModule />)
    await screen.findByRole('img', { name: '位置、速度和加速度曲线，总时间 400 ms' })
    fireEvent.click(screen.getByRole('tab', { name: '规划' }))
    expect(screen.getByText('按当前限值最快需要 276.7 ms。')).toBeTruthy()
    commit('指定时间', '0.2')
    expect(screen.getByRole('button', { name: '1 个错误' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '检查' }))
    expect(screen.getByText(/指定时间 0.2 s 不够，最快需要 0.2767 s/)).toBeTruthy()
  })

  it('shows the S-curve cost and drops it for a trapezoid', async () => {
    const calls = backend(tpl('single'))
    render(<MotionModule />)
    await screen.findByRole('img', { name: /总时间 750 ms/ })
    expect(screen.getByText('+50')).toBeTruthy()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    commit('加加速度（0 = 梯形）', '0')
    expect(screen.getByRole('img', { name: /总时间 700 ms/ })).toBeTruthy()
    expect(screen.getAllByText('梯形').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: '分段' }))
    expect(within(screen.getByRole('table', { name: 'X 分段' })).getAllByRole('row')).toHaveLength(4)
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved(calls)?.axes[0].jerk).toBe(0))
  })

  it('exports the parameter sheet but refuses edits without the plc licence', async () => {
    const calls = backend(tpl('gantry'), { valid: true, products: ['hmi'] })
    render(<MotionModule />)
    await screen.findByRole('img', { name: /总时间 965 ms/ })
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '终点' }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('| Y | 300 mm | 375 | 3000 | 3000 | 75000 |')
    expect((screen.getByRole('button', { name: /保存文件/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
