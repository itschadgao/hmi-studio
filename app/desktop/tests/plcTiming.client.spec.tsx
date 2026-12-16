// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { TimingModule } from '../src/plc/timing/TimingModule.tsx'
import { templates } from '../src/plc/timing/engine.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })
if (!('ResizeObserver' in globalThis)) {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const pick = templates.find(t => t.key === 'pick')!.chart
const stored = { id: 'abc123abc123', ...structuredClone(pick), created_at: '', updated_at: '2026-12-11T10:00:00' }
const summary = { id: stored.id, name: stored.name, targetCycle: 3000, cycle: 2750, mechanisms: 4, actions: 9, description: '', updated_at: stored.updated_at }

function backend(list = [summary], licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/timings' && method === 'GET') return reply({ timings: list, folder: 'C:\\data\\plc\\timings' })
    if (input === '/api/hmi/plc/timings' && method === 'POST') return reply({ ...body, id: 'def456def456', created_at: '', updated_at: '' })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\timings\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/timings/') && method === 'GET') return reply(stored)
    if (input.startsWith('/api/hmi/plc/timings/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-11T10:01:00' })
    return reply({})
  }))
  return calls
}

describe('timing chart editor', () => {
  it('opens a chart with its cycle, critical path and Gantt bars', async () => {
    backend()
    render(<TimingModule />)
    const nav = await screen.findByRole('navigation', { name: '时序图列表' })
    expect(within(nav).getByRole('button', { name: /取放单元/ }).getAttribute('aria-current')).toBe('true')
    const gantt = await screen.findByRole('img', { name: '时序图，节拍 2750 毫秒' })
    expect(within(gantt).getAllByRole('button')).toHaveLength(9)
    expect(screen.getByText('无冲突')).toBeTruthy()
    // The first action is selected and shown in the inspector.
    expect(screen.getByRole('heading', { name: '来料 等待来料' })).toBeTruthy()
    fireEvent.click(within(gantt).getByRole('button', { name: /横移轴 移到放料位/ }))
    expect(screen.getByRole('heading', { name: '横移轴 移到放料位' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /前置时刻 1/ }).textContent).toContain('开始后')
  })

  it('saves an edited duration and reports a target overrun', async () => {
    const calls = backend()
    render(<TimingModule />)
    await screen.findByRole('img', { name: /节拍 2750/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(within(screen.getByRole('img', { name: /节拍/ })).getByRole('button', { name: /横移轴 回取料位/ }))
    const duration = screen.getByRole('textbox', { name: '时长' })
    fireEvent.change(duration, { target: { value: '900' } })
    fireEvent.keyDown(duration, { key: 'Enter' })
    expect(screen.getByRole('img', { name: '时序图，节拍 3050 毫秒' })).toBeTruthy()
    expect(screen.getByText('1 个提醒')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))).toBe(true))
    const saved = calls.find(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))!.body
    expect(saved.actions.find((a: any) => a.id === 'a9').duration).toBe(900)
    fireEvent.click(screen.getByRole('tab', { name: /诊断/ }))
    expect(screen.getByText(/超过目标 3000 ms（多 50 ms）/)).toBeTruthy()
  })

  it('keeps loops out of the start condition choices and adds actions from the row', async () => {
    backend()
    render(<TimingModule />)
    const gantt = await screen.findByRole('img', { name: /节拍 2750/ })
    fireEvent.click(within(gantt).getByRole('button', { name: /升降气缸 下降，200/ }))
    fireEvent.click(screen.getByRole('button', { name: /前置动作 1/ }))
    const options = (await screen.findAllByRole('option')).map(o => o.textContent)
    expect(options).toContain('来料 等待来料')
    expect(options).not.toContain('横移轴 回取料位')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '给“夹爪”添加动作' }))
    expect(screen.getByRole('heading', { name: '夹爪 动作' })).toBeTruthy()
    expect(within(screen.getByRole('img', { name: /节拍/ })).getAllByRole('button')).toHaveLength(10)
  })

  it('exports a TIA step block and creates a chart from a template', async () => {
    const calls = backend()
    render(<TimingModule />)
    await screen.findByRole('img', { name: /节拍 2750/ })
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('FUNCTION_BLOCK "FB_PickPlace"')
    fireEvent.click(screen.getByRole('radio', { name: /动作表 CSV/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('序号,程序名,机构')
    fireEvent.click(screen.getByRole('button', { name: '保存文件' }))
    expect(await screen.findByText(/已保存到 .*FB_PickPlace\.csv/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    fireEvent.click(screen.getByRole('button', { name: /新建时序图/ }))
    fireEvent.click(screen.getByRole('radio', { name: /压装工位/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => expect(calls.some(c => c.url === '/api/hmi/plc/timings' && c.method === 'POST')).toBe(true))
    expect(calls.find(c => c.url === '/api/hmi/plc/timings' && c.method === 'POST')!.body.blockName).toBe('FB_Press')
  })

  it('stays read-only without the PLC licence', async () => {
    backend([summary], { valid: true, products: ['hmi'] })
    render(<TimingModule />)
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /新建时序图/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})
