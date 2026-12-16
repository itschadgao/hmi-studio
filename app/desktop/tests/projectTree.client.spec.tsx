// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { fireEvent, render, screen, cleanup, within, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { groupProjects, projectKey, sourceItems, type Item } from '../src/projectTree.ts'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import { ProjectHome } from '../src/workbench/components/ProjectHome.tsx'
import { ProjectInventory } from '../src/ProjectInventory.tsx'
import type { ProjectRow } from '../src/projectCatalog.ts'

vi.mock('../pm-module/components/project-tools.js', () => ({
  default: (props: { groupPath: string }) => <span>项目保存到 {props.groupPath}</span>,
}))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const groups = [
  { id: 'a', name: '工厂', path: 'E:/工厂' },
  { id: 'b', name: '二厂', path: 'E:/工厂/二厂/' },
]
const plain = (id: string, path: string): ProjectRow => ({ id, name: '包装线', path, available: true })
const active = plain('A', 'E:/工厂/包装线')
const rows = [active, plain('B', 'e:\\工厂\\二厂\\包装线'), plain('C', 'E:/工厂区/包装线')]
const tree = groupProjects({ groups, assignments: {} }, rows)

it('uses the nearest actual parent and keeps equally named projects separate', () => {
  expect(tree.map(g => g.projects.map(p => p.id))).toEqual([['C'], ['A'], ['B']])
  const assigned = groupProjects({ groups, assignments: { [projectKey(active)]: 'b' } }, rows)
  expect(assigned[2]?.projects.map(p => p.id)).toEqual(['A', 'B'])
  expect(active.path).toBe('E:/工厂/包装线')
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
  { id: '2', kind: 'sim', name: '取放', detail: '步序', location: '项目目录' },
  ...sourceItems(active, ['app', 'scripts']),
]

function fixture() {
  return { inventory: { items, errors: [], simulations: [], linked: [] }, tree: { owner: tree[1], selected: tree[1], groups: tree },
    onItem: vi.fn(), create: vi.fn(), row: active, page: 'templates', data: { projects: [] } } as unknown as Management
}

it('opens real project entries from the overview even when IDs overlap between types', () => {
  const hub = fixture()
  render(<ProjectInventory hub={hub} />)
  const filters = within(screen.getByRole('group', { name: '按工程类型筛选' }))
  for (const name of ['HMI 工程', 'PLC 工程', '3D 仿真', '软件工程', '脚本工程']) {
    fireEvent.click(filters.getByRole('button', { name: new RegExp(name) }))
    const item = items[['HMI 工程', 'PLC 工程', '3D 仿真', '软件工程', '脚本工程'].indexOf(name)]!
    fireEvent.click(screen.getByText(item.name))
    expect(hub.onItem).toHaveBeenLastCalledWith(item)
  }
})

it('has one creation page with native actions and passes the group folder to the project wizard', async () => {
  const hub = fixture()
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  expect(await screen.findByText('项目保存到 E:/工厂')).toBeTruthy()
  expect(screen.queryByText('软件模板')).toBeNull()
  expect(screen.queryByText('工程模板')).toBeNull()
  for (const [name, kind] of [['触摸屏工程', 'hmi'], ['PLC 工程', 'plc']]) {
    fireEvent.click(screen.getByRole('button', { name, exact: true }))
    expect(hub.create).toHaveBeenCalledWith(kind)
  }
  expect(screen.queryByRole('button', { name: '仿真工程' })).toBeNull()
})

it('targets the selected automation project and keeps standalone simulation separate from support and folder projects', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: true, products: ['plc'] })))
  const hub = fixture()
  hub.startEngineering = vi.fn()
  hub.tree.selected = { ...tree[1]!, projects: [
    active, { ...plain('S','S'), supportId:'S', projectOnly:true }, { ...plain('P','P'), projectOnly:true },
    { ...plain('D','D'), available:false },
  ] }
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  const add = within(screen.getByRole('group', { name: '添加到「' + active.name + '」' }))
  for (const label of ['3D 仿真', 'PID 调参', '凸轮曲线', '运动规划', '时序图', '步序']) expect(add.getByRole('button', { name: label })).toBeTruthy()
  fireEvent.click(add.getByRole('button', { name: 'PID 调参' }))
  expect(within(screen.getByRole('group', { name: '调试类型' })).getByRole('button', { name: 'PID 调参' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '调试与仿真' }))
  const target = screen.getByRole('combobox', { name: '所属项目' }) as HTMLSelectElement
  expect(Array.from(target.options, o => o.value)).toEqual([active.id,'new'])
  await waitFor(() => expect((screen.getByRole('button', { name: '新建 3D 仿真' }) as HTMLButtonElement).disabled).toBe(false))
  for (const [label, kind] of [['3D 仿真','sim'], ['PID 调参','pid'], ['步序','sequence'], ['时序图','timing'], ['运动规划','motion'], ['凸轮曲线','cam']] as const) {
    const pick = within(screen.getByRole('group', { name: '调试类型' }))
    fireEvent.click(pick.getByRole('button',{ name: label, exact: true }))
    fireEvent.click(screen.getByRole('button',{name: new RegExp('^新建 *' + label + '$')}))
    expect(hub.startEngineering).toHaveBeenLastCalledWith(kind, { row: active }, kind === 'motion' ? 'point' : undefined)
  }
  fireEvent.click(screen.getByRole('button',{ name:/^3D 仿真/ }))
  fireEvent.click(screen.getByRole('radio', { name: '从空白装配开始' }))
  fireEvent.click(screen.getByRole('button', { name: '开始 3D 搭建' }))
  expect(hub.startEngineering).toHaveBeenLastCalledWith('design', { row: active }, undefined)
  fireEvent.change(target,{ target:{ value:'new' } })
  const next = screen.getByRole('button',{ name:'创建项目并继续' }) as HTMLButtonElement
  expect(next.disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: '独立项目名称' }), { target:{ value:' 测试线 ' } })
  fireEvent.click(next)
  expect(hub.startEngineering).toHaveBeenLastCalledWith('design', { name:'测试线',parent:'E:/工厂' }, undefined)
})

it('offers direct project motion with an empty inventory and opens both non-file starts from the wizard', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: true, products: ['hmi'] })))
  const hub = fixture()
  hub.inventory = { ...hub.inventory, items: [] }
  hub.openMotion = vi.fn()
  hub.startEngineering = vi.fn()
  const projectHome = (page: 'overview' | 'templates') => <ProjectContext.Provider value={{ ...hub, page }}>
    <ProjectHome workspaceName={active.name} projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>
  const view = render(projectHome('overview'))
  fireEvent.click(screen.getByRole('button', { name: '运动与仿真', expanded: false }))
  const projectTools = within(screen.getByRole('list', { name: '运动与仿真' }))
  fireEvent.click(projectTools.getByRole('button', { name: '运动规划' }))
  expect(hub.openMotion).toHaveBeenCalledOnce()

  view.rerender(projectHome('templates'))
  fireEvent.click(screen.getByRole('button', { name: '调试与仿真' }))
  const choices = within(screen.getByRole('group', { name: '调试类型' }))
  fireEvent.click(choices.getByRole('button', { name: '运动规划' }))
  const starts = within(screen.getByRole('group', { name: '运动规划起点' }))
  expect((starts.getByRole('radio', { name: '点到点' }) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('button', { name: '新建运动规划' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(starts.getByRole('radio', { name: '平面轨迹' }))
  fireEvent.click(screen.getByRole('button', { name: '打开平面轨迹' }))
  expect(hub.startEngineering).toHaveBeenLastCalledWith('motion', { row: active }, 'path')

  fireEvent.change(screen.getByRole('combobox', { name: '所属项目' }), { target: { value: 'new' } })
  fireEvent.change(screen.getByRole('textbox', { name: '独立项目名称' }), { target: { value: ' 协同项目 ' } })
  fireEvent.click(starts.getByRole('radio', { name: '多轴协同' }))
  fireEvent.click(screen.getByRole('button', { name: '创建项目并继续' }))
  expect(hub.startEngineering).toHaveBeenLastCalledWith('motion', { name: '协同项目', parent: 'E:/工厂' }, 'axes')
  await screen.findByRole('radio', { name: '多轴协同', checked: true })
})
