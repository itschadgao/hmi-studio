// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PlcModule } from '../src/plc/PlcModule.tsx'
import { PlcApiContext, createPlcApi } from '../src/plc/api.ts'
import { blankProject } from '../src/workbench/domain/model.ts'
import { Variables } from '../src/workbench/variables/views.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const summary = {
  path: 'x', filename: 'line1.points.json', source_file: 'C:\\io\\line1.xlsx', points_count: 2,
  signal_counts: { DI: 1, AI: 1 }, named_count: 1, pending_count: 1, error_count: 1, warning_count: 0,
  updated_at: '2026-12-09T10:00:00+00:00',
}
const workfile = {
  source: { path: 'line1.xlsx', sheet_names: ['IO'] },
  pending_terms: [{ term: '进料阀', count: 1, examples: ['进料阀开到位'] }],
  points: [
    { id: 'P0001', source: { sheet: 'IO', row: 2 }, description: '1#泵运行', signal: 'DI', data_type: 'Bool', spare: false,
      address: { area: 'I', width: 'X', byte: 0, bit: 0, raw: 'I0.0' }, name: 'DI_Pmp1_Run', name_status: 'auto', issues: [] },
    { id: 'P0002', source: { sheet: 'IO', row: 3 }, description: '进料阀开到位', signal: 'AI', data_type: 'Int', spare: false,
      address: { area: 'I', width: 'W', byte: 64, bit: null, raw: 'IW64' }, name: null, name_status: 'pending',
      issues: [{ code: 'NAME_MISSING', level: 'error', message: '缺少名称' }] },
  ],
}
const upload = {
  source: 'line1.xlsx', filename: 'line1.xlsx',
  inspection: { sheets: [{ name: 'IO', rows: 3, cols: 2, notes: [],
    column_guesses: [{ col: 'A', header: '地址', role: 'address', confidence: 1 }, { col: 'B', header: '说明', role: 'description', confidence: 1 }],
    sample_rows: [['I0.0', '1#泵运行']] }] },
  mapping: { sheets: [{ name: 'IO', header_row: 1, data_start_row: 2, columns: { address: 'A', description: 'B' }, address_style: 'auto' }] },
}

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: unknown }[] = []
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/projects') return reply({ projects: [project] })
    if (input === '/api/hmi/plc/projects/abc123abc123/workfiles' && method === 'GET') return reply({ workfiles: [summary] })
    if (input.startsWith('/api/hmi/plc/projects/abc123abc123/sources')) return reply({ ...upload, filename: new URL(input, 'http://x').searchParams.get('name') })
    if (input === '/api/hmi/plc/projects/abc123abc123/workfiles' && method === 'POST') {
      return reply({ workfile: 'line1.points.json', points: 2, ...(body.replace ? { replaced: body.replace, history: 'h', names_kept: 3 } : {}) })
    }
    if (input === '/api/hmi/plc/projects/abc123abc123/workfiles/line1.points.json/history') {
      return reply({ workfile: 'line1.points.json', updated_at: '', versions: [{ version: 'history/line1@1.points.json', saved_at: '2026-12-09T10:00:00+08:00', points: 3, source: 'line1.xlsx' }] })
    }
    if (input.startsWith('/api/hmi/plc/projects/abc123abc123/compare?')) return reply(comparison)
    if (input === '/api/hmi/plc/projects/abc123abc123/workfiles/line1.points.json') return reply(workfile)
    if (input.endsWith('/line1.points.json/exports')) return reply({ folder: 'C:\\out', files: ['C:\\out\\GVL_IO.st'], warnings: [
      { format: 'codesys', kind: 'unaligned', text: '2 个点的地址没有对齐，变量没有写入物理地址', count: 2,
        points: [{ id: 'P0002', name: 'P0002', description: '进料阀开到位', address: 'IW65' }] }] })
    return reply({ summary: {} })
  })
  vi.stubGlobal('fetch', fetch)
  return calls
}

const point = (address: string, name: string) => ({ id: 'P1', address, name, description: '1#泵', signal: 'DO', data_type: 'Bool', spare: false })
const comparison = {
  base: { ref: 'history/line1@1.points.json', points: 3, saved_at: '' }, target: { ref: 'line1.points.json', points: 2, saved_at: '' },
  counts: { added: 0, removed: 1, renamed: 0, changed: 0, moved: 1, spare_used: 0, spare_freed: 0 }, unchanged: 1,
  added: [], removed: [point('IW66', 'AI_Tk1_Temp')], renamed: [], changed: [], spare_used: [], spare_freed: [],
  moved: [{ before: point('Q0.1', 'DO_Pmp1_Stop'), after: point('Q8.1', 'DO_Pmp1_Stop') }],
  devices: [{ device: 'Pmp1', changes: ['moved'] }],
  hmi_projects: [{ project: 'h1', name: '配送中心', variables: [{ variable: 'AI_Tk1_Temp', address: '%IW66', change: '点已删除' }], variables_count: 1, io_monitor: false }],
  notes: [],
}
const project = { id: 'abc123abc123', name: '1号线', platform: 'tia', platform_version: 'V20', cpu: '', address: '', station: '',
  description: '', created_at: '', updated_at: '', workfiles: 1, points: 2, pending: 1, errors: 1 }
const Points = () => <PlcApiContext.Provider value={createPlcApi('local', 'abc123abc123')}>
  <PlcModule title="1号线" header={<h1>1号线</h1>} />
</PlcApiContext.Provider>

describe('IO point table module', () => {
  it('lists workfiles, opens one and saves an edited name', async () => {
    const calls = backend()
    render(<Points />)
    const nav = await screen.findByRole('navigation', { name: '工程内容' })
    const item = await within(nav).findByRole('button', { name: /line1/ })
    expect(item.textContent).toContain('2 点 · 1 待命名')
    expect(within(item).getByTitle('1 个错误')).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'line1' })).toBeTruthy()
    expect(item.getAttribute('aria-current')).toBe('true')
    expect(screen.getByText('2 个点 · 1 待命名 · 1 错误', { exact: false })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '待命名' }))
    expect(screen.queryByText('1#泵运行')).toBeNull()
    const input = screen.getByLabelText('P0002 名称') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'AI_Feed_Vlv_Pos' } })
    fireEvent.blur(input)
    await waitFor(() => expect(calls.some(c => c.url.endsWith('/names'))).toBe(true))
    expect(calls.find(c => c.url.endsWith('/names'))!.body).toEqual({ names: [{ id: 'P0002', name: 'AI_Feed_Vlv_Pos' }] })
    fireEvent.click(screen.getByRole('button', { name: '补充词典（1）' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('进料阀')
  })

  it('uploads an Excel file, confirms the column mapping and opens the new workfile', async () => {
    const calls = backend()
    render(<Points />)
    await screen.findByRole('heading', { name: 'line1' })
    const file = new File(['x'], 'line1.xlsx')
    fireEvent.change(screen.getAllByLabelText('导入 Excel 点表', { selector: 'input' })[0]!, { target: { files: [file] } })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('table', { name: 'IO 列映射' }).textContent).toContain('1#泵运行')
    fireEvent.click(within(dialog).getByRole('button', { name: '生成点表' }))
    expect(await screen.findByRole('heading', { name: 'line1' })).toBeTruthy()
    const create = calls.find(c => c.url === '/api/hmi/plc/projects/abc123abc123/workfiles' && c.method === 'POST')!
    expect(create.body).toMatchObject({ source: 'line1.xlsx', mapping: { sheets: [{ name: 'IO' }] }, replace: 'line1.points.json' })
    expect(await screen.findByText(/新版本导入.*沿用了 3 个手动命名/)).toBeTruthy()
  })

  it('imports as a new table when the engineer chooses so', async () => {
    const calls = backend()
    render(<Points />)
    await screen.findByRole('heading', { name: 'line1' })
    fireEvent.change(screen.getAllByLabelText('导入 Excel 点表', { selector: 'input' })[0]!, { target: { files: [new File(['x'], 'other.xlsx')] } })
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '生成点表' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/workfiles'))).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/workfiles'))!.body).not.toHaveProperty('replace')
  })

  it('reloads the tables and the open table when the engineer returns to the window', async () => {
    const calls = backend()
    render(<Points />)
    await screen.findByRole('heading', { name: 'line1' })
    const count = (url: string) => calls.filter(c => c.method === 'GET' && c.url === url).length
    const list = '/api/hmi/plc/projects/abc123abc123/workfiles', table = list + '/line1.points.json'
    const before = [count(list), count(table)]
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect([count(list), count(table)]).toEqual([before[0]! + 1, before[1]! + 1]))
  })

  it('compares a point table with its previous version', async () => {
    const calls = backend()
    render(<Points />)
    await screen.findByRole('heading', { name: 'line1' })
    fireEvent.click(screen.getByRole('button', { name: '对比…' }))
    const dialog = await screen.findByRole('dialog')
    expect((await within(dialog).findByLabelText('对比结果')).textContent).toContain('删除 1 · 移位 1')
    expect(within(dialog).getByText('Q0.1 → Q8.1')).toBeTruthy()
    expect(dialog.textContent).toContain('画面工程“配送中心”有 1 个变量受影响')
    const compare = calls.find(c => c.url.includes('/compare?'))!
    expect(new URL(compare.url, 'http://x').searchParams.get('base')).toBe('history/line1@1.points.json')
  })

  it('explains a licence without the IO point table module', async () => {
    backend({ valid: true, products: ['hmi'], message: '已授权' })
    render(<Points />)
    await waitFor(() => expect(screen.getByText(/当前授权不含 IO 点表模块/)).toBeTruthy())
    expect(screen.getAllByRole('button', { name: '导入 Excel 点表' }).every(b => b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(await screen.findByRole('heading', { name: 'line1' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '删除点表' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('offers IO point tables when importing variables', async () => {
    backend()
    const hmiProject = blankProject('泵站')
    hmiProject.variables = []
    const mutate = vi.fn()
    const state = { project: hmiProject, workspaceId: 'local' } as never
    render(<Variables useWorkbench={select => select(state)} useVariable={select => select('')} selectVariable={() => {}}
      mutate={mutate} locate={vi.fn() as never} />)
    fireEvent.click(screen.getByRole('button', { name: '导入 PLC 点表' }))
    expect(await screen.findByRole('region', { name: '1号线' })).toBeTruthy()
    const choice = await screen.findByRole('button', { name: /line1/ })
    fireEvent.click(choice)
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(dialog.textContent).toContain('新增 1 个变量'))
    expect(dialog.textContent).toContain('还没有命名')
    fireEvent.click(within(dialog).getByRole('button', { name: '导入' }))
    const draft = structuredClone(hmiProject)
    mutate.mock.calls[0]![0](draft)
    expect(draft.variables.map(v => [v.name, v.address])).toEqual([['DI_Pmp1_Run', '%I0.0']])
    expect(draft.plcProjects).toEqual(['abc123abc123'])
  })
})

it('lists what to check after an export', async () => {
  const calls = backend()
  render(<Points />)
  fireEvent.click(await screen.findByRole('button', { name: /^导出/ }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /仍然导出/ }))
  fireEvent.click(within(dialog).getByRole('button', { name: '导出' }))
  const notes = await within(dialog).findByRole('region', { name: '导出提示' })
  expect(notes.textContent).toContain('CODESYS 全局变量：2 个点的地址没有对齐')
  expect(notes.textContent).toContain('IW65 · P0002')
  expect(notes.textContent).toContain('另有 1 个点未列出')
  expect(calls.find(c => c.url.endsWith('/exports'))!.body).toMatchObject({ force: true })
})
