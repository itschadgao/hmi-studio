// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import DataSources from '../src/linkscope/DataSources.tsx'
import {
  createSource, SourceContext, type CaptureSummary, type Frame, type Profile, type Signal, type SourceInfo,
} from '../src/linkscope/source.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const workspaceId = '1'.repeat(32)
const code = 'LS2-' + '2'.repeat(32)
const signal: Signal = { key: 'Weight', name: '重量', type: 'real', unit: 'kg' }
const feedback: Signal = { key: 'AtEnd', name: '到位反馈', type: 'bool', unit: '' }
const info: SourceInfo = { sourceId: 'packing', revision: 'r2-1234567890abcdef', mode: 'demo', name: '包装线数据', periodMs: 20 }
const profile: Profile = { info, signals: [signal, feedback], bindings: { 'view:weight': 'Weight', 'view:atEnd': 'AtEnd' } }
const oldProfile: Profile = { ...profile, info: { ...profile.info, revision: 'r1' } }
const capture: CaptureSummary = {
  id: '3'.repeat(12), name: '包装线试验', count: 3, startMs: 1797120000000, endMs: 1797120000040,
  sourceId: 'packing', revision: info.revision, mode: 'demo',
}
const recordedId = '5'.repeat(12)
const requests = vi.fn()
const stores: ReturnType<typeof createSource>[] = []
const action = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }))

function makeFrames(): Frame[] {
  const now = Date.now()
  return [0, 1, 2].map(index => ({
    seq: index + 1, timeMs: now - 200 + index * 20,
    values: {
      Weight: { q: index === 1 ? 'bad' : 'good', value: [2.5, null, 42.11393318497312][index]!, timeMs: now - 190 + index * 20 },
      AtEnd: { q: index === 2 ? 'stale' : 'good', value: index === 2 ? null : index === 1, timeMs: now - 300 + index * 20 },
    },
  }))
}

function setup({
  wid = workspaceId, initial = null, directory = [signal, feedback], captures = [], warnings = [],
}: { wid?: string; initial?: Profile | null; directory?: Signal[]; captures?: CaptureSummary[]; warnings?: string[] } = {}) {
  let saved = initial
  let recorded: CaptureSummary | undefined
  const request: typeof hmiFetch = async <T,>(url: string, method = 'GET', body?: unknown) => {
    const path = url.split('?')[0]!.replace('/plc/linkscope/', '')
    requests(path, method, body, url)
    const inventory = () => ({ workspaceId: wid, profile: saved, revision: 'project-revision', captures, warnings })
    if (path === 'profile' && method === 'POST') saved = (body as { profile: Profile | null }).profile
    if (path === 'profile') return inventory() as T
    if (path === 'pipe/connect') return { workspaceId: wid, handle: 'handle', info, signals: directory } as T
    if (path === 'pipe/read') return { workspaceId: wid, handle: 'handle', frames: makeFrames() } as T
    if (path === 'pipe/close') return {} as T
    if (path === 'captures') {
      recorded = { ...capture, id: recordedId, name: (body as { name: string }).name }
      return recorded as T
    }
    if (path === 'captures/' + recordedId) return { workspaceId: wid, summary: recorded, profile, frames: makeFrames() } as T
    if (path === 'captures/' + capture.id) return { workspaceId: wid, summary: capture, profile, frames: makeFrames() } as T
    throw new Error('Unexpected request ' + path)
  }
  const store = createSource(wid, request)
  stores.push(store)
  const panel = <SourceContext.Provider value={store}><DataSources workspaceId={wid} /></SourceContext.Provider>
  return { store, panel }
}

beforeEach(() => {
  requests.mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: true, products: ['plc'] })))
})

afterEach(() => {
  cleanup()
  stores.splice(0).forEach(store => store.dispose())
  vi.unstubAllGlobals()
})

async function catalog(button = '连接 LinkScope') {
  await waitFor(() => expect((screen.getByRole('button', { name: button, exact: true }) as HTMLButtonElement).disabled).toBe(false))
  action(button)
  const field = screen.getByLabelText('LinkScope 连接码') as HTMLInputElement
  expect(field.type).toBe('password')
  fireEvent.change(field, { target: { value: code + '\n' } })
  action('读取信号目录')
  await screen.findByRole('dialog', { name: '选择采样信号' })
  expect(screen.queryByLabelText('LinkScope 连接码')).toBeNull()
  expect(screen.queryByDisplayValue(code)).toBeNull()
}

it('pairs only after reviewing the project and picked signals, and shows demo provenance and stale quality', async () => {
  const { panel, store } = setup()
  render(panel)
  await catalog()
  const dialog = within(screen.getByRole('dialog', { name: '选择采样信号' }))
  expect((dialog.getByRole('button', { name: '核对配对' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(dialog.getByRole('searchbox', { name: '搜索信号目录' }), { target: { value: 'Weight' } })
  expect(dialog.queryByRole('checkbox', { name: '到位反馈' })).toBeNull()
  fireEvent.click(dialog.getByRole('checkbox', { name: '重量' }))
  fireEvent.change(dialog.getByRole('searchbox', { name: '搜索信号目录' }), { target: { value: '' } })
  fireEvent.click(dialog.getByRole('checkbox', { name: '到位反馈' }))
  action('核对配对')
  expect(within(screen.getByRole('dialog', { name: '核对项目配对' })).getByText(workspaceId)).toBeTruthy()
  expect(within(screen.getByRole('dialog', { name: '核对项目配对' })).getByText(info.revision)).toBeTruthy()
  expect(requests.mock.calls.some(([path, method]) => path === 'profile' && method === 'POST')).toBe(false)
  action('确认保存并接收')
  await screen.findByText('演示接收中')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText('演示源')).toBeTruthy()
  expect(screen.getByText(info.revision.slice(0, 10) + '…').getAttribute('title')).toBe(info.revision)
  expect(screen.getByText('过期 1')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: '选定信号' })).getByText('42.11393 kg').getAttribute('title')).toBe('原值 42.11393318497312 kg')
  expect(store.snapshot().profile?.signals.map(item => item.key)).toEqual(['Weight', 'AtEnd'])
  const [save] = requests.mock.calls.filter(([path, method]) => path === 'profile' && method === 'POST')
  expect(JSON.stringify(save)).not.toContain(code)
  expect(requests.mock.calls.every(([, , , url]) => String(url).endsWith('workspaceId=' + workspaceId))).toBe(true)
  const trend = screen.getByRole('img', { name: '重量趋势' })
  expect(trend.querySelectorAll('circle')).toHaveLength(2)
  action('到位反馈')
  const point = within(screen.getByRole('region', { name: '选定信号' }))
  expect(point.getByText('过期')).toBeTruthy()
  expect(point.getByText('—')).toBeTruthy()
  expect(point.getByText(/来源时刻/)).toBeTruthy()
})

it('selects a filtered twelve-channel result in one action and reports a selection over the capacity', async () => {
  const directory = Array.from({ length: 65 }, (_, index): Signal => ({
    ...signal, key: 'Point' + index, name: (index < 12 ? '目标组' : '其他组') + index,
  }))
  const { panel } = setup({ directory })
  render(panel)
  await catalog()
  action('全选当前结果')
  expect(screen.getByRole('alert').textContent).toContain('最多可选 64 个')
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索信号目录' }), { target: { value: '目标组' } })
  action('全选当前结果')
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(12)
  expect(screen.getByText(/已选 12 \/ 64/)).toBeTruthy()
  action('取消全选')
  expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0)
})

it('warns about discarded mappings on a new catalog revision and retains original pairing when cancelled', async () => {
  const { panel, store } = setup({ initial: oldProfile })
  render(panel)
  expect(await screen.findByText('已配对 · 未接收')).toBeTruthy()
  await catalog('重新配对')
  fireEvent.click(screen.getByRole('checkbox', { name: '到位反馈' }))
  action('核对配对')
  expect(screen.getByText(/清除 2 条原信号映射/)).toBeTruthy()
  action('取消')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(store.snapshot().profile?.bindings).toEqual(oldProfile.bindings)
  expect(store.snapshot().profile?.info.revision).toBe('r1')
  expect(requests.mock.calls.some(([path, method]) => path === 'profile' && method === 'POST')).toBe(false)
})

it('confirms a live replay switch, names a frozen segment, and exits without restarting live reception', async () => {
  const { panel, store } = setup({ initial: profile, captures: [capture] })
  render(panel)
  await screen.findByText('已配对 · 未接收')
  await act(async () => {
    await store.actions.connect(code)
    await store.actions.start(['Weight', 'AtEnd'])
  })
  action('加载片段 包装线试验')
  expect(screen.getByRole('dialog', { name: '停止接收并加载片段？' })).toBeTruthy()
  expect(requests.mock.calls.some(([path]) => path === 'captures/' + capture.id)).toBe(false)
  action('取消')
  action('断开')
  expect(screen.getByRole('dialog', { name: '断开 LinkScope 接收？' })).toBeTruthy()
  action('确认断开')
  expect(await screen.findByText('历史读数 · 已停止接收')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  action('留存片段')
  fireEvent.change(screen.getByLabelText('片段名称'), { target: { value: '复测称重' } })
  action('保存片段')
  expect(await screen.findByRole('button', { name: '加载片段 复测称重' })).toBeTruthy()
  expect(requests.mock.calls.find(([path]) => path === 'captures')?.[2]).toMatchObject({ name: '复测称重' })
  action('加载片段 复测称重')
  expect(await screen.findByText('历史采样窗口')).toBeTruthy()
  action('退出回放')
  expect(await screen.findByText('已配对 · 未接收')).toBeTruthy()
  expect(store.snapshot().frames).toEqual([])
  expect(store.snapshot().profile?.signals.map(item => item.key)).toEqual(['Weight', 'AtEnd'])
})

it('keeps history readable under the read-only license and exposes capture warnings', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: false })))
  const warning = '某个历史片段无法读取。'
  const { panel } = setup({ initial: profile, captures: [capture], warnings: [warning] })
  render(panel)
  expect(await screen.findByText(warning)).toBeTruthy()
  expect((screen.getByRole('button', { name: '重新配对' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '清除配对' }) as HTMLButtonElement).disabled).toBe(true)
  action('加载片段 包装线试验')
  expect(await screen.findByText('历史采样窗口')).toBeTruthy()
})

it('switches projects without keeping a connection-code entry or the previous project history', async () => {
  const first = setup({ initial: profile, captures: [capture] })
  const second = setup({ wid: '4'.repeat(32) })
  const view = render(first.panel)
  await screen.findByRole('button', { name: '加载片段 包装线试验' })
  action('重新配对')
  fireEvent.change(screen.getByLabelText('LinkScope 连接码'), { target: { value: code } })
  view.rerender(second.panel)
  expect(await screen.findByText('未配对')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: '加载片段 包装线试验' })).toBeNull()
  action('连接 LinkScope')
  expect((screen.getByLabelText('LinkScope 连接码') as HTMLInputElement).value).toBe('')
})

it('edits and clears a missing unit with explicit notice that dependent mappings need review', async () => {
  const noUnit: Profile = { ...profile, signals: [{ ...signal, unit: '' }, feedback] }
  const { panel, store } = setup({ initial: noUnit })
  render(panel)
  const field = await screen.findByRole('textbox', { name: '补录工程单位' }) as HTMLInputElement
  fireEvent.change(field, { target: { value: 'kg' } })
  expect(screen.getByText(/变更后需重新映射此点/)).toBeTruthy()
  action('保存单位')
  await waitFor(() => expect(store.snapshot().profile?.units).toEqual({ Weight: 'kg' }))
  expect(store.snapshot().profile?.bindings).toEqual({ 'view:atEnd': 'AtEnd' })
  const updated = screen.getByRole('textbox', { name: '补录工程单位' }) as HTMLInputElement
  expect(updated.value).toBe('kg')
  fireEvent.change(updated, { target: { value: '' } })
  action('清除单位')
  await waitFor(() => expect(store.snapshot().profile?.units).toEqual({}))
})

it('applies a supplemental unit to a replay without persisting it', async () => {
  const raw: Profile = { ...profile, signals: [{ ...signal, unit: '' }, feedback] }
  const request: typeof hmiFetch = async <T,>(url: string, method = 'GET', body?: unknown) => {
    const path = url.split('?')[0]!.replace('/plc/linkscope/', '')
    requests(path, method, body, url)
    if (path === 'profile') return { workspaceId, profile: raw, revision: 'v1', captures: [capture], warnings: [] } as T
    if (path === 'captures/' + capture.id) return { workspaceId, summary: capture, profile: raw, frames: makeFrames() } as T
    throw Error(path)
  }
  const store = createSource(workspaceId, request); stores.push(store)
  render(<SourceContext.Provider value={store}><DataSources workspaceId={workspaceId}/></SourceContext.Provider>)
  fireEvent.click(await screen.findByRole('button', { name: '加载片段 包装线试验' }))
  await screen.findByText('历史采样窗口')
  fireEvent.change(screen.getByRole('textbox', { name: '补录工程单位' }), { target: { value: 'kg' } })
  action('本次应用')
  await waitFor(() => expect(store.snapshot().active?.units).toEqual({ Weight: 'kg' }))
  expect(store.snapshot().profile?.units ?? {}).toEqual({})
  expect(requests.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(0)
})

