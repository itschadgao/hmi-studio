// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ProjectHome } from '../src/workbench/components/ProjectHome.tsx'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import type { ProjectPage } from '../src/projectCatalog.ts'
import type { Item } from '../src/projectTree.ts'

vi.mock('../pm-module/components/project-tools.js', () => ({
  default: (props: { page: string; path: string }) => <span>{props.page} · {props.path}</span>,
}))

function stubStorage() {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
}
beforeEach(stubStorage)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** File, collaboration and simulation tools start collapsed unless the project already uses them. */
const openGroup = (name: string) => fireEvent.click(screen.getByRole('button', { name, expanded: false }))

/** Pages that manage every file of one kind open from the inventory on the overview. */
const openManage = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: '管理工程' }))
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}

function Example({ name, only = false, simulations, workspaceId = 'workspace', openLinked, addStation, refreshed = vi.fn() }: {
  name: string; only?: boolean; simulations?: Item[]; workspaceId?: string
  openLinked?: Management['openLinked']; addStation?: () => void; refreshed?: () => void
}) {
  const [page, setPage] = useState<ProjectPage | null>('overview')
  const [kind, setKind] = useState<'hmi' | 'plc'>('hmi')
  const project = { path: 'H:/' + name, config: { name, components: ['hmi', 'plc'] }, handoff_count: 1 }
  const hub = { project, projectOnly: only, page, setPage,
    row: { id: workspaceId, name, project, available: simulations !== undefined },
    inventory: simulations && { items: simulations, pending: [], errors: [], loading: false, refresh: refreshed },
    openLinked, addStation,
    data: { projects: [project] }, busy: false, refreshKey: 1, reload: vi.fn() } as unknown as Management
  return <ProjectContext.Provider value={hub}>
    <ProjectHome workspaceName="hmi" loading={false} projects={[]}
      kinds={{ active: kind, onChange: setKind, plcProjects: [{ id: 'p1', name: '主控' }, { id: 'p2', name: '辅机' }] }}
      onDelete={() => {}} onRename={() => {}} onOpen={() => {}} onRevealProject={() => {}} onClone={() => {}}>
      <span>当前工作区的两份点表</span>
    </ProjectHome>
  </ProjectContext.Provider>
}

it('keeps the project identity and the same HMI navigation while selecting individual functions', async () => {
  render(<Example name="一号线" />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  expect(await screen.findByText('overview · H:/一号线')).toBeTruthy()
  expect(nav.queryByRole('button', { name: /规范中心/ })).toBeNull()
  openGroup('Agent 与协作')
  for (const [label, result] of [['规范中心','rules · H:/一号线'],
    ['协作','collaboration · H:/一号线']]) {
    fireEvent.click(nav.getByRole('button', { name: new RegExp('^' + label) }))
    expect(await screen.findByText(result)).toBeTruthy()
    expect(screen.getByRole('heading', { name: '一号线' })).toBeTruthy()
  }
  expect(document.querySelector('iframe')).toBeNull()
})

it('does not expose the previous HMI workspace when a project has no working directory', async () => {
  render(<Example name="未配置" only />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  expect(screen.queryByRole('button', { name: '管理工程' })).toBeNull()
  expect(nav.queryByRole('button', { name: /^工站/ })).toBeNull()
  expect(screen.getByRole('button', { name: '启用画面与 PLC' })).toBeTruthy()
  expect(await screen.findByText('overview · H:/未配置')).toBeTruthy()
})

const workspaceId = 'a'.repeat(32)
const stations = [
  { id: 'a'.repeat(12), name: '上料', hasScene: true }, { id: 'b'.repeat(12), name: '检测', hasScene: false }, { id: 'c'.repeat(12), name: '装箱', hasScene: true },
]
const bound = (vsimId: string) => ({ vsimId, sceneRevision: '', configUpdatedAt: 'x', sequenceId: 'd'.repeat(12), sequenceUpdatedAt: 'x', signals: [] })

it('shows the stations of a line in order, opens one and saves a new order', async () => {
  let order = stations.map(row => row.id).reverse()
  const posted: string[][] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/license/status')) return Response.json({ valid: true, products: ['plc'] })
    const path = url.replace('/api/hmi/plc', '').split('?')[0]
    if (path === '/vsims') return Response.json({ vsims: stations, order })
    if (path === '/line/order') { posted.push(order = JSON.parse(init!.body as string).order); return Response.json({ workspaceId, order }) }
    if (path === '/line') return Response.json({ workspaceId, revision: '0'.repeat(64), warnings: ['检测 过期'], stationWarnings: { [stations[1]!.id]: ['检测 过期'] },
      plan: { periodMs: 20, stations: [bound(stations[2]!.id), bound(stations[1]!.id), { ...bound(stations[0]!.id), inLine: false }] } })
    return Response.json({ detail: '未模拟' }, { status: 404 })
  }))
  const openLinked = vi.fn(), addStation = vi.fn(), refreshed = vi.fn()
  const item: Item = { kind: 'sim', id: stations[0]!.id, name: '上料', detail: '', location: '' }
  render(<Example name="包装线" simulations={[item]} workspaceId={workspaceId} openLinked={openLinked} addStation={addStation} refreshed={refreshed} />)
  await openManage('仿真')
  const flow = within(await screen.findByRole('list', { name: '工站流程' }, { timeout: 5000 }))
  const cards = () => flow.getAllByRole('listitem').map(row => row.textContent)
  expect(cards()).toEqual(['1装箱已就绪', '2检测绑定需核对', '3上料未加入联合运行'])
  fireEvent.click(flow.getByRole('button', { name: /检测绑定/ }))
  expect(openLinked).toHaveBeenCalledWith(workspaceId, 'sim', stations[1]!.id)
  fireEvent.click(screen.getByRole('button', { name: '工站' }))
  expect(addStation).toHaveBeenCalledOnce()
  // A line with outdated bindings cannot start.
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '联合运行' }).disabled).toBe(true)
  fireEvent.click(flow.getByRole('button', { name: '上料 更多操作' }))
  expect((await screen.findByRole<HTMLButtonElement>('menuitem', { name: '后移' })).disabled).toBe(true)
  expect(screen.getByRole('menuitem', { name: '加入联合运行…' })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: '前移' }))
  await waitFor(() => expect(refreshed).toHaveBeenCalledOnce())
  expect(posted).toEqual([[stations[2]!.id, stations[0]!.id, stations[1]!.id]])
  expect(cards()).toEqual(['1装箱已就绪', '2上料未加入联合运行', '3检测绑定需核对'])
})

it('offers the first station when the line is empty', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/plc/vsims') ? Response.json({ vsims: [], order: [] })
    : url.includes('/plc/line') ? Response.json({ workspaceId, revision: '0'.repeat(64), warnings: [], plan: null })
    : Response.json({ valid: true, products: ['plc'] })))
  const addStation = vi.fn()
  render(<Example name="包装线" simulations={[{ kind: 'sim', id: 'gone', name: '旧工站', detail: '', location: '' }]} workspaceId={workspaceId} addStation={addStation} />)
  await openManage('仿真')
  fireEvent.click(await screen.findByRole('button', { name: '新建工站' }, { timeout: 5000 }))
  expect(addStation).toHaveBeenCalledOnce()
})

it('locks handoff reads to the current project, even for identical filenames', async () => {
  const api = vi.fn(async (_url, options) => {
    const { method, args } = JSON.parse(options.body)
    const entry = { file: 'T001.md' }
    const value = method === 'GetProjectDetails' ? { reports: [entry], summaries: [] }
      : { entry, raw: '记录', sections: { 遗留问题: args[0] + ' 等待复测' } }
    return Response.json({ value })
  })
  vi.stubGlobal('fetch', api)
  const view = render(<Example name="甲" />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  openGroup('Agent 与协作')
  fireEvent.click(nav.getByRole('button', { name: /交接记录/ }))
  expect(await screen.findByText('H:/甲 等待复测')).toBeTruthy()
  view.rerender(<Example name="乙" />)
  expect(screen.queryByText('H:/甲 等待复测')).toBeNull()
  expect(await screen.findByText('H:/乙 等待复测')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(4)
})

it('browses one project directory and previews documents without interpreting their contents', async () => {
  const file = { name: '说明.md', path: 'docs/说明.md', kind: 'file', bytes: 86, modified_at: '2026-12-12T10:00:00Z' }
  const api = vi.fn(async (_url, options) => {
    const { method, args } = JSON.parse(options.body)
    expect(args[0]).toBe('H:/客户')
    const value = method === 'BrowseWorkspace' ? { path: args[1], entries: args[1]
      ? [file] : [{ name: 'docs', path: 'docs', kind: 'directory' }], places: [] }
      : { file, text: '<strong>工程说明</strong>', encoding: 'UTF-8' }
    return Response.json({ value })
  })
  vi.stubGlobal('fetch', api)
  render(<Example name="客户" />)
  openGroup('文件与版本')
  fireEvent.click(screen.getByRole('button', { name: '项目资料' }))
  fireEvent.click(await screen.findByText('docs'))
  fireEvent.click(await screen.findByText('说明.md'))
  expect(await screen.findByText('<strong>工程说明</strong>')).toBeTruthy()
  fireEvent.click(screen.getByText('上一级'))
  expect(await screen.findByText('docs')).toBeTruthy()
  expect(screen.queryByText('<strong>工程说明</strong>')).toBeNull()
})

it('keeps PM tools visible even when a project has not opted in to Git', async () => {
  render(<Example name="制袋机" />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  openGroup('文件与版本')
  openGroup('Agent 与协作')
  for (const [name, expected] of [
    ['文件分析', 'analysis · H:/制袋机'], ['Git 版本管理', 'git · H:/制袋机'],
    ['提示词管理', 'prompts · H:/制袋机'], ['文件体检', 'health · H:/制袋机'],
  ]) {
    fireEvent.click(nav.getByRole('button', { name: new RegExp(name) }))
    expect(await screen.findByText(expected)).toBeTruthy()
  }
  expect(nav.queryByRole('button', { name: /工程模板|软件模板/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /新建项目|登记已有项目|工作区选项|素材库|全部执行记录|记录与会话/ })).toBeNull()
})

it('lets a local operator select a directory, then scopes PM tools to the ordinary HMI workspace', async () => {
  const local = { id: 'local', name: '本机工作区', available: true, path: 'H:/private' }
  const folder = { id: 'label', name: '贴标线', available: true, path: 'H:/label' }
  function Local() {
    const [row, setRow] = useState(local)
    const [page, setPage] = useState<ProjectPage>('git')
    const hub = { row, rows: [local, folder], page, setPage, data: { projects: [] },
      onSelect: setRow, busy: false, refreshKey: 1, reload: vi.fn() } as unknown as Management
    return <ProjectContext.Provider value={hub}>
      <ProjectHome workspaceName={row.name} loading={false} projects={[]}
        onDelete={() => {}} onRename={() => {}} onOpen={() => {}} onRevealProject={() => {}} onClone={() => {}} />
    </ProjectContext.Provider>
  }
  render(<Local />)
  expect(screen.getByText('选择具体项目')).toBeTruthy()
  expect(screen.queryByText(/H:\/private/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /贴标线/ }))
  expect(await screen.findByText('git · H:/label')).toBeTruthy()
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  fireEvent.click(nav.getByRole('button', { name: '文件分析' }))
  expect(await screen.findByText('analysis · H:/label')).toBeTruthy()
})

it('shows the stack and roles for software projects without offering to attach a different HMI', async () => {
  const project = { path: 'H:/分析软件', config: { name: '分析软件', components: ['desktop_app'],
    desktop_app: { stack: 'Tauri', os: 'Windows', ui_language: '中文' },
    agents: { planner: 'Claude', executors: ['Codex'], reviewer: 'user' }, rules: { use_git: false } } }
  const hub = { project, projectOnly: true, page: 'overview', row: { id: 'software', name: '分析软件', project },
    data: { projects: [project] }, busy: false, refreshKey: 1 } as unknown as Management
  render(<ProjectContext.Provider value={hub}><ProjectHome workspaceName="分析软件" projects={[]} loading={false}
    onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onRevealProject={() => {}} onClone={() => {}} />
  </ProjectContext.Provider>)
  expect(screen.getByRole('heading', { name: '分析软件' })).toBeTruthy()
  expect(screen.getByText('桌面应用')).toBeTruthy()
  expect(screen.getByText('Tauri · Windows · 中文')).toBeTruthy()
  expect(screen.getByText('Codex')).toBeTruthy()
  expect(screen.getByText('不使用 Git')).toBeTruthy()
  expect(screen.queryByText('启用画面与 PLC')).toBeNull()
  expect(await screen.findByText('overview · H:/分析软件')).toBeTruthy()
})

it('groups related pages behind one entry and switches between them in the header', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: '未就绪' }, { status: 503 })))
  render(<Example name="包装线" simulations={[]} />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  for (const name of ['设备台账', '关联追溯', '工程检查', '数据源', '信号分析']) expect(nav.queryByRole('button', { name })).toBeNull()
  fireEvent.click(nav.getByRole('button', { name: '设备与检查' }))
  const tabs = within(screen.getByRole('group', { name: '设备与检查' }))
  expect(tabs.getAllByRole('button').map(tab => tab.textContent)).toEqual(['工程检查', '设备台账', '关联追溯'])
  fireEvent.click(tabs.getByRole('button', { name: '关联追溯' }))
  expect(screen.getByRole('region', { name: '关联追溯' })).toBeTruthy()
  expect(tabs.getByRole('button', { name: '关联追溯' }).getAttribute('aria-pressed')).toBe('true')
  expect(nav.getByRole('button', { name: '设备与检查' }).getAttribute('aria-current')).toBe('true')
})

it('leaves the engineering files to the project tree and opens their lists from the overview', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: '未就绪' }, { status: 503 })))
  render(<Example name="包装线" simulations={[]} />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  expect(nav.getAllByRole('button').map(item => item.textContent)).toEqual(['项目概览', '实施方案', '变量与数据', '设备与检查', '文件与版本', 'Agent 与协作'])
  await openManage('PLC 工程')
  expect(screen.getByText('当前工作区的两份点表')).toBeTruthy()
  const overview = nav.getByRole('button', { name: '项目概览' })
  expect(overview.hasAttribute('aria-current')).toBe(true)
  fireEvent.click(overview)
  await openManage('画面工程')
  expect(screen.getByText('新建第一个工程')).toBeTruthy()
})
