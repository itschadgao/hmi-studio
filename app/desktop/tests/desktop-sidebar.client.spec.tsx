// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopSidebar, useDesktopSidebar } from '../src/DesktopSidebar.tsx'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import type { ProjectPage } from '../src/projectCatalog.ts'
import type { Item } from '../src/projectTree.ts'
import { localWorkspace } from '../src/workbench/api/hmiApi.ts'

const second = { id: 'site', name: '灌装工位', path: 'D:/site', available: true }
const preferenceKey = 'hmi-studio:desktop-sidebar-collapsed'
const button = (name: string) => screen.getByRole('button', { name, exact: true })
const narrow = () => screen.getByRole('complementary', { name: '导航' }).hasAttribute('data-collapsed')
const resize = (width: number) => {
  vi.stubGlobal('innerWidth', width)
  act(() => window.dispatchEvent(new Event('resize')))
}

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function fixture(workspaces = [localWorkspace, second], current = localWorkspace) {
  const workspaceAction = vi.fn(), projectPage = vi.fn(), addToProject = vi.fn()
  const selectModule = vi.fn(), goHome = vi.fn(), addWorkspace = vi.fn(), selectWorkspace = vi.fn()
  function Sidebar({ editing = false, activePage }: { editing?: boolean; activePage?: ProjectPage }) {
    return <DesktopSidebar sidebar={useDesktopSidebar()} view={editing ? 'projects' : 'tools'} editing={editing}
      workspaces={workspaces} current={current} activePage={activePage} busy={false} dragWindow={vi.fn()}
      goHome={goHome} selectModule={selectModule} settings={vi.fn()} selectWorkspace={selectWorkspace}
      addWorkspace={addWorkspace} workspaceAction={workspaceAction} addToProject={addToProject} projectPage={projectPage} />
  }
  return { Sidebar, goHome, selectModule, addWorkspace, selectWorkspace, workspaceAction, projectPage, addToProject }
}

it('keeps the workspace, project, and first engineering item selectable with long names', () => {
  resize(1440)
  const row = { ...second, name: 'PackagingLineAutomation20261214'.repeat(4) }
  const group = { id: 'plant', name: '灌装与分拣生产工作区'.repeat(6), path: 'D:/plant', projects: [row] }
  const child: Item = { kind: 'hmi', id: 'screen', name: 'Screen0482PanelControl'.repeat(5), detail: '触摸屏', location: '项目目录' }
  const onItem = vi.fn()
  const hub = { tree: { groups: [group], selected: group }, inventory: { items: [child] }, activeItem: child, onItem } as unknown as Management
  const groupView = { ...hub, tree: { ...hub.tree, browsing: true } }
  const { Sidebar, selectWorkspace } = fixture([row], row)
  const view = render(<ProjectContext.Provider value={groupView}><Sidebar editing activePage="group" /></ProjectContext.Provider>)
  const groupButton = screen.getByRole('button', { name: new RegExp('^' + group.name + '\\s*1$') })
  const project = button(row.name)
  expect(groupButton.getAttribute('aria-current')).toBe('page')
  expect(project.closest('ul')).toBe(groupButton.parentElement?.nextElementSibling)
  expect(button(group.name + ' 工作区操作')).toBeTruthy()
  expect(button(row.name + ' 更多操作')).toBeTruthy()
  fireEvent.click(project)
  expect(selectWorkspace).toHaveBeenCalledWith(row)
  view.rerender(<ProjectContext.Provider value={hub}><Sidebar editing activePage="overview" /></ProjectContext.Provider>)
  const childList = screen.getByRole('list', { name: row.name + ' 的工程' })
  const childButton = within(childList).getByRole('button', { name: child.name })
  expect(project.parentElement?.nextElementSibling).toBe(childList)
  expect(childButton.getAttribute('aria-current')).toBe('page')
  fireEvent.click(childButton)
  expect(onItem).toHaveBeenCalledWith(child)
  fireEvent.click(button('收起工程 ' + row.name))
  expect(screen.queryByRole('button', { name: child.name })).toBeNull()
  expect(button(row.name + ' 更多操作')).toBeTruthy()
})

it('marks only the tool while a project file stays open behind it', () => {
  resize(1440)
  const group = { id: 'plant', name: '工厂', path: 'D:/plant', projects: [second] }
  const child: Item = { kind: 'plc', id: 'p1', name: '分拣线PLC', detail: '', location: '' }
  const hub = { tree: { groups: [group], selected: group }, inventory: { items: [child] }, activeItem: child, onItem: vi.fn() } as unknown as Management
  const { Sidebar } = fixture([second], second)
  const view = render(<ProjectContext.Provider value={hub}><Sidebar /></ProjectContext.Provider>)
  const marked = () => screen.getAllByRole('button').filter(item => item.getAttribute('aria-current')).map(item => item.textContent)
  expect(marked()).toEqual(['常用工具'])
  view.rerender(<ProjectContext.Provider value={hub}><Sidebar editing /></ProjectContext.Provider>)
  expect(marked()).toContain(button(child.name).textContent)
})

it('persists a manual fold and keeps the active module named in the icon rail', () => {
  resize(1440)
  const { Sidebar } = fixture()
  const first = render(<Sidebar />)
  expect(narrow()).toBe(false)
  fireEvent.click(button('收起侧栏'))
  expect(narrow()).toBe(true)
  expect(screen.queryByRole('button', { name: /逻辑|时序图|运动规划|PID 调参|凸轮曲线/ })).toBeNull()
  expect(button('常用工具').getAttribute('aria-current')).toBe('page')
  expect(localStorage.getItem(preferenceKey)).toBe('true')
  first.unmount()
  render(<Sidebar />)
  expect(narrow()).toBe(true)
  fireEvent.click(button('展开侧栏'))
  expect(narrow()).toBe(false)
  expect(localStorage.getItem(preferenceKey)).toBe('false')
})

it('automatically folds at 1099 pixels and restores either saved preference when widened', () => {
  resize(1100)
  const { Sidebar } = fixture()
  render(<Sidebar />)
  expect(narrow()).toBe(false)
  resize(1099)
  expect(narrow()).toBe(true)
  expect(localStorage.getItem(preferenceKey)).toBeNull()
  resize(1100)
  expect(narrow()).toBe(false)
  fireEvent.click(button('收起侧栏'))
  resize(900)
  resize(1440)
  expect(narrow()).toBe(true)
  expect(localStorage.getItem(preferenceKey)).toBe('true')
})

it('preserves the project tree and manual folding across editor navigation', async () => {
  resize(1440)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const { Sidebar, goHome, selectModule, addWorkspace, selectWorkspace } = fixture()
  const rendered = render(<Sidebar />)
  rendered.rerender(<Sidebar editing />)
  expect(narrow()).toBe(false)
  expect(button('灌装工位')).toBeTruthy()
  resize(1099)
  expect(narrow()).toBe(true)
  resize(1100)
  expect(narrow()).toBe(false)
  fireEvent.click(button('收起侧栏'))
  expect(narrow()).toBe(true)
  fireEvent.click(button('画面工坊 · 工程主页'))
  expect(goHome).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: '工站' })).toBeNull()
  fireEvent.click(button('常用工具'))
  expect(selectModule).toHaveBeenCalledWith('tools')
  fireEvent.click(button('工作区列表'))
  let menu = await screen.findByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: '灌装工位' }))
  expect(selectWorkspace).toHaveBeenCalledWith(second)
  fireEvent.click(button('添加工作区'))
  menu = await screen.findByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: '新建工作区…' }))
  expect(addWorkspace).toHaveBeenCalledWith('new')
  rendered.rerender(<Sidebar />)
  expect(narrow()).toBe(true)
  rendered.rerender(<Sidebar editing />)
  expect(narrow()).toBe(true)
  fireEvent.click(button('展开侧栏'))
  rendered.rerender(<Sidebar />)
  expect(narrow()).toBe(false)
  expect(localStorage.getItem(preferenceKey)).toBe('false')
  expect(within(screen.getByRole('navigation', { name: '功能' })).queryByRole('button', { name: '工站' })).toBeNull()
})

it('finds a workspace by path and adds engineering to the selected row from its menu', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  resize(1440)
  const { Sidebar, workspaceAction, projectPage, addToProject } = fixture()
  render(<Sidebar />)
  const search = screen.getByRole('searchbox', { name: '搜索工作区' })
  fireEvent.change(search, { target: { value: 'SITE' } })
  expect(button('灌装工位')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '本机工作区' })).toBeNull()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(button('本机工作区')).toBeTruthy()
  for (const [name, id] of [['打开工程文件夹', 'deliverables'], ['项目资料', 'folders'], ['从本机导入…', 'import'], ['复制项目…', 'copy'], ['移除项目…', 'detach']]) {
    fireEvent.click(button('灌装工位 更多操作'))
    const menu = within(await screen.findByRole('menu'))
    for (const old of [/文件分析/, /Git/, /提示词/, /协作/, /交接记录/, /摘要/]) expect(menu.queryByRole('menuitem', { name: old })).toBeNull()
    fireEvent.click(menu.getByRole('menuitem', { name }))
    expect(workspaceAction).toHaveBeenLastCalledWith(id, second)
  }
  for (const [name, kind] of [['触摸屏工程', 'hmi'], ['PLC 工程', 'plc'], ['导入原厂画面', 'import'], ['PID 调参', 'pid'], ['工站', 'sim']]) {
    fireEvent.click(button('灌装工位 更多操作'))
    fireEvent.click(await screen.findByRole('menuitem', { name: '添加工程' }))
    fireEvent.click(await screen.findByRole('menuitem', { name }))
    expect(addToProject).toHaveBeenLastCalledWith(kind, second)
  }
  expect(workspaceAction).toHaveBeenCalledTimes(5)
  resize(940)
  fireEvent.click(button('工作区列表'))
  expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: /软件模板|新建项目/ })).toBeNull()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.click(button('添加工作区'))
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '新建项目…' }))
  expect(projectPage).toHaveBeenCalledWith('templates')
})

it('adds engineering to the current project from the icon rail', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  resize(940)
  const { Sidebar, addToProject } = fixture([second], second)
  const group = { id: 'local', name: '本机工作区', path: '', projects: [second] }
  const hub = { row: second, tree: { groups: [group], selected: group }, inventory: { items: [] } } as unknown as Management
  const view = render(<ProjectContext.Provider value={hub}><Sidebar /></ProjectContext.Provider>)
  fireEvent.click(button('工作区列表'))
  fireEvent.click(await screen.findByRole('menuitem', { name: '添加工程到「灌装工位」' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '逻辑' }))
  expect(addToProject).toHaveBeenCalledWith('sequence', second)
  view.rerender(<ProjectContext.Provider value={{ ...hub, tree: { ...hub.tree, browsing: true } } as Management}><Sidebar /></ProjectContext.Provider>)
  fireEvent.click(button('工作区列表'))
  await screen.findByRole('menu')
  expect(screen.queryByRole('menuitem', { name: /添加工程/ })).toBeNull()
})

it('hangs numbered stations under the simulation beside HMI and PLC, collects tools and leaves scenes out', () => {
  resize(1440)
  const make = (kind: Item['kind'], id: string, name: string, parts?: Item['parts']): Item => ({ kind, id, name, detail: '', location: '', ...(parts && { parts }) })
  const design = make('design', 'd1', '分拣线外形'), spare = make('sequence', 's9', '主逻辑'), loose = make('design', 'd9', '旧外形')
  const pid = make('pid', 'x', '温控回路')
  const screenItem = make('hmi', 'h', '操作画面'), plc = make('plc', 'p', '主控')
  const items = [screenItem, plc, make('sim', 'a', '分拣站', { sequence: '', design: 'd1' }), design, spare, loose, pid]
  const group = { id: 'plant', name: '工厂', path: 'D:/plant', projects: [second] }
  const onItem = vi.fn()
  const hub = { tree: { groups: [group], selected: group }, inventory: { items }, activeItem: null, onItem } as unknown as Management
  const { Sidebar } = fixture([second], second)
  const view = render(<ProjectContext.Provider value={hub}><Sidebar editing /></ProjectContext.Provider>)
  expect(screen.queryByRole('button', { name: design.name })).toBeNull()
  const stations = () => within(screen.getByRole('list', { name: '仿真工站' })).getAllByRole('listitem').map(row => row.textContent)
  expect(within(screen.getByRole('list', { name: 'HMI工程' })).getByRole('button', { name: screenItem.name })).toBeTruthy()
  expect(within(screen.getByRole('list', { name: 'PLC工程' })).getByRole('button', { name: plc.name })).toBeTruthy()
  // The logic hangs under its PLC project.
  expect(within(screen.getByRole('list', { name: '主控 的逻辑' })).getByRole('button', { name: spare.name })).toBeTruthy()
  fireEvent.click(button('PLC'))
  expect(screen.queryByRole('button', { name: plc.name })).toBeNull()
  expect(screen.getByRole('button', { name: '仿真' })).toBeTruthy()
  expect(stations()).toEqual(['1分拣站'])
  // Calculation files stay folded until asked for.
  expect(screen.queryByRole('button', { name: pid.name })).toBeNull()
  fireEvent.click(button('计算工具（1）'))
  expect(screen.getByRole('button', { name: pid.name })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '展开 分拣站' })).toBeNull()
  expect(screen.queryByRole('button', { name: spare.name })).toBeNull()
  // Scenes are chosen in a station, used or not.
  expect(screen.queryByRole('button', { name: loose.name })).toBeNull()
  expect(screen.queryByText(/3D 场景/)).toBeNull()
  // An open scene marks its station.
  const next = { ...hub, activeItem: design, inventory: { items: [...items, make('sim', 'b', '码垛站')] } } as unknown as Management
  view.rerender(<ProjectContext.Provider value={next}><Sidebar editing /></ProjectContext.Provider>)
  expect(screen.queryByRole('button', { name: design.name })).toBeNull()
  expect(screen.getByRole('button', { name: '分拣站' }).getAttribute('aria-current')).toBe('page')
  expect(stations()).toEqual(['1分拣站', '2码垛站'])
  fireEvent.click(button('收起 仿真'))
  expect(screen.queryByRole('button', { name: '分拣站' })).toBeNull()
})

it('assigns logic to one of several PLC projects and starts new logic from a PLC project', async () => {
  resize(1440)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const make = (kind: Item['kind'], id: string, name: string, plc?: string): Item => ({ kind, id, name, detail: '', location: '', ...(plc !== undefined && { plc }) })
  const items = [make('plc', 'p1', '主控'), make('plc', 'p2', '包装'), make('sequence', 's1', '上料', 'p2'), make('sequence', 's2', '待定', '')]
  const group = { id: 'plant', name: '工厂', path: 'D:/plant', projects: [second] }
  const refresh = vi.fn()
  const hub = { tree: { groups: [group], selected: group }, inventory: { items, refresh }, activeItem: null, onItem: vi.fn(), setError: vi.fn() } as unknown as Management
  const { Sidebar, addToProject } = fixture([second], second)
  render(<ProjectContext.Provider value={hub}><Sidebar editing /></ProjectContext.Provider>)
  expect(within(screen.getByRole('list', { name: '包装 的逻辑' })).getAllByRole('listitem').map(row => row.textContent)).toEqual(['上料'])
  expect(screen.queryByRole('list', { name: '主控 的逻辑' })).toBeNull()
  const calls = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', calls)
  fireEvent.contextMenu(screen.getByRole('button', { name: '待定' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '归入 PLC 工程' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '主控' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(calls.mock.calls[0]![0]).toContain('/plc/sequences/s2/project')
  expect(JSON.parse(String(calls.mock.calls[0]![1]!.body))).toEqual({ plcId: 'p1' })
  fireEvent.contextMenu(screen.getByRole('button', { name: '包装' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '新建逻辑…' }))
  expect(addToProject).toHaveBeenCalledWith('sequence', second, 'p2')
})
