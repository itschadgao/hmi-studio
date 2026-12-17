// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ProjectHome, friendlyTime, type ProjectHomeProps } from '../src/workbench/components/ProjectHome'

afterEach(cleanup)
const projects = [
  { id: 'a', workspaceId: 'local', name: 'Alpha', platform: 'MCGS', pageCount: 2, modifiedAt: 100 },
  { id: 'b', workspaceId: 'local', name: 'Zulu', platform: 'Weintek', pageCount: 4, modifiedAt: 200 },
  { id: 'c', workspaceId: 'missing', name: 'Hidden', platform: 'MCGS', pageCount: 1, modifiedAt: 300 },
]
function fixture(overrides: Partial<ProjectHomeProps> = {}) {
  const props: ProjectHomeProps = {
    workspaceName: '本机工作区', projects: projects.filter(p => p.workspaceId === 'local'), loading: false,
    onOpen: vi.fn(), onDelete: vi.fn(), onRename: vi.fn(), onClone: vi.fn(), onRevealProject: vi.fn(), ...overrides,
  }
  render(<ProjectHome {...props} />)
  return props
}
const showList = () => fireEvent.click(screen.getByRole('radio', { name: '列表' }))
it('filters recent projects, excludes unavailable folders and sorts columns', () => {
  fixture()
  showList()
  expect(screen.queryByText(/Hidden/)).toBeNull()
  const table = screen.getByRole('grid')
  expect(within(table).getAllByRole('row')[1]?.textContent).toContain('Alpha')
  fireEvent.click(within(table).getByRole('columnheader', { name: /工程/ }))
  expect(within(table).getAllByRole('row')[1]?.textContent).toContain('Alpha')
  fireEvent.change(screen.getByLabelText('搜索工程'), { target: { value: 'Weintek' } })
  expect(within(table).getByText(/Zulu/)).toBeTruthy()
  expect(within(table).queryByText(/Alpha/)).toBeNull()
})
it('shows the empty state', () => {
  fixture({ projects: [] })
  expect(screen.getByText('新建第一个工程')).toBeTruthy()
})
it('opens, deletes and selects projects using their original ids', async () => {
  const props = fixture()
  showList()
  const row = screen.getByRole('row', { name: /Alpha/ })
  fireEvent.keyDown(row, { key: 'Enter', code: 'Enter' })
  fireEvent.keyUp(row, { key: 'Enter', code: 'Enter' })
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', workspaceId: 'local' }))
  fireEvent.click(within(row).getByRole('button', { name: '打开' }))
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', workspaceId: 'local' }))
  fireEvent.click(within(row).getByRole('button', { name: 'Alpha 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除工程' }))
  expect(props.onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))

})

it('shows a gallery of the newest projects first and opens cards by keyboard', async () => {
  const props = fixture({ onCreate: vi.fn() })
  fireEvent.click(screen.getByRole('radio', { name: '网格' }))
  const gallery = screen.getByRole('grid', { name: '工程' })
  const cards = within(gallery).getAllByRole('row')
  expect(cards[0]?.textContent).toContain('Zulu')
  expect(cards[0]?.textContent).toContain('4 个画面')
  fireEvent.keyDown(cards[1]!, { key: 'Enter', code: 'Enter' })
  fireEvent.keyUp(cards[1]!, { key: 'Enter', code: 'Enter' })
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  fireEvent.click(within(cards[0]!).getByRole('button', { name: 'Zulu 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '复制工程' }))
  expect(props.onClone).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  fireEvent.click(screen.getByRole('button', { name: /新建工程/ }))
  expect(props.onCreate).toHaveBeenCalled()
})
it('lists every screen and PLC project under its own entry and exports from the card menu', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  const onOpenPlc = vi.fn(), onExport = vi.fn()
  const props = fixture({ onExport, kinds: { active: 'hmi', plcProjects: [{ id: 'p1', name: '主控' }], onOpenPlc, onChange: vi.fn() },
    projects: projects.slice(0, 2).map((item, i) => ({ ...item, exportable: !i })) })
  const nav = within(screen.getByRole('navigation', { name: '工作区内容' }))
  const screens = within(nav.getByRole('list', { name: '全部画面工程列表' }))
  expect(screens.getAllByRole('button').map(item => item.textContent)).toEqual(['Alpha', 'Zulu'])
  expect(nav.queryByRole('button', { name: /MCGS|Weintek/ })).toBeNull()
  fireEvent.click(screens.getByRole('button', { name: 'Zulu' }))
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  fireEvent.click(within(nav.getByRole('list', { name: '全部 PLC 工程列表' })).getByRole('button', { name: '主控' }))
  expect(onOpenPlc).toHaveBeenCalledWith('p1')
  fireEvent.click(nav.getByRole('button', { name: '收起画面列表' }))
  expect(nav.queryByRole('button', { name: 'Zulu' })).toBeNull()
  fireEvent.click(nav.getByRole('button', { name: '展开画面列表' }))
  fireEvent.click(screen.getByRole('button', { name: 'Zulu 更多操作' }))
  await screen.findByRole('menuitem', { name: '复制工程' })
  expect(screen.queryByRole('menuitem', { name: '导出…' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Alpha 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '导出…' }))
  expect(onExport).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  vi.unstubAllGlobals()
})
it('formats modification times relative to today', () => {
  const now = new Date(2026, 11, 7, 18, 0)
  expect(friendlyTime(new Date(2026, 11, 7, 9, 5).getTime() / 1000, now)).toBe('今天 09:05')
  expect(friendlyTime(new Date(2026, 11, 6, 23, 30).getTime() / 1000, now)).toBe('昨天 23:30')
  expect(friendlyTime(new Date(2026, 2, 3).getTime() / 1000, now)).toBe('3月3日')
  expect(friendlyTime(new Date(2025, 2, 3).getTime() / 1000, now)).toBe('2025年3月3日')
})
