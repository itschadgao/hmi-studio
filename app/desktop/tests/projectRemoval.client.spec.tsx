// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { projectRemoval, projectRows, recycleFolder, unregisterProject, type Customer, type ProjectRow } from '../src/projectCatalog.ts'
import { deleteItem, groupProjects, projectKey, useGroups, type Item } from '../src/projectTree.ts'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import { GroupProjects, ProjectInventory, RemoveRegistration } from '../src/ProjectInventory.tsx'
import { DesktopSidebar, useDesktopSidebar } from '../src/DesktopSidebar.tsx'
import { localWorkspace } from '../src/workbench/api/hmiApi.ts'

const group = { id: 'g1', name: '东区', path: 'D:/东区' }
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
const groups = groupProjects({ groups: [group], assignments: {} }, rows)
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

it('removes a chosen group without switching away from another, and clears only the removed project keys', async () => {
  const keys = [projectKey(combined), combined.id]
  const index = { groups: [group], assignments: Object.fromEntries(keys.map(key => [key, group.id])) }
  const actions: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') { actions.push(url); return json({ groups: [], assignments: {} }) }
    if (init.method === 'POST') actions.push(JSON.parse(String(init.body)).project)
    return json(index)
  }))
  const onError = vi.fn()
  const { result } = renderHook(() => useGroups(rows, localWorkspace, onError))
  await waitFor(() => expect(result.current.groups.length).toBe(2))
  await act(() => result.current.forgetAssignments(combined))
  await act(() => result.current.detach(group))
  expect(actions).toEqual([...keys, '/api/hmi/project-tree/folders/g1'])
  expect(result.current.selected.id).toBe('local')
  expect(result.current.browsing).toBe(false)
  expect(result.current.selected.projects).toEqual(rows)
  expect(result.current.localHidden).toBe(false)
})

it('keeps ungrouped and manually assigned projects visible while removing the local store from the tree', () => {
  const grouped = groupProjects({ groups: [group], assignments: { [projectKey(combined)]: 'local' } }, rows, true)
  expect(grouped.map(g => [g.name, g.projects.map(row => row.id)])).toEqual([
    [group.name, [plain.id]], ['未分组项目', [combined.id, pmOnly.id]],
  ])
  expect(groupProjects({ groups: [], assignments: {} }, [localWorkspace], true)).toEqual([])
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

it('can remove and restore the built-in group across sessions without deleting any registration', async () => {
  const { prefs, fetch } = mockPreferences()
  const onError = vi.fn()
  const mount = () => renderHook(() => useGroups([localWorkspace], localWorkspace, onError))
  const first = mount()
  await act(() => first.result.current.detach(groups[0]!))
  expect(first.result.current.groups).toEqual([])
  expect(first.result.current.browsing).toBe(true)
  expect(first.result.current.selected.projects).toEqual([])
  expect(prefs.size).toBe(1)
  first.unmount()
  const next = mount()
  await act(async () => { await next.result.current.reload() })
  expect(next.result.current.localInactive).toBe(true)
  act(() => next.result.current.restoreLocal())
  expect(next.result.current.groups[0]?.projects).toEqual([localWorkspace])
  expect(next.result.current.localInactive).toBe(false)
  expect(prefs.size).toBe(0)
  expect(onError).not.toHaveBeenCalled()
  for (const call of fetch.mock.calls as unknown as [string, RequestInit][]) {
    expect(call[0]).toBe('/api/hmi/project-tree')
    expect(call[1].method).toBe('GET')
  }
})

it('keeps another active project open and restores from both sidebar layouts', async () => {
  mockPreferences()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerWidth', 1400)
  const onError = vi.fn()
  const {result} = renderHook(() => useGroups(rows, combined, onError))
  await act(() => result.current.detach(groups[0]!))
  expect(result.current.browsing).toBe(false)
  expect(result.current.owner.projects).toContain(combined)
  const restore = vi.fn()
  const hub = { ...hubFixture(), tree: { ...result.current, restoreLocal: restore } }
  function Sidebar({compact}: {compact:boolean}) {
    return <ProjectContext.Provider value={hub}><DesktopSidebar sidebar={{ ...useDesktopSidebar(), collapsed:compact }} view="projects"
      editing={false} workspaces={rows} current={combined} busy={false} dragWindow={vi.fn()} goHome={vi.fn()}
      selectModule={vi.fn()} settings={vi.fn()} selectWorkspace={vi.fn()} addWorkspace={vi.fn()} workspaceAction={vi.fn()} />
    </ProjectContext.Provider>
  }
  const view = render(<Sidebar compact={false} />)
  expect(screen.queryByText('本机项目')).toBeNull()
  expect(screen.queryByText('本机工作区')).toBeNull()
  expect(screen.getByText('未分组项目')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name:'添加工作区' }))
  fireEvent.click(await screen.findByRole('menuitem', { name:'恢复本机工作区' }))
  view.rerender(<Sidebar compact />)
  fireEvent.click(screen.getByRole('button', { name:'工作区列表' }))
  fireEvent.click(await screen.findByRole('menuitem', { name:'恢复本机工作区' }))
  expect(restore).toHaveBeenCalledTimes(2)
})

it('explains the reversible local removal and does not show a delete-project action', () => {
  const cancel = vi.fn(), confirm = vi.fn()
  render(<RemoveRegistration target={{ kind:'group', group:groups[0]! }} cancel={cancel} confirm={confirm} />)
  expect(screen.getByText(/恢复本机工作区/)).toBeTruthy()
  expect(screen.getByText(/全部保留/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name:'取消' }))
  expect(cancel).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

const contents = { blocked: '', files: 1234, bytes: 5 * 1024 * 1024, tickets: false, entries: ['.hmi-studio\\', '说明.txt'] }

function hubFixture() {
  return { tree: { selected: groups[1], groups, owner: groups[1] }, row: combined, busy: false,
    inventory: { items: [], errors: [], pending: [] }, setRemoval: vi.fn() } as unknown as Management
}

it('removes a listed project from its workspace card, even when the folder is offline, and confirms the exact path from the project', () => {
  vi.stubGlobal('fetch', vi.fn(async () => json(contents)))
  const hub = hubFixture()
  const confirm = vi.fn(), cancel = vi.fn()
  const view = render(<GroupProjects hub={hub} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect((screen.getByRole('button', { name: /装配线.*目录不可用/ }) as HTMLButtonElement).disabled).toBe(true)
  expect(hub.setRemoval).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '移除项目 装配线' }))
  expect(hub.setRemoval).toHaveBeenCalledWith({ kind: 'project', row: expect.objectContaining({ id: plain.id }) })
  view.rerender(<ProjectInventory hub={hub} />)
  // The overview lists engineering only. Project commands live in the project menu.
  for (const name of ['添加工程', /从本机导入/, '复制项目', '移除项目']) expect(screen.queryByRole('button', { name })).toBeNull()
  view.rerender(<RemoveRegistration target={{ kind: 'project', row: combined }} cancel={cancel} confirm={confirm} />)
  expect(screen.getByText(customer.path)).toBeTruthy()
  expect(screen.getByText(/全部保留/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(cancel).toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
  view.rerender(<RemoveRegistration target={{ kind: 'group', group }} cancel={cancel} confirm={confirm} />)
  expect(screen.getByText(group.path)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '确认移除' }))
  expect(confirm).toHaveBeenCalledWith(false)
})

it('makes both PM variants and the group accessible from the tree and protects local storage', async () => {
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
  fireEvent.click((await menu('东区 工作区操作')).getByRole('menuitem', { name: '移除工作区…' }))
  expect(hub.setRemoval).toHaveBeenCalledWith({ kind: 'group', group: groups[1] })
  for (const row of [combined, pmOnly] as ProjectRow[]) {
    fireEvent.click((await menu(row.name + ' 更多操作')).getByRole('menuitem', { name: '移除项目…' }))
    expect(action).toHaveBeenLastCalledWith('detach', row)
  }
  const local = await menu('本机项目 更多操作')
  expect(local.queryByRole('menuitem', { name: '移除项目…' })).toBeNull()
  fireEvent.click(local.getByRole('menuitem', { name: '隐藏本机工作区…' }))
  expect(hub.setRemoval).toHaveBeenLastCalledWith({ kind: 'group', group: groups[0] })
  fireEvent.click((await menu('本机工作区 工作区操作')).getByRole('menuitem', { name: '移除工作区…' }))
  expect(hub.setRemoval).toHaveBeenCalledWith({ kind: 'group', group: groups[0] })
})

it('keeps files by default and deletes only after choosing it, with the folder described first', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => json({ ...contents, tickets: true }))
  vi.stubGlobal('fetch', fetch)
  const confirm = vi.fn()
  render(<RemoveRegistration target={{ kind: 'group', group }} rows={rows} cancel={vi.fn()} confirm={confirm} />)
  const remove = screen.getByRole('radio', { name: /同时删除文件/ }) as HTMLInputElement
  expect(remove.disabled).toBe(true)
  await waitFor(() => expect(remove.disabled).toBe(false))
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ kind: 'group', id: 'g1', projectId: '', path: group.path })
  expect(screen.getByText(/1,234 个文件，5\.0 MB/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '删除到回收站' })).toBeNull()
  fireEvent.click(remove)
  expect(screen.getByText(/2 个项目会一起删除：装配线、包装线/)).toBeTruthy()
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
  fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '添加示例项目' }))
  expect(add).toHaveBeenCalledWith('starter')
})

it('names the deleted item and says where its files go', () => {
  const confirm = vi.fn()
  render(<RemoveRegistration target={{ kind: 'item', row: combined, item: item('sim', 'c'.repeat(12)) }} cancel={vi.fn()} confirm={confirm} />)
  expect(screen.getByText(/示例 sim/)).toBeTruthy()
  expect(screen.getByText(/回收文件夹.*3D 场景和关联的 PLC 逻辑会保留/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  expect(confirm).toHaveBeenCalledOnce()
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
