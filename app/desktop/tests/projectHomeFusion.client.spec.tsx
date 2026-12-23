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

const assembly: Item = { kind: 'design', id: 'd1', name: '装配', detail: '', location: '' }
/** File, collaboration and simulation tools start collapsed unless the project already uses them. */
const openGroup = (name: string) => fireEvent.click(screen.getByRole('button', { name, expanded: false }))

function Example({ name, only = false, simulations, workspaceId = 'workspace', openLinked, openItem }: {
  name: string; only?: boolean; simulations?: Item[]; workspaceId?: string
  openLinked?: Management['openLinked']; openItem?: Management['onItem']
}) {
  const [page, setPage] = useState<ProjectPage | null>('overview')
  const [kind, setKind] = useState<'hmi' | 'plc'>('hmi')
  const project = { path: 'H:/' + name, config: { name, components: ['hmi', 'plc'] }, handoff_count: 1 }
  const hub = { project, projectOnly: only, page, setPage,
    row: { id: workspaceId, name, project, available: simulations !== undefined },
    inventory: simulations && { items: simulations, pending: [], errors: [], loading: false, refresh: vi.fn() },
    openLinked, onItem: openItem,
    data: { projects: [project] }, busy: false, refreshKey: 1, reload: vi.fn() } as unknown as Management
  return <ProjectContext.Provider value={hub}>
    <ProjectHome workspaceName="hmi" loading={false} projects={[]}
      kinds={{ active: kind, onChange: setKind, plcProjects: [{ id: 'p1', name: '主控' }, { id: 'p2', name: '辅机' }], onOpenPlc: () => {} }}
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
  for (const [label, result] of [['全部 PLC 工程','当前工作区的两份点表'],['规范中心','rules · H:/一号线'],
    ['协作','collaboration · H:/一号线'],['全部画面工程','新建第一个工程']]) {
    fireEvent.click(nav.getByRole('button', { name: new RegExp('^' + label) }))
    expect(await screen.findByText(result)).toBeTruthy()
    expect(screen.getByRole('heading', { name: '一号线' })).toBeTruthy()
  }
  expect(document.querySelector('iframe')).toBeNull()
})

it('does not expose the previous HMI workspace when a project has no working directory', async () => {
  render(<Example name="未配置" only />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  expect(nav.queryByRole('button', { name: /全部 PLC 工程/ })).toBeNull()
  expect(nav.queryByRole('button', { name: /全部画面工程/ })).toBeNull()
  expect(nav.queryByRole('button', { name: /^工站/ })).toBeNull()
  expect(screen.getByRole('button', { name: '启用画面与 PLC' })).toBeTruthy()
  expect(await screen.findByText('overview · H:/未配置')).toBeTruthy()
})

it('opens a project-scoped simulation and assembly and keeps creation in the sidebar wizard', async () => {
  const workspaceId = 'a'.repeat(32)
  const simulation: Item = { kind: 'sim', id: 'pick-place', name: '取放工站', detail: '包装步序', location: '项目目录' }
  const openLinked = vi.fn(), openItem = vi.fn()
  const api = vi.fn(async (url: string) => {
    if (url.endsWith('/license/status')) return Response.json({ valid: true, products: ['plc'] })
    expect(url).toBe('/api/hmi/plc/assemblies?workspaceId=' + workspaceId)
    return Response.json({ items: [{ id: 'a1', name: '送料机构', count: 7, revision: 1 }] })
  })
  vi.stubGlobal('fetch', api)
  render(<Example name="包装线" simulations={[simulation]} workspaceId={workspaceId}
    openLinked={openLinked} openItem={openItem} />)
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  fireEvent.click(nav.getByRole('button', { name: /^工站\s*1/ }))
  const section = within(screen.getByRole('region', { name: '工站' }))
  expect(nav.getByRole('button', { name: /^工站/ }).hasAttribute('aria-current')).toBe(true)
  const search = section.getByRole('searchbox', { name: '搜索工站与 3D 场景' })
  fireEvent.change(search, { target: { value: '包装步序' } })
  fireEvent.click(section.getByRole('button', { name: '取放工站' }))
  expect(openItem).toHaveBeenCalledWith(simulation)
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.click(await section.findByRole('button', { name: '送料机构' }))
  expect(openLinked).toHaveBeenCalledWith(workspaceId, 'part', 'a1')
  expect(section.queryByRole('button', { name: /新建工站|3D 场景/ })).toBeNull()
  expect(section.getByRole('button', { name: '变量中心' })).toBeTruthy()
})

it('shows the empty project entry and ignores late assemblies from the previously selected project', async () => {
  const first = 'a'.repeat(32), second = 'b'.repeat(32)
  let resolveFirst: ((response: Response) => void) | undefined
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.endsWith('/license/status')) return Promise.resolve(Response.json({ valid: false }))
    if (url.endsWith(first)) return new Promise<Response>(resolve => { resolveFirst = resolve })
    expect(url.endsWith(second)).toBe(true)
    return Promise.resolve(Response.json({ items: [] }))
  }))
  const view = render(<Example name="包装线" simulations={[assembly]} workspaceId={first} />)
  fireEvent.click(screen.getByRole('button', { name: /^工站\s*0/ }))
  expect(resolveFirst).toBeDefined()
  view.rerender(<Example name="灌装线" simulations={[assembly]} workspaceId={second} />)
  expect(await screen.findByText('当前项目暂无 3D 场景。')).toBeTruthy()
  await act(async () => resolveFirst?.(Response.json({ items: [{ id: 'old', name: '旧项目装配', count: 1, revision: 1 }] })))
  expect(screen.queryByText('旧项目装配')).toBeNull()
  expect(screen.getByText(/添加工程 → 工站/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '新建工站' })).toBeNull()
})

it('confirms a scoped assembly deletion and refreshes a stale revision before retrying', async () => {
  const workspaceId='a'.repeat(32), id='b'.repeat(12), name='包装输送与长行程零件检查装配'.repeat(3)
  const list='/api/hmi/plc/assemblies?workspaceId='+workspaceId
  const target='/api/hmi/plc/assemblies/'+id+'?workspaceId='+workspaceId
  let revision='before', removed=false
  const request=vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/license/status')) return Response.json({ valid: true, products: ['plc'] })
    if (url==='/api/hmi/plc/closed-loop?workspaceId='+workspaceId) {
      return Response.json({workspaceId,reports:[],warnings:[]})
    }
    if (url===list) return Response.json({ items: removed ? [] : [{id,name,count:4,revision}] })
    expect(url).toBe(target)
    expect(init.method).toBe('DELETE')
    if (JSON.parse(init.body as string).revision!==revision) {
      return Response.json({detail:'场景已在其他窗口更新，请刷新后重新确认。'},{status:409})
    }
    removed=true
    return Response.json({deleted:id})
  })
  vi.stubGlobal('fetch',request)
  render(<Example name="包装线" simulations={[assembly]} workspaceId={workspaceId} />)
  fireEvent.click(screen.getByRole('button',{name:/^工站\s*0/}))
  const remove=()=>screen.findByRole('button',{name:'删除场景 '+name})
  fireEvent.click(await remove())
  let confirm=within(screen.getByRole('alertdialog',{name:'删除 3D 场景？'}))
  fireEvent.click(confirm.getByRole('button',{name:'取消'}))
  expect(request.mock.calls.some(([url])=>url===target)).toBe(false)
  fireEvent.click(await remove())
  revision='after'
  confirm=within(screen.getByRole('alertdialog',{name:'删除 3D 场景？'}))
  fireEvent.click(confirm.getByRole('button',{name:'删除场景'}))
  expect((await screen.findByRole('alert')).textContent).toContain('场景已在其他窗口更新')
  await waitFor(()=>expect(request.mock.calls.filter(([url])=>url===list)).toHaveLength(2))
  fireEvent.click(await remove())
  confirm=within(screen.getByRole('alertdialog',{name:'删除 3D 场景？'}))
  fireEvent.click(confirm.getByRole('button',{name:'删除场景'}))
  await waitFor(()=>expect(screen.getByText('当前项目暂无 3D 场景。')).toBeTruthy())
  expect(request.mock.calls.filter(([url])=>url===target)).toHaveLength(2)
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

it('opens simulation tools for projects that use them and remembers an explicit choice', () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: '未就绪' }, { status: 503 })))
  const item: Item = { kind: 'sim', id: 's1', name: '检测台', detail: '', location: '' }
  const view = render(<Example name="包装线" simulations={[item]} />)
  const motion = () => screen.getByRole('button', { name: '运动与仿真' })
  expect(motion().getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(motion())
  expect(within(screen.getByRole('navigation', { name: '工作区内容' })).queryByRole('button', { name: /^工站/ })).toBeNull()
  view.unmount()
  render(<Example name="包装线" simulations={[item]} />)
  expect(motion().getAttribute('aria-expanded')).toBe('false')
})
