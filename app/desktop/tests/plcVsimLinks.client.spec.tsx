// @vitest-environment jsdom
import { listenForNavigation } from '../src/workbenchNavigation.ts'
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PlcLink, RegisterPlcLeave, VSimLink } from '../src/plc/navigation.tsx'
import { SequenceModule } from '../src/plc/sequence/SequenceModule.tsx'
import { examples } from '../src/plc/vsim/examples.ts'
import { createReport, type DebugReport } from '../src/plc/vsim/kernel/analysis.ts'
import { simulate } from '../src/plc/vsim/kernel/simulation.ts'
import VSimModule from '../src/plc/vsim/VSimModule.tsx'
import type { WorkerReply, WorkerRequest } from '../src/plc/vsim/workerMessages.ts'

const example = examples[0]!
const sid = 'aaaabbbbcccc', vid = '111122223333', otherId = '444455556666'
const original = '2026-12-11T10:00:00.000150'
const revised = '2026-12-11T10:00:00.000700'
const updated = '2026-12-11T10:01:00'
const source = { ...example.sequence, id: sid, created_at: original, updated_at: original }
const config = { ...example.config, id: vid, sequenceId: sid, updatedAt: updated }
const title = '当前修改尚未保存'
const stale = '关联步序已修改，当前结果基于旧版本'
const button = (name: string) => screen.getByRole('button', { name, exact: true })
const tab = (name: string) => screen.getByRole('tab', { name, exact: true })
const enter = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function mockBackend({ deleted = false, lock = false, extra = 0, report = null }: {
  deleted?: boolean; lock?: boolean; extra?: number; report?: DebugReport | null
} = {}) {
  const data = { sequence: source, config, failedSave: false }
  const summary = { id: sid, name: source.name, updated_at: original, steps: source.steps.length, variables: source.variables.length, errors: 0 }
  const references = [{ id: vid, name: config.name, reportVerdict: 'passed' }, { id: otherId, name: '装配试验台', reportVerdict: 'issues' },
    ...Array.from({ length: extra }, (_, i) => ({ id: String(i), name: '引用 ' + (i + 3), reportVerdict: 'not_run' }))]
    .map(row => ({ ...row, updatedAt: updated, sequenceId: sid, sequenceName: source.name, hasScene: false }))
  const fetch = vi.fn(async (url: string, request?: RequestInit) => {
    const method = request?.method ?? 'GET'
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (url.endsWith('/license/status')) return reply({ valid: true, products: lock ? ['hmi'] : ['hmi', 'plc'] })
    if (url.endsWith('/sequences')) return reply({ sequences: deleted ? [] : [summary] })
    if (url.endsWith('/sequences/' + sid)) {
      if (method === 'POST') {
        data.sequence = { ...data.sequence, ...JSON.parse(String(request?.body)), updated_at: revised }
        return reply(data.sequence)
      }
      if (method === 'DELETE') { deleted = true; return reply({ deleted: sid }) }
      return deleted ? reply({ detail: '步序不存在' }, 404) : reply(data.sequence)
    }
    if (url.endsWith('/vsims?sequenceId=' + sid)) return reply({ vsims: references })
    if (url.endsWith('/vsims')) {
      if (method === 'POST') return reply({ ...JSON.parse(String(request?.body)), id: '9999aaaabbbb', updatedAt: updated })
      return reply({ vsims: references })
    }
    if (url.endsWith('/report')) return reply(report)
    if (url.endsWith('/vsims/' + vid)) {
      if (method === 'POST') {
        if (data.failedSave) return reply({ detail: '配置保存失败' }, 422)
        data.config = { ...config, ...JSON.parse(String(request?.body)) }
      }
      return reply(data.config)
    }
    if (url.endsWith('/vsims/' + otherId)) return reply({ ...data.config, id: otherId, name: '装配试验台' })
    return reply({ detail: 'not found' }, 404)
  })
  vi.stubGlobal('fetch', fetch)
  return { data, fetch }
}

it('opens the requested step, focuses it and returns to the originating simulation', async () => {
  mockBackend()
  const navigate = vi.fn<(link: PlcLink) => void>()
  render(<SequenceModule workspaceId="local" onNavigate={navigate}
    initial={{ to: 'sequence', sequenceId: sid, stepId: 's50', from: { vsimId: vid, name: '干涉演示' } }} />)
  const chart = await screen.findByRole('list', { name: '步序图' })
  const selected = within(chart).getByRole('button', { name: /^50 /, current: true })
  expect(selected.getAttribute('aria-current')).toBe('true')
  expect(document.activeElement).toBe(selected)
  fireEvent.click(button('返回「干涉演示」'))
  expect(navigate).toHaveBeenLastCalledWith({ to: 'vsim', vsimId: vid, tab: 'run' })
})

it('shows reference outcomes and navigates with the selected sequence for a new simulation', async () => {
  const { fetch } = mockBackend({ extra: 1 })
  const navigate = vi.fn<(link: PlcLink) => void>()
  render(<SequenceModule workspaceId="local" onNavigate={navigate} />)
  await screen.findByRole('list', { name: '步序图' })
  fireEvent.click(tab('试运行'))
  fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: '工站', exact: true }))
  const list = await screen.findByRole('list', { name: '引用此步序的工站' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(3)
  for (const verdict of ['通过', '发现问题', '未运行']) expect(within(list).getByText(verdict)).toBeTruthy()
  fireEvent.click(within(list).getByRole('button', { name: /^装配试验台/ }))
  expect(navigate).toHaveBeenLastCalledWith({ to: 'vsim', vsimId: otherId, tab: 'run' })
  fireEvent.click(button('新建工站'))
  expect(navigate).toHaveBeenLastCalledWith({ to: 'vsim', createForSequence: sid })
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/vsims?sequenceId=' + sid))).toBe(true)
})

it('lists at most five referrers on delete and makes cancel free of writes', async () => {
  const { fetch } = mockBackend({ extra: 4 })
  render(<SequenceModule workspaceId="local" />)
  await screen.findByRole('list', { name: '步序图' })
  fireEvent.click(button('删除步序'))
  const dialog = await screen.findByRole('dialog')
  await within(dialog).findByText('有 6 个工站引用此步序，删除后它们将无法运行。')
  expect(within(dialog).getAllByRole('listitem').map(li => li.textContent)).toEqual([config.name, '装配试验台', '引用 3', '引用 4', '引用 5'])
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(fetch.mock.calls.some(([, request]) => request?.method === 'DELETE')).toBe(false)
  expect(screen.getByRole('list', { name: '步序图' })).toBeTruthy()
  fireEvent.click(button('删除步序'))
  await screen.findByText(/有 6 个工站引用/)
  fireEvent.click(button('删除'))
  await screen.findByText('还没有步序')
  expect(fetch.mock.calls.some(([url, request]) => url.endsWith('/sequences/' + sid) && request?.method === 'DELETE')).toBe(true)
})

it('preselects an existing sequence in the create dialog and honours the licence', async () => {
  const { fetch } = mockBackend()
  const initial = { to: 'vsim', createForSequence: sid } satisfies VSimLink
  const first = render(<VSimModule workspaceId="local" initial={initial} />)
  const dialog = await screen.findByRole('dialog', { name: '新建工站' })
  expect(within(dialog).getByRole('button', { name: /创建来源/ }).textContent).toContain(source.name)
  fireEvent.click(within(dialog).getByRole('button', { name: '创建', exact: true }))
  await waitFor(() => expect(fetch.mock.calls.some(([url, request]) =>
    url.endsWith('/vsims') && request?.method === 'POST' && JSON.parse(String(request.body)).sequenceId === sid)).toBe(true))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  first.unmount()
  mockBackend({ lock: true })
  render(<VSimModule workspaceId="local" initial={initial} />)
  await screen.findByText(/当前授权不含 IO 点表模块/)
  expect(screen.queryByRole('button', { name: '新建工站' })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps edits on cancel or failure, saves before jumping, and discards via the sidebar guard', async () => {
  const { data } = mockBackend()
  const navigate = vi.fn<(link: PlcLink) => void>()
  let leave: Parameters<RegisterPlcLeave>[0] | undefined
  const register: RegisterPlcLeave = request => { leave = request; return () => { leave = undefined } }
  render(<VSimModule workspaceId="local" onNavigate={navigate} registerLeave={register} />)
  await screen.findByText('配置通过')
  enter('工站名称', '修改后的取放工站')
  fireEvent.click(button('在步序中打开'))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('取消'))
  expect(navigate).not.toHaveBeenCalled()
  expect(data.config.name).toBe(config.name)

  data.failedSave = true
  fireEvent.click(button('在步序中打开'))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('保存'))
  await screen.findByText('配置保存失败')
  expect(navigate).not.toHaveBeenCalled()
  data.failedSave = false
  fireEvent.click(button('保存'))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({
    to: 'sequence', sequenceId: sid, from: { vsimId: vid, name: '修改后的取放工站' },
  }))
  expect(data.config.name).toBe('修改后的取放工站')
  enter('工站名称', '只改在内存中')
  const sidebar = vi.fn()
  // This is the same guard the desktop sidebar registers.
  act(() => leave?.(sidebar))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('放弃'))
  expect(sidebar).toHaveBeenCalledWith(false)
  expect(data.config.name).toBe('修改后的取放工站')
})

it('reports a deleted sequence without navigating away from the simulation', async () => {
  mockBackend({ deleted: true })
  const navigate = vi.fn()
  render(<VSimModule workspaceId="local" onNavigate={navigate} />)
  fireEvent.click(await screen.findByRole('button', { name: '在步序中打开' }))
  await screen.findByText('步序已删除。', { exact: true })
  expect(navigate).not.toHaveBeenCalled()
})

it('opens the linked tab for a chosen simulation and routes a timing row by step id', async () => {
  const report = createReport(config, source, simulate(config, source, { cycles: 1 }))
  mockBackend({ report })
  const navigate = vi.fn()
  render(<VSimModule workspaceId="local" onNavigate={navigate} initial={{ to: 'vsim', vsimId: otherId, tab: 'timing' }} />)
  expect(await screen.findByRole('heading', { name: '装配试验台' })).toBeTruthy()
  const table = await screen.findByRole('region', { name: '每步耗时' })
  fireEvent.click(within(table).getByRole('button', { name: '在步序中打开第 50 步' }))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({
    to: 'sequence', sequenceId: sid, stepId: 's50', from: { vsimId: otherId, name: '装配试验台' },
  }))
})

it('remembers an unreported scan across a visit and reruns from the current sequence in 3D', async () => {
  const { data } = mockBackend()
  const status = { ...simulate(config, source, { cycles: 1 }).status, t: 10, scans: 1, cycles: 0, stop: null }
  const initialized: string[] = []
  class TestWorker {
    onmessage: ((event: { data: WorkerReply }) => void) | null = null
    postMessage(action: WorkerRequest) {
      if (action.type === 'init') initialized.push((action.sequence as typeof source).updated_at)
      if (action.type === 'scan' || action.type === 'run') queueMicrotask(() => this.onmessage?.({
        data: { type: 'status', playing: false, data: status, io: [], placements: [] },
      }))
    }
    terminate() { this.onmessage = null }
  }
  vi.stubGlobal('Worker', TestWorker)
  const initial = { to: 'vsim', vsimId: vid, tab: 'run' } satisfies VSimLink
  const first = render(<VSimModule workspaceId="local" initial={initial} />)
  await waitFor(() => expect((button('单扫描') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('单扫描'))
  await screen.findByText('已暂停')
  first.unmount()
  data.sequence = { ...source, updated_at: revised }
  render(<VSimModule workspaceId="local" initial={initial} />)
  await screen.findByText(stale)
  expect(initialized).toEqual([original])
  fireEvent.click(screen.getByRole('tab', { name: /3D 场景/ }))
  fireEvent.click(screen.getByRole('tab', { name: /运行/ }))
  expect(screen.getByText(stale)).toBeTruthy()
  fireEvent.click(button('重新运行'))
  await waitFor(() => expect(screen.queryByText(stale)).toBeNull())
  expect(initialized).toEqual([original, revised])
})

it('creates a blank station with its own empty sequence', async () => {
  const { fetch } = mockBackend()
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', newSimulation: true }} />)
  const dialog = within(await screen.findByRole('dialog', { name: '新建工站' }))
  fireEvent.change(dialog.getByRole('textbox', { name: '工站名称' }), { target: { value: '分拣站' } })
  fireEvent.click(dialog.getByRole('button', { name: '创建', exact: true }))
  const posted = (suffix: string) => fetch.mock.calls.filter(([url, request]) => url.endsWith(suffix) && request?.method === 'POST')
    .map(([, request]) => JSON.parse(String(request!.body)))
  await waitFor(() => expect(posted('/sequences')).toHaveLength(1))
  expect(posted('/sequences')[0]).toMatchObject({ name: '分拣站', steps: [{ name: '初始' }] })
})

it('takes over what an agent saved, but keeps unsaved edits until the user decides', async () => {
  const { data, fetch } = mockBackend()
  let writes = 1
  const respond = fetch.getMockImplementation()!
  let release: (() => void) | undefined
  fetch.mockImplementation(async (url, request) => {
    if (!url.endsWith('/navigation/claim')) return respond(url, request)
    if (JSON.parse(String(request?.body)).seen === writes) await new Promise<void>(done => { release = done })
    return new Response(JSON.stringify({ command: null, writes }))
  })
  const stop = listenForNavigation('a'.repeat(32), vi.fn())
  const agentSaves = async (name: string, updatedAt: string) => {
    await waitFor(() => expect(release).toBeTruthy(), { timeout: 3000 })
    data.config = { ...data.config, name, updatedAt }
    writes++
    release!(); release = undefined
  }
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', vsimId: vid }} />)
  await screen.findByRole('heading', { name: config.name })
  await agentSaves('Agent 改名', '2099-01-01T00:00:00.000Z')
  await screen.findByRole('heading', { name: 'Agent 改名' })
  enter('工站名称', '我的名称')
  await agentSaves('Agent 再改', '2099-01-02T00:00:00.000Z')
  await screen.findByText(/现在保存会覆盖它的修改/, undefined, { timeout: 3000 })
  expect(screen.getByRole('heading', { name: '我的名称' })).toBeTruthy()
  fireEvent.click(button('放弃我的修改并载入'))
  await screen.findByRole('heading', { name: 'Agent 再改' })
  stop()
}, 15000)
