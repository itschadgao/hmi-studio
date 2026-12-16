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
  expect(screen.getByText(/Zulu/)).toBeTruthy()
  expect(screen.queryByText(/Alpha/)).toBeNull()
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
it('filters by platform from the source list', () => {
  fixture()
  const nav = screen.getByRole('navigation', { name: '工作区内容' })
  fireEvent.click(within(nav).getByRole('button', { name: /Weintek/ }))
  expect(within(nav).getByRole('button', { name: /Weintek/ }).getAttribute('aria-current')).toBe('true')
  expect(screen.getByRole('heading', { name: 'Weintek' })).toBeTruthy()
  expect(screen.getByText(/Zulu/)).toBeTruthy()
  expect(screen.queryByText(/Alpha/)).toBeNull()
  fireEvent.click(within(nav).getByRole('button', { name: /全部画面工程/ }))
  expect(screen.getByText(/Alpha/)).toBeTruthy()
})
it('formats modification times relative to today', () => {
  const now = new Date(2026, 11, 7, 18, 0)
  expect(friendlyTime(new Date(2026, 11, 7, 9, 5).getTime() / 1000, now)).toBe('今天 09:05')
  expect(friendlyTime(new Date(2026, 11, 6, 23, 30).getTime() / 1000, now)).toBe('昨天 23:30')
  expect(friendlyTime(new Date(2026, 2, 3).getTime() / 1000, now)).toBe('3月3日')
  expect(friendlyTime(new Date(2025, 2, 3).getTime() / 1000, now)).toBe('2025年3月3日')
})
