// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CamModule } from '../src/plc/cam/CamModule.tsx'
import { presets } from '../src/plc/cam/engine.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

const stored = { id: 'abc123abc123', ...structuredClone(presets[0]!.profile), created_at: '', updated_at: '2026-12-10T10:00:00' }
const summary = { id: stored.id, name: stored.name, cycle: 360, unit: 'mm', rpm: 60, segments: 5, description: '', updated_at: stored.updated_at }

function backend(cams = [summary], licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/cams' && method === 'GET') return reply({ cams, folder: 'C:\\data\\plc\\cams' })
    if (input === '/api/hmi/plc/cams' && method === 'POST') return reply({ ...body, id: 'def456def456', created_at: '', updated_at: '' })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\cams\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/cams/') && method === 'GET') return reply(stored)
    if (input.startsWith('/api/hmi/plc/cams/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-10T10:01:00' })
    return reply({})
  }))
  return calls
}

describe('cam curve editor', () => {
  it('opens a cam with its segments, metrics and diagnosis', async () => {
    backend()
    render(<CamModule />)
    const nav = await screen.findByRole('navigation', { name: '凸轮列表' })
    expect(within(nav).getByRole('button', { name: /推料凸轮/ }).getAttribute('aria-current')).toBe('true')
    const table = await screen.findByRole('table', { name: '分段' })
    expect(within(table).getAllByRole('row')).toHaveLength(6)
    expect(within(table).getAllByRole('row')[2]!.textContent).toContain('五次多项式')
    expect(screen.getByText('良好')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '分段 01' })).toBeTruthy()
  })

  it('runs the cam and traces its curve with the same master phase', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private report: (entries: unknown[]) => void) {}
      observe() { this.report([{ contentRect: { width: 560, height: 240 } }]) }
      disconnect() {}
    })
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => frames.push(step))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    backend()
    const { container } = render(<CamModule />)
    await screen.findByRole('table', { name: '分段' })
    fireEvent.click(screen.getByRole('button', { name: '机构仿真' }))
    const traced = () => Number(container.querySelector('clipPath rect')!.getAttribute('width'))
    const phase = screen.getByRole('slider', { name: '主轴相位' }) as HTMLInputElement
    const start = traced()
    frames.length = 0
    fireEvent.click(screen.getByRole('button', { name: '运行' }))
    // 60 rpm turns 90° in a quarter of a second. The first frame only sets the clock.
    act(() => { frames.shift()!(1000) })
    act(() => { frames.shift()!(1250) })
    expect(Number(phase.value)).toBeCloseTo(90)
    expect(traced()).toBeGreaterThan(start)
    fireEvent.click(screen.getByRole('button', { name: '暂停' }))
    fireEvent.click(within(screen.getByRole('group', { name: '仿真曲线' })).getByRole('button', { name: '四图联动' }))
    expect(Number(phase.value)).toBeCloseTo(90)
    expect(container.querySelectorAll('circle')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: '回到 0°' }))
    expect(traced()).toBe(start)
  })

  it('changes a segment law, shows the shock and saves it', async () => {
    const calls = backend()
    render(<CamModule />)
    const table = await screen.findByRole('table', { name: '分段' })
    fireEvent.click(within(table).getAllByRole('row')[2]!)
    expect(screen.getByRole('heading', { name: '分段 02' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '运动规律' })).getByRole('radio', { name: /直线/ }))
    expect(screen.getByText('冲击或超限')).toBeTruthy()
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/hmi/plc/cams/abc123abc123')).toBe(true), { timeout: 2000 })
    const saved = calls.find(c => c.method === 'POST' && c.url === '/api/hmi/plc/cams/abc123abc123')!
    expect(saved.body.points[1].curve).toBe('linear')
    fireEvent.click(screen.getByRole('tab', { name: /诊断/ }))
    expect(screen.getByText('存在刚性冲击或超限')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /节点 1（60°）速度突变/ }))
    expect(screen.getByRole('heading', { name: '分段 01' })).toBeTruthy()
  })

  it('edits node positions from the inspector', async () => {
    const calls = backend()
    render(<CamModule />)
    const table = await screen.findByRole('table', { name: '分段' })
    fireEvent.click(within(table).getAllByRole('row')[2]!)
    const end = screen.getByRole('textbox', { name: '结束位置' })
    fireEvent.change(end, { target: { value: '150' } })
    fireEvent.keyDown(end, { key: 'Enter' })
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.body?.points?.[2]?.y === 150)).toBe(true), { timeout: 2000 })
    // The following dwell keeps both of its ends level.
    expect(calls.find(c => c.body?.points?.[2]?.y === 150)!.body.points[3].y).toBe(150)
  })

  it('sets the coupling, shows the jump and brings the slave to the start', async () => {
    const calls = backend()
    render(<CamModule />)
    await screen.findByRole('table', { name: '分段' })
    fireEvent.click(screen.getByRole('tab', { name: '耦合' }))
    const start = screen.getByRole('textbox', { name: '主轴起始位置' })
    fireEvent.change(start, { target: { value: '180' } })
    fireEvent.keyDown(start, { key: 'Enter' })
    expect(screen.getByText('冲击或超限')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '从轴起始设为目标位置' }))
    expect(screen.getByText('良好')).toBeTruthy()
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.body?.coupling?.slaveStart === 120)).toBe(true), { timeout: 2000 })
    fireEvent.click(screen.getByRole('button', { name: '查看耦合运行' }))
    expect(screen.getByRole('button', { name: '耦合运行' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))
    expect((screen.getByRole('textbox', { name: '主轴起始位置' }) as HTMLInputElement).value).toBe('0')
  })

  it('adds a tappet, edits it in the table and removes it', async () => {
    const calls = backend()
    render(<CamModule />)
    await screen.findByRole('table', { name: '分段' })
    fireEvent.click(screen.getByRole('button', { name: '挺杆（0）' }))
    fireEvent.click(screen.getByRole('button', { name: '添加挺杆' }))
    const table = screen.getByRole('table', { name: '挺杆' })
    const lead = within(table).getByRole('textbox', { name: '挺杆 1 接通提前' })
    fireEvent.change(lead, { target: { value: '25' } })
    fireEvent.blur(lead)
    // 60 rpm moves 9° in 25 ms, so the valve is switched at 81° and stays on for 275 ms.
    expect(within(table).getByText('81.0° 起 275.0 ms')).toBeTruthy()
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.body?.tappets?.[0]?.leadOn === 25)).toBe(true), { timeout: 2000 })
    fireEvent.click(within(table).getByRole('button', { name: '删除挺杆 1' }))
    await waitFor(() => expect(calls.at(-1)!.body?.tappets).toEqual([]), { timeout: 2000 })
  })

  it('creates a cam from a template', async () => {
    const calls = backend([])
    render(<CamModule />)
    fireEvent.click(await screen.findByRole('button', { name: /新建凸轮/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('radio', { name: /旋切飞剪/ }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: '名称' }), { target: { value: '2号刀' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/hmi/plc/cams')).toBe(true))
    const created = calls.find(c => c.method === 'POST' && c.url === '/api/hmi/plc/cams')!.body
    expect(created.name).toBe('2号刀')
    expect(created.unit).toBe('deg')
  })

  it('previews and saves an export', async () => {
    const calls = backend()
    render(<CamModule />)
    await screen.findByRole('table', { name: '分段' })
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('导出预览').textContent).toContain('DATA_BLOCK "DB_Cam_Cam"')
    fireEvent.click(within(dialog).getByRole('radio', { name: /欧姆龙凸轮表/ }))
    expect(within(dialog).getByLabelText('导出预览').textContent).toContain('Index,Phase,Displacement')
    fireEvent.click(within(dialog).getByRole('button', { name: /保存文件/ }))
    expect(await within(dialog).findByText(/已保存到/)).toBeTruthy()
    expect(calls.find(c => c.url.endsWith('/exports'))!.body.filename).toBe('推料凸轮_Sysmac_Cam.csv')
  })

  it('stays read-only without a PLC licence', async () => {
    const calls = backend([summary], { valid: false, products: [] })
    render(<CamModule />)
    const table = await screen.findByRole('table', { name: '分段' })
    await screen.findByText(/凸轮曲线可以查看/)
    fireEvent.click(within(table).getAllByRole('row')[2]!)
    const linear = within(screen.getByRole('radiogroup', { name: '运动规律' })).getByRole('radio', { name: /直线/ }) as HTMLButtonElement
    expect(linear.disabled).toBe(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
