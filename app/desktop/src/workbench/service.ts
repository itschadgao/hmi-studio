import { createProjectController, type ProjectController } from './controller.ts'
import { createHmiApi } from './api/hmiApi.ts'
import { clone, type Project, type WorkbenchIssue } from './domain/model.ts'
import type { HmiCommandContext } from './commands.ts'
import type { WorkbenchIconDefinition } from './icons.ts'
import type { Observable } from '../snapshot.ts'

export interface ProjectScope { workspaceId: string; projectId: string }

export type ViewSlot = 'hmi.workbench.editor' | 'hmi.workbench.panel' | 'hmi.workbench.inspector.tab'
export interface WorkbenchView {
  readonly slot: ViewSlot
  readonly key: string
  readonly title: string
  readonly icon?: string
  readonly order?: number
}
export interface EditorIdentity { readonly key: string; readonly documentId: string; readonly title?: string }
export interface WorkbenchTreeItem {
  readonly id: string
  readonly section: 'pages' | 'data' | 'extensions'
  readonly title: string
  readonly icon: string
  readonly order?: number
  readonly badge?: Observable<number | undefined>
  readonly open: { readonly editor: string; readonly documentId: string; readonly title?: string }
}
export interface WorkbenchState {
  readonly workspaceId: string
  readonly workspacePath: string
  readonly project: Readonly<Project> | null
  readonly pageId: string
  readonly selectedIds: readonly string[]
  readonly editor: EditorIdentity
  readonly mode: 'edit' | 'simulate'
  readonly dirty: boolean
  readonly saving: boolean
  readonly revision: number
  readonly issues: readonly WorkbenchIssue[]
  readonly proposal: Readonly<Project> | null
}

export type WorkbenchSnapshot = WorkbenchState
interface WorkbenchHost {
  openExport(): unknown
  showProblems(): void
  runCommand(id: string, state: WorkbenchState, context?: HmiCommandContext): unknown
  registerIcon?(name: string, definition: WorkbenchIconDefinition): () => void
  isEditorMounted(key: string): boolean
}

interface Owner {
  controller: ProjectController
  views: readonly WorkbenchView[]
  treeItems: readonly WorkbenchTreeItem[]
  editors: readonly EditorIdentity[]
  setWorkspace(id: string, path?: string, resumeId?: string | null): void
  closeEditor(key: string, documentId: string): void
  validate(): void
  getSnapshot: ProjectController['getSnapshot']
  subscribe(listener: () => void): () => void
}

const owners = new WeakMap<HmiWorkbenchService, Owner>()
/** Internal controller access used by the workbench registrations. */
export function getWorkbenchInternal(service: HmiWorkbenchService): Owner { return owners.get(service)! }

function freezeData<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const field of Object.values(value)) freezeData(field)
    Object.freeze(value)
  }
  return value
}

function screenEditor(pageId: string): EditorIdentity {
  return { key: 'screen', documentId: pageId }
}

export class HmiWorkbenchService {
  #listeners = new Set<() => void>()
  #internalListeners = new Set<() => void>()
  #snapshot: WorkbenchState = {
    workspaceId: 'local', workspacePath: '', project: null, pageId: '', selectedIds: [], editor: screenEditor(''),
    mode: 'edit', dirty: false, saving: false, revision: 0, issues: [], proposal: null,
  }
  #unsubscribe: () => void
  #readOnlyProjects = new WeakMap<Project, Readonly<Project>>()
  #committedProject: Project | null = null

  constructor(private readonly host: WorkbenchHost) {
    const owner: Owner = {
      controller: createProjectController(createHmiApi('local'), 'local'), views: [], treeItems: [], editors: [],
      getSnapshot: () => owner.controller.getSnapshot(),
      subscribe: listener => { this.#internalListeners.add(listener); return () => { this.#internalListeners.delete(listener) } },
      setWorkspace: (workspaceId, workspacePath = '', resumeId) => {
        const changed = workspaceId !== this.#snapshot.workspaceId
        if (changed) {
          this.#unsubscribe()
          owner.controller.dispose()
          owner.controller = createProjectController(createHmiApi(workspaceId), workspaceId)
          this.#unsubscribe = owner.controller.subscribe(() => this.#controllerUpdated())
          owner.editors = []
        }
        if (changed || workspacePath !== this.#snapshot.workspacePath) {
          this.#publish({ workspaceId, workspacePath, ...(changed ? { proposal: null, editor: screenEditor(''), selectedIds: [] } : {}) })
        }
        owner.controller.start(resumeId)
      },
      closeEditor: (key, documentId) => {
        if (key === 'screen') return
        const index = owner.editors.findIndex(entry => entry.key === key && entry.documentId === documentId)
        if (index < 0) return
        owner.editors = owner.editors.filter((_, i) => i !== index)
        const current = this.#snapshot.editor
        this.#publish(current.key === key && current.documentId === documentId
          ? { editor: owner.editors[index] ?? owner.editors[index - 1] ?? screenEditor(this.#snapshot.pageId) }
          : {})
      },
      validate: () => {
        host.showProblems()
        if (!this.#snapshot.issues.length) owner.controller.actions.tell('未发现问题')
      },
    }
    owners.set(this, owner)
    this.#unsubscribe = owner.controller.subscribe(() => this.#controllerUpdated())
    this.#publish()
  }

  dispose = (): void => {
    this.#unsubscribe()
    getWorkbenchInternal(this).controller.dispose()
    this.#listeners.clear()
    this.#internalListeners.clear()
  }

  #readOnly(project: Project | null): Readonly<Project> | null {
    if (!project) return null
    let value = this.#readOnlyProjects.get(project)
    if (!value) {
      value = freezeData(clone(project))
      this.#readOnlyProjects.set(project, value)
    }
    return value
  }
  #controllerUpdated(): void {
    if (getWorkbenchInternal(this).getSnapshot().dragActiveRef.current) {
      for (const listener of this.#internalListeners) listener()
      return
    }
    this.#publish()
  }
  #publish(change: Partial<WorkbenchState> = {}): void {
    const owner = getWorkbenchInternal(this)
    const state = owner.getSnapshot()
    const previous = this.#snapshot
    const workspaceId = change.workspaceId ?? previous.workspaceId
    const workspacePath = change.workspacePath ?? previous.workspacePath
    const project = state.dragActiveRef.current ? this.#committedProject : state.project
    const sameProject = project?.id === this.#committedProject?.id && workspaceId === previous.workspaceId
    const samePage = sameProject && state.pageId === previous.pageId
    if (!sameProject) owner.editors = []
    const nextEditor = change.editor ?? previous.editor
    const editor = !sameProject || nextEditor.key === 'screen' ? screenEditor(state.pageId) : nextEditor
    const nextSelected = change.selectedIds ?? previous.selectedIds
    const selectedOnPage = new Set(state.page?.controls.map(control => control.id))
    const selectedIds = change.selectedIds ?? (samePage && nextSelected[0] === state.selectedId
      ? nextSelected.filter(id => selectedOnPage.has(id))
      : state.selectedId && selectedOnPage.has(state.selectedId) ? [state.selectedId] : [])
    const issues = state.detailedIssues === previous.issues ? previous.issues : freezeData(state.detailedIssues)
    const proposal = 'proposal' in change ? change.proposal : previous.proposal
    this.#committedProject = project
    const readProject = (): Readonly<Project> | null => this.#readOnly(project)
    this.#snapshot = Object.freeze({
      workspaceId, workspacePath, get project() { return readProject() },
      pageId: state.pageId, selectedIds: Object.freeze([...selectedIds]), editor: Object.freeze(editor),
      mode: state.preview ? 'simulate' : 'edit', dirty: state.dirty, saving: state.saving, revision: project?.revision ?? 0,
      issues, proposal: sameProject && proposal?.id === project?.id ? proposal ?? null : null,
    })
    for (const listener of this.#listeners) listener()
    for (const listener of this.#internalListeners) listener()
  }
  getSnapshot = (): WorkbenchState => this.#snapshot
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  openProject = (id: string, stillRequested?: () => boolean): Promise<void> =>
    getWorkbenchInternal(this).controller.actions.openProject(id, true, stillRequested)
  setPage = (id: string): void => {
    if (!this.#committedProject?.pages.some(page => page.id === id)) return
    getWorkbenchInternal(this).controller.actions.setPageId(id)
    this.select([])
    this.#publish({ editor: screenEditor(id) })
  }
  select = (ids: readonly string[]): void => {
    const page = this.#committedProject?.pages.find(item => item.id === this.#snapshot.pageId)
    const candidates = new Set(page?.controls.map(control => control.id))
    const selectedIds = [...new Set(ids)].filter(id => candidates.has(id))
    if (selectedIds.length === this.#snapshot.selectedIds.length && selectedIds.every((id, i) => this.#snapshot.selectedIds[i] === id)) return
    getWorkbenchInternal(this).controller.actions.setSelectedId(selectedIds[0] ?? '')
    this.#publish({ selectedIds })
  }
  locate = (scope: ProjectScope, pageId: string, controlId?: string): void => {
    if (!this.#matches(scope) || !this.#committedProject?.pages.some(page => page.id === pageId)) return
    this.setPage(pageId)
    if (controlId) this.select([controlId])
  }
  mutateProject = (recipe: (project: Project) => void, options: { history?: boolean; recordHistory?: boolean; immediateSave?: boolean } = {}): void =>
    getWorkbenchInternal(this).controller.actions.mutateProject(recipe, { ...options, recordHistory: options.history ?? options.recordHistory ?? true })
  save = (): Promise<boolean> => getWorkbenchInternal(this).controller.actions.save()
  setMode = (mode: WorkbenchState['mode']): void => getWorkbenchInternal(this).controller.actions.setPreview(mode === 'simulate')
  openEditor = (key: string, documentId: string, options?: { title?: string }): void => {
    if (key === 'screen') { this.setPage(documentId); return }
    if (!documentId || !this.#committedProject || !this.host.isEditorMounted(key)) return
    const owner = getWorkbenchInternal(this)
    if (!owner.views.some(view => view.slot === 'hmi.workbench.editor' && view.key === key)) return
    const previous = owner.editors.find(item => item.key === key && item.documentId === documentId)
    const title = options?.title?.trim() || previous?.title
    const entry: EditorIdentity = { key, documentId, ...(title ? { title } : {}) }
    if (!previous) owner.editors = [...owner.editors, entry]
    else if (previous.title !== title) owner.editors = owner.editors.map(item => item === previous ? entry : item)
    this.#publish({ editor: entry })
  }
  registerView = (view: WorkbenchView): (() => void) => {
    const owner = getWorkbenchInternal(this)
    if (!view.key.trim() || !view.title.trim()) throw new Error('Workbench view key and title are required')
    if (owner.views.some(item => item.slot === view.slot && item.key === view.key)) throw new Error('Duplicate workbench view: ' + view.key)
    const registered = Object.freeze({ ...view })
    owner.views = [...owner.views, registered].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    this.#publish()
    return () => {
      if (!owner.views.includes(registered)) return
      owner.views = owner.views.filter(item => item !== registered)
      if (registered.slot === 'hmi.workbench.editor') {
        for (const entry of owner.editors.filter(item => item.key === registered.key)) owner.closeEditor(entry.key, entry.documentId)
      }
      this.#publish()
    }
  }
  registerTreeItem = (item: WorkbenchTreeItem): (() => void) => {
    const owner = getWorkbenchInternal(this)
    if (!item.id.trim() || !item.title.trim() || !item.open.editor.trim() || !item.open.documentId.trim())
      throw new Error('Workbench tree item requires an id, title, editor and document')
    if (owner.treeItems.some(row => row.id === item.id)) throw new Error('Duplicate workbench tree item: ' + item.id)
    const registered = Object.freeze({ ...item, open: Object.freeze({ ...item.open }) })
    owner.treeItems = [...owner.treeItems, registered].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    this.#publish()
    return () => {
      if (!owner.treeItems.includes(registered)) return
      owner.treeItems = owner.treeItems.filter(row => row !== registered)
      if (!owner.treeItems.some(row => row.open.editor === registered.open.editor && row.open.documentId === registered.open.documentId))
        owner.closeEditor(registered.open.editor, registered.open.documentId)
      this.#publish()
    }
  }
  runCommand = (id: string, context?: HmiCommandContext): unknown => this.host.runCommand(id, this.#snapshot, context)
  openExport = (): unknown => this.host.openExport()
  registerIcon = (name: string, definition: WorkbenchIconDefinition): (() => void) => {
    if (!this.host.registerIcon) throw new Error('HMI icon registry is not available')
    return this.host.registerIcon(name, definition)
  }

  #matches(scope: ProjectScope): boolean {
    return scope.workspaceId === this.#snapshot.workspaceId && scope.projectId === this.#committedProject?.id
  }
  preview = (scope: ProjectScope, project: Project): boolean => {
    if (!this.#matches(scope) || project.id !== scope.projectId) return false
    this.#publish({ proposal: this.#readOnly(project) })
    return true
  }
  canApply = (scope: ProjectScope): boolean => this.#matches(scope)
    && !this.#snapshot.dirty && !this.#snapshot.saving && !getWorkbenchInternal(this).getSnapshot().dragActiveRef.current
    && !getWorkbenchInternal(this).getSnapshot().remotePending
  applied = (scope: ProjectScope): void => { if (this.#matches(scope)) this.#publish({ proposal: null }) }
  discard = (scope: ProjectScope): void => this.applied(scope)
}
