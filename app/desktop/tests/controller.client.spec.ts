// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectController } from '../src/workbench/controller.ts'
import { HmiWorkbenchService, getWorkbenchInternal } from '../src/workbench/service.ts'
import { HmiCommandsService } from '../src/workbench/commands.ts'
import { blankProject } from '../src/workbench/domain/model.ts'
import * as model from '../src/workbench/domain/model.ts'
import type { createHmiApi } from '../src/workbench/api/hmiApi.ts'

class EventStream {
  onopen = null
  onerror = null
  addEventListener() {}
  close() {}
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
function controller() {
  vi.stubGlobal('EventSource', EventStream)
  vi.useFakeTimers()
  const saveProject = vi.fn(async (p: ReturnType<typeof blankProject>) => ({ ...p, revision: p.revision + 1 }))
  const listProjects = vi.fn(async () => [])
  const instance = createProjectController({ saveProject, listProjects } as unknown as ReturnType<typeof createHmiApi>)
  instance.actions.installProject(blankProject('A'))
  return { instance, saveProject }
}

describe('project controller', () => {
  it('pauses auto-save for navigation confirmation and discards only the pending draft', async () => {
    const { instance, saveProject } = controller()
    instance.actions.mutateProject(project => { project.name = '草稿' })
    instance.actions.pauseAutosave(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(instance.getSnapshot().dirty).toBe(true)
    expect(saveProject).not.toHaveBeenCalled()
    instance.actions.pauseAutosave(false)
    expect(await instance.actions.showProjects({ discardChanges: true })).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(saveProject).not.toHaveBeenCalled()
    expect(instance.getSnapshot()).toMatchObject({ workspaceView: 'projects', project: null, dirty: false })
    instance.dispose()
  })

  it('resumes auto-saving when the engineer stays in the editor', async () => {
    const { instance, saveProject } = controller()
    instance.actions.mutateProject(project => { project.name = '留下的草稿' })
    instance.actions.pauseAutosave(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(saveProject).not.toHaveBeenCalled()
    instance.actions.pauseAutosave(false)
    await vi.advanceTimersByTimeAsync(900)
    expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ name: '留下的草稿' }))
    expect(instance.getSnapshot().dirty).toBe(false)
    instance.dispose()
  })
  it('publishes stable snapshots and preserves history across a saved revision', async () => {
    const { instance } = controller()
    const first = instance.getSnapshot()
    expect(instance.getSnapshot()).toBe(first)
    const notified = vi.fn()
    const off = instance.subscribe(notified)
    instance.actions.mutateProject(p => { p.name = 'B' }, { recordHistory: true })
    expect(instance.getSnapshot().dirty).toBe(true)
    expect(first.project!.name).toBe('A')
    expect(await instance.actions.save()).toBe(true)
    const revision = instance.getSnapshot().project!.revision
    instance.actions.undo()
    expect(instance.getSnapshot().project!.name).toBe('A')
    expect(instance.getSnapshot().project!.revision).toBe(revision)
    instance.actions.redo()
    expect(instance.getSnapshot().project!.name).toBe('B')
    expect(notified).toHaveBeenCalled()
    off(); instance.dispose()
  })

  it('defers external revision while local edits are dirty and prevents a conflicting save', async () => {
    const { instance, saveProject } = controller()
    instance.actions.mutateProject(p => { p.name = 'local' })
    const incoming = { ...instance.getSnapshot().project!, revision: 7, name: 'remote' }
    instance.actions.receiveRemote(incoming)
    expect(instance.getSnapshot().project!.name).toBe('local')
    expect(instance.getSnapshot().remotePending).toBe(incoming)
    expect(await instance.actions.save()).toBe(false)
    expect(saveProject).not.toHaveBeenCalled()
    instance.dispose()
  })

  it('makes an AI revision one undo step that restores the whole project and saves it', async () => {
    const { instance, saveProject } = controller()
    const before = instance.getSnapshot().project!
    const incoming = {
      ...before, revision: before.revision + 1, name: 'AI 改名',
      pages: [...before.pages, { id: 'gen-parameters', name: '参数设定', background: '#ffffff', controls: [] }],
    }
    instance.actions.receiveRemote(incoming)
    expect(instance.getSnapshot()).toMatchObject({ dirty: false, history: [JSON.stringify(before)] })
    expect(instance.getSnapshot().project!.pages).toHaveLength(2)
    instance.actions.undo()
    expect(instance.getSnapshot().project).toMatchObject({ name: before.name, revision: incoming.revision })
    expect(instance.getSnapshot().project!.pages).toHaveLength(1)
    expect(instance.getSnapshot().history).toEqual([])
    await vi.runAllTimersAsync()
    expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ name: before.name, revision: incoming.revision }))
    instance.actions.redo()
    expect(instance.getSnapshot().project!.name).toBe('AI 改名')
    // Adopting a revision by discarding local edits starts over instead.
    instance.actions.receiveRemote({ ...incoming, revision: 20 }, true)
    expect(instance.getSnapshot().history).toEqual([])
    instance.dispose()
  })

  it('keeps edits made during an in-flight save dirty and adopts the returned revision', async () => {
    const { instance, saveProject } = controller()
    let complete!: (project: ReturnType<typeof blankProject>) => void
    saveProject.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    instance.actions.mutateProject(p => { p.name = 'sent' })
    const pending = instance.actions.save()
    expect(instance.getSnapshot().saving).toBe(true)
    instance.actions.mutateProject(p => { p.name = 'later' })
    complete({ ...instance.getSnapshot().project!, name: 'sent', revision: 8 })
    expect(await pending).toBe(false)
    expect(instance.getSnapshot().project!.name).toBe('later')
    expect(instance.getSnapshot().project!.revision).toBe(8)
    expect(instance.getSnapshot().dirty).toBe(true)
    instance.dispose()
  })
})

describe('workbench services', () => {
  it('keeps a 600-control document private across 60 drag updates and copies only on first read after release', () => {
    vi.stubGlobal('EventSource', EventStream)
    vi.useFakeTimers()
    const service = new HmiWorkbenchService({
      openExport: () => {}, showProblems: () => {}, runCommand: () => {}, isEditorMounted: () => false,
    })
    const raw = blankProject('Drag fixture')
    raw.id = 'drag-project'
    raw.pages = [0, 1].map(page => ({
      id: 'drag-page-' + page, name: 'Screen ' + page, background: '#ffffff',
      controls: Array.from({ length: 300 }, (_, i) => ({
        ...model.newControl('rectangle', []), id: page + '-' + i, x: 0, y: 0, w: 32, h: 32,
      })),
    }))
    const internal = getWorkbenchInternal(service)
    internal.controller.actions.installProject(raw)
    const before = service.getSnapshot()
    const priorProject = before.project
    const copy = vi.spyOn(model, 'clone')
    const validation = vi.spyOn(model, 'describeProjectIssues')
    const publicChanges = vi.fn()
    const unsubscribe = service.subscribe(publicChanges)
    try {
      internal.getSnapshot().dragActiveRef.current = true
      for (let i = 1; i <= 60; i++) {
        internal.controller.actions.updateControl('0-0', control => { control.x = i })
        expect(service.getSnapshot()).toBe(before)
      }
      expect(internal.getSnapshot().page?.controls[0]?.x).toBe(60)
      expect(copy).not.toHaveBeenCalled()
      expect(validation).not.toHaveBeenCalled()
      expect(publicChanges).not.toHaveBeenCalled()
      internal.controller.actions.finishControlDrag()
      expect(validation).toHaveBeenCalledTimes(1)
      expect(publicChanges).toHaveBeenCalledTimes(1)
      expect(copy).not.toHaveBeenCalled()
      const after = service.getSnapshot()
      expect(after.project?.pages[0]?.controls[0]?.x).toBe(60)
      expect(after.project).toBe(after.project)
      expect(priorProject?.pages[0]?.controls[0]?.x).toBe(0)
      expect(copy).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
      copy.mockRestore()
      validation.mockRestore()
      internal.controller.dispose()
    }
  })
  it('rejects stale AI scopes and blocks apply during dirty changes', () => {
    vi.stubGlobal('EventSource', EventStream); vi.useFakeTimers()
    const service = new HmiWorkbenchService({
      openExport: () => {}, showProblems: () => {}, runCommand: () => {}, isEditorMounted: () => false,
    })
    const project = blankProject('A')
    getWorkbenchInternal(service).controller.actions.installProject(project)
    const scope = { workspaceId: 'local', projectId: project.id }
    expect(service.preview({ ...scope, workspaceId: 'other' }, project)).toBe(false)
    expect(service.preview(scope, project)).toBe(true)
    expect(service.canApply(scope)).toBe(true)
    service.mutateProject(p => { p.name = 'changed' })
    expect(service.canApply(scope)).toBe(false)
    service.discard({ ...scope, projectId: 'other' })
    expect(service.getSnapshot().proposal).toEqual(project)
    service.discard(scope)
    expect(service.getSnapshot().proposal).toBeNull()
    getWorkbenchInternal(service).controller.dispose()
  })

  it('publishes registration and disposal and enforces enabled predicates', () => {
    const commands = new HmiCommandsService()
    const run = vi.fn()
    const notify = vi.fn()
    commands.subscribe(notify)
    const initial = commands.getSnapshot()
    const remove = commands.register({ id: 'save', title: 'Save', when: () => false, run })
    expect(commands.getSnapshot()).not.toBe(initial)
    expect(() => commands.register({ id: 'save', title: 'Save', run })).toThrow()
    commands.run('save', {} as never)
    expect(run).not.toHaveBeenCalled()
    remove(); remove()
    expect(commands.getSnapshot()).toEqual([])
    expect(notify).toHaveBeenCalledTimes(2)
  })
})
