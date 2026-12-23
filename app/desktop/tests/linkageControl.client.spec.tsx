// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createLinkage, linkageAccess, listenForLinkage, type LinkageCommand } from '../src/linkageControl.ts'
import type { LineStore } from '../src/line/controller.ts'
import type { VariableStore } from '../src/projectVariables/store.ts'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../src/line/diagnostics.ts', () => ({ lineReport: () => ({ name: '报告' }) }))
const scene = vi.hoisted(() => ({ apply: vi.fn() }))
vi.mock('../src/plc/vsim/assembly/apply.ts', () => ({ applyDesign: scene.apply, appliedText: () => '已使用装配' }))
vi.mock('../src/workbench/api/hmiApi.ts', async load => ({ ...await load<object>(), hmiFetch: api.fetch }))
const code = 'LS4-' + 'a'.repeat(32)
const v1 = '1'.repeat(12), v2 = '2'.repeat(12), station = '3'.repeat(12)
const command = (op: LinkageCommand['op'], extra: Partial<LinkageCommand> = {}): LinkageCommand =>
  ({ id: 'c'.repeat(32), op, workspaceId: 'local', pair: true, values: false, control: null, expiresAt: 0, ...extra })

function fixture() {
  const view: any = { variables: [{ id: v1, name: '启动' }, { id: v2, name: '到位' }], share: null, line: null, loop: null,
    history: null, busy: false, sharing: false, error: '', currentFrame: { values: { [v1]: { q: 'good', value: true, timeMs: 1 } } } }
  const run: any = { active: false, busy: false, error: '', plan: null, live: null,
    models: [{ config: { id: station, name: '分拣', faults: [{ id: 'jam', name: '卡料', device: 'x' }] } }] }
  const actions = {
    refresh: vi.fn(async () => true),
    startShare: vi.fn(async (ids: string[]) => { view.share = { code, ids, status: 'waiting', syncs: 0 }; return true }),
    stopShare: vi.fn(async () => { view.share = null; return true }),
    pairLinkScope: vi.fn(async () => { view.share.status = 'connected' }),
  }
  const line = {
    start: vi.fn(async (doc: any) => {
      Object.assign(run, { active: true, plan: doc.plan, live: { values: {}, stations: [{ id: station, cycles: 0, issues: [] }] } }); return true }),
    stop: vi.fn(async () => { run.active = false }),
    control: vi.fn(async () => true),
  }
  const doc = { workspaceId: 'local', revision: 'r', plan: { periodMs: 20, stations: [{ vsimId: station }] } as object | null, warnings: [] as string[] }
  const draft = { value: false }
  const request = vi.fn(async (_path: string, method?: string) => method === 'POST' ? { id: 'e'.repeat(12), name: '报告', passed: true, detail: 'x' } : doc)
  const lineStarted = vi.fn(), sceneApplied = vi.fn()
  const linkage = createLinkage({ workspaceId: 'local', actions, snapshot: () => view } as unknown as VariableStore,
    { actions: line, snapshot: () => run } as unknown as LineStore, () => draft.value, request as any, { lineStarted, sceneApplied })
  return { lineStarted, sceneApplied, view, run, actions, line, doc, draft, linkage }
}
beforeEach(() => { api.fetch.mockReset() })
afterEach(() => { vi.useRealTimers() })

it('refreshes definitions, shares, pairs, starts and never returns the code', async () => {
  const { linkage, actions, line } = fixture()
  const before: any = await linkage.run(command('status'))
  expect(before.missingSteps).toHaveLength(2)
  const shared: any = await linkage.run(command('share'))
  expect(actions.refresh).toHaveBeenCalledOnce()
  expect(actions.startShare).toHaveBeenCalledWith([v1, v2])
  expect(shared.share).toEqual({ status: 'connected', count: 2, syncs: 0 })
  const started: any = await linkage.run(command('start_line', { values: true }))
  expect(started.missingSteps).toEqual([])
  expect(started.line.stations[0].availableFaults).toEqual([{ id: 'jam', name: '卡料' }])
  expect(started.values).toEqual([{ id: v1, name: '启动', value: true, quality: 'good' }, { id: v2, name: '到位', value: null, quality: 'bad' }])
  expect(JSON.stringify([before, shared, started])).not.toContain('LS4')
  const control = { op: 'fault' as const, station, faultId: 'jam' }
  await linkage.run(command('control', { control }))
  expect(line.control).toHaveBeenCalledWith(control)
  await expect(linkage.run(command('control', { control: { op: 'force', id: v2, value: true } }))).rejects.toThrow('hmiWrite')
  expect(line.control).toHaveBeenCalledOnce()
  const saved: any = await linkage.run(command('save_report'))
  expect(saved.report).toEqual({ id: 'e'.repeat(12), name: '报告', passed: true })
})

it('refuses another project, drafts, stale bindings and a stopped line with a clear reason', async () => {
  const { linkage, doc, draft, line, view } = fixture()
  await expect(linkage.run(command('save_report'))).rejects.toThrow('hmi_start_line')
  await expect(linkage.run(command('share', { workspaceId: 'b'.repeat(32) }))).rejects.toThrow('hmi_navigate_workbench')
  await expect(linkage.run(command('control', { control: { op: 'pause' } }))).rejects.toThrow('hmi_start_line')
  draft.value = true
  await expect(linkage.run(command('start_line'))).rejects.toThrow('未保存')
  draft.value = false
  doc.warnings = ['端口已变化']
  await expect(linkage.run(command('start_line'))).rejects.toThrow('端口已变化')
  doc.plan = null
  await expect(linkage.run(command('start_line'))).rejects.toThrow('hmi_save_line_plan')
  view.loop = {}
  await expect(linkage.run(command('share'))).rejects.toThrow('闭环')
  expect(line.start).not.toHaveBeenCalled()
})

it('keeps the share when pairing fails, and withdrawal only ends sessions the agent opened', async () => {
  const { linkage, actions, line, view, run } = fixture()
  actions.pairLinkScope.mockRejectedValueOnce(Error('未找到 LinkScope。'))
  await expect(linkage.run(command('share', { variableIds: [v1] }))).rejects.toThrow('变量已共享，但尚未连接 LinkScope。未找到')
  await expect(linkage.run(command('share', { variableIds: [v2] }))).rejects.toThrow('hmi_stop_sharing')
  await linkage.run(command('start_line'))
  await linkage.revoke()
  expect([actions.stopShare.mock.calls.length, line.stop.mock.calls.length]).toEqual([1, 1])
  view.share = { code: 'LS4-' + 'b'.repeat(32), ids: [v1], status: 'waiting', syncs: 0 }
  Object.assign(run, { active: true, plan: {} })
  await linkage.run(command('status'))
  await linkage.revoke()
  expect([actions.stopShare.mock.calls.length, line.stop.mock.calls.length]).toEqual([1, 1])
})

it('returns command results and hides codes in failures', async () => {
  vi.useFakeTimers()
  const replies: any[] = []
  const queue = [command('status'), command('unshare')]
  api.fetch.mockImplementation(async (path: string, _method: string, body: any) => {
    if (path.endsWith('/complete')) { replies.push(body); return { ok: true } }
    const next = queue.shift()
    return next ? { command: next } : new Promise(() => {})
  })
  const stop = listenForLinkage('w'.repeat(32), async item => {
    if (item.op === 'status') return { fine: 1 }
    throw Error('失败 ' + code)
  })
  await vi.advanceTimersByTimeAsync(50)
  stop()
  expect(replies).toEqual([{ window: 'w'.repeat(32), ok: true, result: { fine: 1 } }, { window: 'w'.repeat(32), ok: false, message: '失败 [已隐藏]' }])
})

it('publishes the stored grant and keeps the old value when saving fails', async () => {
  const seen = vi.fn()
  const off = linkageAccess.subscribe(seen)
  api.fetch.mockResolvedValueOnce({ allowed: false }).mockResolvedValueOnce({ allowed: true }).mockRejectedValueOnce(Error('写入失败'))
  await linkageAccess.load()
  await linkageAccess.save(true)
  await expect(linkageAccess.save(false)).rejects.toThrow('写入失败')
  expect(linkageAccess.snapshot()).toBe(true)
  expect(seen).toHaveBeenCalledTimes(2)
  off()
})

it('shows the line an agent starts and turns a saved assembly into the scene of a simulation', async () => {
  const { linkage, lineStarted, sceneApplied, draft, run } = fixture()
  const apply = command('apply_scene', { vsimId: station, assemblyId: v1 })
  api.fetch.mockResolvedValue({ id: station, name: '分拣' })
  scene.apply.mockResolvedValue({ config: { id: station, scene: { bindings: [1, 2] } }, name: '分拣线', bound: [], unbound: [], skipped: [] })
  draft.value = true
  await expect(linkage.run(apply)).rejects.toThrow('未保存')
  draft.value = false
  const done: any = await linkage.run(apply)
  expect(done.scene).toMatchObject({ vsimId: station, bindings: 2, message: '已使用装配' })
  expect(sceneApplied).toHaveBeenCalledWith(station)
  expect(linkage.startedByAgent()).toBe(false)
  await linkage.run(command('start_line'))
  expect(lineStarted).toHaveBeenCalledOnce()
  expect(linkage.startedByAgent()).toBe(true)
  await expect(linkage.run(apply)).rejects.toThrow('hmi_stop_line')
  run.plan = {}
  expect(linkage.startedByAgent()).toBe(false)
})
