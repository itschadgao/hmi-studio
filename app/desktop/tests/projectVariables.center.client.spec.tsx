// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { emptySetup, slotFor } from '../src/closedLoop/types.ts'
import SignalAnalysis from '../src/linkscope/SignalAnalysis.tsx'
import { createSource, SourceContext, type Frame, type Profile } from '../src/linkscope/source.ts'
import VariableCenter from '../src/projectVariables/VariableCenter.tsx'
import * as variableModel from '../src/projectVariables/model.ts'
import { newVariable, reference, type Config, type Inventory, type Recording, type Target, type Variable } from '../src/projectVariables/model.ts'
import { createVariables } from '../src/projectVariables/store.ts'
import { VariableContext } from '../src/projectVariables/useVariables.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const workspaceId = 'e'.repeat(32)
const epoch = 1_797_120_000_000
const handle = 'local-demo'
const shareCode = 'LS4-' + '1'.repeat(32)
type Value = ['good' | 'bad' | 'stale', number | boolean | null, number]
const pressure = { key: 'Pressure', name: '压力', unit: 'bar', type: 'real' } as const
const running = { key: 'Running', name: '泵送中', unit: '', type: 'bool' } as const
const profile: Profile = {
  info: { sourceId: 'demo-a', revision: 'r1', name: '隔离测试演示', mode: 'demo', periodMs: 100 },
  signals: [pressure, running], bindings: { 'scope:a': 'Pressure' },
}
const rawFrame: Frame = { seq: 1, timeMs: epoch, values: {
  Pressure: { q: 'good', value: 7.25, timeMs: epoch - 20 },
  Running: { q: 'good', value: true, timeMs: epoch - 20 },
} }
const hmi: Target = {
  id: 'hmi-pressure', stamp: 'hmi-stamp1', kind: 'hmi', owner: 'screen1', ref: 'pressure',
  name: '画面压力', nativeType: 'number', address: '', direction: '', scope: '画面工程', detail: '',
  type: 'real', disabled: false,
}
const plc: Target = {
  id: 'io-pressure', stamp: 'io-stamp1', kind: 'io', owner: 'plc1', ref: 'p1',
  name: '压力', nativeType: 'AI', address: '%IW16', point: 'p1', direction: 'input', scope: 'PLC 工程', detail: '模拟量点',
  type: 'real', disabled: false,
}
const sequence: Target = {
  id: 'seq-out', stamp: 'seq-stamp1', kind: 'seq', owner: 'seq1', ref: 'response',
  name: '工步反馈', nativeType: 'Real', address: '', direction: 'output', scope: '逻辑工程', detail: '',
  type: 'real', disabled: false,
}
const disposers: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(epoch)
  vi.stubGlobal('fetch', vi.fn(async (resource: string) => {
    if (resource === '/api/hmi/license/status') return Response.json({ valid: true, products: ['plc'] })
    if (resource === '/api/hmi/workbench-context/current') return Response.json({})
    throw new Error('Unexpected network request ' + resource)
  }))
})
afterEach(() => {
  cleanup()
  for (const dispose of disposers.splice(0).reverse()) dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fixture(variables: Variable[] = [], routes: Config['routes'] = {}) {
  let data: Inventory = { workspaceId, revision: 'p1', variables, routes, targets: [hmi, plc, sequence], warnings: [], captures: [] }
  let rawInventory = { workspaceId, revision: 'raw1', profile: structuredClone(profile), captures: [] }
  let reads = 0
  const recordings = new Map<string, Recording>()
  const share = { ids: [] as string[], version: 0, syncs: 0, status: 'waiting', values: [] as Value[] }
  const rawRequest = vi.fn(async (path: string, method?: string, body?: unknown) => {
    switch (path.split('?')[0]) {
      case '/plc/linkscope/profile':
        if (method === 'POST') {
          const change = body as { profile: Profile }
          rawInventory = { ...rawInventory, revision: 'raw2', profile: change.profile }
        }
        return structuredClone(rawInventory)
      case '/plc/linkscope/pipe/connect':
        return { workspaceId, handle, info: profile.info, signals: profile.signals }
      case '/plc/linkscope/pipe/read':
        return { workspaceId, handle, frames: ++reads === 1 ? [rawFrame] : [] }
      case '/plc/linkscope/pipe/close':
        return {}
      default:
        throw Error('Unexpected LinkScope request ' + path)
    }
  })
  const raw = createSource(workspaceId, rawRequest as typeof hmiFetch)
  const request = vi.fn(async (path: string, method?: string, body?: unknown) => {
    const resource = path.split('?')[0]
    if (resource === '/plc/project-variables') {
      if (method === 'POST') {
        const change = body as Config & { revision: string }
        if (change.revision !== data.revision) throw Error('变量表已更新')
        data = { ...data, revision: 'p' + (Number(data.revision.slice(1)) + 1), variables: change.variables, routes: change.routes }
      }
      return structuredClone(data)
    }
    if (resource === '/plc/project-variables/captures' && method === 'POST') {
      const { name, revision, frames } = body as { name: string; revision: string; frames: Frame[] }
      if (revision !== data.revision || !frames.length) throw Error('没有可保存的当前采样')
      const summary = { id: '1'.repeat(12), name, count: frames.length, startMs: frames[0]!.timeMs, endMs: frames.at(-1)!.timeMs }
      recordings.set(summary.id, structuredClone({ workspaceId, summary, variables: data.variables, routes: data.routes, frames }))
      data = { ...data, captures: [...data.captures, summary] }
      return summary
    }
    if (resource === '/plc/variable-share/start' && method === 'POST') {
      const next = body as { ids: string[]; values: Value[] }
      Object.assign(share, structuredClone(next), { version: 0, syncs: 0, status: 'waiting' })
      return structuredClone({ ...share, workspaceId, handle, code: shareCode })
    }
    if (resource === '/plc/variable-share/write' && method === 'POST') {
      const { writes } = body as { writes: Array<[number, ...Value]> }
      for (const [index, q, value, timeMs] of writes) share.values[index] = [q, value, timeMs]
      share.version++
      return structuredClone({ ...share, workspaceId })
    }
    if (resource === '/plc/variable-share/read' && method === 'POST') return structuredClone({ ...share, workspaceId })
    if (resource === '/plc/variable-share/stop' && method === 'POST') return { workspaceId }
    const clip = recordings.get(resource!.split('/').at(-1)!)
    if (resource!.startsWith('/plc/project-variables/captures/') && method === 'GET' && clip) return structuredClone(clip)
    throw Error('Unexpected project variable request ' + path)
  })
  const store = createVariables(workspaceId, raw, request as typeof hmiFetch)
  disposers.push(() => { store.dispose(); raw.dispose() })
  const view = (page: 'analysis' | 'center' = 'center') =>
    <WorkbenchContext module="editor" workspaceId={workspaceId}>
      <SourceContext.Provider value={raw}>
        <VariableContext.Provider value={store}>
          {page === 'center' ? <VariableCenter workspaceId={workspaceId} /> : <SignalAnalysis workspaceId={workspaceId} />}
        </VariableContext.Provider>
      </SourceContext.Provider>
    </WorkbenchContext>
  async function mount(page?: 'analysis' | 'center') {
    const result = render(view(page))
    await act(async () => {})
    return { move: async (next: 'analysis' | 'center') => {
      result.rerender(view(next))
      await act(async () => {})
    } }
  }
  const startRaw = () => act(async () => {
    expect(await raw.actions.connect('LS2-' + 'a'.repeat(32))).toBe(true)
    expect(await raw.actions.start(profile.signals.map(signal => signal.key))).toBe(true)
  })
  return { mount, store, request, raw, rawRequest, recordings, startRaw, share }
}

const editor = () => within(screen.getByRole('dialog'))
const table = () => within(screen.getByRole('region', { name: '项目变量表' }))
const inspector = () => within(screen.getByRole('complementary', { name: '变量详情' }))
const row = (name: RegExp) => table().getByRole('button', { name })
const press = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const field = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } })
const save = () => press(editor().getByRole('button', { name: '保存变量' }))

describe('project variable center interactions', () => {
  it('creates one binding, validates edits and preserves identity while switching live sources', async () => {
    const input = fixture()
    await input.mount()
    expect(screen.getByText('建立项目共用的变量表')).toBeTruthy()
    await input.startRaw()
    await press(screen.getByRole('button', { name: '新建变量' }))
    await save()
    expect(editor().getByRole('alert').textContent).toContain('请输入 1 至 64 个字符')
    expect(input.request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(0)

    field(editor().getByRole('textbox', { name: '变量名称' }), '监控压力')
    field(editor().getByRole('textbox', { name: '工程单位' }), 'bar')
    field(editor().getByRole('spinbutton', { name: '初始值' }), '2.125')
    field(editor().getByRole('combobox', { name: '工程对象类型' }), 'hmi')
    field(editor().getByRole('searchbox', { name: '查找工程对象' }), '画面工程')
    await press(editor().getByRole('checkbox', { name: /画面压力/ }))
    await save()
    const first = input.store.snapshot().variables[0]!
    expect(first).toMatchObject({ name: '监控压力', type: 'real', unit: 'bar', source: 'manual', manual: 2.125, targets: [reference(hmi)] })
    expect(row(/监控压力/).textContent).toContain('2.125')
    expect(inspector().getByText('画面变量 · 画面压力')).toBeTruthy()

    field(inspector().getByRole('spinbutton', { name: '新的运行值' }), '-3.75')
    await press(inspector().getByRole('button', { name: '设置运行值' }))
    expect(row(/监控压力/).textContent).toContain('-3.75')
    expect(input.store.snapshot().links[0]?.value).toBe(-3.75)
    expect(input.store.snapshot().variables[0]?.manual).toBe(2.125)
    expect(input.request.mock.calls.filter(([path, method]) => path.startsWith('/plc/project-variables?') && method === 'POST')).toHaveLength(1)
    await press(inspector().getByRole('button', { name: '保存为初始值' }))
    expect(input.store.snapshot().variables[0]?.manual).toBe(-3.75)

    await press(screen.getByRole('button', { name: '新建变量' }))
    expect(editor().getByRole('checkbox', { name: /画面压力/ })).toHaveProperty('disabled', true)
    field(editor().getByRole('textbox', { name: '变量名称' }), '监控压力')
    await save()
    expect(editor().getByRole('alert').textContent).toContain('已有同名变量')
    await press(editor().getByRole('button', { name: '取消' }))

    await press(inspector().getByRole('button', { name: '编辑变量与绑定' }))
    field(editor().getByRole('combobox', { name: '数值来源' }), 'simulation')
    field(editor().getByRole('spinbutton', { name: '周期 (ms)' }), '100')
    await save()
    expect(editor().getByRole('alert').textContent).toContain('200 至 3600000')
    field(editor().getByRole('spinbutton', { name: '周期 (ms)' }), '400')
    field(editor().getByRole('spinbutton', { name: '下限' }), '10')
    field(editor().getByRole('spinbutton', { name: '上限' }), '30')
    await save()
    expect(row(/监控压力/).textContent).toContain('测试波形')
    expect(inspector().getByText(/不是工站的运行值/)).toBeTruthy()
    expect(inspector().queryByText('有效')).toBeNull()
    expect(screen.getByText(/有效 0 \/ 1 · 测试波形 1/)).toBeTruthy()
    expect(input.store.snapshot().links[0]?.value).toBe(10)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(input.store.snapshot().links[0]?.value).toBe(30)

    await press(inspector().getByRole('button', { name: '编辑变量与绑定' }))
    field(editor().getByRole('combobox', { name: '数值来源' }), 'linkscope')
    await save()
    expect(editor().getByRole('alert').textContent).toContain('请选择一个已核对的来源信号')
    field(editor().getByRole('combobox', { name: '来源信号' }), pressure.key)
    await save()
    expect(input.store.snapshot().variables[0]).toMatchObject({ id: first.id, unit: 'bar', source: 'linkscope',
      targets: [reference(hmi)], signal: { sourceId: 'demo-a', revision: 'r1', key: pressure.key, unit: 'bar' } })
    expect(row(/监控压力/).textContent).toContain('7.25')
    expect(row(/监控压力/).textContent).toContain('演示源')
    expect(input.store.snapshot().links[0]).toMatchObject({ value: 7.25, quality: 'good' })
  })

  it('generates an all-variable code in one click and revokes it on stop', async () => {
    const variables = [newVariable('送料开关', 'bool'), newVariable('工件计数', 'int')]
    const input = fixture(variables)
    await input.mount()
    const sharing = () => within(screen.getByRole('region', { name: '连接 LinkScope' }))
    await press(sharing().getByRole('button', { name: '生成连接码' }))
    expect(input.share.ids).toEqual(variables.map(v => v.id))
    const code = sharing().getByRole<HTMLInputElement>('textbox', { name: 'LinkScope 连接码' })
    expect(code.value).toBe(shareCode)
    expect(code.readOnly).toBe(true)
    await press(sharing().getByRole('button', { name: '复制连接码' }))
    expect(code.selectionEnd).toBe(shareCode.length)
    await press(sharing().getByRole('button', { name: '停止共享' }))
    expect(sharing().queryByRole('textbox', { name: 'LinkScope 连接码' })).toBeNull()
    expect(input.store.snapshot().share).toBeNull()
  })

  it('refreshes live rows and inspector times without rendering an unchanged row on each sample', async () => {
    const pressure = { ...newVariable('动态压力'), manual: 12.125 }
    const count = { ...newVariable('稳定计数', 'int'), manual: 731 }
    const variables = [pressure, count, ...Array.from({ length: 99 }, (_, i) => newVariable('开关 ' + (i + 1), 'bool'))]
    const input = fixture(variables)
    await input.mount()
    await press(screen.getByRole('button', { name: '生成连接码' }))
    expect(table().getAllByRole('button')).toHaveLength(100)
    expect(row(/动态压力/).getAttribute('aria-pressed')).toBe('true')
    const sourceTime = () => inspector().getByText(/^来源时间 /).textContent
    const initialTime = sourceTime()
    const initialFrameCount = input.store.snapshot().frames.length
    const label = vi.spyOn(variableModel, 'labelFor')
    const values = input.share.values
    values[0] = ['good', 23.875, epoch + 20]
    values[1] = ['good', 731, epoch + 20]
    Object.assign(input.share, { status: 'connected', version: 1, syncs: 5 })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(row(/动态压力/).textContent).toContain('23.875')
    expect(inspector().getByText('23.875')).toBeTruthy()
    expect(sourceTime()).not.toBe(initialTime)
    expect(input.store.snapshot().frames.length).toBeGreaterThan(initialFrameCount)
    expect(label).toHaveBeenCalledWith(pressure)
    expect(label).not.toHaveBeenCalledWith(count)

    await press(row(/稳定计数/))
    expect(row(/稳定计数/).getAttribute('aria-pressed')).toBe('true')
    expect(inspector().getByText('731')).toBeTruthy()
    field(screen.getByRole('searchbox', { name: '搜索项目变量' }), '开关 99')
    expect(table().getAllByRole('button')).toHaveLength(1)
    expect(row(/开关 99/).getAttribute('aria-pressed')).toBe('true')
    await press(screen.getByRole('button', { name: '停止共享' }))
    await act(async () => { fireEvent.doubleClick(row(/开关 99/)) })
    expect(editor().getByRole('textbox', { name: '变量名称' })).toHaveProperty('value', '开关 99')
  })

  it('updates line source and force markers when the effective value stays the same', async () => {
    const sensor = newVariable('已到位', 'bool')
    const input = fixture([sensor])
    await input.mount()
    const { periodMs, ...station } = emptySetup(20)
    const values = { [sensor.id]: { q: 'good', value: false, timeMs: epoch } } as const
    await act(async () => {
      input.store.actions.beginLine({ periodMs, stations: [{ ...station, signals: [slotFor(sensor, 'InPosition', 'feedback')] }] }, async () => true)
      input.store.actions.acceptLine(values, true, { [sensor.id]: false })
    })
    expect(within(row(/已到位/)).getByText('关')).toBeTruthy()
    expect(within(row(/已到位/)).getByText('机构反馈')).toBeTruthy()
    expect(within(row(/已到位/)).getByText('仿真强制')).toBeTruthy()
    expect(inspector().getByText(/此点在仿真中已强制/)).toBeTruthy()

    await act(async () => { input.store.actions.acceptLine(values, true) })
    expect(within(row(/已到位/)).getByText('关')).toBeTruthy()
    expect(within(row(/已到位/)).queryByText('仿真强制')).toBeNull()
    expect(inspector().queryByText(/此点在仿真中已强制/)).toBeNull()
  })

  it('filters a fixed directory, keeps a typed runtime value through an external write, and revokes sharing before replay', async () => {
    const temperature = { ...newVariable('模拟温度'), source: 'simulation', unit: '℃', min: 21, max: 25 } as const
    const count = newVariable('工件计数', 'int')
    const input = fixture([temperature, count])
    const workbench = await input.mount()
    const sharing = () => within(screen.getByRole('region', { name: '连接 LinkScope' }))
    await press(sharing().getByRole('button', { name: '选择共享变量' }))
    expect(editor().getAllByRole('checkbox').every(checkbox => (checkbox as HTMLInputElement).checked)).toBe(true)
    await press(editor().getByRole('button', { name: '清空选择' }))
    field(editor().getByRole('searchbox', { name: '搜索共享变量' }), '℃')
    expect(editor().getAllByRole('checkbox')).toHaveLength(1)
    await press(editor().getByRole('button', { name: '全选结果' }))
    await press(editor().getByRole('button', { name: '生成连接码' }))
    expect(input.share.ids).toEqual([temperature.id])
    expect(sharing().getByText('等待 LinkScope 连接')).toBeTruthy()
    expect(inspector().getByRole('button', { name: '编辑变量与绑定' })).toHaveProperty('disabled', true)
    expect(inspector().queryByRole('button', { name: '保存为初始值' })).toBeNull()

    const draft = () => inspector().getByRole('spinbutton', { name: '新的运行值' })
    field(draft(), '28.25')
    Object.assign(input.share, { status: 'connected', version: 1, syncs: 1, values: [['good', 29.5, epoch]] })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(sharing().getByText('已连接')).toBeTruthy()
    expect(row(/模拟温度/).textContent).toContain('29.5')
    expect(draft()).toHaveProperty('value', '28.25')
    await press(inspector().getByRole('button', { name: '设置运行值' }))
    expect(row(/模拟温度/).textContent).toContain('28.25')
    expect(input.share.values[0]?.[1]).toBe(28.25)
    expect(input.request.mock.calls.some(([path, method]) => path.startsWith('/plc/project-variables?') && method === 'POST')).toBe(false)

    Object.assign(input.share, { status: 'disconnected', version: 3, values: [['stale', null, epoch + 50]] })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(sharing().getByText('已断开，等待重连')).toBeTruthy()
    expect(row(/模拟温度/).textContent).toContain('过期')
    await workbench.move('analysis')
    await workbench.move('center')
    expect(sharing().getByRole('textbox', { name: 'LinkScope 连接码' })).toHaveProperty('value', shareCode)
    await press(screen.getByRole('button', { name: '留存片段' }))
    field(editor().getByRole('textbox', { name: '片段名称' }), '双向共享片段')
    await press(editor().getByRole('button', { name: '保存片段' }))
    await press(screen.getByRole('button', { name: /双向共享片段/ }))
    expect(editor().getByText(/当前连接码随即失效/)).toBeTruthy()
    await press(editor().getByRole('button', { name: '切换回放' }))
    expect(input.store.snapshot().share).toBeNull()
    expect(screen.getByText('变量片段 · 双向共享片段')).toBeTruthy()
    const endpoints = input.request.mock.calls.map(([path]) => path.split('?')[0])
    const stopped = endpoints.indexOf('/plc/variable-share/stop')
    expect(stopped).toBeGreaterThanOrEqual(0)
    expect(stopped).toBeLessThan(endpoints.indexOf('/plc/project-variables/captures/' + '1'.repeat(12)))
  })

  it('imports a LinkScope point and compatible engineering targets, avoiding duplicate names and bindings', async () => {
    const input = fixture()
    await input.mount()
    await press(screen.getByRole('button', { name: '批量带入' }))
    expect(editor().getByRole('combobox', { name: '带入来源' })).toHaveProperty('value', 'signal')
    field(editor().getByRole('searchbox', { name: '筛选带入对象' }), 'Pressure')
    expect(editor().queryByRole('checkbox', { name: /泵送中/ })).toBeNull()
    await press(editor().getByRole('button', { name: '全选结果' }))
    await press(editor().getByRole('button', { name: '确认带入' }))
    expect(input.store.snapshot().routes['scope:a']).toBe(input.store.snapshot().variables[0]!.id)
    expect(input.raw.snapshot().profile?.bindings).toEqual({'scope:a':pressure.key})
    expect(input.store.snapshot().variables[0]).toMatchObject({ name: '压力', unit: 'bar', source: 'linkscope',
      signal: { key: pressure.key }, targets: [] })

    await press(screen.getByRole('button', { name: '批量带入' }))
    expect(editor().queryByRole('checkbox', { name: /Pressure/ })).toBeNull()
    field(editor().getByRole('combobox', { name: '带入来源' }), 'io')
    await press(editor().getByRole('checkbox', { name: /压力 2/ }))
    await press(editor().getByRole('button', { name: '确认带入' }))
    expect(input.store.snapshot().variables[1]).toMatchObject({ name: '压力 2', source: 'manual', manual: 0, targets: [reference(plc)] })
    expect(inspector().getByText('PLC 点表 · 压力')).toBeTruthy()

    await press(screen.getByRole('button', { name: '批量带入' }))
    field(editor().getByRole('combobox', { name: '带入来源' }), 'io')
    expect(editor().getByText('没有匹配的未绑定对象。')).toBeTruthy()
    field(editor().getByRole('combobox', { name: '带入来源' }), 'seq')
    await press(editor().getByRole('checkbox', { name: /工步反馈/ }))
    await press(editor().getByRole('button', { name: '确认带入' }))
    expect(input.store.snapshot().variables[2]).toMatchObject({ name: '工步反馈', source: 'sequence', targets: [reference(sequence)] })
    expect(inspector().getByText('等待逻辑运行')).toBeTruthy()

    await press(inspector().getByRole('button', { name: '编辑变量与绑定' }))
    field(editor().getByRole('combobox', { name: '数值来源' }), 'station')
    await save()
    expect(inspector().getByText('等待工站运行')).toBeTruthy()
    act(() => { input.store.actions.publish(sequence.owner, { [sequence.ref]: sequence.type === 'bool' ? true : 7 }, 'station') })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(inspector().getByText('有效')).toBeTruthy()
    act(() => { input.store.actions.endStation() })
    expect(inspector().getByText('上次运行值')).toBeTruthy()
  })

  it('captures the current window, confirms switching away from live LinkScope, and retains it after removal', async () => {
    const manual = { ...newVariable('留存压力'), manual: 5.5, unit: 'bar', targets: [reference(hmi)] }
    const input = fixture([manual], { 'scope:a': manual.id })
    await input.mount()
    await input.startRaw()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    await press(screen.getByRole('button', { name: '留存片段' }))
    field(editor().getByRole('textbox', { name: '片段名称' }), '   ')
    expect(editor().queryByRole('button', { name: '保存片段' })).toBeNull()
    field(editor().getByRole('textbox', { name: '片段名称' }), '台架采样')
    await press(editor().getByRole('button', { name: '保存片段' }))
    const capture = [...input.recordings.values()][0]!
    expect(capture).toMatchObject({ summary: { name: '台架采样' }, variables: [manual], routes: { 'scope:a': manual.id } })
    expect(capture.frames.length).toBeGreaterThan(1)
    expect(capture.frames[0]?.values[manual.id]).toMatchObject({ q: 'good', value: 5.5 })
    await press(screen.getByRole('button', { name: /台架采样/ }))
    expect(screen.getByRole('dialog', { name: '切换到变量片段？' })).toBeTruthy()
    expect(input.raw.snapshot().status).toBe('live')
    await press(editor().getByRole('button', { name: '切换回放' }))
    expect(input.raw.snapshot().status).toBe('offline')
    expect(input.rawRequest.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
    expect(screen.getByText('变量片段 · 台架采样')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '新建变量' })).toBeNull()
    expect(inspector().queryByRole('button', { name: '编辑变量与绑定' })).toBeNull()
    await press(screen.getByRole('button', { name: '后一帧' }))
    expect(screen.getByRole('slider', { name: '项目回放位置' })).toHaveProperty('value', '1')
    expect(row(/留存压力/).textContent).toContain('5.5')
    await press(screen.getByRole('button', { name: '退出回放' }))
    expect(screen.queryByText('变量片段 · 台架采样')).toBeNull()

    await press(inspector().getByRole('button', { name: '移除' }))
    expect(editor().getByText(/同时解除 1 个工程对象和 1 个分析或仿真映射/)).toBeTruthy()
    await press(editor().getByRole('button', { name: '确认移除' }))
    expect(input.store.snapshot()).toMatchObject({ variables: [], links: [], routes: {} })
    await press(screen.getByRole('button', { name: '已存片段 · 1' }))
    await press(screen.getByRole('button', { name: /台架采样/ }))
    expect(row(/留存压力/).textContent).toContain('5.5')
    expect(input.store.snapshot().links).toEqual([])
    expect(input.recordings.values().next().value).toEqual(capture)
  })

  it('uses distinct project and raw mapping stores in SignalAnalysis', async () => {
    const variable = { ...newVariable('分析用压力'), manual: 2.5, unit: 'bar', targets: [reference(hmi)] }
    const input = fixture([variable])
    const view = await input.mount('analysis')
    const channel = () => screen.getByRole('combobox', { name: '通道 A' })
    const picker = () => within(screen.getByRole('group', { name: '信号来源' }))
    expect(picker().getByRole('button', { name: '项目变量' }).getAttribute('aria-pressed')).toBe('true')
    expect(channel()).toHaveProperty('value', '')
    field(channel(), variable.id)
    await press(screen.getByRole('button', { name: '保存映射' }))
    expect(input.store.snapshot().routes).toEqual({ 'scope:a': variable.id })
    expect(input.raw.snapshot().profile?.bindings).toEqual({ 'scope:a': pressure.key })
    expect(input.rawRequest.mock.calls.every(([, method]) => method === 'GET')).toBe(true)

    await press(picker().getByRole('button', { name: 'LinkScope 原始点' }))
    expect(channel()).toHaveProperty('value', pressure.key)
    field(channel(), running.key)
    await press(screen.getByRole('button', { name: '保存映射' }))
    expect(input.raw.snapshot().profile?.bindings).toEqual({ 'scope:a': running.key })
    expect(input.store.snapshot().routes).toEqual({ 'scope:a': variable.id })
    expect(input.request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1)

    await press(picker().getByRole('button', { name: '项目变量' }))
    expect(channel()).toHaveProperty('value', variable.id)
    await view.move('center')
    expect(inspector().getByText('分析与仿真 · 1')).toBeTruthy()
    expect(inspector().getByText('示波器 · A')).toBeTruthy()

    await press(inspector().getByRole('button', { name: '编辑变量与绑定' }))
    field(editor().getByRole('combobox', { name: '数值来源' }), 'simulation')
    await save()
    expect(input.store.snapshot().variables[0]).toMatchObject({ id: variable.id, source: 'simulation', targets: [reference(hmi)] })
    expect(input.store.snapshot().routes).toEqual({ 'scope:a': variable.id })
    expect(input.raw.snapshot().profile?.bindings).toEqual({ 'scope:a': running.key })
    await view.move('analysis')
    expect(channel()).toHaveProperty('value', variable.id)
  })
})
