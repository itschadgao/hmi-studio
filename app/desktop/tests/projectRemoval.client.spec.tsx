// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { projectRemoval, projectRows, recycleFolder, unregisterProject, type Customer, type ProjectRow } from '../src/projectCatalog.ts'
import { deleteItem, useLocalProject, type Item } from '../src/projectTree.ts'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import { ProjectInventory, RemoveRegistration, Welcome } from '../src/ProjectInventory.tsx'
import { DesktopSidebar, useDesktopSidebar } from '../src/DesktopSidebar.tsx'
import { localWorkspace } from '../src/workbench/api/hmiApi.ts'

const plain = { id: 'p1', path: 'D:/东区/装配线', name: '装配线', available: false }
const project = (path: string, id: string): Customer => ({ path, error: '', handoff_count: 0,
  config: { project_id: id, components: ['hmi'], name: '包装线', goal: '', created: '' } })
const customer = project('D:/东区/包装线', 'east')
const other = project('D:/西区/包装线', 'west')
const hmi = { id: 'p2', name: 'hmi', path: customer.path + '/hmi', available: true }
const registered = [localWorkspace, plain, hmi]
const rows = projectRows(registered, [customer, other])
const combined = rows[2]!
const pmOnly = rows[3]!
const json = (value: unknown) => ({ ok: true, json: async () => value })

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function mocks(workspaces = registered, projects = [customer, other], failure = '') {
  const changes: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/hmi/workspaces') return json(workspaces)
    if (url === '/api/hmi/management/call') {
      const body = JSON.parse(String(init.body))
      if (body.method === 'GetBootstrap') return json({ value: { projects } })
      if (body.method === 'UnregisterProject') {
        changes.push('pm:' + body.args[0])
        return json(failure === 'pm' ? { error: '登记列表不可写' } : { value: true })
      }
    }
    if (init.method === 'DELETE' && url.startsWith('/api/hmi/workspaces/')) {
      changes.push('hmi:' + url.split('/').pop())
      if (failure === 'hmi') throw new Error('登记已变化')
      return json({ ok: true })
    }
    throw new Error('Unexpected operation ' + url)
  }))
  return changes
}

it('removes only matching registrations, including offline and same-name projects', async () => {
  const changes = mocks()
  await unregisterProject(plain)
  await unregisterProject(pmOnly)
  await unregisterProject(combined)
  expect(changes).toEqual(['hmi:p1', 'pm:' + other.path, 'hmi:p2', 'pm:' + customer.path])
})

it('keeps the built-in project, changed paths and replaced project identities', async () => {
  const changes = mocks()
  for (const row of [localWorkspace, { ...plain, path: 'E:/移动' },
    { ...combined, project: project(customer.path, 'old') }, { ...hmi }]) {
    await expect(unregisterProject(row)).rejects.toThrow()
  }
  expect(changes).toEqual([])
})

it('does not unregister PM after a failed HMI operation and identifies a partial failure', async () => {
  const first = mocks(registered, [customer], 'hmi')
  await expect(unregisterProject(combined)).rejects.toThrow('登记已变化')
  expect(first).toEqual(['hmi:p2'])
  const second = mocks(registered, [customer], 'pm')
  await expect(unregisterProject(combined)).rejects.toThrow('已移除画面与 PLC 登记')
  expect(second).toEqual(['hmi:p2', 'pm:' + customer.path])
})

function mockPreferences() {
  const prefs = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => prefs.get(key) ?? null, setItem: (key: string, value: string) => prefs.set(key, value),
    removeItem: (key: string) => prefs.delete(key),
  })
  const fetch = vi.fn(async () => json({ groups: [], assignments: {} }))
  vi.stubGlobal('fetch', fetch)
  return { prefs, fetch }
}

it('hides and restores the built-in project across sessions without any request', () => {
  const { prefs, fetch } = mockPreferences()
  const onError = vi.fn()
  const mount = () => renderHook(() => useLocalProject(localWorkspace, onError))
  const first = mount()
  act(() => first.result.current.hideLocal())
  expect(first.result.current.localInactive).toBe(true)
  expect(prefs.size).toBe(1)
  first.unmount()
  const next = mount()
  expect(next.result.current.localInactive).toBe(true)
  act(() => next.result.current.restoreLocal())
  expect(next.result.current).toMatchObject({ localHidden: false, localInactive: false })
  expect(prefs.size).toBe(0)
  expect(onError).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('lists every project but the hidden one and restores it from both sidebar layouts', async () => {
  mockPreferences()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1400)
  const restore = vi.fn()
  const hub = { ...hubFixture(), tree: { localHidden: true, localInactive: false, restoreLocal: restore, hideLocal: vi.fn() } } as unknown as Management
  function Sidebar({compact}: {compact:boolean}) {
    return <ProjectContext.Provider value={hub}><DesktopSidebar sidebar={{ ...useDesktopSidebar(), collapsed:compact }} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={vi.fn()} workspaceAction={vi.fn()} />
    </ProjectContext.Provider>
  }
  const view = render(<Sidebar compact={false} />)
  expect(screen.queryByText('本机项目')).toBeNull()
  for (const row of [plain, combined, pmOnly]) expect(screen.getByText(row.name)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name:'新建或打开' }))
  fireEvent.click(await screen.findByRole('menuitem', { name:'恢复本机项目' }))
  view.rerender(<Sidebar compact />)
  fireEvent.click(screen.getByRole('button', { name:'项目列表' }))
  fireEvent.click(await screen.findByRole('menuitem', { name:'恢复本机项目' }))
  expect(restore).toHaveBeenCalledTimes(2)
})

it('explains that the built-in project is only hidden', () => {
  const cancel = vi.fn(), confirm = vi.fn()
  render(<RemoveRegistration target={{ kind:'project', row:localWorkspace }} cancel={cancel} confirm={confirm} />)
  expect(screen.getByText(/恢复本机项目/)).toBeTruthy()
  expect(screen.getByText(/全部保留/)).toBeTruthy()
  expect(screen.queryByRole('radio')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name:'隐藏' }))
  expect(confirm).toHaveBeenCalledWith(false)
})

it('offers a new project while none is open', () => {
  const hub = { ...hubFixture(), rows: [localWorkspace], setPage: vi.fn() } as unknown as Management
  render(<Welcome hub={hub} />)
  expect(screen.getByText('还没有项目')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '新建项目' }))
  expect(hub.setPage).toHaveBeenCalledWith('templates')
})

const contents = { blocked: '', files: 1234, bytes: 5 * 1024 * 1024, tickets: false, entries: ['.hmi-studio\\', '说明.txt'] }

function hubFixture() {
  return { tree: { localHidden: false, localInactive: false }, row: combined, busy: false,
    inventory: { items: [], errors: [], pending: [] }, setRemoval: vi.fn() } as unknown as Management
}

it('confirms the exact path and keeps the files by default', () => {
  vi.stubGlobal('fetch', vi.fn(async () => json(contents)))
  const hub = hubFixture()
  const confirm = vi.fn(), cancel = vi.fn()
  const view = render(<ProjectInventory hub={hub} />)
  // The overview lists engineering only. Project commands live in the project menu.
  for (const name of ['添加工程', /从本机导入/, '复制项目', '移除项目']) expect(screen.queryByRole('button', { name })).toBeNull()
  view.rerender(<RemoveRegistration target={{ kind: 'project', row: combined }} cancel={cancel} confirm={confirm} />)
  expect(screen.getByText(customer.path)).toBeTruthy()
  expect(screen.getByText(/全部保留/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(cancel).toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '确认移除' }))
  expect(confirm).toHaveBeenCalledWith(false)
})

it('makes both PM variants accessible from the tree and protects local storage', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1440)
  const hub = hubFixture(), action = vi.fn()
  function Sidebar() {
    return <ProjectContext.Provider value={hub}><DesktopSidebar sidebar={useDesktopSidebar()} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={vi.fn()} workspaceAction={action} />
    </ProjectContext.Provider>
  }
  render(<Sidebar />)
  const menu = async (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: label }))
    return within(await screen.findByRole('menu'))
  }
  for (const row of [combined, pmOnly] as ProjectRow[]) {
    fireEvent.click((await menu(row.name + ' 更多操作')).getByRole('menuitem', { name: '移除项目…' }))
    expect(action).toHaveBeenLastCalledWith('detach', row)
  }
  const local = await menu('本机项目 更多操作')
  expect(local.queryByRole('menuitem', { name: '移除项目…' })).toBeNull()
  fireEvent.click(local.getByRole('menuitem', { name: '隐藏本机项目…' }))
  expect(action).toHaveBeenLastCalledWith('detach', localWorkspace)
})

it('keeps files by default and deletes only after choosing it, with the folder described first', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => json({ ...contents, tickets: true }))
  vi.stubGlobal('fetch', fetch)
  const confirm = vi.fn()
  render(<RemoveRegistration target={{ kind: 'project', row: combined }} rows={rows} cancel={vi.fn()} confirm={confirm} />)
  const remove = screen.getByRole('radio', { name: /同时删除文件/ }) as HTMLInputElement
  expect(remove.disabled).toBe(true)
  await waitFor(() => expect(remove.disabled).toBe(false))
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ kind: 'project', id: 'p2', projectId: 'east', path: customer.path })
  expect(screen.getByText(/1,234 个文件，5\.0 MB/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '删除到回收站' })).toBeNull()
  fireEvent.click(remove)
  expect(screen.getByText(/技术支持工单/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除到回收站' }))
  expect(confirm).toHaveBeenCalledWith(true)
})

it('explains why files cannot be deleted and still allows removing the registration', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ ...contents, blocked: '目录不存在' })))
  const confirm = vi.fn()
  render(<RemoveRegistration target={{ kind: 'project', row: plain }} rows={rows} cancel={vi.fn()} confirm={confirm} />)
  expect(await screen.findByText('不可用：目录不存在')).toBeTruthy()
  expect((screen.getByRole('radio', { name: /同时删除文件/ }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '确认移除' }))
  expect(confirm).toHaveBeenCalledWith(false)
})

it('recycles the folder before dropping registrations, and keeps them all when it is refused', async () => {
  const changes = mocks()
  const registry = globalThis.fetch
  let refuse = true
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url !== '/api/hmi/project-tree/removal') return registry(url, init)
    if (refuse) throw new Error('文件正在使用')
    changes.push('folder:' + JSON.parse(String(init.body)).path)
    return json({ ok: true })
  }))
  await expect(recycleFolder(projectRemoval(combined), [combined])).rejects.toThrow('文件正在使用')
  expect(changes).toEqual([])
  refuse = false
  await recycleFolder(projectRemoval(combined), [combined])
  expect(changes).toEqual(['folder:' + customer.path, 'hmi:p2', 'pm:' + customer.path])
  expect(projectRemoval(pmOnly)).toEqual({ kind: 'project', id: '', projectId: 'west', path: other.path })
})

const item = (kind: Item['kind'], id: string, extra: Partial<Item> = {}): Item => ({ kind, id, name: '示例 ' + kind, detail: '', location: '', ...extra })

it('deletes engineering items from the tree and the list but leaves source folders alone', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1440)
  const folder = item('script', 'scripts', { directory: 'scripts' })
  const screenItem = item('hmi', 's1'), pid = item('pid', 'b'.repeat(12))
  const hub = { ...hubFixture(), onItem: vi.fn(), inventory: { items: [screenItem, pid, folder], errors: [], pending: [] } } as unknown as Management
  function Sidebar() {
    return <ProjectContext.Provider value={hub}><DesktopSidebar sidebar={useDesktopSidebar()} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={vi.fn()} workspaceAction={vi.fn()} />
    </ProjectContext.Provider>
  }
  const view = render(<Sidebar />)
  fireEvent.contextMenu(screen.getByRole('button', { name: /示例 hmi$/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除…' }))
  expect(hub.setRemoval).toHaveBeenLastCalledWith({ kind: 'item', row: combined, item: screenItem })
  fireEvent.click(screen.getByRole('button', { name: '计算工具（1）' }))
  fireEvent.click(screen.getByRole('button', { name: 'PID 调参 示例 pid 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除…' }))
  expect(hub.setRemoval).toHaveBeenLastCalledWith({ kind: 'item', row: combined, item: pid })
  expect(screen.queryByRole('button', { name: /示例 script 更多操作/ })).toBeNull()
  view.unmount()
  render(<ProjectInventory hub={hub} />)
  expect(screen.getAllByRole('button', { name: /^删除 / }).length).toBe(2)
  fireEvent.click(screen.getByRole('button', { name: '删除 HMI 工程 示例 hmi' }))
  expect(hub.setRemoval).toHaveBeenLastCalledWith({ kind: 'item', row: combined, item: screenItem })
})

it('offers the packaged sample from the add menu', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1440)
  const add = vi.fn()
  function Sidebar() {
    return <ProjectContext.Provider value={hubFixture()}><DesktopSidebar sidebar={useDesktopSidebar()} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={add} workspaceAction={vi.fn()} />
    </ProjectContext.Provider>
  }
  render(<Sidebar />)
  fireEvent.click(screen.getByRole('button', { name: '新建或打开' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '添加示例项目' }))
  expect(add).toHaveBeenCalledWith('starter')
})

it('names the deleted item and says where its files go', () => {
  const confirm = vi.fn()
  render(<RemoveRegistration target={{ kind: 'item', row: combined, item: item('sim', 'c'.repeat(12)) }} cancel={vi.fn()} confirm={confirm} />)
  expect(screen.getByText(/示例 sim/)).toBeTruthy()
  expect(screen.getByText(/回收文件夹.*关联的 PLC 逻辑会保留/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  expect(confirm).toHaveBeenCalledOnce()
})

it('takes the scene of a station along unless it is kept, and warns before a station loses its scene', () => {
  const confirm = vi.fn()
  const station = item('sim', 's1', { name: '压装工站', parts: { sequence: '', design: 'd1' } }), scene = item('design', 'd1', { name: '压装场景' })
  const props = { items: [station, scene], cancel: vi.fn(), confirm }
  const view = render(<RemoveRegistration target={{ kind: 'item', row: combined, item: station }} {...props} />)
  const box = screen.getByRole('checkbox', { name: '同时删除它的 3D 场景「压装场景」' }) as HTMLInputElement
  expect(box.checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  expect(confirm).toHaveBeenLastCalledWith(true)
  fireEvent.click(box)
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  expect(confirm).toHaveBeenLastCalledWith(false)
  view.rerender(<RemoveRegistration target={{ kind: 'item', row: combined, item: scene }} {...props} />)
  expect(screen.getByText(/「压装工站」正在使用它.*变为空白/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  expect(confirm).toHaveBeenLastCalledWith(true)
})

it('deletes all unused scenes from the inventory together', () => {
  const hub = hubFixture(), confirm = vi.fn()
  const unused = [item('design', 'd2', { name: '试验二' }), item('design', 'd3', { name: '试验三' })]
  Object.assign(hub.inventory, { items: [item('sim', 's1', { parts: { sequence: '', design: 'd1' } }), item('design', 'd1'), ...unused] })
  render(<ProjectInventory hub={hub} />)
  expect(screen.queryByRole('button', { name: '全部删除…' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /3D 场景 3/ }))
  fireEvent.click(screen.getByRole('button', { name: '全部删除…' }))
  expect(hub.setRemoval).toHaveBeenCalledWith({ kind: 'scenes', row: combined, items: unused })
  render(<RemoveRegistration target={{ kind: 'scenes', row: combined, items: unused }} cancel={vi.fn()} confirm={confirm} />)
  expect(within(screen.getByRole('list', { name: '将删除的 3D 场景' })).getAllByRole('listitem').map(row => row.textContent)).toEqual(['试验二', '试验三'])
  fireEvent.click(screen.getByRole('button', { name: '全部删除' }))
  expect(confirm).toHaveBeenCalledOnce()
})

it('lists leftover scenes under the simulation when the last station is gone', async () => {
  mockPreferences()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1400)
  const hub = hubFixture()
  const scenes = [item('design', 'd1', { name: '场景一' }), item('design', 'd2', { name: '场景二' })]
  Object.assign(hub.inventory, { items: [item('plc', 'p'), ...scenes] })
  function Sidebar() {
    return <ProjectContext.Provider value={hub}><DesktopSidebar sidebar={useDesktopSidebar()} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={vi.fn()} workspaceAction={vi.fn()}
      addToProject={vi.fn()} />
    </ProjectContext.Provider>
  }
  render(<Sidebar />)
  const simulation = screen.getByRole('list', { name: '仿真工站' })
  expect(within(simulation).getByText('场景一')).toBeTruthy()
  fireEvent.click(within(simulation).getByRole('button', { name: '3D 场景 场景一 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除全部未使用的 3D 场景（2）…' }))
  expect(hub.setRemoval).toHaveBeenCalledWith({ kind: 'scenes', row: combined, items: scenes })
})

it('deletes every engineering kind in the selected project only', async () => {
  const calls: string[] = []
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') calls.push(url)
    return json(url.includes('/assemblies?') ? { items: [{ id: 'design1', revision: 4, name: '', count: 1 }] } : { ok: true })
  }))
  for (const kind of ['hmi', 'plc', 'sim', 'pid', 'timing', 'sequence', 'cam', 'motion'] as const) await deleteItem(combined, item(kind, 'x1'))
  await deleteItem(combined, item('design', 'design1'))
  expect(calls.length).toBe(9)
  for (const url of calls) expect(url).toContain('workspaceId=' + combined.id)
  await expect(deleteItem(combined, item('docs', 'docs', { directory: 'docs' }))).rejects.toThrow()
  expect(calls.length).toBe(9)
})
