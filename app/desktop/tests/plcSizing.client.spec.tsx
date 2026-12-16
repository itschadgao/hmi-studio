// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SizingModule } from '../src/plc/sizing/SizingModule.tsx'
import { templates } from '../src/plc/sizing/engine.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })
if (!('ResizeObserver' in globalThis)) {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const screw = templates.find(t => t.key === 'screw')!.sizing
const stored = { id: 'abc123abc123', ...structuredClone(screw), created_at: '', updated_at: '2026-12-11T10:00:00' }
const summary = { id: stored.id, name: stored.name, kind: 'ballscrew', motor: '示例 400 W', peak: 0.541, maxSpeed: 1800, description: '', updated_at: stored.updated_at }

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/sizings' && method === 'GET') return reply({ sizings: [summary], folder: 'C:\\data\\plc\\sizings' })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\sizings\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/sizings/') && method === 'GET') return reply(stored)
    if (input.startsWith('/api/hmi/plc/sizings/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-11T10:01:00' })
    return reply({})
  }))
  return calls
}

describe('servo sizing editor', () => {
  it('shows the requirement, the chart and the motor comparison', async () => {
    backend()
    render(<SizingModule />)
    await screen.findByRole('img', { name: '转速与转矩曲线，最高 1800 rpm' })
    const table = screen.getByRole('table', { name: '候选电机' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => r.textContent?.includes('1 个提醒'))).toEqual([true, false, false])
    expect((within(table).getByRole('radio', { name: '选用 示例 400 W' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('button', { name: /^可用$/ })).toBeTruthy()
    expect(screen.getAllByText('9.3')).toHaveLength(2) // metric and table row
  })

  it('recalculates and saves when the load changes', async () => {
    const calls = backend()
    render(<SizingModule />)
    await screen.findByRole('img', { name: /最高 1800 rpm/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const lead = screen.getByRole('textbox', { name: '导程' })
    fireEvent.change(lead, { target: { value: '10' } })
    fireEvent.keyDown(lead, { key: 'Enter' })
    expect(screen.getByRole('img', { name: '转速与转矩曲线，最高 3600 rpm' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '1 个提醒' })).toBeTruthy() // above the 3000 rpm rated speed
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))!.body.mechanism.lead).toBe(10)
    fireEvent.click(screen.getByRole('tab', { name: '结论' }))
    expect(screen.getByText(/超过额定转速 3000 rpm/)).toBeTruthy()
  })

  it('edits motion segments and reports an impossible ramp', async () => {
    backend()
    render(<SizingModule />)
    await screen.findByRole('img', { name: /最高 1800 rpm/ })
    fireEvent.click(screen.getByRole('tab', { name: '运动' }))
    const accel = screen.getByRole('textbox', { name: '第 1 段加减速' })
    fireEvent.change(accel, { target: { value: '400' } })
    fireEvent.keyDown(accel, { key: 'Enter' })
    expect(screen.getByText(/第 1 段加减速时间须大于 0 且不超过时间的一半（300 ms）/)).toBeTruthy()
    expect(screen.getByText('1 个输入错误')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '添加停顿' }))
    expect(screen.getByRole('textbox', { name: '第 5 段时间' })).toBeTruthy()
  })

  it('switches the selected motor from the table', async () => {
    const calls = backend()
    render(<SizingModule />)
    const table = await screen.findByRole('table', { name: '候选电机' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(within(table).getByRole('radio', { name: '选用 示例 200 W' }))
    expect(screen.getByRole('button', { name: '1 个提醒' })).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body.selected).toBe('m1'))
  })

  it('exports the report but refuses edits without the plc licence', async () => {
    const calls = backend({ valid: true, products: ['hmi'] })
    render(<SizingModule />)
    await screen.findByRole('img', { name: /最高 1800 rpm/ })
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '导程' }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('伺服选型计算书')
    expect((screen.getByRole('button', { name: /保存文件/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
