// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SourceScene from '../src/linkscope/SourceScene.tsx'
import { createSource, SourceContext, type CaptureSummary, type Frame, type Profile, type Signal } from '../src/linkscope/source.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { StoredVSim } from '../src/plc/vsim/vsimApi.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const webgl = vi.hoisted(() => vi.fn(() => ({ available: false, highQuality: false })))
vi.mock('../src/plc/vsim/scene/webgl.ts', () => ({ inspectWebGL2: webgl }))

const workspaceId = 'a'.repeat(32)
const code = 'LS2-' + 'b'.repeat(32)
const date = '2026-12-13T02:44:00.000+08:00'
const id = '0123456789ab'
const prefix = 'vsim:' + id + ':'
const channels: Signal[] = [
  { key: 'PositionMm', name: '实测位置', type: 'real', unit: 'mm' },
  { key: 'AtEnd', name: '伸出反馈', type: 'bool', unit: '' },
  { key: 'Home', name: '原位反馈', type: 'bool', unit: '' },
  { key: 'WeightKg', name: '重量', type: 'real', unit: 'kg' },
]
const baseline: Profile = {
  info: { sourceId: 'demo-weigh', name: '演示检重台', revision: 'catalog-r1', mode: 'demo', periodMs: 20 },
  signals: channels,
  bindings: { [prefix + 'old-slot']: 'PositionMm', 'vsim:fedcba987654:legacy-axis': 'PositionMm', 'analysis:scale': 'WeightKg' },
}
const sampleConfig: StoredVSim = {
  ...emptyVSim('aaaabbbbcccc', '检重线仿真'), id, updatedAt: date,
  devices: [{
    id: 'Transfer', name: '推料气缸', kind: 'cylinder', extend: 'FeedBox', extended: 'AtEnd', retracted: 'Home',
    params: { solenoid: 'single', stroke: 100, tExtend: 100, tRetract: 100 },
  }],
  scene: { file: 'scene.glb', bindings: [
    { node: 'TransferRod', device: 'Transfer', role: 'rod', axis: 'X', stroke: .1, motion: 'translate' },
  ] },
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }))
const stores: ReturnType<typeof createSource>[] = []
const unexpected = vi.fn(async () => { throw new Error('Unexpected unscoped request') })

function observations(at = Date.now() - 200): Frame[] {
  return [0, 80, 100].map((position, index) => {
    const timeMs = at + 20 * index
    return { seq: index + 1, timeMs, values: {
      PositionMm: { timeMs, q: 'good', value: position },
      AtEnd: { timeMs, q: 'good', value: index > 0 },
      Home: { timeMs, q: 'good', value: index === 0 },
      WeightKg: { timeMs, q: 'good', value: 2.5 },
    } }
  })
}

function fixture({ initial = baseline, config = sampleConfig, locked = false, batches = [[]], history = observations() }: {
  initial?: Profile | null; config?: StoredVSim; locked?: boolean; batches?: Frame[][]; history?: Frame[]
} = {}) {
  let saved = structuredClone(initial)
  let read = 0
  const calls = vi.fn()
  const openScene = vi.fn()
  const onSources = vi.fn()
  const captureProfile = structuredClone(baseline)
  const capture: CaptureSummary = {
    id: 'f'.repeat(12), name: '质检工位录像', count: history.length, startMs: history[0]?.timeMs ?? 0,
    endMs: history.at(-1)?.timeMs ?? 0, sourceId: baseline.info.sourceId, revision: baseline.info.revision, mode: 'demo',
  }
  const request: typeof hmiFetch = async <T,>(url: string, method = 'GET', body?: unknown) => {
    expect(url.endsWith('?workspaceId=' + workspaceId)).toBe(true)
    const path = url.split('?')[0]!.replace('/plc/linkscope/', '')
    calls(path, method, body)
    if (path === 'profile' && method === 'POST') saved = structuredClone((body as { profile: Profile | null }).profile)
    if (path === 'profile') return { workspaceId, profile: saved, revision: 'rev1', captures: [capture] } as T
    if (path === 'pipe/connect') return { workspaceId, handle: 'isolated', info: baseline.info, signals: channels } as T
    if (path === 'pipe/read') {
      const frames = batches[read++]
      if (!frames) throw new Error('共享任务已关闭。')
      return { workspaceId, handle: 'isolated', frames } as T
    }
    if (path === 'pipe/close') return {} as T
    if (path === 'captures/' + capture.id) return { workspaceId, summary: capture, profile: captureProfile, frames: history } as T
    throw new Error('Unexpected scoped request ' + path)
  }
  const store = createSource(workspaceId, request)
  stores.push(store)
  function open() {
    return render(<SourceContext.Provider value={store}>
      <SourceScene workspaceId={workspaceId} config={config} locked={locked} openScene={openScene} onSources={onSources} />
    </SourceContext.Provider>)
  }
  async function pair() {
    expect(await store.actions.refresh()).toBe(true)
    expect(await store.actions.connect(code)).toBe(true)
    expect(await store.actions.start(channels.map(item => item.key))).toBe(true)
  }
  return { open, store, capture, captureProfile, calls, openScene, onSources, pair }
}

beforeEach(() => {
  vi.stubGlobal('fetch', unexpected)
})
afterEach(() => {
  cleanup()
  stores.splice(0).forEach(store => store.dispose())
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('offers 3D setup when no scene exists and waits for a project source when no profile exists', () => {
  const noScene = fixture({ config: { ...sampleConfig, scene: { file: null, bindings: [] } } })
  const view = noScene.open()
  expect(screen.getByText('先为仿真绑定运动部件')).toBeTruthy()
  click('打开 3D')
  expect(noScene.openScene).toHaveBeenCalledOnce()
  expect(webgl).not.toHaveBeenCalled()
  view.unmount()

  const noSource = fixture({ initial: null })
  noSource.open()
  expect(screen.getByText('使用项目数据驱动当前场景')).toBeTruthy()
  expect(screen.getByText(/在项目的「数据源」连接 LinkScope 或打开已存片段/)).toBeTruthy()
  click('管理数据源')
  expect(noSource.onSources).toHaveBeenCalledOnce()
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('distinguishes non-driving scene bindings from a driving target without compatible selections', async () => {
  const bodyOnly = fixture({ config: {
    ...sampleConfig, scene: { ...sampleConfig.scene, bindings: [{ ...sampleConfig.scene.bindings[0]!, role: 'body' }] },
  } })
  expect(await bodyOnly.store.actions.refresh()).toBe(true)
  const view = bodyOnly.open()
  expect(screen.getByText('当前场景没有可驱动的节点')).toBeTruthy()
  click('检查场景绑定')
  expect(bodyOnly.openScene).toHaveBeenCalledOnce()
  expect(webgl).not.toHaveBeenCalled()
  view.unmount()

  const noPoints = fixture({ initial: { ...baseline, bindings: {}, signals: [channels[3]!] } })
  expect(await noPoints.store.actions.refresh()).toBe(true)
  noPoints.open()
  expect(screen.getByText(/未找到匹配的点/)).toBeTruthy()
  expect(within(screen.getByRole('combobox', { name: '推料气缸驱动信号' })).getAllByRole('option')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: '填入演示映射' })).toBeNull()
})

it('fills only demo mappings and keeps measured position, controller feedback, and model feedback distinct', async () => {
  const [a, b] = observations()
  const source = fixture({ batches: [[a!, b!]] })
  await source.pair()
  source.open()
  expect(screen.getByText('演示源 · 实时跟随')).toBeTruthy()
  expect(screen.getByText(/此窗口无法使用 WebGL 2/)).toBeTruthy()
  expect(screen.getByText('待选择驱动信号')).toBeTruthy()
  click('填入演示映射')
  expect((screen.getByRole('combobox', { name: '推料气缸驱动信号' }) as HTMLSelectElement).value).toBe('PositionMm')
  expect((screen.getByRole('combobox', { name: 'AtEnd反馈对照' }) as HTMLSelectElement).value).toBe('AtEnd')
  expect((screen.getByRole('combobox', { name: 'Home反馈对照' }) as HTMLSelectElement).value).toBe('Home')
  expect(screen.getByText('位置反馈')).toBeTruthy()
  expect(screen.getByText('80 mm')).toBeTruthy()
  const feedback = screen.getByRole('combobox', { name: 'AtEnd反馈对照' }).closest('label')!.parentElement!
  expect(within(feedback).getByText('来源 开')).toBeTruthy()
  expect(within(feedback).getByText('模型 关')).toBeTruthy()
  expect(within(feedback).getByText('不一致')).toBeTruthy()
  expect(source.calls.mock.calls.filter(([path, method]) => path === 'profile' && method === 'POST')).toHaveLength(1)
  expect(unexpected).not.toHaveBeenCalled()
})

it('freezes a rolling window, resumes only on request, and keeps frame playback after a read failure', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const [a, b, c] = observations()
  const source = fixture({ batches: [[a!, b!], [c!]] })
  await source.pair()
  source.open()
  click('填入演示映射')
  expect(screen.queryByRole('slider', { name: '采样回放时间' })).toBeNull()
  click('冻结显示')
  expect(screen.getByText('演示源 · 已冻结显示')).toBeTruthy()
  expect(screen.getByRole('slider', { name: '采样回放时间' })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(screen.getByText(/第 2 帧 ·/)).toBeTruthy()
  expect(screen.getByText('80 mm')).toBeTruthy()
  click('继续跟随')
  expect(screen.getByText(/第 3 帧 ·/)).toBeTruthy()
  expect(screen.getByText('100 mm')).toBeTruthy()
  expect(screen.queryByRole('slider', { name: '采样回放时间' })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(screen.getByText('演示源 · 已断开 · 历史采样')).toBeTruthy()
  expect(screen.getByText('共享任务已关闭。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '冻结显示' })).toBeNull()
  click('前一帧')
  expect(screen.getByText('80 mm')).toBeTruthy()
})

it('saves only this simulation mapping in the current project profile and retains other mappings', async () => {
  const initialConfig = structuredClone(sampleConfig)
  const source = fixture()
  expect(await source.store.actions.refresh()).toBe(true)
  source.open()
  click('填入演示映射')
  expect(source.calls.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(0)
  click('保存映射')
  await screen.findByText('已保存到此工站。')
  const writes = source.calls.mock.calls.filter(([, method]) => method === 'POST')
  expect(writes).toHaveLength(1)
  expect(writes[0]?.[0]).toBe('profile')
  const result = source.store.snapshot().profile!.bindings
  expect(result['analysis:scale']).toBe('WeightKg')
  expect(result['vsim:fedcba987654:legacy-axis']).toBe('PositionMm')
  expect(result[prefix + 'old-slot']).toBeUndefined()
  expect(Object.entries(result).filter(([key]) => key.startsWith(prefix)).map(([, value]) => value).sort())
    .toEqual(['AtEnd', 'Home', 'PositionMm'])
  expect(sampleConfig).toEqual(initialConfig)
  expect(unexpected).not.toHaveBeenCalled()
})

it('uses temporary mappings on saved playback without writing the capture or current project', async () => {
  const source = fixture({ locked: true })
  expect(await source.store.actions.refresh()).toBe(true)
  expect(await source.store.actions.openCapture(source.capture.id)).toBe(true)
  source.open()
  expect(screen.getByText('演示源 · 片段回放')).toBeTruthy()
  expect(screen.getByText(/第 1 帧 ·/)).toBeTruthy()
  click('填入演示映射')
  click('用于本次回放')
  await waitFor(() => expect(screen.getByText('仅本次回放生效，原片段未变。')).toBeTruthy())
  expect(source.store.snapshot().active?.bindings[prefix + 'old-slot']).toBeUndefined()
  expect(source.store.snapshot().profile?.bindings).toEqual(baseline.bindings)
  expect(source.captureProfile).toEqual(baseline)
  expect(source.calls.mock.calls.map(([path, method]) => [path, method]))
    .toEqual([['profile', 'GET'], ['captures/' + source.capture.id, 'GET']])
  click('后一帧')
  expect(screen.getByText('80 mm')).toBeTruthy()
  await act(async () => { await source.store.actions.exitReplay() })
  expect(source.store.snapshot().active?.bindings).toEqual(baseline.bindings)
  expect(screen.queryByRole('slider', { name: '采样回放时间' })).toBeNull()
  expect(unexpected).not.toHaveBeenCalled()
})

it('offers confirmed millimetres to the scene without overwriting a unitless source catalog', async () => {
  const catalog: Signal[] = [{ ...channels[0]!,unit:'' }]
  const source = fixture({ initial:{ ...baseline, signals:catalog, units:{ PositionMm:'mm' },bindings:{} } })
  expect(await source.store.actions.refresh()).toBe(true)
  source.open()
  const list = screen.getByRole('combobox',{name:'推料气缸驱动信号'})
  expect(within(list).getAllByRole('option')).toHaveLength(2)
  expect(source.store.snapshot().profile?.signals[0]?.unit).toBe('')
  expect(source.calls.mock.calls.some(([,method])=>method==='POST')).toBe(false)
})
