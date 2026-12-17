// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LibraryModule } from '../src/plc/LibraryModule.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const motor = {
  name: 'FB_MotorDol', kind: 'FB', version: '1.0', category: 'motor', description: '直接启动电机：手自动切换', tags: [], builtin: true,
  platforms: ['codesys', 'tia'], title: '直接启动电机', inputs: 7, outputs: 2, dependencies: ['UDT_Motor'], updated_at: '', search: 'AutoMode RunFb',
}
const udt = { ...motor, name: 'UDT_Motor', kind: 'UDT', category: 'types', description: '电机配置与状态', dependencies: [], search: 'FbTimeout' }
const valve = { ...motor, name: 'FB_Valve', category: 'valve', description: '两位阀', platforms: ['tia'], dependencies: [], search: '' }
const detail = {
  ...motor, tags: ['来源:PLC库 1.0', '未编译'], current: '1.1', version: '1.1', versions: ['1.0', '1.1'], return_type: '', instance_of: '', missing: [], used_by: ['FB_Line'],
  platforms: {
    tia: { interface: [{ section: 'Input', name: 'AutoMode', type: 'Bool', default: '', comment: '1=自动' }], declared_version: '1.0', file: 'a.scl', imported_at: '', warnings: [] },
    codesys: { interface: [{ section: 'Input', name: 'AutoMode', type: 'BOOL', default: '', comment: '1=自动' }], declared_version: '', file: 'a.st', imported_at: '', warnings: ['接口有变化'] },
  },
  sources: { tia: 'FUNCTION_BLOCK "FB_MotorDol"', codesys: 'FUNCTION_BLOCK FB_MotorDol' },
}
const staged = {
  import_id: 'imp1', items: [
    { id: 'a', file: 'pump.scl', platform: 'tia', name: 'FB_Pump', kind: 'FB', status: 'new', version: '1.0', previous: '', message: '', warnings: [], title: '', inputs: 1, outputs: 0 },
    { id: 'b', file: 'pump.scl', platform: 'tia', name: 'FB_MotorDol', kind: 'FB', status: 'new_version', version: '1.2', previous: '1.1', message: '', warnings: ['接口有变化，已有调用处需要检查'], title: '', inputs: 7, outputs: 2 },
    { id: 'c', file: 'pump.scl', platform: 'tia', name: 'Main', kind: '', status: 'error', version: '', previous: '', message: '组织块属于具体工程', warnings: [], title: '', inputs: 0, outputs: 0 },
  ],
}

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: unknown }[] = []
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/library/blocks') return reply({ blocks: [valve, motor, udt], categories: { motor: '电机控制', valve: '阀门控制', types: '数据类型' } })
    if (input.startsWith('/api/hmi/plc/library/blocks/FB_MotorDol') && method === 'GET') return reply(detail)
    if (input.endsWith('/meta')) return reply({ ...detail, ...(body as object) })
    if (input === '/api/hmi/plc/library/imports') return reply(staged)
    if (input.endsWith('/commit')) return reply({ added: 1, versions: 0, platforms: 0, skipped: 2, names: ['FB_Pump'] })
    if (input === '/api/hmi/plc/library/exports') return reply({ folder: 'x', files: ['C:\\x\\UDT_Motor.udt', 'C:\\x\\FB_MotorDol.scl', 'C:\\x\\导入顺序.txt'], order: ['UDT_Motor', 'FB_MotorDol'], missing: [], unresolved: ['UDT_Pump'] })
    return reply({})
  })
  vi.stubGlobal('fetch', fetch)
  return calls
}

describe('function block library', () => {
  it('filters blocks by text, category and platform', async () => {
    backend()
    render(<LibraryModule />)
    await screen.findByRole('row', { name: /FB_MotorDol/ })
    expect(screen.getByText('3 / 3 个块')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('搜索块名、说明或参数'), { target: { value: 'runfb' } })
    expect(screen.getByText('1 / 3 个块')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('搜索块名、说明或参数'), { target: { value: '' } })
    fireEvent.click(within(screen.getByRole('group', { name: '平台' })).getByRole('button', { name: 'CODESYS' }))
    expect(screen.queryByRole('row', { name: /FB_Valve/ })).toBeNull()
    expect(screen.getByText('2 / 3 个块')).toBeTruthy()
  })

  it('exports the selected blocks with their dependencies', async () => {
    const calls = backend()
    render(<LibraryModule />)
    await screen.findByRole('row', { name: /FB_MotorDol/ })
    expect((screen.getByRole('button', { name: '导出所选' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('选择 FB_MotorDol'))
    fireEvent.click(screen.getByRole('button', { name: '导出所选（1）' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '导出' }))
    await within(dialog).findByText('UDT_Motor.udt')
    expect(calls.find(c => c.url.endsWith('/exports'))!.body).toEqual({ names: ['FB_MotorDol'], platform: 'tia', include_dependencies: true })
    expect(dialog.textContent).toContain('UDT_Pump')
  })

  it('previews an import and commits only the chosen blocks', async () => {
    const calls = backend()
    render(<LibraryModule />)
    await screen.findByRole('row', { name: /FB_MotorDol/ })
    const file = new File(['FUNCTION_BLOCK "FB_Pump"'], 'pump.scl')
    fireEvent.change(screen.getByLabelText('导入功能块源文件'), { target: { files: [file] } })
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(calls.find(c => c.url.endsWith('/imports'))!.body).toEqual({ files: [{ name: 'pump.scl', text: 'FUNCTION_BLOCK "FB_Pump"' }] }))
    expect(dialog.textContent).toContain('1.1 → 1.2')
    expect(dialog.textContent).toContain('组织块属于具体工程')
    expect(within(dialog).queryByLabelText('导入 Main')).toBeNull()
    fireEvent.click(within(dialog).getByLabelText('导入 FB_MotorDol'))
    fireEvent.click(within(dialog).getByRole('button', { name: '导入 1 个' }))
    await within(dialog).findByText(/新块 1 个/)
    expect(calls.find(c => c.url.endsWith('/commit'))!.body).toEqual({ skip: ['b', 'c'] })
  })

  it('shows the selected block beside the list, switches platform and saves its description', async () => {
    const calls = backend()
    render(<LibraryModule />)
    expect(await screen.findByText('选择一个块')).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: '块筛选' })
    fireEvent.click(within(nav).getByRole('button', { name: /电机控制/ }))
    expect(screen.getByText('1 / 3 个块')).toBeTruthy()
    fireEvent.click(within(nav).getByRole('button', { name: /全部块/ }))
    fireEvent.click(screen.getByRole('row', { name: /FB_MotorDol/ }))
    const inspector = screen.getByRole('complementary', { name: '块详情' })
    expect(await within(inspector).findByRole('heading', { name: 'FB_MotorDol' })).toBeTruthy()
    expect(screen.getByRole('row', { name: /FB_MotorDol/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('table', { name: '功能块列表' })).toBeTruthy()
    expect(within(inspector).getByText('FB_Line')).toBeTruthy()
    expect(within(inspector).getByRole('table', { name: '接口' }).textContent).toContain('AutoMode')
    fireEvent.click(within(inspector).getByRole('button', { name: '源码' }))
    expect(within(inspector).getByLabelText('博途 源码').textContent).toContain('"FB_MotorDol"')
    fireEvent.click(within(inspector).getByRole('tab', { name: 'CODESYS' }))
    expect(within(inspector).getByLabelText('CODESYS 源码').textContent).toBe('FUNCTION_BLOCK FB_MotorDol')
    expect(within(inspector).getByText('接口有变化')).toBeTruthy()
    const description = within(inspector).getByDisplayValue('直接启动电机：手自动切换')
    fireEvent.change(description, { target: { value: '电机' } })
    fireEvent.blur(description)
    await waitFor(() => expect(calls.find(c => c.url.endsWith('/meta'))?.body).toEqual({ description: '电机' }))
    expect(screen.getByText('标签').closest('dl')!.textContent).toContain('未编译')
  })

  it('keeps blocks readable but locks changes without the PLC licence', async () => {
    backend({ valid: true, products: ['hmi'] })
    render(<LibraryModule />)
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '导入源文件' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('row', { name: /FB_MotorDol/ })).toBeTruthy()
  })
})
