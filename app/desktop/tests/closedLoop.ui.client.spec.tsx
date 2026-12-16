// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ClosedLoop from '../src/closedLoop/ClosedLoop.tsx'
import { createLoop, LoopContext } from '../src/closedLoop/controller.ts'
import { emptySetup, slotFor, type Batch, type Directory, type Model, type Result, type Setup } from '../src/closedLoop/types.ts'
import { createSource, SourceContext } from '../src/linkscope/source.ts'
import { normalize } from '../src/plc/sequence/engine.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { Inventory, Variable } from '../src/projectVariables/model.ts'
import { createVariables } from '../src/projectVariables/store.ts'
import { VariableContext } from '../src/projectVariables/useVariables.ts'

const backend = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../src/workbench/api/hmiApi.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/workbench/api/hmiApi.ts')>(), hmiFetch: backend.request,
}))
vi.mock('../src/plc/PlcModule.tsx', () => ({ usePlcLicence: () => '' }))

const workspaceId = '1'.repeat(32), projectName = '包装线联调测试'
const pairingCode = 'LS3-' + 'a'.repeat(32), revision0 = '0'.repeat(64), revision1 = '1'.repeat(64)
const variablesRevision = '2'.repeat(64), newVariablesRevision = '3'.repeat(64)
const savedAt = '2026-12-13T02:00:00.000Z', sceneId = '102030405060', sequenceId = '112233445566'
const recordingId = '9876543210ab', reportId = 'abcdef012345', handle = 'a'.repeat(32)
const startTime = Date.parse(savedAt)
const dispose: (() => void)[] = []
const runtime = '/plc/closed-loop/runtime/'

const variable = (id: string, name: string, manual: Variable['manual'], unit = ''): Variable => ({
  id: id.padStart(12, '0'), name, type: typeof manual === 'boolean' ? 'bool' : 'real', unit, source: 'manual',
  manual, min: 0, max: 100, periodMs: 4000, signal: null, targets: [],
})
const feed = variable('11', 'FeedBox', false), weight = variable('12', 'WeightKg', 2.5, 'kg')
const localOnly = variable('13', 'LocalOnly', false)

function scene(): Model {
  const config = { ...emptyVSim(sequenceId, '送料行程台'), id: sceneId, updatedAt: savedAt }
  config.devices.push({ kind: 'cylinder', id: 'Slide', name: '送料缸', extend: 'FeedBox', extended: 'AtEnd', retracted: 'Home',
    params: { solenoid: 'single', stroke: 80, tExtend: 110, tRetract: 80 } })
  const sequence = { ...normalize({ initial: 'idle', steps: [{ id: 'idle', no: 10 }], variables: [
    { name: 'FeedBox', type: 'Bool', dir: 'output' }, { name: 'Home', type: 'Bool', dir: 'input' }, { name: 'AtEnd', type: 'Bool', dir: 'input' },
  ] }), id: sequenceId, created_at: savedAt, updated_at: savedAt }
  return { config, sequence }
}

function batch(seq: number, after: number, values: (number | boolean)[]): Batch {
  return {
    lost: false, fault: '', rows: seq > after ? [{ seq, timeMs: startTime + 20 * seq, values }] : [],
    meter: { ticks: seq, elapsedMs: seq * 20, wallMs: 40, cycles: 0, lastMs: 1, p95: 1, maxMs: 1,
      jitter: 0, overruns: 0, skipped: 0, bytes: seq * 40, issues: [], events: ['收到独立软 PLC 反馈'], frame: null },
  }
}

function fixture(items: Variable[], initial: Setup | null = null, model?: Model) {
  let directory: Directory = { workspaceId, revision: revision0, setup: initial, warnings: [], reports: [] }
  let inventory: Inventory = { workspaceId, revision: variablesRevision, variables: items, targets: [], routes: {}, warnings: [], captures: [] }
  const options = { ready: false, publishWorkspace: workspaceId }
  const calls: { path: string; method: string; body: unknown; owner: string | null }[] = []
  const emptySource = { workspaceId, profile: null, revision: 'v2-revision', captures: [] }
  let archived: (Result & { detail: string }) | undefined
  backend.request.mockImplementation(async (url: string, method = 'GET', data?: unknown) => {
    const { pathname: path, searchParams } = new URL(url, 'http://in-memory.invalid')
    const owner = searchParams.get('workspaceId'), body = data as Record<string, unknown>
    calls.push({ path, method, body: structuredClone(data), owner })
    if (owner !== workspaceId) throw Error('请求越过项目范围')
    if (path === '/plc/project-variables') {
      if (method === 'POST') inventory = { ...inventory, revision: newVariablesRevision, variables: body.variables as Variable[] }
      return structuredClone(inventory)
    }
    if (path === '/plc/linkscope/profile') return emptySource
    if (path === '/plc/linkscope/captures/' + recordingId) {
      const info = { sourceId: 'demo', name: '回放演示', revision: 'v2', mode: 'demo', periodMs: 100 }
      return { workspaceId, profile: { info, signals: [{ key: 'Cycle', name: '循环', type: 'bool', unit: '' }], bindings: {} },
        frames: [{ seq: 1, timeMs: startTime, values: { Cycle: { q: 'good', value: true, timeMs: startTime } } }],
        summary: { ...info, id: recordingId, name: '演示片段', count: 1, startMs: startTime, endMs: startTime } }
    }
    if (path === '/plc/vsims') return { vsims: model ? [{ id: sceneId, name: model.config.name }] : [] }
    if (path === '/plc/vsims/' + sceneId && model) return structuredClone(model.config)
    if (path === '/plc/sequences/' + sequenceId && model) return structuredClone(model.sequence)
    if (path === '/plc/closed-loop') {
      if (method === 'POST') directory = { ...directory, revision: revision1, setup: body.setup as Setup }
      return structuredClone(directory)
    }
    if (path === '/plc/closed-loop/reports' && method === 'POST') {
      const report = { id: reportId, createdAt: savedAt, name: String(body.name), passed: Boolean(body.passed),
        cycles: Number(body.cycles), elapsedMs: Number(body.elapsedMs) }
      archived = { ...report, detail: String(body.detail) }
      directory = { ...directory, reports: [report] }
      return report
    }
    if (path === '/plc/closed-loop/reports/' + reportId && archived) return { ...archived, workspaceId }
    if (path === runtime + 'publish') return { workspaceId: options.publishWorkspace, handle, name: '隔离软 PLC 样机', commands: 1, feedbacks: 1 }
    if (path === runtime + 'status') return { workspaceId, mapping: '端口已核对', ready: options.ready }
    if (path === runtime + 'start') return { workspaceId }
    if (path === runtime + 'read') return { workspaceId, ...batch(1, Number(body.after), [true, 2.5]) }
    if (path === runtime + 'stop') return { workspaceId, ...batch(2, Number(body.after), [false, 2.4]) }
    throw Error('未模拟请求 ' + method + ' ' + path)
  })
  const source = createSource(workspaceId), variables = createVariables(workspaceId, source)
  const loop = createLoop(workspaceId, variables, source)
  dispose.push(() => { loop.dispose(); variables.dispose(); source.dispose() })
  render(<SourceContext.Provider value={source}><VariableContext.Provider value={variables}><LoopContext.Provider value={loop}>
    <ClosedLoop workspaceId={workspaceId} projectName={projectName} refresh={0} openSimulation={vi.fn()} />
  </LoopContext.Provider></VariableContext.Provider></SourceContext.Provider>)
  return { source, variables, loop, options, calls,
    sent: (path: string, method = 'POST') => calls.filter(call => call.path === path && call.method === method),
  }
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const dialog = (name: string) => within(screen.getByRole('dialog', { name }))
function enterCode(code: string) {
  const confirmation = dialog('发布仿真目录')
  fireEvent.change(confirmation.getByLabelText('LS3 配对码'), { target: { value: code } })
  fireEvent.click(confirmation.getByRole('button', { name: '确认发布' }))
}

beforeEach(() => {
  backend.request.mockReset()
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('测试禁止对真实服务发请求') }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  cleanup()
  for (const close of dispose.splice(0)) close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('isolated closed-loop workspace', () => {
  it('saves the selected catalog, confirms publication, starts after mapping, and freezes and archives the last measurement', async () => {
    const test = fixture([feed, weight, localOnly])
    const feedToggle = await screen.findByRole<HTMLInputElement>('checkbox', { name: '共享 FeedBox' })
    await waitFor(() => expect(feedToggle.disabled).toBe(false))
    fireEvent.click(feedToggle)
    fireEvent.change(screen.getByRole('combobox', { name: '添加方向' }), { target: { value: 'feedback' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '共享 WeightKg' }))
    expect(button('发布目录').disabled).toBe(true)
    fireEvent.click(button('保存共享配置'))
    await screen.findByText('配置已保存。发布目录前不会建立连接。')
    const signals = [slotFor(feed, 'FeedBox', 'command'), slotFor(weight, 'WeightKg', 'feedback')]
    expect(test.sent('/plc/closed-loop')[0]?.body).toEqual({ revision: revision0, setup: { ...emptySetup(), signals } })
    fireEvent.click(button('发布目录'))
    expect(test.sent(runtime + 'publish')).toHaveLength(0)
    fireEvent.click(dialog('发布仿真目录').getByRole('button', { name: '取消' }))
    expect(test.sent(runtime + 'publish')).toHaveLength(0)
    fireEvent.click(button('发布目录'))
    enterCode('LS2-' + 'a'.repeat(32))
    expect(dialog('发布仿真目录').getByRole('alert').textContent).toContain('完整的 LS3 仿真配对码')
    expect(test.sent(runtime + 'publish')).toHaveLength(0)
    enterCode(pairingCode)
    await screen.findByText('共享目录已发送，尚未启动')
    expect(test.sent(runtime + 'publish')[0]?.body).toEqual({
      revision: revision1, variablesRevision, faultId: '', name: projectName, code: pairingCode,
    })
    expect(button('启动闭环').disabled).toBe(true)
    expect(test.sent(runtime + 'start')).toHaveLength(0)
    test.options.ready = true
    fireEvent.click(button('检查映射'))
    await waitFor(() => expect(button('启动闭环').disabled).toBe(false))
    fireEvent.click(button('启动闭环'))
    await screen.findByText('运行中 · 实时读数')
    expect(within(screen.getByRole('region', { name: '端口读数' })).getByText('2.5 kg')).toBeTruthy()
    expect(test.variables.snapshot().currentFrame?.values[feed.id]).toMatchObject({ q: 'good', value: true })
    expect(screen.queryByText('LocalOnly')).toBeNull()
    fireEvent.click(button('停止联调'))
    await screen.findByText('已停止 · 历史读数冻结')
    expect(test.sent(runtime + 'stop')[0]?.body).toEqual({ handle, after: 1 })
    expect(within(screen.getByRole('region', { name: '端口读数' })).getByText('2.4 kg')).toBeTruthy()
    expect(test.variables.snapshot().issues[feed.id]).toBe('闭环已停止')
    fireEvent.click(button('保存联调报告'))
    expect(await screen.findByText(/已确认 2 拍/)).toBeTruthy()
    expect(test.sent('/plc/closed-loop/reports')[0]?.body).toMatchObject({ passed: true, elapsedMs: 40 })
    expect(JSON.stringify(test.sent('/plc/closed-loop/reports'))).not.toContain(pairingCode)
    fireEvent.click(button(/联调 · 通用变量交换/))
    await waitFor(() => expect(test.sent('/plc/closed-loop/reports/' + reportId, 'GET')).toHaveLength(1))
    await waitFor(() => expect(button('解除接管').disabled).toBe(false))
    fireEvent.click(button('解除接管'))
    await screen.findByText('已解除接管，变量恢复原来源。')
    expect(test.variables.snapshot().loop).toBeNull()
    expect(test.variables.snapshot().currentFrame?.values[weight.id]).toMatchObject({ q: 'good', value: 2.5 })
    expect(test.calls.every(call => call.owner === workspaceId)).toBe(true)
  })

  it('requires a saved scene revision and confirmed variable completion, then refuses replay and a foreign publication', async () => {
    const test = fixture([feed], { ...emptySetup(), vsimId: sceneId, configUpdatedAt: '2026-12-12T02:00:00Z',
      sequenceId, sequenceUpdatedAt: savedAt, signals: [slotFor(feed, 'FeedBox', 'command')] }, scene())
    await screen.findByText('仿真或步序有变化，请点击「重新核对」并检查映射。')
    await waitFor(() => expect(button('重新核对').disabled).toBe(false))
    expect(button('保存共享配置').disabled).toBe(true)
    expect(button('发布目录').disabled).toBe(true)
    fireEvent.click(button('重新核对'))
    await screen.findByText('请绑定全部模型端口，也可点击「补齐场景变量」。')
    fireEvent.click(button('补齐场景变量'))
    expect(dialog('补齐场景变量').getByText(/新建 2 个缺少的变量/)).toBeTruthy()
    expect(test.sent('/plc/project-variables')).toHaveLength(0)
    fireEvent.click(dialog('补齐场景变量').getByRole('button', { name: '确认匹配' }))
    await screen.findByText('已匹配 3 个端口，请核对方向并保存共享配置。')
    expect(test.sent('/plc/project-variables')[0]?.body).toMatchObject({ revision: variablesRevision, routes: {},
      variables: [feed, expect.objectContaining({ name: 'Home', type: 'bool' }), expect.objectContaining({ name: 'AtEnd', type: 'bool' })] })
    fireEvent.click(button('保存共享配置'))
    await waitFor(() => expect(button('发布目录').disabled).toBe(false))
    expect(test.sent('/plc/closed-loop')[0]?.body).toMatchObject({ revision: revision0, setup: {
      vsimId: sceneId, configUpdatedAt: savedAt, sequenceUpdatedAt: savedAt, signals: [slotFor(feed, 'FeedBox', 'command'),
        expect.objectContaining({ port: 'Home', direction: 'feedback' }), expect.objectContaining({ port: 'AtEnd', direction: 'feedback' })],
    } })
    await act(async () => { expect(await test.source.actions.openCapture(recordingId)).toBe(true) })
    expect(screen.getByText(/先在变量中心退出回放/)).toBeTruthy()
    expect(button('发布目录').disabled).toBe(true)
    expect(button('本机自动测试').disabled).toBe(true)
    expect(test.sent(runtime + 'publish')).toHaveLength(0)
    await act(async () => { expect(await test.source.actions.exitReplay()).toBe(true) })
    await waitFor(() => expect(button('发布目录').disabled).toBe(false))
    test.options.publishWorkspace = '9'.repeat(32)
    fireEvent.click(button('发布目录'))
    enterCode(pairingCode)
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '联调响应属于其他项目。')
    expect(test.sent(runtime + 'publish')[0]?.body).toMatchObject({ revision: revision1, variablesRevision: newVariablesRevision })
    expect(test.sent(runtime + 'stop')[0]).toMatchObject({ owner: workspaceId, body: { handle, after: 0 } })
    expect(test.sent(runtime + 'start')).toHaveLength(0)
    expect(test.loop.snapshot().phase).toBe('idle')
    expect(test.variables.snapshot().loop).toBeNull()
  })
})
