// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Markdown, parseMarkdown } from '../src/plc/plan/Markdown.tsx'
import { DevicesPanel, DocumentsPanel, PlanPanel } from '../src/plc/plan/PlanPanels.tsx'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const BASE = '/api/hmi/plc/projects/0123456789ab'
const TYPES = { motor_dol: '直接启动电机', motor_vfd: '变频电机', valve_onoff: '两位阀', other: '其他' }

function backend(state: { plan?: string; devices?: unknown[]; updated?: string; documents?: unknown[] } = {}) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (input === BASE + '/plan') return reply({ path: 'p', exists: !!state.plan, updated_at: '2026-12-10T10:00:00+08:00', text: state.plan ?? '', history: 2 })
    if (input === BASE + '/devices' && method === 'GET') {
      return reply({ path: 'p', exists: !!state.devices, updated_at: state.updated ?? 't1', author: 'agent', devices: state.devices ?? [], types: TYPES })
    }
    if (input === BASE + '/devices' && method === 'POST') {
      if (body.base_updated_at !== (state.updated ?? 't1')) return reply({ detail: '内容已被修改，请重新读取后再保存' }, 409)
      state.devices = body.devices
      state.updated = 't2'
      return reply({ path: 'p', exists: true, updated_at: 't2', author: 'engineer', devices: body.devices, types: TYPES })
    }
    if (input === BASE + '/devices/detected') {
      return reply({ unassigned: [], devices: [{ device: 'Pmp1', type: 'motor_vfd', type_text: '变频电机', signature: {}, cabinet: ['1#柜'], module: [],
        points: [{ id: 'p1' }, { id: 'p2' }] }] })
    }
    if (input === BASE + '/documents') return reply({ folder: 'f', note: '', documents: state.documents ?? [] })
    if (input.endsWith('/reveal')) return reply({ ok: true })
    return reply({ detail: 'unexpected ' + input }, 404)
  }))
  return calls
}

describe('plan markdown', () => {
  it('parses headings, lists, tables and code', () => {
    const blocks = parseMarkdown('# 方案\n\n说明 **重点**\n\n- 一\n  - 二\n- [x] 完成\n\n| 设备 | 块 |\n| --- | --- |\n| Pmp1 | FB_MotorDol |\n\n```\nFC_Main\n```')
    expect(blocks.map(b => b.kind)).toEqual(['heading', 'paragraph', 'list', 'table', 'code'])
    const list = blocks[2] as { items: { depth: number; checked?: boolean }[] }
    expect(list.items.map(i => i.depth)).toEqual([0, 1, 0])
    expect(list.items[2]!.checked).toBe(true)
  })

  it('numbers only top-level items of an ordered list', () => {
    const { container } = render(<Markdown source={'1. 修正地址\n2. 扩展块\n   - 或新写\n3. 生成框架'} />)
    expect([...container.querySelectorAll('li')].map(li => li.getAttribute('value'))).toEqual(['1', '2', null, '3'])
  })

  it('renders agent text without markup', () => {
    const { container } = render(<Markdown source={'## 风险\n\n<img src=x onerror=alert(1)> [链接](javascript:alert(1))'} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(screen.getByRole('heading', { name: '风险' })).toBeTruthy()
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('plan panels', () => {
  it('shows the plan an agent saved, or how to get one', async () => {
    backend({ plan: '# 实施方案\n\n| 类型 | 数量 |\n| --- | --- |\n| 变频电机 | 3 |' })
    render(<PlanPanel workspaceId="local" projectId="0123456789ab" />)
    const body = await screen.findByRole('article', { name: '文字方案内容' })
    expect(within(body).getByRole('cell', { name: '变频电机' })).toBeTruthy()
    expect(screen.getByText(/保留 2 个旧版本/)).toBeTruthy()
    cleanup()
    backend()
    render(<PlanPanel workspaceId="local" projectId="0123456789ab" />)
    expect(await screen.findByText('还没有文字方案')).toBeTruthy()
  })

  it('detects devices from the point tables, edits and saves them with the version seen', async () => {
    const calls = backend()
    render(<DevicesPanel workspaceId="local" projectId="0123456789ab" locked="" />)
    expect(await screen.findByText('还没有设备清单')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '按点表识别' }))
    const row = (await screen.findByText('Pmp1')).closest('tr')!
    expect(within(row).getByText('2')).toBeTruthy()
    fireEvent.click(within(row).getByRole('checkbox', { name: '确认 Pmp1' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存')
    const saved = calls.find(c => c.method === 'POST')!
    expect(saved.body.base_updated_at).toBe('t1')
    expect(saved.body.author).toBe('engineer')
    expect(saved.body.devices[0]).toMatchObject({ name: 'Pmp1', type: 'motor_vfd', points: ['p1', 'p2'], confirmed: true })
  })

  it('reports a save refused because an agent changed the list meanwhile', async () => {
    const state = { devices: [{ name: 'Pmp1', type: 'motor_vfd', description: '', points: [], block: '', cabinet: '', comment: '', confirmed: false }], updated: 't1' }
    backend(state)
    render(<DevicesPanel workspaceId="local" projectId="0123456789ab" locked="" />)
    const row = (await screen.findByText('Pmp1')).closest('tr')!
    fireEvent.click(within(row).getByRole('checkbox', { name: '确认 Pmp1' }))
    state.updated = 't9'
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect((await screen.findByRole('alert')).textContent).toContain('内容已被修改')
  })

  it('tells the window about edits that are not saved, so that an agent cannot leave the page', async () => {
    const calls = backend({ devices: [{ name: 'Pmp1', type: 'motor_vfd', description: '', points: [], block: '', cabinet: '', comment: '', confirmed: false }] })
    render(<WorkbenchContext module="projects" workspaceId="local"><DevicesPanel workspaceId="local" projectId="0123456789ab" locked="" /></WorkbenchContext>)
    const state = () => calls.filter(c => c.url.includes('/workbench-context/current')).at(-1)?.body.dirty
    fireEvent.click(await screen.findByRole('checkbox', { name: '确认 Pmp1' }))
    await waitFor(() => expect(state()).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
    await waitFor(() => expect(state()).toBeFalsy())
  })

  it('keeps the device list read-only without the licence', async () => {
    backend({ devices: [{ name: 'Pmp1', type: 'motor_vfd', description: '', points: [], block: '', cabinet: '', comment: '', confirmed: true }] })
    render(<DevicesPanel workspaceId="local" projectId="0123456789ab" locked="当前授权不含 IO 点表模块" />)
    const box = await screen.findByRole('checkbox', { name: '确认 Pmp1' })
    expect((box as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '重新识别' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('lists project documents and opens their folder', async () => {
    const calls = backend({ documents: [
      { name: '工艺说明.docx', size: 20480, type: 'docx', readable: true, modified: '2026-12-10T09:00:00+08:00' },
      { name: '图纸.pdf', size: 3_000_000, type: 'pdf', readable: false, modified: '2026-12-10T09:00:00+08:00' },
    ] })
    render(<DocumentsPanel workspaceId="local" projectId="0123456789ab" />)
    const table = await screen.findByRole('table', { name: '工程资料' })
    expect(within(table).getByText('工艺说明.docx')).toBeTruthy()
    expect(within(table).getByText('暂不支持 PDF')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '打开资料文件夹' }))
    await waitFor(() => expect(calls.some(c => c.url === BASE + '/documents/reveal' && c.method === 'POST')).toBe(true))
  })
})
