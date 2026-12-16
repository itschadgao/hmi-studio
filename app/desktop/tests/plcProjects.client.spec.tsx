// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NewPlcProjectDialog, PlcProjectList, PlcProjectPage, plcSummary } from '../src/plc/PlcProjects.tsx'
import { ProjectHome } from '../src/workbench/components/ProjectHome.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const project = {
  id: 'abc123abc123', name: '1号线主站', platform: 'tia', platform_version: 'V20', cpu: 'CPU 1515-2 PN', address: '192.168.0.1',
  station: 'PLC_1', description: '', created_at: '', updated_at: '2026-12-10T09:00:00+08:00', workfiles: 1, points: 64, pending: 3, errors: 0,
  hmi_projects: [{ id: 'h1', name: '1号线画面' }],
}

function backend() {
  const calls: { url: string; method: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply({ valid: true, products: ['hmi', 'plc'] })
    if (input.startsWith('/api/hmi/plc/projects?') || input === '/api/hmi/plc/projects') return reply(method === 'POST' ? { ...project, ...(body as object) } : { projects: [project] })
    if (input.endsWith('/workfiles') || input.includes('/workfiles?')) return reply({ workfiles: [] })
    if (input.startsWith('/api/hmi/plc/projects/abc123abc123')) return reply(method === 'POST' ? { ...project, ...(body as object) } : project)
    return reply({})
  }))
  return calls
}

describe('PLC projects', () => {
  it('summarizes platform, CPU and address', () => {
    expect(plcSummary(project as never)).toBe('博途 V20 · CPU 1515-2 PN · 192.168.0.1')
    expect(plcSummary({ platform: 'codesys', platform_version: '', cpu: '', address: '' })).toBe('CODESYS')
  })

  it('switches the workspace home to PLC projects', () => {
    const change = vi.fn()
    const { rerender } = render(<ProjectHome workspaceName="工作区" projects={[]} loading={false} onOpen={vi.fn()} onDelete={vi.fn()}
      onRename={vi.fn()} onClone={vi.fn()} onRevealProject={vi.fn()} kinds={{ active: 'hmi', plcCount: 1, onChange: change }}
      plcToolbar={<button type="button">新建 PLC 工程</button>}>
      <PlcProjectList projects={[project as never]} error="" locked="" onOpen={vi.fn()} onCreate={vi.fn()} />
    </ProjectHome>)
    const nav = screen.getByRole('navigation', { name: '工作区内容' })
    expect(within(nav).getByRole('button', { name: /全部画面工程/ }).getAttribute('aria-current')).toBe('true')
    expect(screen.queryByRole('table', { name: 'PLC 工程' })).toBeNull()
    fireEvent.click(within(nav).getByRole('button', { name: /全部 PLC 工程/ }))
    expect(change).toHaveBeenCalledWith('plc')
    rerender(<ProjectHome workspaceName="工作区" projects={[]} loading={false} onOpen={vi.fn()} onDelete={vi.fn()}
      onRename={vi.fn()} onClone={vi.fn()} onRevealProject={vi.fn()} kinds={{ active: 'plc', plcCount: 1, onChange: change }}
      plcToolbar={<button type="button">新建 PLC 工程</button>}>
      {(query: string) => <PlcProjectList projects={[project as never]} error="" locked="" query={query} onOpen={vi.fn()} onCreate={vi.fn()} />}
    </ProjectHome>)
    expect(within(nav).getByRole('button', { name: /全部 PLC 工程/ }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('region', { name: 'PLC 工程' })).toBeTruthy()
    const row = screen.getByRole('row', { name: /1号线主站/ })
    expect(row.textContent).toContain('3 待命名')
    expect(screen.getByRole('button', { name: '新建 PLC 工程' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('搜索工程'), { target: { value: 'codesys' } })
    expect(screen.getByText('没有匹配的 PLC 工程')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('搜索工程'), { target: { value: '1515' } })
    expect(screen.getByRole('row', { name: /1号线主站/ })).toBeTruthy()
  })

  it('creates a project in the chosen workspace', async () => {
    const calls = backend()
    const created = vi.fn()
    render(<NewPlcProjectDialog workspaceId="ws1" workspaceName="现场" close={vi.fn()} created={created} />)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox', { name: '名称' }), { target: { value: ' 2号线 ' } })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'CPU' }), { target: { value: 'CPU 1214C' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() => expect(created).toHaveBeenCalled())
    const post = calls.find(c => c.method === 'POST')!
    expect(post.url).toBe('/api/hmi/plc/projects?workspaceId=ws1')
    expect(post.body).toMatchObject({ name: '2号线', platform: 'tia', cpu: 'CPU 1214C' })
  })

  it('edits project information and lists linked HMI projects', async () => {
    const calls = backend()
    const openHmi = vi.fn()
    render(<PlcProjectPage workspaceId="local" workspaceName="本机工作区" projectId="abc123abc123" back={vi.fn()} changed={vi.fn()} onOpenHmi={openHmi} />)
    expect(await screen.findByRole('heading', { name: '1号线主站' })).toBeTruthy()
    expect(screen.getByText('PLC 工程 · 博途 V20 · CPU 1515-2 PN · 192.168.0.1')).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: '工程内容' })
    expect(await within(nav).findByRole('heading', { name: 'IO 点表（0）' })).toBeTruthy()
    await waitFor(() => expect(within(nav).getByRole('button', { name: '工程信息' }).getAttribute('aria-current')).toBe('true'))
    expect(await screen.findByRole('heading', { name: '工程信息' })).toBeTruthy()
    expect(screen.getByText('1 个点表 · 64 个点 · 3 待命名')).toBeTruthy()
    expect(screen.getByRole('button', { name: '删除工程…' })).toBeTruthy()
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: 'IP 地址' }), { target: { value: '192.168.0.10' } })
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/hmi/plc/projects/abc123abc123')).toBe(true))
    expect(calls.find(c => c.method === 'POST')!.body).toMatchObject({ address: '192.168.0.10', name: '1号线主站' })
    fireEvent.click(screen.getByRole('button', { name: '1号线画面' }))
    expect(openHmi).toHaveBeenCalledWith('h1')
  })
})
