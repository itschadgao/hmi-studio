// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { fireEvent, render, renderHook, screen, cleanup, within, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { recordOpened, sameNameFolder, sourceItems, useProjectOrder, type Item } from '../src/projectTree.ts'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import { ProjectHome } from '../src/workbench/components/ProjectHome.tsx'
import { ProjectInventory } from '../src/ProjectInventory.tsx'
import type { ProjectRow } from '../src/projectCatalog.ts'

vi.mock('../pm-module/components/project-tools.js', () => ({
  default: (props: { groupPath?: string }) => <span>项目向导{props.groupPath}</span>,
}))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const plain = (id: string, path: string): ProjectRow => ({ id, name: '包装线', path, available: true })
const active = plain('A', 'E:/工厂/包装线')
const rows = [active, plain('B', 'e:\\工厂\\二厂\\包装线'), plain('C', 'E:/工厂区/包装线')]

it('tells equally named projects apart by their folder', () => {
  expect(rows.map(row => sameNameFolder(row, rows))).toEqual(['工厂', '二厂', '工厂区'])
  expect(sameNameFolder(active, [active])).toBe('')
})

it('puts recently opened projects first and keeps the order while the window is open', () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) })
  recordOpened(rows[1]!)
  const { result, rerender } = renderHook(() => useProjectOrder(rows))
  expect(result.current.map(row => row.id)).toEqual(['B', 'A', 'C'])
  saved.clear()
  recordOpened(rows[2]!)
  rerender()
  expect(result.current.map(row => row.id)).toEqual(['B', 'A', 'C'])
})

it('keeps controller native files distinct from PLC editor projects and marks missing sources', () => {
  const items = sourceItems({ ...active, project: { path: 'E:/工厂/包装线', error: '', handoff_count: 0,
    config: { name: '包装线', goal: '', created: '', components: ['desktop_app', 'plc', 'script'] } } },
    ['docs', 'app', 'plc'])
  expect(items.filter(item => item.kind === 'plc')).toHaveLength(0)
  expect(items.find(item => item.name === '脚本工具')?.missing).toBe(true)
  expect(items.find(item => item.kind === 'software')?.directory).toBe('app')
  expect(items.find(item => item.id === 'plc')?.kind).toBe('docs')
})

it('shows the selected SMART language on the project home and keeps the PLC folder distinct from an editor project', () => {
  const project = { path:'E:/工厂/SMART', error:'', handoff_count:0, config:{
    name:'SMART 包装线', goal:'测试', created:'', components:['plc'],
    plc:{platform:'s7_200_smart', language:'lad', controller:'SR20'},
  } }
  const row = {...active, project, projectOnly:true}
  const sources = sourceItems(row, ['plc'])
  const label = '西门子 S7-200 SMART · 梯形图（LAD） · SR20'
  expect(sources).toMatchObject([{id:'plc', kind:'docs', detail:label}])
  const hub = { ...fixture(), page:'overview', row, project, projectOnly:true,
    inventory: { ...fixture().inventory, items:sources } } as Management
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  expect(screen.getAllByText(label).length).toBeGreaterThan(0)
  expect(screen.queryByText(/S7_200_SMART|TIA Portal|SCL/)).toBeNull()
  expect(screen.queryByRole('button', { name: '运动规划' })).toBeNull()
})

const items: Item[] = [
  { id: '1', kind: 'hmi', name: '操作屏', detail: 'MCGS', location: '画面编辑器' },
  { id: '1', kind: 'plc', name: '主控', detail: '博途', location: 'PLC 编辑器' },
  { id: '2', kind: 'sim', name: '取放', detail: '逻辑', location: '项目目录' },
  ...sourceItems(active, ['app', 'scripts']),
]

function fixture() {
  return { inventory: { items, errors: [], simulations: [], linked: [] }, tree: { localHidden: false, localInactive: false },
    onItem: vi.fn(), create: vi.fn(), row: active, page: 'templates', data: { projects: [] } } as unknown as Management
}

it('opens real project entries from the overview even when IDs overlap between types', () => {
  const hub = fixture()
  render(<ProjectInventory hub={hub} />)
  const filters = within(screen.getByRole('group', { name: '按工程类型筛选' }))
  for (const name of ['HMI 工程', 'PLC 工程', '工站', '软件工程', '脚本工程']) {
    fireEvent.click(filters.getByRole('button', { name: new RegExp(name) }))
    const item = items[['HMI 工程', 'PLC 工程', '工站', '软件工程', '脚本工程'].indexOf(name)]!
    fireEvent.click(screen.getByText(item.name))
    expect(hub.onItem).toHaveBeenLastCalledWith(item)
  }
})

it('creates projects only and lets the project wizard ask for the folder', async () => {
  const hub = fixture()
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: '其他模板' }))
  expect(await screen.findByText('项目向导')).toBeTruthy()
  expect(screen.queryByText('软件模板')).toBeNull()
  expect(screen.queryByText('工程模板')).toBeNull()
  for (const name of ['触摸屏工程', 'PLC 工程', '导入原厂画面', '调试与仿真', '工站', 'PID 调参', '运动规划']) {
    expect(screen.queryByRole('button', { name })).toBeNull()
  }
})

it('creates a blank project in the folder used last time after a name is given', () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'hmi-studio:project-location' ? 'E:/工厂' : null, setItem: vi.fn(), removeItem: vi.fn() })
  const hub = fixture()
  hub.createProject = vi.fn()
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: '空白项目' }))
  const submit = screen.getByRole('button', { name: '创建并打开' })
  fireEvent.click(submit)
  expect(screen.getByRole('alert').textContent).toBe('请填写项目名称。')
  expect(hub.createProject).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: '项目名称' }), { target: { value: ' 测试线 ' } })
  fireEvent.click(submit)
  expect(hub.createProject).toHaveBeenCalledWith('测试线', 'E:/工厂', {})
  const name = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: '项目名称' }), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'HMI 项目' }))
  expect(screen.queryByRole('textbox', { name: 'CPU' })).toBeNull()
  name('包装机')
  fireEvent.click(screen.getByRole('button', { name: '创建并打开' }))
  expect(hub.createProject).toHaveBeenLastCalledWith('包装机', 'E:/工厂', { hmi: { platform: 'mcgs', screen: { width: 800, height: 480 } } })
  fireEvent.click(screen.getByRole('button', { name: 'PLC 项目' }))
  name('泵站')
  fireEvent.change(screen.getByRole('textbox', { name: 'CPU' }), { target: { value: ' ST40 ' } })
  fireEvent.click(screen.getByRole('button', { name: '创建并打开' }))
  expect(hub.createProject).toHaveBeenLastCalledWith('泵站', 'E:/工厂', { plc: { platform: 'tia', cpu: 'ST40' } })
})

it('shows motion and simulation pages once the project has such files', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: true, products: ['hmi'] })))
  const hub = fixture()
  hub.inventory = { ...hub.inventory, items: [] }
  hub.openMotion = vi.fn()
  const projectHome = (page: 'overview' | 'templates') => <ProjectContext.Provider value={{ ...hub, page }}>
    <ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>
  const view = render(projectHome('overview'))
  const manage = async () => {
    fireEvent.click(screen.getByRole('button', { name: '管理工程' }))
    await screen.findByRole('menu')
    return screen.getAllByRole('menuitem').map(item => item.textContent)
  }
  const close = () => fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(await manage()).toEqual(['画面工程'])
  close()
  hub.inventory = { ...hub.inventory, items: [{ kind: 'sim', id: 's', name: '检测台', detail: '', location: '' }] }
  view.rerender(projectHome('overview'))
  expect(await manage()).toEqual(['画面工程', '仿真'])
  close()
  hub.inventory = { ...hub.inventory, items: [{ kind: 'motion', id: 'm', name: '取放', detail: '', location: '' }] }
  view.rerender(projectHome('overview'))
  expect(await manage()).toEqual(['画面工程', '运动规划'])
  fireEvent.click(screen.getByRole('menuitem', { name: '运动规划' }))
  expect(hub.openMotion).toHaveBeenCalledOnce()
})
