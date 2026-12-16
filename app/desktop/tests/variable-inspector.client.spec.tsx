// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { blankProject, newControl, type Project } from '../src/workbench/domain/model.ts'
import { VariableInspector } from '../src/workbench/variables/VariableInspector.tsx'
import { applyVariableEdit, nameProblem } from '../src/workbench/variables/views.tsx'

afterEach(cleanup)

function sample(): Project {
  const project = blankProject('泵站')
  project.id = 'p1'
  project.variables = [
    { id: 'v1', name: 'pressure', type: 'number', initial: 0.35, note: '管网压力' },
    { id: 'v2', name: 'running', type: 'switch', initial: 0, note: '' },
    { id: 'v3', name: 'spare', type: 'string', initial: '', note: '备用' },
  ]
  const display = newControl('numeric-display', project.variables)
  display.name = '压力显示'
  display.binding = 'pressure'
  const start = newControl('button', project.variables)
  start.name = '启动'
  start.action = { ...start.action, kind: 'set', variable: 'running', value: 1 }
  project.pages[0]!.controls.push(display, start)
  return project
}

function mount(project: Project, selected: string) {
  const mutate = vi.fn((change: (p: Project) => void) => change(project))
  const locate = vi.fn()
  const selectVariable = vi.fn()
  const state = { project, workspaceId: 'local' } as never
  render(<VariableInspector useWorkbench={(select) => select(state)} useVariable={(select) => select(selected)}
    selectVariable={selectVariable} mutate={mutate as never} locate={locate} />)
  return { mutate, locate, selectVariable }
}

describe('variable inspector', () => {
  it('summarizes the table and lists unused variables when nothing is selected', () => {
    const { selectVariable } = mount(sample(), '')
    expect(screen.getByText('3 个变量 · 1 个未使用')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /spare/ }))
    expect(selectVariable).toHaveBeenCalledWith('v3')
  })

  it('shows details of the selected variable and jumps to each reference', () => {
    const project = sample()
    const { locate } = mount(project, 'v1')
    expect(screen.getByText('被 1 处引用')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '名称' }) as HTMLInputElement).value).toBe('pressure')
    const ref = screen.getByRole('button', { name: /压力显示/ })
    expect(ref.textContent).toContain('显示绑定')
    fireEvent.click(ref)
    expect(locate).toHaveBeenCalledWith({ workspaceId: 'local', projectId: 'p1' }, project.pages[0]!.id, project.pages[0]!.controls[0]!.id)
  })

  it('refuses a duplicate name and renames references for a valid one', () => {
    const project = sample()
    const { mutate } = mount(project, 'v1')
    const name = screen.getByRole('textbox', { name: '名称' })
    fireEvent.change(name, { target: { value: 'running' } })
    expect(screen.getByRole('alert').textContent).toBe('已有名为“running”的变量')
    fireEvent.blur(name)
    expect(mutate).not.toHaveBeenCalled()

    expect(nameProblem(project.variables, 'v1', ' ')).toBe('名称不能为空')
    applyVariableEdit(project, 'v1', 'name', 'main_pressure')
    expect(project.pages[0]!.controls[0]!.binding).toBe('main_pressure')
    applyVariableEdit(project, 'v1', 'type', 'string')
    expect(project.variables[0]!.initial).toBe('0.35')
  })

  it('offers on and off as initial values for a switch', () => {
    mount(sample(), 'v2')
    const type = screen.getByRole('toolbar', { name: '类型' })
    expect(within(type).getByRole('button', { name: '开关' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByText('0 · 关').length).toBeGreaterThan(0)
  })
})
