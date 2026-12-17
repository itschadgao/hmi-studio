import type { ReactNode } from 'react'
import type { Observable, HookProps } from '../snapshot.ts'
import { CanvasEditor } from './components/CanvasEditor.tsx'
import { PropertyInspector } from './components/PropertyInspector.tsx'
import { getWorkbenchInternal, type HmiWorkbenchService, type WorkbenchState, type WorkbenchView } from './service.ts'
import type { HmiCommand } from './commands.ts'
import type { WorkbenchIconSource } from './icons.ts'
import { ExportOutput } from './export/ExportOutput.tsx'
import type { ExportTask } from './export/tracker.ts'
import type { CommandUiAccess } from './commandUi.tsx'
import { hmiText } from './locale.ts'
import type { Job } from './domain/model.ts'
import { useProjectVariableChoices } from './variables/linkVariable.ts'
import { useHmiProjectVariables } from './variables/projectSimulation.ts'
import styles from './components/Workbench.module.css'

type ViewInput = {
  'hmi.workbench.editor': { documentId: string; active: boolean }
  'hmi.workbench.panel': { active: boolean }
  'hmi.workbench.inspector.tab': { selectedIds: readonly string[] }
  'hmi.workbench.status': {}
  'hmi.workbench.assistant': {}
}

export interface WorkbenchViews {
  renderView<V extends keyof ViewInput>(name: V, input: ViewInput[V], options?: { entryKey?: string; only?: string }): ReactNode
}

interface ViewResources {
  readonly commandAccess: CommandUiAccess
  readonly icons: Observable<ReadonlyMap<string, WorkbenchIconSource>>
  readonly fallback: WorkbenchIconSource
  readonly warnMissing: (name: string) => void
  readonly publishZoom: (percent: number, fit: boolean) => void
  readonly exportTasks: Observable<readonly ExportTask[]>
  readonly downloadUrl: (job: Job) => string
  readonly retryExport: (jobId: string) => void
  readonly revealExport: (job: Job) => void
}
interface BuiltinInjected {
  readonly hooks: {
    readonly controllerState: Observable<ReturnType<ReturnType<typeof getWorkbenchInternal>['getSnapshot']>>
    readonly publicWorkbench: Observable<WorkbenchState>
    readonly icons: ViewResources['icons']
    readonly exportTasks: ViewResources['exportTasks']
  }
  readonly run: (id: string) => unknown
  readonly registerCommand: (command: HmiCommand) => () => void
  readonly select: HmiWorkbenchService['select']
  readonly setPage: HmiWorkbenchService['setPage']
  readonly locate: HmiWorkbenchService['locate']
  readonly commandAccess: CommandUiAccess
  readonly fallback: WorkbenchIconSource
  readonly warnMissing: (name: string) => void
  readonly publishZoom: ViewResources['publishZoom']
  readonly downloadUrl: ViewResources['downloadUrl']
  readonly retryExport: ViewResources['retryExport']
  readonly revealExport: ViewResources['revealExport']
}
type Injected = HookProps<BuiltinInjected>

export function Screen({ documentId, useControllerState, usePublicWorkbench, useIcons, fallback, warnMissing, commandAccess, publishZoom, run, registerCommand, select, setPage }:
  { documentId: string } & Injected) {
  const state = useControllerState(value => value)
  const workspaceId = usePublicWorkbench(value => value.workspaceId)
  const selection = usePublicWorkbench(value => value.selectedIds)
  const icons = useIcons(value => value)
  const projectVariables = useHmiProjectVariables(workspaceId, state.project, state.preview)
  const page = state.project?.pages.find(item => item.id === documentId)
  if (!state.project || !page) return null
  return <CanvasEditor project={state.project} page={page} selectedId={state.selectedId} selectedIds={selection} showPageTabs={false}
    shellToolbar commandAccess={commandAccess} iconView={{ icons, fallback, warnMissing }} publishZoom={publishZoom}
    registerCommand={registerCommand} runCommand={run}
    onUndo={state.undo} onRedo={state.redo} canUndo={state.history.length > 0} canRedo={state.future.length > 0}
    importedNative={state.importedNative} isWeintek={state.isWeintek} fromTemplate={state.fromTemplate}
    preview={state.preview} grid={state.grid} snap={state.snap} values={state.values} resolution={state.resolution}
    projectValues={projectVariables.values} projectValuesError={projectVariables.error}
    dragActiveRef={state.dragActiveRef} onFinishDrag={state.finishControlDrag} onSelectPage={setPage} onSelectControl={id => select(id ? [id] : [])} onSelectControls={select}
    onAddPage={state.addPage} onCopyPage={state.copyPage} onRemovePage={state.removePage} onAddControl={state.addControl}
    onMutateControl={state.updateControl} onSnapshot={state.pushSnapshot}
    onMutatePage={mutate => state.mutateProject(project => { const match = project.pages.find(item => item.id === documentId); if (match) mutate(match) })}
    onToggleGrid={() => void run('hmi.grid')} onToggleSnap={() => void run('hmi.snap')} onResetValues={state.resetValues}
    onTriggerValueChange={(name, value) => state.setValues(previous => ({ ...previous, [name]: value }))} />
}

export function Properties({ useControllerState, usePublicWorkbench }: Injected) {
  const state = useControllerState(value => value)
  const ids = usePublicWorkbench(value => value.selectedIds)
  const workspaceId = usePublicWorkbench(value => value.workspaceId)
  const projectVariables = useProjectVariableChoices(workspaceId, state)
  if (!state.project) return null
  const selected = state.page?.controls.filter(control => ids.includes(control.id)) ?? []
  return <PropertyInspector project={state.project} page={state.page} selected={state.selected} selectedControls={selected}
    importedNative={state.importedNative} isWeintek={state.isWeintek} fromTemplate={state.fromTemplate}
    importInfo={state.importInfo} preview={state.preview}
    {...(projectVariables ? { projectVariables } : {})}
    onUpdatePage={patch => state.updatePage(page => { Object.assign(page, patch) })}
    {...(state.project.targetPlatform === 'flexem' ? {} : { onResizeScreen: state.resizeScreen })}
    onUpdateControl={state.updateControl} onDuplicateControl={state.duplicateControl} onRemoveControl={state.removeControl}
    onUpdateSelection={(selectedIds, mutate) => state.mutateProject(project => {
      for (const control of project.pages.find(page => page.id === state.pageId)?.controls ?? []) {
        if (selectedIds.includes(control.id)) mutate(control)
      }
    }, { recordHistory: true })}
    onLayerControl={(_id, direction) => state.layerControl(direction)} onSnapshot={state.pushSnapshot} />
}

export function Problems({ usePublicWorkbench, locate }: Injected) {
  const state = usePublicWorkbench(value => value)
  if (!state.issues.length) return <p className={styles.panelEmpty}>未发现问题</p>
  const scope = { workspaceId: state.workspaceId, projectId: state.project?.id ?? '' }
  return <ul className={styles.problemList}>{state.issues.map(issue => <li key={issue.id}>
    <button type="button" className={styles.problemRow} onClick={() => locate(scope, issue.pageId, issue.controlId)}>
      <span>{issue.message}</span><small>定位控件</small>
    </button>
  </li>)}</ul>
}

export function Output({ useExportTasks, downloadUrl, retryExport, revealExport }: Injected) {
  const tasks = useExportTasks(value => value)
  if (!tasks.length) return <p className={styles.panelEmpty}>{hmiText.emptyOutput}</p>
  return <ExportOutput tasks={tasks} downloadUrl={downloadUrl} labels={hmiText.exportOutput} onRetry={retryExport} onReveal={revealExport} />
}
export function ConnectionStatus({ useControllerState }: Injected) {
  const { project, liveConnected } = useControllerState(value => value)
  if (!project) return null
  return <>
    <span><i className={`${styles.dot} ${liveConnected ? styles.dotGreen : styles.dotOrange}`} />{liveConnected ? '本地工程已连接' : '本地连接中断'}</span>
  </>
}

export const builtinViews = [
  { slot: 'hmi.workbench.panel', key: 'problems', title: '问题', icon: 'warning', order: 10 },
  { slot: 'hmi.workbench.panel', key: 'output', title: '输出', icon: 'output', order: 20 },
  { slot: 'hmi.workbench.editor', key: 'screen', title: '画面', icon: 'screen', order: 10 },
  { slot: 'hmi.workbench.inspector.tab', key: 'properties', title: '控件属性', icon: 'properties', order: 10 },
] as const satisfies readonly WorkbenchView[]

export function builtinViewBindings(workbench: HmiWorkbenchService,
  registerCommand: BuiltinInjected['registerCommand'], stage: ViewResources): BuiltinInjected {
  const internal = getWorkbenchInternal(workbench)
  return {
    hooks: { controllerState: internal, publicWorkbench: workbench, icons: stage.icons, exportTasks: stage.exportTasks },
    run: workbench.runCommand, registerCommand, select: workbench.select, setPage: workbench.setPage, locate: workbench.locate,
    commandAccess: stage.commandAccess, fallback: stage.fallback, warnMissing: stage.warnMissing, downloadUrl: stage.downloadUrl, publishZoom: stage.publishZoom,
    retryExport: stage.retryExport, revealExport: stage.revealExport,
  }
}
