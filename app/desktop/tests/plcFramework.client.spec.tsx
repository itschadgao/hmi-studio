// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { TemplateModule, formatMembers, parseMembers } from '../src/plc/framework/TemplateModule.tsx'
import { ProjectFramework } from '../src/plc/framework/ProjectFramework.tsx'
import type { FrameworkPreview, ProgramTemplate } from '../src/plc/framework/frameworkApi.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const standard: ProgramTemplate = {
  id: 'standard', builtin: true, updated_at: '', based_on: '', name: '标准分层', description: '输入映射 → 输出映射',
  parameters: [{ key: 'prefix', label: '块名前缀', kind: 'text', default: '' }, { key: 'motors', label: '电机数量', kind: 'int', default: 2, min: 0, max: 64 }],
  blocks: [
    { id: 'inputs', kind: 'FC', name: '${prefix}InputMap', title: '输入映射', folder: '01', regions: ['数字量输入'], members: [], calls: [] },
    { id: 'data', kind: 'DB', name: '${prefix}DeviceData', title: '设备数据', folder: '07', regions: [], members: [], calls: [] },
  ],
  instances: [{ id: 'motors', block: 'FB_MotorDol', name: 'Motor${n}', count: '${motors}', caller: 'inputs', db: 'data', comment: '电机' }],
  entries: [{ id: 'main', kind: 'main', name: '${prefix}Main', title: '主循环', interval: '', calls: ['inputs'] }],
}
const mine: ProgramTemplate = { ...standard, id: 'u0123456789', builtin: false, name: '一号线', based_on: 'standard' }

function preview(platform: string, values: Record<string, string>): FrameworkPreview {
  const motors = Number(values.motors ?? 2)
  const ok = motors <= 64
  return {
    template: 'standard', platform: platform as 'tia', values, ok,
    checks: ok ? [] : [{ level: 'error', message: '“电机数量”应在 0–64 之间', item: 'motors' }],
    blocks: [
      { name: 'DB_DeviceData', kind: 'DB', title: '设备数据', folder: '07', source_id: 'data', calls: [], instances: [], members: motors, entry: null, hint: '', source: 'DATA_BLOCK "DB_DeviceData"' },
      { name: platform === 'tia' ? 'FC_InputMap' : 'PRG_InputMap', kind: 'FC', title: '输入映射', folder: '01', source_id: 'inputs', calls: [],
        instances: [{ instance: 'IDB_Motor1', fb: 'FB_MotorDol' }], members: 0, entry: null, hint: '', source: platform === 'tia' ? 'FUNCTION "FC_InputMap" : Void' : 'PROGRAM PRG_InputMap' },
      { name: 'FC_Main', kind: 'ENTRY', title: '主循环', folder: '00_入口', source_id: 'main', calls: [platform === 'tia' ? 'FC_InputMap' : 'PRG_InputMap'], instances: [],
        members: 0, entry: { kind: 'main', interval: 0 }, hint: '在程序循环 OB1（Main）中调用本 FC', source: 'FUNCTION "FC_Main" : Void' },
    ],
    library: [{ name: 'FB_MotorDol', kind: 'FB', version: '1.0', source: 'FUNCTION_BLOCK "FB_MotorDol"' }],
    counts: { DB: 1, FC: 1, ENTRY: 1 }, files: ok ? [{ name: '01_FB_MotorDol.scl', size: 10 }, { name: '导入说明.txt', size: 10 }] : [],
    guide: ok ? '程序框架：标准分层\n二、新建 OB 并调用入口' : '',
  }
}

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }) {
  const calls: { url: string; method: string; body: any }[] = []
  let templates = [standard]
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    const url = new URL(input, 'http://x')
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/library/blocks') return reply({ blocks: [{ name: 'FB_MotorDol', kind: 'FB' }, { name: 'FB_Valve2Pos', kind: 'FB' }], categories: {} })
    if (url.pathname === '/api/hmi/plc/templates' && method === 'GET') return reply({ templates })
    if (url.pathname === '/api/hmi/plc/templates' && method === 'POST') {
      const created = { ...body, id: 'u0123456789', builtin: false, updated_at: 'now' }
      templates = [...templates, created]
      return reply(created)
    }
    if (url.pathname.endsWith('/workfiles') && method === 'GET') {
      return reply({ workfiles: [{ filename: 'line1.points.json', points_count: 64 }, { filename: 'line2.points.json', points_count: 12 }] })
    }
    if (url.pathname.endsWith('/frameworks/preview')) {
      const data = preview('tia', JSON.parse(url.searchParams.get('values')!))
      const tables = url.searchParams.get('io') ?? ''
      if (!tables && url.searchParams.get('alarms') !== 'true') return reply({ ...data, io: {} })
      return reply({ ...data, io: { workfiles: tables.split(','), mapping: !!tables, full_scale: Number(url.searchParams.get('full_scale')), inputs: 38, outputs: 26,
        scaled: 12, raw: 0, skipped: [{ point: 'P0009', address: 'I9.0', workfile: 'line1.points.json', reason: '未命名' }], skipped_count: 1,
        alarms: url.searchParams.get('alarms') === 'true' ? [{ no: 1, id: 'P0002', point: 'DI_Pmp1_Flt', address: 'I0.1', text: '1#泵故障', class: '故障',
          word: 'DB_Alarm.Words[1]', bit: 0, workfile: 'line1.points.json' }] : [], blocks: ['FC_InputMap'] } })
    }
    if (url.pathname.endsWith('/preview')) return reply(preview(url.searchParams.get('platform')!, JSON.parse(url.searchParams.get('values')!)))
    if (url.pathname.startsWith('/api/hmi/plc/templates/') && method === 'POST') {
      const saved = { ...templates.find(t => url.pathname.endsWith(t.id))!, ...body }
      templates = templates.map(t => t.id === saved.id ? saved : t)
      return reply(saved)
    }
    if (url.pathname.endsWith('/frameworks') && method === 'GET') return reply({ frameworks: [], platform: 'tia' })
    if (url.pathname.endsWith('/frameworks') && method === 'POST') {
      return reply({ template: body.template, template_name: '标准分层', platform: 'tia', values: body.values, folder: 'C:\\w\\plc-projects\\p\\frameworks\\20261210-x',
        files: 5, blocks: 4, created_at: '2026-12-10T17:00:00+08:00', checks: [] })
    }
    return reply({})
  }))
  return { calls, setTemplates: (next: ProgramTemplate[]) => { templates = next } }
}

describe('program structure templates', () => {
  it('previews a built-in template on both platforms and shows block sources', async () => {
    const { calls } = backend()
    render(<TemplateModule />)
    expect(await screen.findByRole('heading', { name: '标准分层' })).toBeTruthy()
    expect(await screen.findByText('可以生成：4 个块，2 个文件')).toBeTruthy()
    const structure = screen.getByRole('region', { name: '调用结构' })
    expect(within(structure).getByRole('button', { name: /FC_Main/ })).toBeTruthy()
    fireEvent.click(within(structure).getByRole('button', { name: /FC_InputMap/ }))
    expect(screen.getByLabelText('源码').textContent).toContain('FUNCTION "FC_InputMap"')
    expect(within(screen.getByRole('region', { name: '功能块库' })).getByRole('button', { name: /FB_MotorDol/ })).toBeTruthy()

    fireEvent.click(within(screen.getByRole('group', { name: '预览平台' })).getByRole('button', { name: 'CODESYS' }))
    expect(await within(screen.getByRole('region', { name: '调用结构' })).findByRole('button', { name: /PRG_InputMap/ })).toBeTruthy()
    expect(calls.some(c => c.url.includes('platform=codesys'))).toBe(true)

    fireEvent.change(screen.getByRole('textbox', { name: '电机数量' }), { target: { value: '99' } })
    expect(await screen.findByText('有 1 个错误，不能生成')).toBeTruthy()
    expect(screen.getByText('“电机数量”应在 0–64 之间')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect(screen.getByText(/内置模板不能修改/)).toBeTruthy()
  })

  it('copies a built-in template and saves edits to the copy', async () => {
    const { calls } = backend()
    render(<TemplateModule />)
    await screen.findByRole('heading', { name: '标准分层' })
    fireEvent.click(screen.getByRole('button', { name: /复制为我的模板/ }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/hmi/plc/templates')).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.url === '/api/hmi/plc/templates')!.body.based_on).toBe('standard')
    const nav = screen.getByRole('navigation', { name: '程序模板列表' })
    await waitFor(() => expect(within(nav).getByRole('button', { name: /标准分层 副本/ }).getAttribute('aria-current')).toBe('true'))
    const editor = await screen.findByRole('region', { name: '基本信息' })
    expect(editor).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '添加入口' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/hmi/plc/templates/u0123456789')).toBe(true), { timeout: 2000 })
    const saved = calls.filter(c => c.method === 'POST' && c.url === '/api/hmi/plc/templates/u0123456789').pop()!.body
    expect(saved.entries.map((e: { kind: string }) => e.kind)).toEqual(['main', 'cyclic'])
  })

  it('reads and writes member lines', () => {
    const members = parseMembers('Speed : Real := 1.5 // 速度\n\nMode : @mode_type\nFlag')
    expect(members).toEqual([
      { name: 'Speed', type: 'Real', default: '1.5', comment: '速度' },
      { name: 'Mode', type: '@mode_type', default: '', comment: '' },
      { name: 'Flag', type: 'Bool', default: '', comment: '' },
    ])
    expect(formatMembers(members)).toBe('Speed : Real := 1.5 // 速度\nMode : @mode_type\nFlag : Bool')
  })
})

describe('project framework', () => {
  it('generates the framework into the project and lists it', async () => {
    const { calls } = backend()
    render(<ProjectFramework workspaceId="local" projectId="0123456789ab" platform="tia" locked="" />)
    const generate = await screen.findByRole('button', { name: '生成' })
    await screen.findByText('可以生成：4 个块，2 个文件')
    fireEvent.change(screen.getByRole('textbox', { name: '块名前缀' }), { target: { value: 'L1_' } })
    await waitFor(() => expect(calls.some(c => c.url.includes(encodeURIComponent('"prefix":"L1_"')))).toBe(true))
    await waitFor(() => expect((generate as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(generate)
    expect(await screen.findByText(/已生成 5 个文件/)).toBeTruthy()
    const post = calls.find(c => c.method === 'POST' && c.url.endsWith('/frameworks'))!
    expect(post.url).toBe('/api/hmi/plc/projects/0123456789ab/frameworks')
    expect(post.body).toEqual({ template: 'standard', values: { prefix: 'L1_', motors: '2' }, io_workfiles: [], alarms: false, full_scale: 27648 })
  })

  it('writes IO mapping and alarms from chosen point tables', async () => {
    const { calls } = backend()
    render(<ProjectFramework workspaceId="local" projectId="0123456789ab" platform="tia" locked="" />)
    await screen.findByText('可以生成：4 个块，2 个文件')
    const options = screen.getByRole('group', { name: 'IO 映射与报警' })
    fireEvent.click(await within(options).findByRole('checkbox', { name: /line1/ }))
    fireEvent.click(within(options).getByRole('checkbox', { name: /按故障信号生成报警/ }))
    fireEvent.change(within(options).getByRole('textbox', { name: '模拟量满量程' }), { target: { value: '10000' } })
    const report = await screen.findByLabelText('IO 映射与报警结果')
    await waitFor(() => expect(report.textContent).toContain('输入 38 点、输出 26 点'))
    expect(report.textContent).toContain('1 点未写入')
    expect(within(report).getByText(/报警 1 条/)).toBeTruthy()
    const last = calls.filter(c => c.url.includes('/frameworks/preview')).pop()!
    expect(last.url).toContain('io=line1.points.json')
    expect(last.url).toContain('alarms=true')
    expect(last.url).toContain('full_scale=10000')
    const generate = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement
    await waitFor(() => expect(generate.disabled).toBe(false))
    fireEvent.click(generate)
    await screen.findByText(/已生成 5 个文件/)
    const post = calls.find(c => c.method === 'POST' && c.url.endsWith('/frameworks'))!
    expect(post.body).toMatchObject({ io_workfiles: ['line1.points.json'], alarms: true, full_scale: 10000 })
  })

  it('keeps generation off without a PLC licence', async () => {
    const { calls } = backend()
    render(<ProjectFramework workspaceId="local" projectId="0123456789ab" platform="tia" locked="当前授权不含 IO 点表模块" />)
    await screen.findByText('可以生成：4 个块，2 个文件')
    expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
