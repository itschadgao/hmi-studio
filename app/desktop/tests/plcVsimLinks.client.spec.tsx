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
const stale = '关联逻辑已修改，当前结果基于旧版本'
const button = (name: string) => screen.getByRole('button', { name, exact: true })
const tab = (name: string) => screen.getByRole('tab', { name, exact: true })
const enter = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function mockBackend({ deleted = false, lock = false, extra = 0, report = null }: {
  deleted?: boolean; lock?: boolean; extra?: number; report?: DebugReport | null
} = {}) {
  let version = 0
  const data = { sequence: source, config, failedSave: false, hold: null as Promise<void> | null }
  const summary = { id: sid, name: source.name, updated_at: original, steps: source.steps.length, variables: source.variables.length, errors: 0 }
  const references = [{ id: vid, name: config.name, reportVerdict: 'passed' }, { id: otherId, name: '装配试验台', reportVerdict: 'issues' },
    ...Array.from({ length: extra }, (_, i) => ({ id: String(i), name: '引用 ' + (i + 3), reportVerdict: 'not_run' }))]
    .map(row => ({ ...row, updatedAt: updated, sequenceId: sid, sequenceName: source.name, hasScene: false }))
  const fetch = vi.fn(async (path: string, request?: RequestInit) => {
    const [url, base] = path.split('?base=') as [string, string?]
    const method = request?.method ?? 'GET'
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (url.endsWith('/plc/projects')) return reply({ projects: [{ id: 'main', name: '主控' }] })
    if (url.endsWith('/license/status')) return reply({ valid: true, products: lock ? ['hmi'] : ['hmi', 'plc'] })
    if (url.endsWith('/sequences')) return reply({ sequences: deleted ? [] : [summary] })
    if (url.endsWith('/sequences/' + sid)) {
      if (method === 'POST') {
        data.sequence = { ...data.sequence, ...JSON.parse(String(request?.body)), updated_at: revised }
        return reply(data.sequence)
      }
      if (method === 'DELETE') { deleted = true; return reply({ deleted: sid }) }
      return deleted ? reply({ detail: '逻辑不存在' }, 404) : reply(data.sequence)
    }
    if (url.endsWith('/vsims?sequenceId=' + sid)) return reply({ vsims: references })
    if (url.endsWith('/vsims')) {
      if (method === 'POST') return reply({ ...JSON.parse(String(request?.body)), id: '9999aaaabbbb', updatedAt: updated })
      return reply({ vsims: references })
    }
    if (url.endsWith('/report')) return reply(report)
    if (url.endsWith('/vsims/' + vid)) {
      if (method === 'POST') {
        if (data.hold) await data.hold
        if (base && decodeURIComponent(base) !== data.config.updatedAt) return reply({ detail: '工站已被其他程序更新' }, 409)
        if (data.failedSave) return reply({ detail: '配置保存失败' }, 422)
        data.config = { ...config, ...JSON.parse(String(request?.body)), updatedAt: '2026-12-11T10:02:' + String(++version).padStart(2, '0') }
      }
      return reply(data.config)
    }
    if (url.endsWith('/vsims/' + otherId)) return reply({ ...data.config, id: otherId, name: '装配试验台' })
    return reply({ detail: 'not found' }, 404)
  })
  vi.stubGlobal('fetch', fetch)
  return { data, fetch }
}

/** A program opens on its overview; the step chart is one click away. */
const openChart = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '步序' }))
  return screen.findByRole('list', { name: '步序图' })
}

it('opens the requested step on the sequence page and focuses it', async () => {
  mockBackend()
  render(<SequenceModule workspaceId="local" initial={{ to: 'sequence', sequenceId: sid, stepId: 's50' }} />)
  const chart = await screen.findByRole('list', { name: '步序图' })
  const selected = within(chart).getByRole('button', { name: /^50 /, current: true })
  expect(document.activeElement).toBe(selected)
})

it('shows reference outcomes and navigates with the selected sequence for a new simulation', async () => {
  const { fetch } = mockBackend({ extra: 1 })
  const navigate = vi.fn<(link: PlcLink) => void>()
  render(<SequenceModule workspaceId="local" onNavigate={navigate} />)
  await openChart()
  fireEvent.click(tab('试运行'))
  fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: '工站', exact: true }))
  const list = await screen.findByRole('list', { name: '引用此逻辑的工站' })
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
  await openChart()
  fireEvent.click(button('删除逻辑'))
  const dialog = await screen.findByRole('dialog')
  await within(dialog).findByText('有 6 个工站引用此逻辑，删除后它们将无法运行。')
  expect(within(dialog).getAllByRole('listitem').map(li => li.textContent)).toEqual([config.name, '装配试验台', '引用 3', '引用 4', '引用 5'])
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(fetch.mock.calls.some(([, request]) => request?.method === 'DELETE')).toBe(false)
  expect(screen.getByRole('list', { name: '步序图' })).toBeTruthy()
  fireEvent.click(button('删除逻辑'))
  await screen.findByText(/有 6 个工站引用/)
  fireEvent.click(button('删除'))
  await screen.findByText('还没有逻辑')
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

const stage = (name: string) => screen.getByRole('tab', { name: new RegExp('^\\d?' + name) })
const saves = (fetch: ReturnType<typeof mockBackend>['fetch'], path: string) => fetch.mock.calls
  .filter(([url, request]) => url.split('?base=')[0]!.endsWith(path) && request?.method === 'POST').map(([, request]) => JSON.parse(String(request!.body)))
it('keeps edits on cancel or failure and discards via the sidebar guard', async () => {
  const { data } = mockBackend()
  let leave: Parameters<RegisterPlcLeave>[0] | undefined
  const register: RegisterPlcLeave = request => { leave = request; return () => { leave = undefined } }
  render(<VSimModule workspaceId="local" registerLeave={register} />)
  await screen.findByText('配置通过')
  fireEvent.click(button('工站设置'))
  enter('工站名称', '修改后的取放工站')
  const sidebar = vi.fn()
  // This is the same guard the desktop sidebar registers. Valid edits are written on the way out.
  act(() => leave?.(sidebar))
  await waitFor(() => expect(sidebar).toHaveBeenCalledWith(true))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(data.config.name).toBe('修改后的取放工站')
  sidebar.mockClear()

  data.failedSave = true
  enter('工站名称', '第二次修改')
  act(() => leave?.(sidebar))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('取消'))
  expect(sidebar).not.toHaveBeenCalled()
  act(() => leave?.(sidebar))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('保存'))
  await within(screen.getByRole('dialog', { name: title })).findByText('配置保存失败')
  expect(sidebar).not.toHaveBeenCalled()
  data.failedSave = false
  fireEvent.click(button('保存'))
  await waitFor(() => expect(sidebar).toHaveBeenCalledWith(true))
  expect(data.config.name).toBe('第二次修改')
  // An empty name cannot be saved, so the engineer decides.
  enter('工站名称', '')
  act(() => leave?.(sidebar))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('放弃'))
  expect(sidebar).toHaveBeenLastCalledWith(false)
  expect(data.config.name).toBe('第二次修改')
})

it('saves edits by itself, keeps what is typed during a save and undoes a change', async () => {
  const { data, fetch } = mockBackend()
  render(<VSimModule workspaceId="local" />)
  await screen.findByText('配置通过')
  expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull()
  let finish = () => {}
  data.hold = new Promise<void>(done => { finish = done })
  fireEvent.click(button('工站设置'))
  enter('工站名称', '第一次')
  await waitFor(() => expect(saves(fetch, '/vsims/' + vid)).toHaveLength(1), { timeout: 3000 })
  const field = screen.getByRole('textbox', { name: '工站名称' }) as HTMLInputElement
  expect(field.disabled).toBe(false)
  enter('工站名称', '第二次')
  data.hold = null
  finish()
  await waitFor(() => expect(data.config.name).toBe('第二次'), { timeout: 3000 })
  await screen.findByText('配置已保存')
  expect(field.value).toBe('第二次')
  fireEvent.click(button('撤销配置修改'))
  await waitFor(() => expect(data.config.name).toBe('第一次'), { timeout: 3000 })
  fireEvent.click(button('撤销配置修改'))
  await waitFor(() => expect(data.config.name).toBe(config.name), { timeout: 3000 })
  expect((button('撤销配置修改') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(button('重做配置修改'))
  await waitFor(() => expect(data.config.name).toBe('第一次'), { timeout: 3000 })
}, 15000)

it('does not overwrite a version it has not seen', async () => {
  const { data } = mockBackend()
  render(<VSimModule workspaceId="local" />)
  await screen.findByText('配置通过')
  data.config = { ...data.config, name: 'Agent 改名', updatedAt: '2026-12-12T00:00:00' }
  fireEvent.click(button('工站设置'))
  enter('工站名称', '我的名称')
  await screen.findByText(/你的修改暂未保存/, undefined, { timeout: 3000 })
  expect(data.config.name).toBe('Agent 改名')
  fireEvent.click(button('用我的修改覆盖'))
  await waitFor(() => expect(data.config.name).toBe('我的名称'), { timeout: 3000 })
}, 15000)

/** A second program whose variables carry other names than the devices of the station. */
const otherProgram = '777788889999'
const pick = async (label: string | RegExp, option: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: label }))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}
function linkable(options: { signals?: boolean } = {}) {
  const backend = mockBackend()
  const renamed = source.variables.find(row => row.dir === 'output')!.name
  const program = { ...source, id: otherProgram, name: '主程序',
    variables: source.variables.map(row => row.name === renamed ? { ...row, name: 'Q_Main' } : row), steps: source.steps.map(step => ({ ...step, actions: [] })),
    transitions: source.transitions.map(row => ({ ...row, condition: '' })), rules: [] }
  const respond = backend.fetch.getMockImplementation()!
  const created: Record<string, unknown>[] = []
  backend.fetch.mockImplementation(async (url, request) => {
    if (url.endsWith('/sequences') && request?.method === 'POST') {
      created.push({ ...JSON.parse(String(request.body)), id: 'ccccddddeeee', created_at: original, updated_at: original })
      return new Response(JSON.stringify(created[0]))
    }
    if (url.endsWith('/sequences/ccccddddeeee')) return new Response(JSON.stringify(created[0]))
    if (url.endsWith('/sequences/' + otherProgram)) return new Response(JSON.stringify(program))
    if (url.endsWith('/sequences')) {
      const rows = (await (await respond(url, request)).json() as { sequences: object[] }).sequences
      return new Response(JSON.stringify({ sequences: [{ ...rows[0], signals: options.signals ?? false }, { ...rows[0], id: otherProgram, name: program.name, signals: false },
        ...created.map(row => ({ ...rows[0], ...row }))] }))
    }
    return respond(url, request)
  })
  return { ...backend, renamed, created }
}

it('links the station to PLC logic only after every device signal has a variable', async () => {
  const { data, fetch, renamed } = linkable({ signals: true })
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', vsimId: vid, tab: 'sequence' }} />)
  await screen.findByText(/选择 PLC 下已建好的逻辑/)
  await waitFor(() => expect(stage('关联').textContent).toContain('未关联'))
  await pick(/PLC 逻辑/, '主控 / 主程序')
  await screen.findByText(/还有 1 个未选/)
  const apply = () => button('关联') as HTMLButtonElement
  expect(apply().disabled).toBe(true)
  expect(saves(fetch, '/vsims/' + vid)).toHaveLength(0)
  const row = document.querySelector('tr[data-missing]')!
  expect(row.textContent).toContain(renamed)
  fireEvent.click(within(row as HTMLElement).getByRole('button'))
  fireEvent.click(await screen.findByRole('option', { name: /^Q_Main/ }))
  await waitFor(() => expect(apply().disabled).toBe(false))
  fireEvent.click(apply())
  await waitFor(() => expect(data.config.sequenceId).toBe(otherProgram), { timeout: 3000 })
  expect(JSON.stringify(data.config.devices)).toContain('Q_Main')
  expect(JSON.stringify(data.config.devices)).not.toContain('"' + renamed + '"')
  await waitFor(() => expect(stage('关联').textContent).toContain('主程序'))
  // One undo brings back the former link and names.
  fireEvent.click(button('撤销配置修改'))
  await waitFor(() => expect(data.config.sequenceId).toBe(sid), { timeout: 3000 })
  expect(JSON.stringify(data.config.devices)).toContain('"' + renamed + '"')
}, 15000)

it('asks before leaving with a link that was not applied', async () => {
  const { data } = linkable()
  let leave: Parameters<RegisterPlcLeave>[0] | undefined
  const register: RegisterPlcLeave = request => { leave = request; return () => { leave = undefined } }
  render(<VSimModule workspaceId="local" registerLeave={register} initial={{ to: 'vsim', vsimId: vid, tab: 'sequence' }} />)
  await screen.findByText(/个信号已全部对应/)
  await pick(/PLC 逻辑/, '主控 / 主程序')
  await screen.findByText(/还有 1 个未选/)
  const go = vi.fn()
  act(() => leave?.(go))
  await screen.findByRole('dialog', { name: title })
  fireEvent.click(button('放弃'))
  expect(go).toHaveBeenCalledWith(false)
  expect(data.config.sequenceId).toBe(sid)
})

it('takes the station off the logic and keeps its signals', async () => {
  const { data, fetch, created } = linkable()
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', vsimId: vid, tab: 'sequence' }} />)
  await screen.findByText(/个信号已全部对应/)
  expect(screen.getByText(/另有 1 个工站也关联了这份逻辑（装配试验台）/)).toBeTruthy()
  fireEvent.click(button('取消关联'))
  await waitFor(() => expect(data.config.sequenceId).toBe('ccccddddeeee'), { timeout: 3000 })
  expect(created[0]).toMatchObject({ name: config.name, signals: true, transitions: [] })
  expect((created[0]!.variables as unknown[]).length).toBeGreaterThan(0)
  expect(saves(fetch, '/sequences/' + sid)).toHaveLength(0)
  await waitFor(() => expect(stage('关联').textContent).toContain('未关联'))
})

it('keeps three stages, opens old scene and report links in them and leads back to the line', async () => {
  mockBackend()
  const onLine = vi.fn()
  const first = render(<VSimModule workspaceId="local" onLine={onLine} initial={{ to: 'vsim', vsimId: vid, tab: '3d' }} />)
  await screen.findByText('配置通过')
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map(tab => tab.querySelector('strong')?.textContent)).toEqual(['搭建', '关联', '运行'])
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
  fireEvent.click(button('仿真'))
  await waitFor(() => expect(onLine).toHaveBeenCalledOnce())
  first.unmount()
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', vsimId: vid, tab: 'report' }} />)
  await screen.findByRole('group', { name: '运行内容' })
  expect(screen.getByRole('tab', { name: /运行/ }).getAttribute('aria-selected')).toBe('true')
  expect(button('检查报告').getAttribute('aria-pressed')).toBe('true')
  expect(button('内部逻辑').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(button('仿真'))
  expect(await screen.findByRole('button', { name: '单扫描' })).toBeTruthy()
})

it('reports a deleted sequence and keeps the station open', async () => {
  mockBackend({ deleted: true })
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', vsimId: vid, tab: 'sequence' }} />)
  await screen.findByText('关联逻辑已删除。')
  expect(stage('关联').textContent).toContain('逻辑不可用')
  expect(within(screen.getByRole('region', { name: '关联 PLC 逻辑' })).getByText(/PLC 工程上点右键「新建逻辑…」/)).toBeTruthy()
})

it('opens the linked tab for a chosen simulation and leads from a timing row to its step in the PLC logic', async () => {
  const report = createReport(config, source, simulate(config, source, { cycles: 1 }))
  mockBackend({ report })
  const navigate = vi.fn()
  render(<VSimModule workspaceId="local" onNavigate={navigate} initial={{ to: 'vsim', vsimId: otherId, tab: 'timing' }} />)
  expect(await screen.findByRole('heading', { name: '装配试验台' })).toBeTruthy()
  const table = await screen.findByRole('region', { name: '每步耗时' })
  await waitFor(() => expect(stage('关联').textContent).toContain(source.name))
  fireEvent.click(within(table).getByRole('button', { name: '查看第 50 步' }))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: 'sequence', sequenceId: sid, stepId: 's50' }))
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
  fireEvent.click(screen.getByRole('tab', { name: /搭建/ }))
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
  expect(posted('/sequences')[0]).toMatchObject({ name: '分拣站', signals: true, steps: [{ name: '初始' }] })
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
  // An empty name cannot be saved, so this edit is still open when the agent writes.
  fireEvent.click(button('工站设置'))
  enter('工站名称', '')
  await agentSaves('Agent 再改', '2099-01-02T00:00:00.000Z')
  await screen.findByText(/你的修改暂未保存/, undefined, { timeout: 3000 })
  expect(screen.getByRole('heading', { name: '未命名工站' })).toBeTruthy()
  fireEvent.click(button('载入最新版本'))
  await screen.findByRole('heading', { name: 'Agent 再改' })
  stop()
}, 15000)

it('goes back to the line when a new station is cancelled', async () => {
  mockBackend()
  const onLine = vi.fn()
  const first = render(<VSimModule workspaceId="local" onLine={onLine} initial={{ to: 'vsim', newSimulation: true }} />)
  fireEvent.click(within(await screen.findByRole('dialog', { name: '新建工站' })).getByRole('button', { name: '取消' }))
  expect(onLine).toHaveBeenCalledOnce()
  first.unmount()
  // Without a line page the first station opens instead of an endless loading note.
  render(<VSimModule workspaceId="local" initial={{ to: 'vsim', newSimulation: true }} />)
  fireEvent.click(within(await screen.findByRole('dialog', { name: '新建工站' })).getByRole('button', { name: '取消' }))
  await screen.findByRole('heading', { name: config.name })
})
