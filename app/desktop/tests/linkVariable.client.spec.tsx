// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PropertyInspector } from '../src/workbench/components/PropertyInspector.tsx'
import { blankProject, newControl, type Project } from '../src/workbench/domain/model.ts'
import { createSource } from '../src/linkscope/source.ts'
import { createVariables } from '../src/projectVariables/store.ts'
import { newVariable, type Inventory, type Target } from '../src/projectVariables/model.ts'
import { linkProjectVariable, screenName, type ScreenEditor } from '../src/workbench/variables/linkVariable.ts'

const workspaceId = 'a'.repeat(32)
const disposers: (() => void)[] = []
afterEach(() => { cleanup(); disposers.splice(0).forEach(dispose => dispose()) })

const point: Target = { id: 'io-1', stamp: 'p1', kind: 'io', owner: 'b'.repeat(12), ref: 'IO', point: '1', name: 'DI_Run', nativeType: 'Bool',
  address: '%I0.0', direction: 'input', scope: '主控', detail: '', type: 'bool', disabled: false }

function fixture(options: { saves?: boolean } = {}) {
  const variable = { ...newVariable('1# 输送 运行', 'bool'), targets: [{ id: point.id, stamp: point.stamp, label: 'IO' }] }
  let project: Project = { ...blankProject('操作画面'), id: 'c'.repeat(32) }, saved = project
  project.pages[0]!.controls.push(newControl('status', project.pages[0]!.controls))
  let inventory: Inventory = { workspaceId, revision: '1', variables: [variable], targets: [point], routes: {}, warnings: [], captures: [] }
  const posts: Inventory[] = []
  const request = vi.fn(async (_url: string, method = 'GET', data?: Inventory) => {
    if (method === 'POST') {
      if (data!.revision !== inventory.revision) throw new Error('变量版本不一致')
      posts.push(structuredClone(data!))
      inventory = { ...inventory, ...data, revision: String(Number(inventory.revision) + 1) }
    }
    // Like the kernel, only saved screens are visible to the variable centre.
    const screens = saved.variables.map((item): Target => ({ id: 'hmi-' + item.id, stamp: 's', kind: 'hmi', owner: saved.id, ref: item.id, name: item.name,
      nativeType: item.type, address: item.address ?? '', direction: '', scope: saved.name, detail: '', type: item.type === 'switch' ? 'bool' : 'real', disabled: false }))
    return structuredClone({ ...inventory, targets: [point, ...screens] })
  })
  const source = createSource(workspaceId), store = createVariables(workspaceId, source, request as never)
  disposers.push(() => { store.dispose(); source.dispose() })
  const editor = (): ScreenEditor => ({
    project, importedNative: false,
    mutateProject: updater => { project = structuredClone(project); updater(project) },
    saveNow: async () => { if (options.saves === false) return false; saved = project; return true },
  })
  const assign = (draft: Project, name: string) => { draft.pages[0]!.controls[0]!.binding = name }
  return { variable, store, posts, editor, assign, project: () => project }
}

it('makes names every screen platform accepts', () => {
  expect(screenName('1# 输送 运行', new Set())).toBe('_1_输送_运行')
  expect(screenName('温度', new Set(['温度']))).toBe('温度_2')
  expect(screenName('长'.repeat(40), new Set(['长'.repeat(32)]))).toBe('长'.repeat(30) + '_2')
  expect(screenName('###', new Set())).toBe('变量')
})

it('adds a project variable to the screen with its PLC address and links the two', async () => {
  const f = fixture()
  expect(await linkProjectVariable(f.store, f.editor, f.variable.id, f.assign)).toBe('')
  const added = f.project().variables.at(-1)!
  expect(added).toMatchObject({ name: '_1_输送_运行', type: 'switch', address: '%I0.0', plcType: 'Bool' })
  expect(f.project().plcProjects).toEqual([point.owner])
  expect(f.project().pages[0]!.controls[0]!.binding).toBe(added.name)
  expect(f.posts[0]!.variables[0]!.targets.map(target => target.id)).toEqual(['io-1', 'hmi-' + added.id])
})

it('keeps the control bound and links on a second try after a failed save', async () => {
  const options = { saves: false }, f = fixture(options)
  expect(await linkProjectVariable(f.store, f.editor, f.variable.id, f.assign)).toContain('还没有与变量中心关联')
  expect(f.posts).toHaveLength(0)
  options.saves = true
  const count = f.project().variables.length
  expect(await linkProjectVariable(f.store, f.editor, f.variable.id, f.assign)).toBe('')
  expect(f.project().variables).toHaveLength(count)
  expect(f.posts).toHaveLength(1)
})

it('changes nothing while a replay is open', async () => {
  const f = fixture(), before = JSON.stringify(f.project())
  const snapshot = f.store.snapshot()
  const store = { ...f.store, snapshot: () => ({ ...snapshot, history: {} as never }) }
  expect(await linkProjectVariable(store, f.editor, f.variable.id, f.assign)).toContain('历史回放')
  expect(JSON.stringify(f.project())).toBe(before)
})

it('offers the variable centre first and shows the bound name', async () => {
  const project = blankProject('检查器'), page = project.pages[0]!
  project.variables = [
    { id: 'a', name: '产量', type: 'number', initial: 0, note: '' }, { id: 'b', name: '备用', type: 'number', initial: 0, note: '' }]
  const control = { ...newControl('numeric-display', []), binding: '产量' }
  page.controls = [control]
  const link = vi.fn(async (_id: string, assign: (draft: Project, name: string) => void) => { assign(project, '速度') })
  const onUpdateControl = vi.fn((_id: string, mutate: (c: typeof control) => void) => mutate(control))
  render(<PropertyInspector project={project} page={page} selected={control} importedNative={false} isWeintek={false} fromTemplate={false} importInfo={null} preview={false}
    onUpdatePage={vi.fn()} onUpdateControl={onUpdateControl as never} onDuplicateControl={vi.fn()} onRemoveControl={vi.fn()} onLayerControl={vi.fn()} onSnapshot={vi.fn()}
    projectVariables={{ linked: [['产量', '今日产量']], available: [{ id: 'project-variable:1', name: '速度', type: 'number' }, { id: 'project-variable:2', name: '运行', type: 'switch' }], busy: false, message: '', link }} />)
  fireEvent.click(screen.getByRole('tab', { name: '数据与动作' }))
  expect(screen.getByRole<HTMLInputElement>('combobox', { name: '绑定变量' }).value).toBe('产量（今日产量）')
  fireEvent.click(screen.getByRole('button', { name: '绑定变量列表' }))
  const center = screen.getByRole('group', { name: '变量中心' })
  expect(within(center).getAllByRole('option').map(option => option.textContent)).toEqual(['产量（今日产量）', '速度'])
  expect(within(screen.getByRole('group', { name: '仅本画面' })).getAllByRole('option').map(option => option.textContent)).toEqual(['备用'])
  await act(async () => { fireEvent.click(within(center).getByRole('option', { name: '速度' })) })
  expect(link).toHaveBeenCalledWith('project-variable:1', expect.any(Function))
  expect(page.controls[0]!.binding).toBe('速度')
})
