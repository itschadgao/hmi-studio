// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { CommandPalette, inPalette } from '../src/workbench/commandPalette.tsx'
import { ProjectSwitcher } from '../src/workbench/components/ProjectSwitcher.tsx'
import type { HmiCommand } from '../src/workbench/commands.ts'
import type { HmiWorkspace } from '../src/workbench/api/hmiApi.ts'
import type { HomeProject } from '../src/workbench/components/ProjectHome.tsx'

afterEach(cleanup)

const labels = { search: '搜索命令', recent: '最近使用', other: '其他', empty: '没有匹配的命令' }
const cmd = (id: string, title: string, category = '文件') => ({ id, title, category }) as HmiCommand

describe('command palette', () => {
  const commands = [
    cmd('hmi.save', '保存工程'), cmd('hmi.export', '导出工程'), cmd('hmi.undo', '撤销', '编辑'),
    cmd('hmi.zoom.in', '放大', '视图'), cmd('hmi.insert.button', '插入控件 · 按钮', '画面'),
  ]

  it('leaves out commands that are one click away on screen', () => {
    expect(inPalette({ id: 'hmi.undo' })).toBe(false)
    expect(inPalette({ id: 'hmi.zoom.in' })).toBe(false)
    expect(inPalette({ id: 'hmi.new-page' })).toBe(false)
    expect(inPalette({ id: 'hmi.export' })).toBe(true)
    expect(inPalette({ id: 'hmi.variables' })).toBe(true)
  })

  it('lists only palette commands, offers inserts to a search, and closes on an outside click', () => {
    const onClose = vi.fn()
    render(<CommandPalette open commands={commands} recent={[]} onRun={vi.fn()} onClose={onClose} labels={labels} />)
    const dialog = screen.getByRole('dialog', { name: '搜索命令' })
    expect(within(dialog).getAllByRole('option').map(row => row.textContent)).toEqual(['保存工程', '导出工程'])
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '按钮' } })
    expect(within(dialog).getAllByRole('option').map(row => row.textContent)).toEqual(['插入控件 · 按钮'])
    fireEvent.pointerDown(document.body.querySelector(':scope > [aria-hidden="true"]')!)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('project switcher', () => {
  const local: HmiWorkspace = { id: 'local', name: '本机工作区', path: '', available: true }
  const site: HmiWorkspace = { id: 'site', name: '二号泵站', path: 'D:/site', available: true }
  const row = (id: string, name: string, workspaceId = 'local'): HomeProject =>
    ({ id, workspaceId, name, platform: 'MCGS Pro', pageCount: 2, modifiedAt: 0, platformMark: 'M' })

  function mount() {
    const open = vi.fn()
    const home = vi.fn()
    const loadProjects = vi.fn(async () => [row('b1', '备用站', 'site')])
    render(<ProjectSwitcher workspace={local} workspaces={[local, site]} projectId="p1" projectName="恒压供水"
      projects={[row('p1', '恒压供水'), row('p2', '换热站')]} loadProjects={loadProjects} open={open}
      home={home} create={vi.fn()} importProject={vi.fn()} />)
    return { open, home, loadProjects }
  }

  it('opens the switcher from the project part of the breadcrumb and switches project in the same workspace', () => {
    const { open } = mount()
    fireEvent.click(screen.getByRole('button', { name: '切换工程：本机工作区 / 恒压供水' }))
    const dialog = screen.getByRole('dialog', { name: '切换工程' })
    const current = within(dialog).getByRole('option', { name: /恒压供水/ })
    expect(current.getAttribute('aria-current')).toBe('true')
    fireEvent.click(within(dialog).getByRole('option', { name: /换热站/ }))
    expect(open).toHaveBeenCalledWith(local, 'p2')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('goes directly home from the workspace part of the breadcrumb', () => {
    const { home, open } = mount()
    fireEvent.click(screen.getByRole('button', { name: '本机工作区', exact: true }))
    expect(home).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens a project of another workspace in one step', async () => {
    const { open, loadProjects } = mount()
    fireEvent.click(screen.getByRole('button', { name: /^切换工程/ }))
    const dialog = screen.getByRole('dialog', { name: '切换工程' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /二号泵站/ })) })
    expect(loadProjects).toHaveBeenCalledWith('site')
    fireEvent.click(await within(dialog).findByRole('option', { name: /备用站/ }))
    expect(open).toHaveBeenCalledWith(site, 'b1')
  })

  it('closes on an outside click', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /^切换工程/ }))
    fireEvent.pointerDown(document.body.querySelector(':scope > [aria-hidden="true"]')!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
