// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { newVariable, type VariableLink } from '../src/projectVariables/model.ts'
import { createSnapshotStore, type Observable } from '../src/snapshot.ts'
import { HmiCommandsService, registerCoreCommands } from '../src/workbench/commands.ts'
import { blankProject, newControl, type Kind, type Project, type Variable } from '../src/workbench/domain/model.ts'
import { createWorkbenchIcons } from '../src/workbench/icons.ts'
import { hmiText } from '../src/workbench/locale.ts'
import { getWorkbenchInternal, HmiWorkbenchService } from '../src/workbench/service.ts'
import { VariableInspector } from '../src/workbench/variables/VariableInspector.tsx'
import { Screen } from '../src/workbench/views.tsx'

const source = vi.hoisted(() => ({
  links: [] as VariableLink[],
  ready: true,
  error: '',
}))
vi.mock('../src/projectVariables/useVariables.ts', () => ({ useVariableLinks: () => source }))

class EventStream {
  addEventListener() {}
  close() {}
}

const disposers: Array<() => void> = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', EventStream)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
  source.links = []
  source.ready = true
  source.error = ''
})
afterEach(() => {
  cleanup()
  for (const dispose of disposers.splice(0).reverse()) dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function sample(): Project {
  const project = blankProject('泵站画面')
  project.id = 'screen-project'
  project.variables = [
    { id: 'pressure-id', name: 'pressure', type: 'number', initial: 2.5, note: '' },
    { id: 'running-id', name: 'running', type: 'switch', initial: 0, note: '' },
    { id: 'local-id', name: 'localValue', type: 'number', initial: 3, note: '' },
  ]
  const second = { ...blankProject().pages[0]!, name: '下一页' }
  project.pages.push(second)
  const add = (kind: Kind, id: string, binding = '') => {
    const control = { ...newControl(kind, project.variables), id, binding, decimals: 2 }
    project.pages[0]!.controls.push(control)
    return control
  }
  add('numeric-display', 'number', 'pressure').unit = 'bar'
  add('numeric-input', 'input', 'pressure')
  add('numeric-input', 'local', 'localValue')
  add('status', 'switch', 'running')
  add('button', 'reset').action = { kind: 'set', variable: 'pressure', value: 1, pageId: '' }
  add('button', 'navigate').action = { kind: 'navigate', variable: '', value: 1, pageId: second.id }
  return project
}

function binding(project: Project, variable: Variable, value: VariableLink['value']): VariableLink {
  const type = variable.type === 'switch' ? 'bool' : 'real'
  const id = 'target-' + variable.id
  return {
    target: {
      id, kind: 'hmi', owner: project.id, ref: variable.id, nativeType: variable.type, name: variable.name,
      address: '', stamp: 'test', direction: '', scope: project.name, detail: '', type, disabled: false,
    },
    variable: { ...newVariable('生产线 ' + variable.name, type), id: 'project-' + variable.id, source: 'linkscope' },
    label: 'LinkScope',
    value,
    quality: 'good',
  }
}

function selector<T>(store: Observable<T>) {
  return function useSelected<S>(select: (value: T) => S): S {
    return select(useSyncExternalStore(store.subscribe, store.getSnapshot))
  }
}

function mount(project: Project) {
  const commands = new HmiCommandsService()
  const service = new HmiWorkbenchService({
    openExport: vi.fn(), showProblems: vi.fn(), runCommand: commands.run, isEditorMounted: () => true,
  })
  const internal = getWorkbenchInternal(service)
  internal.controller.actions.installProject(project)
  const disposeCommands = registerCoreCommands(commands, service, hmiText.commands)
  disposers.push(() => { disposeCommands(); commands.dispose(); service.dispose() })
  const icons = createWorkbenchIcons()
  const usePublicWorkbench = selector(service)
  const useControllerState = selector(internal)
  const useIcons = selector(icons)
  const useExportTasks = selector(createSnapshotStore<readonly never[]>([]))
  const commandAccess = { run: service.runCommand, enabled: () => true, menuCommands: () => [], overlapControls: () => [] }
  function View() {
    const documentId = usePublicWorkbench(state => state.pageId)
    return <Screen documentId={documentId} useControllerState={useControllerState} usePublicWorkbench={usePublicWorkbench}
      useIcons={useIcons} useExportTasks={useExportTasks} fallback={icons.fallback} warnMissing={icons.warnMissing}
      commandAccess={commandAccess} publishZoom={vi.fn()} downloadUrl={() => ''} retryExport={vi.fn()}
      run={service.runCommand} registerCommand={commands.register} select={service.select} setPage={service.setPage}
      locate={service.locate} />
  }
  const view = (workspaceId: string) => <WorkbenchContext module="editor" workspaceId={workspaceId}><View /></WorkbenchContext>
  const result = render(view('local'))
  const control = (id: string) => result.container.querySelector<HTMLElement>(`[data-control-id="${id}"]`)!
  return {
    control, current: internal.getSnapshot,
    refresh: (workspaceId = 'local') => result.rerender(view(workspaceId)),
    run: (id: string) => act(() => { service.runCommand(id) }),
    open: (next: Project) => act(() => { internal.controller.actions.installProject(next) }),
  }
}

describe('project variables in HMI simulation', () => {
  it('applies current readings only in simulation and keeps project-driven writes read-only', () => {
    const project = sample()
    const original = structuredClone(project)
    source.links = [binding(project, project.variables[0]!, 12.75), binding(project, project.variables[1]!, true)]
    const view = mount(project)
    expect(view.control('number').textContent).toBe('2.50 bar')
    expect(view.control('switch').textContent).toBe('○ 停止 (running)')
    expect(screen.queryByRole('status')).toBeNull()

    view.run('hmi.simulate')
    expect(view.control('number').textContent).toBe('12.75 bar')
    expect(view.control('switch').textContent).toBe('● 运行 (running)')
    expect(screen.getByRole('status').textContent).toContain('2 个项目变量 · 只读 · LinkScope')

    for (const id of ['input', 'switch', 'reset']) {
      expect(view.control(id).getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(view.control(id))
    }
    expect(view.current().values).toEqual({ pressure: 2.5, running: 0, localValue: 3 })
    fireEvent.click(view.control('local'))
    expect(view.control('local').textContent).toBe('4.00')
    view.run('hmi.reset-simulation')
    expect(view.control('local').textContent).toBe('3.00')
    expect(view.control('input').textContent).toBe('12.75')

    source.links = [
      { ...source.links[0]!, label: '历史回放', value: 0 },
      { ...source.links[1]!, label: '历史回放', value: false },
    ]
    view.refresh()
    expect(view.control('number').textContent).toBe('0.00 bar')
    expect(view.control('switch').textContent).toBe('○ 停止 (running)')
    expect(screen.getByRole('status').textContent).toContain('历史回放')
    view.run('hmi.simulate')
    expect(view.control('number').textContent).toBe('2.50 bar')
    expect(view.control('input').getAttribute('aria-disabled')).toBeNull()
    expect(view.current().project).toEqual(original)
    expect(view.current().dirty).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('suppresses unavailable, malformed and unmatched readings and blocks their local override', () => {
    const project = sample()
    const pressure = binding(project, project.variables[0]!, 99)
    const running = binding(project, project.variables[1]!, true)
    const view = mount(project)
    view.run('hmi.simulate')

    for (const [link, hint] of [
      [{ ...pressure, quality: 'stale' }, '过期'],
      [{ ...pressure, quality: 'missing' }, '无数据'],
      [{ ...pressure, quality: 'bad' }, '坏值'],
      [{ ...pressure, value: NaN }, '坏值'],
      [{ ...pressure, target: { ...pressure.target, address: 'I2.0' } }, '绑定不一致'],
    [{ ...pressure, target: { ...pressure.target, name: 'oldName' } }, '绑定不一致'],
      [{ ...pressure, target: { ...pressure.target, nativeType: 'switch' } }, '绑定不一致'],
    ] satisfies Array<[VariableLink, string]>) {
      source.links = [link, { ...running, value: 1 }]
      view.refresh()
      expect(view.control('number').textContent).toBe('—')
      expect(view.control('input').title).toContain(hint)
      expect(view.control('switch').textContent).toBe('—')
      expect(screen.getByRole('status').textContent).toContain('2 项数据不可用')
      fireEvent.click(view.control('input'))
      fireEvent.click(view.control('switch'))
      expect(view.current().values).toEqual({ pressure: 2.5, running: 0, localValue: 3 })
    }

    source.links = [pressure]
    source.error = '暂时无法获取数据'
    view.refresh()
    expect(view.control('number').textContent).toBe('—')
    expect(screen.getByRole('status').textContent).toContain('项目变量读取失败')
  })

  it('isolates workspaces, HMI project owners and variable IDs', () => {
    const project = sample()
    const pressure = binding(project, project.variables[0]!, 99)
    source.links = [
      { ...pressure, target: { ...pressure.target, ref: 'former-id' } },
      { ...pressure, target: { ...pressure.target, kind: 'io' } },
      { ...pressure, target: { ...pressure.target, owner: 'other-project' } },
    ]
    const view = mount(project)
    view.run('hmi.simulate')
    expect(view.control('number').textContent).toBe('2.50 bar')

    source.links = [pressure]
    view.refresh('other-workspace')
    expect(view.control('number').textContent).toBe('2.50 bar')
    expect(screen.queryByRole('status')).toBeNull()
    view.refresh()
    expect(view.control('number').textContent).toBe('99.00 bar')

    view.open({ ...project, id: 'next-project' })
    view.run('hmi.simulate')
    expect(view.control('number').textContent).toBe('2.50 bar')
    fireEvent.click(view.control('navigate'))
    expect(view.current().pageId).toBe(project.pages[1]!.id)
  })

  it('identifies the project source in the variable inspector alongside the initial value', () => {
    const project = sample()
    const pressure = project.variables[0]!
    source.links = [{ ...binding(project, pressure, null), quality: 'missing' }]
    render(<VariableInspector useWorkbench={select => select({ project, workspaceId: 'local' } as never)}
      useVariable={select => select(pressure.id)} selectVariable={vi.fn()} mutate={vi.fn()} locate={vi.fn()} />)
    expect(screen.getByText('项目变量 · 生产线 pressure · LinkScope · 无数据')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '初始值' })).toHaveProperty('value', '2.5')
  })
})
