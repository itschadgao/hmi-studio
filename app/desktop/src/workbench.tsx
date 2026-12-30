import { useSyncExternalStore } from 'react'
import { createSnapshotStore, type HookProps, type Observable } from './snapshot.ts'
import { hmiFetch, type EditorContext, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import type { HmiWorkbenchRootProps, WorkbenchInjected, WorkbenchRoute } from './workbench/components/HmiWorkbenchRoot.tsx'
import { HmiWorkbenchService, getWorkbenchInternal } from './workbench/service.ts'
import { HmiCommandsService, registerCoreCommands } from './workbench/commands.ts'
import type { CommandModel, CommandUiAccess } from './workbench/commandUi.tsx'
import { hmiText } from './workbench/locale.ts'
import { createWorkbenchIcons } from './workbench/icons.ts'
import { createWorkbenchLayoutStore } from './workbench/workbenchLayout.ts'
import { createExportWorkflow } from './workbench/export/workflow.ts'
import { builtinViews, builtinViewBindings, Screen, Problems, Output, Properties, ConnectionStatus } from './workbench/views.tsx'
import { References, Variables, registerVariableViews, variableViewBindings } from './workbench/variables/views.tsx'
import { VariableInspector } from './workbench/variables/VariableInspector.tsx'
import { AgentDraftPanel, createAgentReview } from './agentDraft.tsx'

function bindHooks<T extends { hooks: Record<string, Observable<unknown>> }>({ hooks, ...entries }: T): HookProps<T> {
  const selectors = Object.entries(hooks).map(([name, source]) => [
    'use' + name[0]!.toUpperCase() + name.slice(1),
    function useSnapshot<Selected>(select: (value: unknown) => Selected) {
      return select(useSyncExternalStore(source.subscribe, source.getSnapshot))
    },
  ])
  return { ...entries, ...Object.fromEntries(selectors) } as HookProps<T>
}

function publishCanvas(workbench: HmiWorkbenchService) {
  const internal = getWorkbenchInternal(workbench)
  let saved = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let busy = false
  let alive = true
  let desired: (EditorContext & { dirty: boolean }) | null = null

  async function send() {
    if (!alive || busy) return
    const key = JSON.stringify(desired)
    if (key === saved) return
    busy = true
    try {
      await hmiFetch('/editor-context/current', 'PUT', desired)
      saved = key
    } catch (error) {
      console.warn('Unable to publish the current canvas', error)
    } finally {
      busy = false
      // Only run immediately when the desired state changed during this request.
      if (key !== JSON.stringify(desired)) void send()
    }
  }
  const update = () => {
    const record = internal.getSnapshot()
    const selected = workbench.getSnapshot()
    desired = record.workspaceView === 'editor' && record.project ? {
      workspaceId: selected.workspaceId, projectId: record.project.id, pageId: record.pageId,
      selection: [...selected.selectedIds], revision: record.project.revision,
      dirty: record.dirty || record.saving || record.dragActiveRef.current,
    } : null
    clearTimeout(timer)
    if (JSON.stringify(desired) !== saved) timer = setTimeout(() => void send(), 100)
  }
  const unsubscribe = internal.subscribe(update)
  return () => {
    alive = false
    unsubscribe()
    clearTimeout(timer)
  }
}

export function createDesktopWorkbench(onSettings: () => void, onAgentSetup: () => void) {
  const route = createSnapshotStore<WorkbenchRoute | null>(null)
  const commands = new HmiCommandsService()
  const icons = createWorkbenchIcons()
  const workbench: HmiWorkbenchService = new HmiWorkbenchService({
    openExport: () => exports.begin(),
    showProblems: () => workbench.runCommand('hmi.show-problems'),
    runCommand: commands.run,
    registerIcon: icons.register,
    isEditorMounted: key => key === 'screen' || key === 'variables',
  })
  const internal = getWorkbenchInternal(workbench)
  const exports = createExportWorkflow(workbench)
  const review = createAgentReview(workbench)
  const layout = createWorkbenchLayoutStore()
  const commandModel = createSnapshotStore<CommandModel>({ commands: [], recent: [] })
  const zoom = createSnapshotStore({ percent: 100, fit: true })
  const viewport = createSnapshotStore({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight })
  const editorState = () => ({
    workspaceId: workbench.getSnapshot().workspaceId,
    proposal: workbench.getSnapshot().proposal,
    state: internal.getSnapshot(),
  })
  const editor = createSnapshotStore(editorState())
  const treeBadges = createSnapshotStore<Readonly<Record<string, number | undefined>>>({})
  const reportable = (projectId: string) => {
    const state = workbench.getSnapshot()
    return { workspaceId: state.workspaceId, projectId: projectId || state.project?.id || '' }
  }
  const commandAccess: CommandUiAccess = {
    run: workbench.runCommand,
    enabled: (id, context) => commands.isEnabled(id, workbench.getSnapshot(), context),
    menuCommands: (name, context) => commands.forContext(name, workbench.getSnapshot(), context),
    overlapControls: context => {
      const project = internal.getSnapshot().project
      if (project?.id !== context.projectId || !context.controlIds) return []
      const controls = project?.pages.find(page => page.id === context.pageId)?.controls || []
      return context.controlIds.flatMap(id => controls.find(control => control.id === id) ?? [])
    },
  }
  const kit = bindHooks(builtinViewBindings(workbench, commands.register, {
    commandAccess, icons, fallback: icons.fallback, warnMissing: icons.warnMissing,
    publishZoom: (percent, fit) => {
      const previous = zoom.getSnapshot()
      if (previous.percent !== percent || previous.fit !== fit) zoom.set({ percent, fit })
    },
    exportTasks: exports.tasks, downloadUrl: exports.downloadUrl, retryExport: exports.retry, revealExport: exports.reveal,
  }))
  const variables = bindHooks(variableViewBindings(workbench))
  const disposers = [
    ...builtinViews.map(view => workbench.registerView(view)),
    registerVariableViews(workbench),
    registerCoreCommands(commands, workbench, hmiText.commands),
  ]
  const available = createSnapshotStore(internal.views)
  const setModel = () => commandModel.set({ commands: commands.getSnapshot(), recent: commands.getRecent() })
  setModel()
  disposers.push(commands.subscribe(setModel))
  disposers.push(internal.subscribe(() => {
    const next = editorState()
    if (!next.state.dragActiveRef.current) editor.set(next)
    const count = next.state.project?.variables.length
    if (treeBadges.getSnapshot()['hmi.variables'] !== count) treeBadges.set({ 'hmi.variables': count })
  }))
  disposers.push(publishCanvas(workbench))
  const onResize = () => viewport.set({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight })
  const onKey = (event: KeyboardEvent) => commands.dispatch(event, workbench.getSnapshot())
  window.addEventListener('resize', onResize)
  window.addEventListener('keydown', onKey, true)
  const refresh = () => {
    void review.refresh()
    const controller = internal.getSnapshot()
    if (controller.workspaceView === 'projects') void controller.refreshProjects()
  }
  window.addEventListener('focus', refresh)
  const refreshHome = setInterval(() => {
    if (!document.hidden && internal.getSnapshot().workspaceView === 'projects') void internal.getSnapshot().refreshProjects()
  }, 5000)

  const props = bindHooks({
    hooks: {
      workbench: editor, availableViews: available, publicState: workbench, assistantBadge: review.badge, shellRoute: route,
      editors: { getSnapshot: () => internal.editors, subscribe: internal.subscribe },
      treeItems: { getSnapshot: () => internal.treeItems, subscribe: internal.subscribe },
      treeBadges, exportTasks: exports.tasks, commandModel, zoom, icons,
      exportPrerequisites: exports.prerequisites, exportBusy: exports.busy,
    },
    openEditor: workbench.openEditor, closeEditor: internal.closeEditor,
    setAssistantVisible: review.visible, onOpenSettings: onSettings,
    closeProposal: () => workbench.discard(reportable('')),
    openWorkspaceProject: async (workspaceId, projectId) => {
      if (workspaceId !== workbench.getSnapshot().workspaceId) return
      await workbench.openProject(projectId)
    },
    run: workbench.runCommand, registerCommand: commands.register,
    commandAccess, fallbackIcon: icons.fallback, warnMissingIcon: icons.warnMissing,
    locateControl: context => {
      if (context.pageId) workbench.locate(reportable(context.projectId ?? ''), context.pageId, context.controlId)
    },
    dismissExport: exports.dismiss, beginExport: exports.begin, prepareWeintek: exports.enableWeintek,
    prepareFlexem: exports.installFlexem, portalResult: exports.portalResult,
  } satisfies WorkbenchInjected)

  // The inspector follows the open editor: variable details beside the variable table, control properties elsewhere.
  const Inspector = () => variables.useWorkbench(state => state.editor.key) === 'variables'
    ? <VariableInspector {...variables} />
    : <Properties {...kit} />
  const useDocumentViewport = () => useSyncExternalStore(viewport.subscribe, viewport.getSnapshot)
  const renderView: HmiWorkbenchRootProps['renderView'] = (slot, owner, options) => {
    const entry = options as { entryKey?: string; only?: string } | undefined
    switch (slot) {
      case 'hmi.workbench.editor': {
        const editorOwner = owner as unknown as { documentId: string }
        return entry?.entryKey === 'screen'
          ? <Screen {...kit} documentId={editorOwner.documentId} />
          : entry?.entryKey === 'variables' ? <Variables {...variables} /> : null
      }
      case 'hmi.workbench.inspector.tab': return <Inspector />
      case 'hmi.workbench.panel':
        switch (entry?.entryKey) {
          case 'problems': return <Problems {...kit} />
          case 'output': return <Output {...kit} />
          case 'references': return <References {...variables} />
          default: return null
        }
      case 'hmi.workbench.assistant': return <AgentDraftPanel review={review} workbench={workbench} openSetup={onAgentSetup} />
      case 'hmi.workbench.status': return <ConnectionStatus {...kit} />
      default: return null
    }
  }

  function waitForSave() {
    if (!workbench.getSnapshot().saving) return null
    return new Promise<void>(resolve => {
      const stop = workbench.subscribe(() => {
        if (!workbench.getSnapshot().saving) { stop(); resolve() }
      })
    })
  }
  async function flush(): Promise<boolean> {
    if (internal.getSnapshot().dragActiveRef.current) return false
    await waitForSave()
    return !workbench.getSnapshot().dirty || await workbench.save()
  }

  return {
    route,
    /** True while a project is open in the editor. */
    editing: {
      subscribe: internal.subscribe,
      getSnapshot: () => internal.getSnapshot().workspaceView === 'editor' && Boolean(internal.getSnapshot().project),
    },
    hasDraft: () => workbench.getSnapshot().dirty,
    waitForSave,
    pauseAutosave: (paused: boolean) => internal.getSnapshot().pauseAutosave(paused),
    async saveForNavigation() {
      if (!await flush()) throw new Error(internal.getSnapshot().error || '请先完成当前编辑并解决保存问题。')
    },
    async showProjects(options?: { discardChanges?: boolean }) {
      if (!options?.discardChanges && !await flush()) {
        const current = internal.getSnapshot()
        if (!current.error) current.setError('无法保存当前工程，请先处理工程问题或修订冲突。')
        return false
      }
      return internal.getSnapshot().showProjects(options)
    },
    props: {
      ...props, useDocumentViewport, renderView,
      useStore: <T,>(select: (value: ReturnType<typeof layout.getSnapshot>) => T) =>
        select(useSyncExternalStore(layout.subscribe, layout.getSnapshot)),
      actions: layout.actions,
    } satisfies HmiWorkbenchRootProps,
    async goodbye(): Promise<void> {
      const ok = await flush()
      if (!ok && !internal.getSnapshot().error) internal.getSnapshot().setError('请先完成当前编辑并解决保存问题。')
      window.hmiDesktop.finishClose(ok)
    },
    async switchWorkspace(workspace: HmiWorkspace, stillRequested: () => boolean = () => true): Promise<boolean> {
      if (!workspace.available || workspace.id === route.getSnapshot()?.workspace.id || !stillRequested()) return false
      if (!await flush() || !stillRequested() || !await internal.getSnapshot().showProjects() || !stillRequested()) return false
      internal.setWorkspace(workspace.id, workspace.path, null)
      route.set({ workspace })
      return true
    },
    /** Open a project of another workspace: save, switch workspace, then open the project there. */
    async openIn(workspace: HmiWorkspace, projectId: string, stillRequested?: () => boolean): Promise<boolean> {
      if (workspace.id !== route.getSnapshot()?.workspace.id && !await this.switchWorkspace(workspace, stillRequested)) return false
      const sameWorkspace = () => workspace.id === route.getSnapshot()?.workspace.id && (stillRequested?.() ?? true)
      await workbench.openProject(projectId, sameWorkspace)
      return sameWorkspace()
    },
    showPage(id: string) { workbench.setPage(id) },
    dispose() {
      disposers.reverse().forEach(dispose => dispose())
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('focus', refresh)
      clearInterval(refreshHome)
      review.dispose()
      exports.dispose()
      commands.dispose()
      workbench.dispose()
    },
  }
}
