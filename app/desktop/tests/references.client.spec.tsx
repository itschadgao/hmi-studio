// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { blankProject } from '../src/workbench/domain/model.ts'
import { References } from '../src/workbench/variables/views.tsx'

afterEach(cleanup)
const control = (id: string, binding: string, variable = '') =>
  ({ id, name: id, kind: 'status', binding, action: { kind: 'set', variable, value: 1, pageId: '' } }) as never

function show(selectedIds: string[], editor = 'screen', variable = '') {
  const project = blankProject(), first = project.pages[0]!
  project.variables = [{ id: 'v1', name: 'Speed' }, { id: 'v2', name: 'Start' }, { id: 'v3', name: 'Spare' }] as never
  project.pages = [{ ...first, id: 'p1', name: '总览', controls: [control('A', 'Speed'), control('B', '', 'Start'), control('C', '')] },
    { ...first, id: 'p2', name: '手动', controls: [control('D', 'Speed')] }]
  const state = { project, workspaceId: 'w', selectedIds, editor: { key: editor } }
  const locate = vi.fn()
  render(<References {...{ useWorkbench: (pick: (s: unknown) => unknown) => pick(state), useVariable: (pick: (s: string) => unknown) => pick(variable),
    selectVariable: vi.fn(), mutate: vi.fn(), locate } as never} />)
  return locate
}
const variables = () => screen.queryAllByRole('region').map(node => node.getAttribute('aria-label'))

it('lists every used variable while nothing is selected', () => {
  show([])
  expect(variables()).toEqual(['Speed', 'Start'])
})

it('follows the variable of the selected control to its uses on other pages', () => {
  const locate = show(['A'])
  expect(variables()).toEqual(['Speed'])
  const rows = within(screen.getByRole('region')).getAllByRole('button')
  expect(rows.map(row => row.getAttribute('aria-current'))).toEqual(['true', null])
  fireEvent.click(rows[1]!)
  expect(locate).toHaveBeenCalledWith({ workspaceId: 'w', projectId: expect.any(String) }, 'p2', 'D')
})

it('says so when the selection uses no variable', () => {
  show(['C'])
  expect(screen.getByText('选中的控件没有使用变量')).toBeTruthy()
  cleanup()
  show([], 'variables', 'v3')
  expect(screen.getByText('未被引用')).toBeTruthy()
})
