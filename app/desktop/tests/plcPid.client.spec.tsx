// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PidModule } from '../src/plc/pid/PidModule.tsx'
import { templates } from '../src/plc/pid/engine.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })
if (!('ResizeObserver' in globalThis)) {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const oven = templates.find(t => t.key === 'oven')!.loop
const stored = { id: 'abc123abc123', ...structuredClone(oven), created_at: '', updated_at: '2026-12-11T10:00:00' }
const summary = { id: stored.id, name: stored.name, kind: 'fopdt', unit: '°C', kp: 6, ti: 80, td: 20, description: '', updated_at: stored.updated_at }

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/pid-loops' && method === 'GET') return reply({ loops: [summary], folder: 'C:\\data\\plc\\pid-loops' })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\pid-loops\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/pid-loops/') && method === 'GET') return reply(stored)
    if (input.startsWith('/api/hmi/plc/pid-loops/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-11T10:01:00' })
    return reply({})
  }))
  return calls
}
const saved = (calls: ReturnType<typeof backend>) => calls.filter(c => c.method === 'POST' && c.url.endsWith('/abc123abc123')).at(-1)?.body

describe('PID tuning editor', () => {
  it('shows the response, the metrics and every tuning rule', async () => {
    backend()
    render(<PidModule />)
    await screen.findByRole('img', { name: '闭环响应曲线，超调 4.9%，调节时间 329 s' })
    const table = screen.getByRole('table', { name: '整定建议' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => r.cells[0]!.textContent?.split(/阶|τ|λ|滞/)[0])).toEqual(
      ['当前', 'Ziegler–Nichols PI', 'Ziegler–Nichols PID', 'Cohen–Coon PID', 'SIMC PI', 'Lambda PI'])
    expect(within(rows[2]!).getByRole('button', { name: '套用 Ziegler–Nichols PID' }).textContent).toBe('当前')
    expect(screen.getByRole('button', { name: '良好' })).toBeTruthy()
  })

  it('applies a rule and saves the new gains', async () => {
    const calls = backend()
    render(<PidModule />)
    await screen.findByRole('img', { name: /超调 4.9%/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('button', { name: '套用 SIMC PI' }))
    expect(screen.getByRole('img', { name: /超调 0%/ })).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved(calls)?.controller).toMatchObject({ kp: 2.5, ti: 300, td: 0 }))
  })

  it('flags an unstable loop and keeps the comparison curve', async () => {
    const calls = backend()
    render(<PidModule />)
    await screen.findByRole('img', { name: /超调 4.9%/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('button', { name: '存为对比' }))
    const kp = screen.getByRole('textbox', { name: '比例增益 Kp' })
    fireEvent.change(kp, { target: { value: '40' } })
    fireEvent.keyDown(kp, { key: 'Enter' })
    expect(screen.getByRole('button', { name: '不稳定' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '检查' }))
    expect(screen.getByText('闭环不稳定')).toBeTruthy()
    expect(screen.getByText(/减小 Kp、加大 Ti/)).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved(calls)?.reference).toEqual({ kp: 6, ti: 80, td: 20 }))
    expect(saved(calls).controller.kp).toBe(40)
  })

  it('identifies the process from a pasted step test', async () => {
    const calls = backend()
    render(<PidModule />)
    await screen.findByRole('img', { name: /超调 4.9%/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('tab', { name: '对象' }))
    fireEvent.click(screen.getByRole('button', { name: '从阶跃试验数据辨识…' }))
    const rows = ['时间,温度']
    for (let t = 0; t <= 1200; t += 10) rows.push(`${t},${t < 60 ? 25 : 25 + 30 * (1 - Math.exp(-(t - 60) / 200))}`)
    fireEvent.change(screen.getByRole('textbox', { name: '试验数据' }), { target: { value: rows.join('\n') } })
    fireEvent.change(screen.getByRole('textbox', { name: '阶跃时刻' }), { target: { value: '20' } })
    fireEvent.change(screen.getByRole('textbox', { name: '输出变化量' }), { target: { value: '20' } })
    const result = screen.getByLabelText('辨识结果')
    expect(result.textContent).toMatch(/纯滞后 L4\d s/)
    fireEvent.click(screen.getByRole('button', { name: '套用为对象模型' }))
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved(calls)?.process.kind).toBe('fopdt'))
    expect(saved(calls).process.t1).toBeGreaterThan(180)
    expect(saved(calls).process.gain).toBeGreaterThan(1.4)
    expect(saved(calls).scenario.pv0).toBe(25)
  })

  it('exports the block but refuses edits without the plc licence', async () => {
    const calls = backend({ valid: true, products: ['hmi'] })
    render(<PidModule />)
    await screen.findByRole('img', { name: /超调 4.9%/ })
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '比例增益 Kp' }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '套用 SIMC PI' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    fireEvent.click(screen.getByRole('radio', { name: /SCL PID 功能块/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('FUNCTION_BLOCK "FB_PID_Oven"')
    expect((screen.getByRole('button', { name: /保存文件/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
