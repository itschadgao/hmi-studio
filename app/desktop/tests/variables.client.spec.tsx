// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { blankProject, newControl, type Project } from '../src/workbench/domain/model.ts'
import { Variables } from '../src/workbench/variables/views.tsx'

afterEach(cleanup)

function mount(project: Project) {
  const mutate = vi.fn()
  const state = { project } as never
  render(<Variables
    useWorkbench={(select) => select(state)}
    useVariable={(select) => select('')}
    selectVariable={() => {}}
    mutate={mutate}
    locate={vi.fn() as never}
  />)
  return mutate
}

describe('variable table', () => {
  it('lays out a numbered table with type, aligned values and reference counts', () => {
    const project = blankProject('泵站')
    project.variables.push(
      { id: 'v1', name: 'pressure', type: 'number', initial: 0.35, note: '管网压力' },
      { id: 'v2', name: 'running', type: 'switch', initial: 0, note: '' },
    )
    const ctrl = newControl('numeric-display', project.variables)
    ctrl.binding = 'pressure'
    project.pages[0]!.controls.push(ctrl)
    mount(project)

    expect(screen.getByRole('heading', { name: '变量表' })).toBeTruthy()
    expect(screen.getByText('2 个变量 · 1 个未使用')).toBeTruthy()
    const table = screen.getByRole('grid', { name: '变量表' })
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['序号', '名称', '类型', 'PLC 地址', '初始值', '说明', '引用数', '删除'])
    const row = within(table).getByRole('row', { name: /pressure/ })
    expect(row.textContent).toContain('数值')
    expect(row.textContent).toContain('0.35')
    expect(within(table).getByRole('row', { name: /running/ }).querySelector('[data-zero]')?.textContent).toBe('0')
    expect(screen.getByRole('button', { name: '删除 running' })).toBeTruthy()
  })

  it('explains an empty table and an empty filter result', () => {
    const empty = blankProject('空')
    empty.variables = []
    const mutate = mount(empty)
    expect(screen.getByText('还没有变量')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '新增变量' })[1]!)
    expect(mutate).toHaveBeenCalledTimes(1)
    cleanup()

    const project = blankProject('泵站')
    project.variables.push({ id: 'v1', name: 'pressure', type: 'number', initial: 1, note: '' })
    mount(project)
    fireEvent.change(screen.getByRole('textbox', { name: '筛选变量' }), { target: { value: 'zzz' } })
    expect(screen.getByText('没有与“zzz”匹配的变量')).toBeTruthy()
    expect(screen.getByText('显示 0 个')).toBeTruthy()
  })

  it('previews a PLC point table import and applies it on confirm', async () => {
    const project = blankProject('泵站')
    project.variables = [{ id: 'v1', name: 'DI_Run', type: 'switch', initial: 0, note: '' }]
    const mutate = mount(project)
    const file = new File([JSON.stringify({ points: [
      { id: 'P1', name: 'DI_Run', data_type: 'Bool', description: '运行', address: { area: 'I', width: 'X', byte: 0, bit: 0 } },
      { id: 'P2', name: 'AI_Level', data_type: 'Int', description: '液位', address: { area: 'I', width: 'W', byte: 64 } },
      { id: 'P3', name: 'Spare', data_type: 'Bool', spare: true },
    ] })], 'line.points.json', { type: 'application/json' })
    fireEvent.change(screen.getByLabelText('导入 PLC 点表', { selector: 'input' }), { target: { files: [file] } })
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('新增 1 个变量')
    expect(dialog.textContent).toContain('更新 1 个同名变量')
    expect(dialog.textContent).toContain('Spare · 备用点')
    fireEvent.click(within(dialog).getByRole('button', { name: '导入' }))
    expect(mutate).toHaveBeenCalledTimes(1)
    const draft = structuredClone(project)
    mutate.mock.calls[0]![0](draft)
    expect(draft.variables.map(v => [v.name, v.address])).toEqual([['DI_Run', '%I0.0'], ['AI_Level', '%IW64']])
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('reads the variable table of an MCGS project and applies it on confirm', async () => {
    const project = blankProject('泵站')
    project.variables = [{ id: 'v1', name: '压力', type: 'number', initial: 1, note: '' }]
    const fetched = vi.fn(async (..._args: unknown[]) => Response.json({ filename: 'a.mcp', variables: [
      { name: '压力', type: 'number', initial: 0, note: '管网', address: 'VD284', plcType: 'Real' },
      { name: '配方名', type: 'string', initial: '默认', note: '', address: '', plcType: '' },
      { name: '1号泵 状态', type: 'switch', initial: 0, note: '', address: '', plcType: '' },
    ], skipped: [{ name: '存盘组', reason: '组对象，没有单独的值' }] }))
    vi.stubGlobal('fetch', fetched)
    const mutate = mount(project)
    fireEvent.click(screen.getByRole('button', { name: '读取 MCGS 变量表' }))
    let dialog = await screen.findByRole('alertdialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' D:\\a.mcp ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '读取' }))
    await waitFor(() => expect(screen.getByRole('alertdialog').textContent).toContain('新增 1 个变量'))
    dialog = screen.getByRole('alertdialog')
    expect(String(fetched.mock.calls[0]![0])).toContain('/desktop/read-mcgs-variables')
    expect(JSON.parse((fetched.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ source: 'D:\\a.mcp' })
    expect(dialog.textContent).toContain('更新 1 个同名变量')
    expect(dialog.textContent).toContain('其中 1 个带有设备通道地址')
    expect(dialog.textContent).toContain('跳过 2 个变量')
    fireEvent.click(within(dialog).getByRole('button', { name: '导入' }))
    const draft = structuredClone(project)
    mutate.mock.calls[0]![0](draft)
    expect(draft.variables.map(v => [v.name, v.type, v.initial, v.address])).toEqual([['压力', 'number', 1, 'VD284'], ['配方名', 'string', '默认', '']])
    vi.unstubAllGlobals()
  })

  it('shows why an MCGS project could not be read and keeps the path', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: '变量表格式暂时无法读取' }, { status: 422 })))
    mount(blankProject('泵站'))
    fireEvent.click(screen.getByRole('button', { name: '读取 MCGS 变量表' }))
    fireEvent.change(within(await screen.findByRole('alertdialog')).getByRole('textbox'), { target: { value: 'D:\\b.mcp' } })
    fireEvent.click(screen.getByRole('button', { name: '读取' }))
    expect((await screen.findByRole('alert')).textContent).toContain('变量表格式暂时无法读取')
    expect((screen.getByRole('alertdialog').querySelector('input') as HTMLInputElement).value).toBe('D:\\b.mcp')
    vi.unstubAllGlobals()
  })

  it('does not offer to change the table of an imported native project', () => {
    const project = { ...blankProject('泵站'), nativeSource: 'mcgs-pro' as const }
    project.variables = [{ id: 'v1', name: '压力', type: 'number', initial: 0, note: '' }]
    mount(project)
    expect(screen.queryByRole('button', { name: '读取 MCGS 变量表' })).toBeNull()
    for (const name of ['新增变量', '删除 压力']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getByText(/只能查看/)).toBeTruthy()
    // Its scripts are not read, so the table does not call a variable unused.
    expect(screen.getByText('1 个变量')).toBeTruthy()
    expect(screen.getByRole('row', { name: /压力/ }).querySelector('[data-zero]')?.textContent).toBe('—')
  })

  it('reports a file that is not a point table', async () => {
    mount(blankProject('泵站'))
    const file = new File(['{"pages":[]}'], 'x.json', { type: 'application/json' })
    fireEvent.change(screen.getByLabelText('导入 PLC 点表', { selector: 'input' }), { target: { files: [file] } })
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('alert').textContent).toContain('points')
    expect(within(dialog).queryByRole('button', { name: '导入' })).toBeNull()
  })
})
