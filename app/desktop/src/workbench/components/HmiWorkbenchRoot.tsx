import { AlertDialog, Dialog, KitButton, TextField } from '../../ui-kit/index.tsx'
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import { placeInTitlebar } from './titlebarSlot.ts'
import type { Observable, HookProps, SelectorHook } from '../../snapshot.ts'
import type { EditorIdentity, WorkbenchView, WorkbenchSnapshot } from '../service.ts'
import type { ProjectSnapshot } from '../controller.ts'
import type { HmiCommand, HmiCommandContext } from '../commands.ts'
import { CommandButton, CommandContextMenu, commandTitle, type CommandModel, type CommandUiAccess, type MenuTarget } from '../commandUi.tsx'
import { CommandPalette } from '../commandPalette.tsx'
import { WorkbenchIcon, type IconView } from './WorkbenchIcon.tsx'
import { CanvasIcon, ControlKindIcon } from './icons.tsx'
import { ProjectSwitcher } from './ProjectSwitcher.tsx'
import { CanvasInsertMenu } from './CanvasEditor.tsx'
import { zoomPresets } from '../hooks/useCanvasViewport.ts'
import { ExportPrerequisitesDialog } from '../export/ExportPrerequisitesDialog.tsx'
import type { ExportPrerequisite } from '../export/prerequisites.ts'
import type { WorkbenchIconSource } from '../icons.ts'
import { hmiText } from '../locale.ts'
import { toolbarVisibility } from '../toolbarVisibility.ts'
import { ProjectHome, type HomeKind, type HomeProject } from './ProjectHome.tsx'
import { NewPlcProjectDialog, PlcProjectList, PlcProjectPage, usePlcProjects } from '../../plc/PlcProjects.tsx'
import { usePlcLicence } from '../../plc/PlcModule.tsx'
import { useOnReturn } from '../../plc/useOnReturn.ts'
import { useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import { ProjectContext } from '../../ProjectManagement.tsx'
import { ProjectTree } from './ProjectTree.tsx'
import { forgetRecentProject } from '../recentProjects.ts'
import { platformForProject, type ProjectSummary } from '../domain/platforms.ts'
import { reorderIds } from '../treeOrder.ts'
import type { WorkbenchTreeItem } from '../service.ts'
import type { ExportTask } from '../export/tracker.ts'
import type { HmiWorkspace } from '../api/hmiApi.ts'
import type { WorkbenchViews } from '../views.tsx'
import type { WorkbenchLayout, createWorkbenchLayoutStore } from '../workbenchLayout.ts'
import { ImportExportModals, type ImportExportModalsProps } from './ImportExportModals.tsx'
import { clone, uid, type Kind } from '../domain/model.ts'
import { createHmiApi, type PortalState } from '../api/hmiApi.ts'
import { SiemensConnection } from './SiemensConnection.tsx'
import { ProposalInspector, ProposalPreview } from './ProposalPreview.tsx'
import { ProjectWizard } from './ProjectWizard.tsx'
import {
  IconChevronDownOutlineRegular, IconCloseOutlineRegular,
  IconDownloadOutlineRegular,
  IconPlayOutlineRegular, IconSparkleRegular, Menu, Tooltip,
} from '../../ui-primitives.ts'
import { PageSwitcher } from './PageSwitcher.tsx'
import styles from './Workbench.module.css'

export interface WorkbenchRoute {
  readonly workspace: HmiWorkspace
}

export interface WorkbenchInjected {
  readonly hooks: {
    workbench: Observable<{ workspaceId: string; proposal: WorkbenchSnapshot['proposal']; state: ProjectSnapshot }>
    availableViews: Observable<readonly WorkbenchView[]>
    editors: Observable<readonly EditorIdentity[]>
    treeItems: Observable<readonly WorkbenchTreeItem[]>
    treeBadges: Observable<Readonly<Record<string, number | undefined>>>
    exportTasks: Observable<readonly ExportTask[]>
    shellRoute: Observable<WorkbenchRoute | null>
    publicState: Observable<WorkbenchSnapshot>
    assistantBadge: Observable<number>
    commandModel: Observable<CommandModel>
    zoom: Observable<{percent: number; fit: boolean}>
    icons: Observable<ReadonlyMap<string, WorkbenchIconSource>>
    exportPrerequisites: Observable<readonly ExportPrerequisite[]>
    exportBusy: Observable<boolean>
  }
  readonly setAssistantVisible: (visible: boolean) => void
  readonly openEditor: (key: string, documentId: string, options?: { title?: string }) => void
  readonly locateControl: (context: HmiCommandContext) => void
  readonly closeEditor: (key: string, documentId: string) => void
  readonly onOpenSettings: (section?: string) => void
  readonly closeProposal: () => void
  readonly run: (id: string, context?: HmiCommandContext) => unknown
  readonly commandAccess: CommandUiAccess
  readonly fallbackIcon: WorkbenchIconSource
  readonly warnMissingIcon: (name: string) => void
  readonly dismissExport: () => void
  readonly beginExport: () => Promise<void>
  readonly prepareWeintek: () => Promise<void>
  readonly prepareFlexem: (source: string) => Promise<void>
  readonly portalResult: (projectId: string, result: PortalState) => void
  readonly registerCommand: (command: HmiCommand) => () => void
  readonly openWorkspaceProject: (workspaceId: string, projectId: string) => Promise<void>
}
export type HmiWorkbenchRootProps = WorkbenchViews & HookProps<WorkbenchInjected> & {
  useDocumentViewport(): { width: number; height: number }
  useStore: SelectorHook<WorkbenchLayout>
  actions: ReturnType<typeof createWorkbenchLayoutStore>['actions']
  /** Host title bar to render the editor toolbar into; omitted renders it in place. */
  titlebarSlot?: HTMLElement | null | undefined
  /** Registered workspaces offered by the title-bar project switcher. */
  workspaces?: readonly HmiWorkspace[] | undefined
  /** Switches to another workspace and opens one of its projects. */
  onOpenInWorkspace?: ((workspace: HmiWorkspace, projectId: string) => void) | undefined
  onHome?: (() => void) | undefined
  /** Changes when the workspace is chosen again in the sidebar: leave a PLC project page for the home. */
  homeVisit?: number | undefined
}

export function HmiWorkbenchRoot(props: HmiWorkbenchRootProps) {
  const route = props.useShellRoute(value => value)
  return route ? <WorkspaceEditor key={route.workspace.id} {...props} route={route} />
    : <div className={styles.emptyCanvas} role="status">{hmiText.shell.shellOpening}</div>
}

interface WorkspaceEditorProps extends HmiWorkbenchRootProps {
  readonly route: WorkbenchRoute
}

const text = hmiText.commands
const categories = hmiText.categories
const shell = hmiText.shell
const pane = hmiText.pane
const inspectionTabs = [{ id: 'properties', label: shell.properties }, { id: 'assistant', label: text.assistant }] as const
type InspectionTab = typeof inspectionTabs[number]['id']
type Drawer = 'left' | 'right'
const projectDockMin = 1200
const inspectionDockMin = 880
type ProjectAction = 'create' | 'import'
type WorkspaceAction = ProjectAction | 'rename'

function homeProject(summary: ProjectSummary, workspaceId: string): HomeProject {
  const platform = platformForProject(summary.nativeSource, summary.targetPlatform)
  return { id: summary.id, workspaceId, name: summary.name, exportable: summary.targetPlatform !== 'siemens', platform: platform.editor, platformMark: platform.mark,
    pageCount: summary.pages, modifiedAt: summary.updated }
}


function WorkspaceEditor({
  commandAccess, fallbackIcon, warnMissingIcon, useCommandModel, useZoom, useIcons, useExportPrerequisites, useExportBusy,
  dismissExport, beginExport, prepareWeintek, prepareFlexem, portalResult, locateControl, useTreeItems, useTreeBadges, useExportTasks,
  onOpenSettings, useWorkbench, useAvailableViews, useEditors, usePublicState, useAssistantBadge, openEditor, closeEditor, setAssistantVisible, useStore, actions, closeProposal, run, renderView, registerCommand,
  route, useDocumentViewport, openWorkspaceProject, titlebarSlot, workspaces, onOpenInWorkspace, onHome, homeVisit,
}: WorkspaceEditorProps) {
  const { workspace } = route
  const hub = useContext(ProjectContext)
  const assistantTitle = 'Agent 草案'
  const api = useMemo(() => createHmiApi(workspace.id), [workspace.id])
  const loadWorkspaceProjects = useCallback(async (workspaceId: string) =>
    (await createHmiApi(workspaceId).listProjects()).map(row => homeProject(row, workspaceId)), [])
  const snapshot = useWorkbench(value => value)
  const hmi = snapshot.state
  const layout = useStore(value => value)
  const { projectsShown, leftWidth, rightWidth } = layout
  const { configureLayout } = actions
  const views = useAvailableViews(value => value)
  const editors = useEditors(value => value)
  const publicState = usePublicState(value => value)
  const badge = useAssistantBadge(value => value)
  const commandModel = useCommandModel(value => value)
  const toolbar = toolbarVisibility(commandModel.commands, publicState.editor.key, publicState.selectedIds.length)
  const zoom = useZoom(value => value)
  const icons = useIcons(value => value)
  const iconView: IconView = { icons, fallback: fallbackIcon, warnMissing: warnMissingIcon }
  const missingExport = useExportPrerequisites(value => value)
  const exportBusy = useExportBusy(value => value)
  const command = (id: string) => commandModel.commands.find(row => row.id === id)
  const commandButton = (id: string, label?: string, pressed?: boolean) =>
    <CommandButton key={id} command={command(id)} access={commandAccess} icon={iconView} {...(label ? { label } : {})}
      {...(pressed === undefined ? {} : { pressed })} />
  const panelViews = views.filter(view => view.slot === 'hmi.workbench.panel')
  const editorViews = views.filter(view => view.slot === 'hmi.workbench.editor')
  const inspectorViews = views.filter(view => view.slot === 'hmi.workbench.inspector.tab')
  const pluginEditors = editors.filter(editor => editorViews.some(view => view.key === editor.key))
  const displayedTreeItems = useTreeItems(items => items).filter(item =>
    item.open.editor === 'screen' ? Boolean(hmi.project?.pages.some(page => page.id === item.open.documentId))
      : editorViews.some(view => view.key === item.open.editor))
  const treeBadges = useTreeBadges(value => value)
  const exportTasks = useExportTasks(value => value)
  const exporting = exportTasks.find(task => task.job.status === 'queued' || task.job.status === 'running')
  const editing = hmi.workspaceView === 'editor' && Boolean(hmi.project)
  const editable = editing && !hmi.preview && !hmi.importedNative
  const screenEditor = publicState.editor.key === 'screen'

  const activePanel = panelViews.find(view => view.key === layout.panelView) ?? panelViews[0]
  const { width: documentWidth } = useDocumentViewport()
  const workbenchRef = useRef<HTMLDivElement>(null)
  const projectToggle = useRef<HTMLButtonElement>(null)
  const inspectionToggle = useRef<HTMLButtonElement>(null)
  const tabsId = useId()
  const [measuredWidth, setMeasuredWidth] = useState(0)
  const [inspectionTab, setInspectionTab] = useState<InspectionTab>('properties')
  const [openDrawer, setOpenDrawer] = useState<Drawer | null>(null)

  // Measure the workbench itself so panel placement follows its available width.
  useEffect(() => {
    const frame = workbenchRef.current
    if (!frame) return
    let previousWidth = frame.clientWidth
    setMeasuredWidth(previousWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const width = frame.clientWidth
      if (width === previousWidth) return
      const focused = frame.contains(document.activeElement) ? document.activeElement : null
      if (previousWidth >= inspectionDockMin && width < inspectionDockMin && focused?.closest('[data-hmi-right-pane]')) {
        setOpenDrawer('right')
      } else if (previousWidth >= projectDockMin && width < projectDockMin && focused?.closest('[data-hmi-project-pane]')) {
        setOpenDrawer('left')
      }
      previousWidth = width
      setMeasuredWidth(width)
    })
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])

  const viewport = measuredWidth || documentWidth
  const leftDocked = viewport >= projectDockMin
  const rightDocked = viewport >= inspectionDockMin
  const activeDrawer = openDrawer === 'left' && !leftDocked || openDrawer === 'right' && !rightDocked ? openDrawer : null
  const projectVisible = leftDocked ? projectsShown : activeDrawer === 'left'
  const inspectionVisible = rightDocked || activeDrawer === 'right'
  const assistantShown = editing && inspectionVisible && inspectionTab === 'assistant'
  const canvasReserve = viewport >= 1920 ? 1100 : viewport >= 1280 ? 750 : 600
  const panelBudget = viewport - canvasReserve - 2
  const rightBudget = panelBudget - (leftDocked && projectVisible ? 180 : 0)
  const effectiveRight = rightDocked ? Math.min(rightWidth, Math.max(240, rightBudget)) : rightWidth
  const effectiveLeft = leftDocked ? Math.min(leftWidth, Math.max(180, panelBudget - effectiveRight)) : leftWidth

  useEffect(() => {
    if (!activeDrawer) return
    const panel = document.getElementById(tabsId + (activeDrawer === 'left' ? '-project-pane' : '-right-pane'))
    if (panel && !panel.contains(document.activeElement)) panel.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus()
  }, [activeDrawer, tabsId])
  const [modal, setModal] = useState<'none' | WorkspaceAction | 'rename-page' | 'flexem'>('none')
  const [importBusy, setImportBusy] = useState(false)
  const [rename, setRename] = useState('')
  const [renamePageId, setRenamePageId] = useState('')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [insertOpen, setInsertOpen] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState<MenuTarget | null>(null)
  const homeRows = useMemo(() => hmi.projectList.map(row => homeProject(row, workspace.id)), [hmi.projectList, workspace.id])
  // Projects an agent imported or created over MCP appear when the engineer comes back to the window.
  useOnReturn(() => { void hmi.refreshProjects() })
  // PLC projects share the workspace home with HMI projects.
  const plc = usePlcProjects(workspace.id)
  const plcLocked = usePlcLicence()
  const [homeKind, setHomeKind] = useState<HomeKind>('hmi')
  const [plcOpen, setPlcOpen] = useState('')
  const [plcPlace, setPlcPlace] = useState<{ key: string }>()
  const [plcCreating, setPlcCreating] = useState(false)
  const [weintekName, setWeintekName] = useState<string>()
  useEffect(() => { setPlcOpen('') }, [workspace.id, homeVisit])
  const request = hub?.request
  const finish = hub?.setRequest
  const native = hub?.native
  useEffect(() => {
    if (!native) return
    native.current = kind => {
      if (kind === 'plc') {
        if (plcLocked) { hmi.setError(plcLocked); return }
        setPlcCreating(true)
      } else void openProjectAction(kind === 'import' ? 'import' : 'create')
    }
    return () => { native.current = null }
  })
  // After the registration above, so a request that creates something finds its handler.
  useEffect(() => {
    if (request?.workspace !== workspace.id) return
    setPlcOpen(request.kind === 'plc' ? request.id ?? '' : '')
    setPlcPlace(request.place ? { key: request.place } : undefined)
    setHomeKind(request.kind)
    setWeintekName(request.weintek)
    if (request.create) hub?.create(request.create)
    finish?.(undefined)
  }, [request, workspace.id, finish])
  const refreshInventory = hub?.inventory.refresh
  useEffect(() => { refreshInventory?.() }, [refreshInventory, hmi.projectList, plc.projects])
  const loadPreview = useMemo(() => (row: HomeProject) => api.getProject(row.id), [api])
  const [managerTarget, setManagerTarget] = useState<HomeProject | null>(null)
  const [renameTarget, setRenameTarget] = useState<HomeProject | null>(null)
  const [managerBusy, setManagerBusy] = useState(false)
  useWorkbenchFocus({ homeKind, plcDetailOpen: !!plcOpen, hmiProjectId: editing ? hmi.project?.id : undefined,
    pageId: editing ? hmi.page?.id : undefined,
    dirty: hmi.dirty, busy: hmi.switchingProject || importBusy || managerBusy })

  const handleEnableWeintek = async (): Promise<void> => {
    setImportBusy(true)
    try {
      const status = await api.enableWeintek()
      await hmi.loadEnvironment(true)
      hmi.tell(status.available ? '威纶通组件已就绪' : status.reason)
    } catch (e) {
      hmi.setError(String(e instanceof Error ? e.message : e))
    } finally {
      setImportBusy(false)
    }
  }

  const runImport = async (fn: () => Promise<{ project: typeof hmi.project & object; info: NonNullable<typeof hmi.importInfo> } | { project: NonNullable<typeof hmi.project>; info: NonNullable<typeof hmi.importInfo> }>): Promise<void> => {
    setImportBusy(true)
    try {
      const res = await fn()
      await openWorkspaceProject(workspace.id, res.project.id)
      await hmi.refreshProjects()
      setModal('none')
      const skipped = res.info.skipped_pages?.length ?? 0
      hmi.tell(`导入成功：${res.project.name}（${res.project.pages.length} 个画面，${res.project.variables.length} 个变量，${res.info.editable_controls} 个可编辑控件${skipped ? `；${skipped} 个画面无法读取：${res.info.skipped_pages.slice(0, 3).join('、')}` : ''}）`)
    } catch (e) {
      hmi.setError(String(e instanceof Error ? e.message : e))
    } finally {
      setImportBusy(false)
    }
  }

  const activeProposal = snapshot.proposal
  const currentProjectId = hmi.project?.id ?? ''

  function resize(event: PointerEvent<HTMLDivElement>, side: Drawer): void {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const target = event.currentTarget
    const origin = event.clientX
    const field = side === 'left' ? 'leftWidth' : 'rightWidth'
    const width = side === 'left' ? effectiveLeft : effectiveRight
    const move = (e: globalThis.PointerEvent): void => configureLayout({ [field]: width + (side === 'left' ? 1 : -1) * (e.clientX - origin) })
    target.addEventListener('pointermove', move)
    target.addEventListener('lostpointercapture', () => target.removeEventListener('pointermove', move), { once: true })
  }

  function closeDrawer(side: Drawer): void {
    setOpenDrawer(null)
    const toggle = side === 'left' ? projectToggle : inspectionToggle
    toggle.current?.focus()
  }

  function selectInspection(tab: InspectionTab): void {
    setInspectionTab(tab)
    if (!rightDocked || tab === 'assistant') setOpenDrawer('right')
  }

  function toggleAssistant(): void {
    if (assistantShown) {
      setInspectionTab('properties')
      if (activeDrawer === 'right') closeDrawer('right')
      else if (openDrawer === 'right') setOpenDrawer(null)
    } else {
      selectInspection('assistant')
    }
  }

  function openTreeEditor(key: string, documentId: string, title?: string): void {
    openEditor(key, documentId, title ? { title } : undefined)
    if (activeDrawer === 'left') closeDrawer('left')
  }

  async function openProjectAction(kind: ProjectAction): Promise<void> {
    if (hmi.dirty && !await hmi.save()) return
    setModal(kind)
  }

  async function openProjectIn(workspaceId: string, projectId: string): Promise<void> {
    try { await openWorkspaceProject(workspaceId, projectId) } catch (reason) {
      hmi.setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const commandHandlers = useRef<Record<string, (context?: HmiCommandContext) => unknown>>({})
  const editControls = (action: 'copy' | 'delete' | 'up' | 'down' | 'top' | 'bottom', context?: HmiCommandContext): void => {
    if (!hmi.project || context?.projectId && context.projectId !== hmi.project.id) return
    const pageId = context?.pageId ?? hmi.pageId
    const target = context?.controlId
    const selected = target && !publicState.selectedIds.includes(target) ? [target] : publicState.selectedIds
    const ids = new Set(selected)
    if (!ids.size) return
    hmi.mutateProject(draft => {
      const page = draft.pages.find(item => item.id === pageId)
      if (!page) return
      if (action === 'copy') {
        const copies = page.controls.filter(item => ids.has(item.id)).slice(0, Math.max(0, 300 - page.controls.length))
        page.controls.push(...copies.map(item => ({ ...clone(item), id: uid(), name: item.name + ' 副本',
          x: Math.min(draft.screen.width - item.w, item.x + 16), y: Math.min(draft.screen.height - item.h, item.y + 16) })))
      } else if (action === 'delete') page.controls = page.controls.filter(item => !ids.has(item.id))
      else {
        const index = page.controls.findIndex(item => item.id === (target ?? selected[0]))
        const next = action === 'top' ? page.controls.length - 1 : action === 'bottom' ? 0 : index + (action === 'up' ? 1 : -1)
        if (index >= 0 && next >= 0 && next < page.controls.length) {
          const [moved] = page.controls.splice(index, 1)
          if (moved) page.controls.splice(next, 0, moved)
        }
      }
    }, { recordHistory: true })
  }
  const targetPage = (context?: HmiCommandContext) => context?.pageId ?? hmi.pageId
  const switchPage = (context?: HmiCommandContext) => openEditor('screen', targetPage(context))
  commandHandlers.current = {
    'hmi.new': () => openProjectAction('create'),
    'hmi.import': () => openProjectAction('import'),
    'hmi.rename': () => {
      if (!hmi.project) return
      setRename(hmi.project.name)
      setModal('rename')
    },
    'hmi.open-project': context => context?.projectId && openProjectIn(context.id ?? workspace.id, context.projectId),
    'hmi.rename-page': context => {
      const page = hmi.project?.pages.find(item => item.id === targetPage(context))
      if (!page) return
      setRenamePageId(page.id); setRename(page.name); setModal('rename-page')
    },
    'hmi.copy-page': context => { switchPage(context); hmi.copyPage() },
    'hmi.delete-page': context => { switchPage(context); hmi.removePage() },
    'hmi.new-page': () => {
      const page = hmi.pageId
      openEditor('screen', page)
      hmi.addPage()
    },
    'hmi.duplicate': context => editControls('copy', context),
    'hmi.delete': context => editControls('delete', context),
    'hmi.layer-up': context => editControls('up', context),
    'hmi.layer-down': context => editControls('down', context),
    'hmi.layer-top': context => editControls('top', context),
    'hmi.layer-bottom': context => editControls('bottom', context),
    'hmi.locate-control': context => {
      if (!context?.pageId || !context.controlId) return
      openEditor('screen', context.pageId)
      locateControl(context)
    },
    'hmi.insert': () => setInsertOpen(true),
    'hmi.palette': () => setPaletteOpen(open => !open),
    'hmi.license': () => onOpenSettings('hmi-license'),
    'hmi.delete-project': () => { if (selectedProject) setManagerTarget(selectedProject) },
    'hmi.show-output': () => configureLayout({ panelShown: true, panelView: 'output' }),
    'hmi.flexem-validate': () => setModal('flexem'),
    'hmi.projects': () => {
      if (leftDocked) configureLayout({ projectsShown: !projectsShown })
      else if (activeDrawer === 'left') closeDrawer('left')
      else setOpenDrawer('left')
    },
    'hmi.assistant': toggleAssistant,
    'hmi.panel': () => configureLayout({ panelShown: !layout.panelShown }),
    'hmi.show-problems': () => configureLayout({ panelShown: true, panelView: 'problems' }),
    'hmi.variables': () => openEditor('variables', 'project', { title: text.variables }),
  }
  useEffect(() => {
    const projectOnly = (state: WorkbenchSnapshot) => Boolean(state.project)
    const editable = (state: WorkbenchSnapshot) => Boolean(state.project) && state.mode === 'edit'
      && (!state.project?.nativeSource || state.project.targetPlatform === 'weintek' && hmi.fromTemplate)
    const controlOnly = (state: WorkbenchSnapshot, context?: HmiCommandContext) =>
      editable(state) && (!!context?.controlId || state.selectedIds.length > 0)
    const same = (state: WorkbenchSnapshot, context?: HmiCommandContext) =>
      !context?.projectId || context.projectId === state.project?.id
    const rows: Omit<HmiCommand, 'run'>[] = [
      ...(!hub ? [{ id: 'hmi.new', title: text.newProject, category: categories.file, icon: 'plus' as const }] : []),
      { id: 'hmi.import', title: text.importProject, category: categories.file, icon: 'file' },
      { id: 'hmi.open-project', title: text.openProject, category: categories.file, icon: 'folder', contexts: ['project'], when: (_state, context) => !!context?.projectId },
      { id: 'hmi.rename', title: text.renameProject, category: categories.file, icon: 'edit', contexts: ['project'], when: (state, context) => !!context?.projectId || editable(state) },
      { id: 'hmi.delete-project', title: shell.deleteProject + '…', category: categories.file, icon: 'trash', when: projectOnly },
      { id: 'hmi.projects', title: text.projectArea, category: categories.view, icon: 'folder', shortcut: 'Ctrl+B', when: projectOnly },
      { id: 'hmi.assistant', title: assistantTitle, category: categories.view, icon: 'sparkle', shortcut: 'Ctrl+L', global: true, when: projectOnly },
      { id: 'hmi.panel', title: text.panel, category: categories.view, icon: 'output', shortcut: 'Ctrl+J', global: true, when: projectOnly },
      { id: 'hmi.palette', title: text.palette, category: categories.view, icon: 'command', shortcut: 'Ctrl+Shift+P', global: true },
      { id: 'hmi.show-problems', title: text.problems, category: categories.project, icon: 'warning' },
      { id: 'hmi.show-output', title: text.output, category: categories.project, icon: 'output' },
      { id: 'hmi.variables', title: text.variables, category: categories.project, icon: 'variables', shortcut: 'Ctrl+Shift+V', when: projectOnly },
      { id: 'hmi.license', title: text.license, category: categories.project, icon: 'file' },
      { id: 'hmi.flexem-validate', title: hmiText.flexem.title, category: categories.project, icon: 'download',
        when: state => state.project?.targetPlatform === 'flexem' },
      { id: 'hmi.new-page', title: text.newPage, category: categories.screen, icon: 'plus', when: editable },
      { id: 'hmi.rename-page', title: text.renamePage, category: categories.screen, icon: 'edit', contexts: ['page-tab'], when: (state, context) => editable(state) && same(state, context) },
      { id: 'hmi.copy-page', title: text.copyPage, category: categories.screen, icon: 'copy', contexts: ['page-tab'], when: (state, context) => editable(state) && same(state, context) },
      { id: 'hmi.delete-page', title: text.deletePage, category: categories.screen, icon: 'trash', contexts: ['page-tab'], when: (state, context) => editable(state) && same(state, context) && (state.project?.pages.length ?? 0) > 1 },
      { id: 'hmi.duplicate', title: text.copy, category: categories.edit, icon: 'copy', shortcut: 'Ctrl+D', contexts: ['control'], when: controlOnly },
      { id: 'hmi.delete', title: text.remove, category: categories.edit, icon: 'trash', shortcut: 'Delete', contexts: ['control'], when: controlOnly },
      { id: 'hmi.layer-top', title: text.layerTop, category: categories.edit, icon: 'up', shortcut: 'Ctrl+Shift+]', contexts: ['control'], when: controlOnly },
      { id: 'hmi.layer-bottom', title: text.layerBottom, category: categories.edit, icon: 'down', shortcut: 'Ctrl+Shift+[', contexts: ['control'], when: controlOnly },
      { id: 'hmi.layer-up', title: text.layerUp, category: categories.edit, icon: 'up', shortcut: 'Ctrl+]', contexts: ['control'], when: controlOnly },
      { id: 'hmi.layer-down', title: text.layerDown, category: categories.edit, icon: 'down', shortcut: 'Ctrl+[', contexts: ['control'], when: controlOnly },
      { id: 'hmi.locate-control', title: text.locate, category: categories.screen, icon: 'inspect', when: (_state, context) => !!context?.controlId },
      { id: 'hmi.insert', title: text.insert, category: categories.screen, icon: 'plus', contexts: ['canvas'], when: state => editable(state) && state.editor.key === 'screen' },
    ]
    const disposers = rows.map(row => registerCommand({ ...row, run: context => commandHandlers.current[row.id]?.(context) }))
    return () => disposers.forEach(dispose => dispose())
  }, [registerCommand, hmi.fromTemplate, assistantTitle])
  const modals: ImportExportModalsProps = {
    modal: modal === 'import' ? 'import' : 'none',
    importBusy, weintekStatus: hmi.environment?.weintek,
    onClose: () => setModal('none'), onEnableWeintek: handleEnableWeintek,
    onImportMcgsPath: path => runImport(() => api.importMcgsPath(path)),
    onImportMcgsFile: file => runImport(() => api.importMcgsFile(file)),
    onImportWeintekPath: (path, mode) => runImport(() => api.importWeintekPath(path, mode)),
    onImportWeintekFile: (file, mode) => runImport(() => api.importWeintekFile(file, mode)),
  }
  useEffect(() => {
    setAssistantVisible(assistantShown)
    return () => setAssistantVisible(false)
  }, [assistantShown, setAssistantVisible])
  useEffect(() => {
    if (!editing) {
      setInspectionTab('properties')
      setOpenDrawer(null)
    }
  }, [editing])

  const reportError = (reason: unknown) => hmi.setError(reason instanceof Error ? reason.message : String(reason))
  const openHomeRow = (row: HomeProject) => void openProjectIn(workspace.id, row.id)
  const projectManagement = async (): Promise<void> => {
    if (!managerTarget || managerBusy) return
    setManagerBusy(true)
    try {
      const active = currentProjectId === managerTarget.id
      if (active && (hmi.dirty || hmi.saving) && !await hmi.save()) return
      await api.deleteProject(managerTarget.id)
      forgetRecentProject(workspace.id, managerTarget.id)
      if (active) await hmi.showProjects()
      else await hmi.refreshProjects()
      setManagerTarget(null)
      hmi.tell(shell.deleted)
    } catch (reason) { reportError(reason) }
    finally { setManagerBusy(false) }
  }

  const pageContext = (id: string) => ({ pageId: id, projectId: currentProjectId })
  const reorderPages = (ids: readonly string[], target: string, position: 'before' | 'after') => {
    hmi.mutateProject(draft => {
      const order = draft.pages.map(page => page.id)
      const next = reorderIds(order, ids, target, position)
      if (next === order) return
      const pages = new Map(draft.pages.map(page => [page.id, page]))
      draft.pages = next.flatMap(id => pages.get(id) ?? [])
    }, { recordHistory: true })
  }
  const selectedProject = hmi.project
    ? homeProject({ id: hmi.project.id, name: hmi.project.name, updated: 0, pages: hmi.project.pages.length,
      ...(hmi.project.targetPlatform ? { targetPlatform: hmi.project.targetPlatform } : {}),
      ...(hmi.project.nativeSource ? { nativeSource: hmi.project.nativeSource } : {}) }, workspace.id)
    : undefined
  // One visible entry for every platform. Packages verified by the vendor tool use their own dialog.
  const vendorPackage = hmi.project?.targetPlatform === 'flexem'
  const exportLabel = vendorPackage ? hmiText.titlebar.flexemPackage : text.export
  const runExport = () => void run(vendorPackage ? 'hmi.flexem-validate' : 'hmi.export')
  const placeTitlebar = (header: ReactElement) => placeInTitlebar(header, titlebarSlot)
  return (
    <div ref={workbenchRef} className={styles.root} data-testid="hmi-workbench-root"
      data-compact-header={viewport < 680 || undefined}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !activeDrawer || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        closeDrawer(activeDrawer)
      }}>
      {editing && placeTitlebar(<header className={styles.bar}>
        <button ref={projectToggle} type="button" className={styles.leftPaneToggle}
          title={(projectVisible ? pane.closeProjectPane : pane.openProjectPane) + ' Ctrl+B'}
          aria-label={projectVisible ? pane.closeProjectPane : pane.openProjectPane} aria-controls={tabsId + '-project-pane'} aria-expanded={projectVisible}
          onClick={() => void run('hmi.projects')}>
          <CanvasIcon name={projectVisible ? 'project-pane-collapse' : 'project-pane-expand'} />
        </button>
        {hmi.workspaceView === 'editor' && hmi.project && <div className={styles.projectMeta}>
          <ProjectSwitcher key={hmi.project.id} workspace={workspace} workspaces={workspaces}
            projectId={hmi.project.id} projectName={hmi.project.name} projects={homeRows}
            loadProjects={loadWorkspaceProjects}
            open={(target, projectId) => {
              if (target.id === workspace.id) void openProjectIn(workspace.id, projectId)
              else onOpenInWorkspace?.(target, projectId)
            }}
            home={onHome ?? (() => void hmi.showProjects())} {...(!hub ? { create: () => run('hmi.new') } : {})} importProject={() => run('hmi.import')} />
          <span className={styles.headerSave} role="status" title={shell.savedRevision(hmi.project.revision)}
            data-save-state={hmi.saving ? 'saving' : hmi.dirty ? 'dirty' : 'saved'}>
            <span aria-hidden="true" />
            <span>{hmi.saving ? hmiText.status.saving : hmi.dirty ? hmiText.status.unsaved : hmiText.status.saved}</span>
          </span>
        </div>}
        <span className={styles.toolbarSpacer} aria-hidden="true" />
        <div className={styles.editorActions}>
          {hmi.project?.targetPlatform === 'siemens' && <div className={styles.portalLink} role="group" aria-label={hmiText.exportPane.title}>
              <SiemensConnection api={api} project={hmi.project} pageId={hmi.pageId}
                onAdopt={(project, pageId) => { hmi.installProject(project); if (pageId) hmi.setPageId(pageId) }}
                flushDraft={hmi.save} onReceipt={result => portalResult(hmi.project!.id, result)} />
            </div>}
          {!rightDocked && <button ref={inspectionToggle} type="button" className={styles.paneToggle} title={pane.toggleInspector}
            aria-label={pane.toggleInspector} aria-controls={tabsId + '-right-pane'} aria-expanded={inspectionVisible}
            onClick={() => activeDrawer === 'right' ? closeDrawer('right') : selectInspection('properties')}>
            <CanvasIcon name="panel-right" />
          </button>}
          <button type="button" className={styles.paneToggle} title={assistantTitle + ' Ctrl+L'}
            aria-label={assistantTitle} aria-controls={tabsId + '-right-pane'} aria-expanded={assistantShown}
            onClick={() => void run('hmi.assistant')}>
            <IconSparkleRegular size={16} />
            {badge > 0 && <span className={styles.assistantBadge} aria-label={shell.pendingDraft(badge)}>{badge}</span>}
          </button>
        </div>
      </header>)}

      {hmi.error && (
        <div className={`${styles.banner} ${styles.bannerErr}`}>
          <span>{hmi.error}</span>
          <button type="button" className={styles.ghostIcon} title="关闭" aria-label="关闭" onClick={() => hmi.setError('')}><IconCloseOutlineRegular size={16} /></button>
        </div>
      )}

      {hmi.remotePending && (
        <div className={`${styles.banner} ${styles.bannerInfo}`}>
          <span>AI 助手已提交新的工程修订 (v{hmi.remotePending.revision})，当前本地有未保存草稿。</span>
          <div className={styles.actions}>
            <button type="button" className={styles.btnSecondary} disabled={hmi.resolvingRemote} onClick={() => void hmi.preserveAndLoadRemote()}>
              保存本地副本并应用远程新版本
            </button>
            <button type="button" className={styles.btnPrimary} onClick={() => hmi.receiveRemote(hmi.remotePending!, true)}>
              放弃草稿并更新
            </button>
          </div>
        </div>
      )}

      {!editing ? <div className={styles.workspaceHomeBody}>
        {plcOpen ? <PlcProjectPage key={workspace.id + ':' + plcOpen} workspaceId={workspace.id} workspaceName={workspace.name} projectId={plcOpen} place={plcPlace}
          back={() => { setPlcOpen(''); hub?.setPage('overview') }} changed={() => void plc.reload()}
          onOpenHmi={projectId => { setPlcOpen(''); void openProjectIn(workspace.id, projectId) }} />
        : <ProjectHome workspaceName={workspace.name} projects={homeRows} loading={hmi.loading}
          kinds={{ active: homeKind, plcProjects: plc.projects ?? null, onChange: setHomeKind }}
          onOpen={openHomeRow} onDelete={setManagerTarget}
          onRename={row => { setRename(row.name); setRenameTarget(row); setModal('rename') }}
          onClone={row => { void api.copyProject(row.id).then(() => {
            void hmi.refreshProjects(); hmi.tell(shell.copied)
          }).catch(reportError) }}
          onRevealProject={row => { void api.revealProject(row.id).catch(reportError) }}
          onExport={row => void openProjectIn(workspace.id, row.id).then(() => { void run('hmi.flexem-validate'); void run('hmi.export') })}
          onCreate={() => run('hmi.new')} onImport={() => run('hmi.import')}
          loadPreview={loadPreview}
        >
          {(query: string) => <PlcProjectList projects={plc.projects} error={plc.error} locked={plcLocked} query={query}
            onOpen={setPlcOpen} />}
        </ProjectHome>}
        {plcCreating && <NewPlcProjectDialog workspaceId={workspace.id} workspaceName={workspace.id === 'local' ? '本机项目' : workspace.name}
          close={() => setPlcCreating(false)}
          created={project => { setPlcCreating(false); hub?.setPage('overview'); void plc.reload(); setHomeKind('plc'); setPlcOpen(project.id) }} />}
      </div> : <div className={styles.workArea} data-drawer-open={activeDrawer || undefined}>
        {activeDrawer && <div aria-hidden="true" className={styles.drawerScrim} onClick={() => closeDrawer(activeDrawer)} />}
        <aside id={tabsId + '-project-pane'} aria-label={shell.projectTree} className={styles.projectPanel}
          data-hmi-project-pane data-drawer={!leftDocked || undefined} hidden={!projectVisible} style={{ width: effectiveLeft }}
          inert={activeDrawer === 'right' || undefined}>
          {!leftDocked && <div className={styles.paneHeading}>
            <span className={styles.paneTitle}>{shell.project}</span>
            <button type="button" className={styles.ghostIcon} aria-label={pane.closeProject}
              title={pane.closeProject} onClick={() => closeDrawer('left')}><IconCloseOutlineRegular size={16} /></button>
          </div>}
          <div className={styles.paneContent}>
            <ProjectTree pages={hmi.project!.pages} editor={publicState.editor} items={displayedTreeItems} badges={treeBadges}
              icons={iconView} editable={editable} onAddPage={() => void run('hmi.new-page')}
              onOpenPage={pageId => openTreeEditor('screen', pageId)}
              onRenamePage={pageId => void run('hmi.rename-page', pageContext(pageId))}
              onPageMenu={(id, x, y) => setContextMenu({ name: 'page-tab', context: pageContext(id), x, y })}
              onReorderPages={reorderPages}
              onOpenItem={entry => openTreeEditor(entry.open.editor, entry.open.documentId, entry.open.title ?? entry.title)} />
            {screenEditor && <section aria-label={pane.layers} className={styles.layerSection}>
              <div className={styles.treeHeading}><h3>{pane.layers}</h3>
                {!!hmi.page?.controls.length && <small>{hmi.page.controls.length}</small>}</div>
              {hmi.page?.controls.length ? <ul className={styles.layerList}>
                {[...hmi.page.controls].reverse().map(control => <li key={control.id}>
                  <button type="button" aria-pressed={publicState.selectedIds.includes(control.id)} title={control.name}
                    onClick={() => {
                      void run('hmi.locate-control', { ...pageContext(hmi.pageId), controlId: control.id })
                      if (activeDrawer === 'left') closeDrawer('left')
                    }}>
                    <ControlKindIcon kind={control.kind} />
                    <span>{control.name}</span>
                  </button>
                </li>)}
              </ul> : <p className={styles.paneNote}>{pane.noLayers}</p>}
            </section>}
          </div>
        </aside>
        {leftDocked && projectVisible && <div className={styles.resizeRail} role="separator" aria-orientation="vertical"
          tabIndex={0} aria-label={shell.leftWidth} aria-valuemin={180} aria-valuemax={360} aria-valuenow={effectiveLeft}
          onPointerDown={event => resize(event, 'left')} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            configureLayout({ leftWidth: effectiveLeft + (event.key === 'ArrowRight' ? 16 : -16) })
          }} />}
        <section aria-label={shell.canvas} className={styles.centerStack} inert={Boolean(activeDrawer) || undefined}>
          {pluginEditors.length > 0 && <div className={styles.pluginEditorTabs} role="tablist" aria-label={shell.editor}>
            {hmi.project?.pages.map(page => <button key={page.id} type="button" role="tab" onClick={() => openEditor('screen', page.id)}
              aria-selected={screenEditor && hmi.pageId === page.id}>{page.name}</button>)}
            {pluginEditors.map(editor => <span key={editor.key + ':' + editor.documentId}>
              <button type="button" role="tab" aria-selected={publicState.editor.key === editor.key && publicState.editor.documentId === editor.documentId}
                onClick={() => openEditor(editor.key, editor.documentId)}>{editor.title ?? editorViews.find(view => view.key === editor.key)?.title}</button>
              <KitButton type="button" aria-label={shell.closeEditor} onClick={() => closeEditor(editor.key, editor.documentId)}><IconCloseOutlineRegular size={14} /></KitButton>
            </span>)}
          </div>}
          <div className={styles.canvasRegion}>
          {screenEditor && !activeProposal && <div className={styles.stage2Toolbar} role="toolbar" aria-label={hmiText.toolbar}>
            {commandButton('hmi.undo')}{commandButton('hmi.redo')}
            {hmi.project && toolbar.visible.has('hmi.reset-simulation') && hmi.preview && commandButton('hmi.reset-simulation')}
            {hmi.project && toolbar.visible.has('hmi.insert') && !hmi.preview &&
              <CanvasInsertMenu fromTemplate={hmi.fromTemplate} isWeintek={hmi.isWeintek} controlledOpen={insertOpen}
                onOpenChange={open => { if (open) run('hmi.insert'); else setInsertOpen(false) }}
                disabled={!commandAccess.enabled('hmi.insert')} onAddControl={(kind: Kind) => void run('hmi.insert.' + kind)} />}
            {!!toolbar.alignment.length && <div className={styles.toolbarGroup}>
              {toolbar.alignment.map(id => commandButton(id))}
            </div>}
            {commandButton('hmi.validate')}
            <span className={styles.dockDivider} aria-hidden="true" />
            <Tooltip label={command('hmi.simulate') ? commandTitle(command('hmi.simulate')!) : text.simulate} side="bottom">
              <KitButton className={styles.simulateToggle} aria-pressed={hmi.preview}
                aria-label={hmi.preview ? hmiText.mode.exit : hmiText.mode.simulate} onClick={() => run('hmi.simulate')}>
                {hmi.preview ? <CanvasIcon name="stop" width={16} height={16} /> : <IconPlayOutlineRegular size={16} />}
                <span>{hmi.preview ? hmiText.mode.exit : hmiText.mode.simulate}</span>
              </KitButton>
            </Tooltip>
            {hmi.project && hmi.project.targetPlatform !== 'siemens' &&
              <button type="button" className={styles.exportButton} aria-label={exportLabel}
                title={exportLabel + ' · ' + hmiText.exportPane.target(hmi.platform.editor)}
                disabled={exportBusy} onClick={runExport}>
                <IconDownloadOutlineRegular size={16} />
                <span>{exportLabel}</span>
              </button>}
          </div>}
          {hmi.project && <div className={styles.canvasSeat}
            key={screenEditor ? 'screen' : publicState.editor.key + ':' + publicState.editor.documentId}
            {...(screenEditor ? { 'data-testid': 'hmi-canvas-editor' } : {})}>
            {activeProposal ? <ProposalPreview draft={activeProposal} original={hmi.project} focusId={hmi.selectedId} pageId={hmi.pageId} close={closeProposal} />
              : renderView('hmi.workbench.editor', { documentId: screenEditor ? hmi.pageId : publicState.editor.documentId, active: true },
                { entryKey: screenEditor ? 'screen' : publicState.editor.key })}
          </div>}
          {screenEditor && toolbar.canvasTools && !activeProposal && <div className={styles.canvasViewBar} role="toolbar" aria-label={pane.viewTools}>
            <div className={styles.viewTools}>
              <div className={styles.viewToggles}>
                {commandButton('hmi.grid', undefined, hmi.grid)}{commandButton('hmi.snap', undefined, hmi.snap)}
              </div>
              <div className={styles.zoomOptions}>
                {commandButton('hmi.zoom.out')}
                <Menu portal compact open={zoomOpen} onClose={() => setZoomOpen(false)}
                  anchor={<button type="button" aria-label={hmiText.zoomLabel} title={hmiText.zoomLabel} className={styles.zoomMenu}
                    disabled={!commandAccess.enabled('hmi.zoom.fit')} onClick={() => setZoomOpen(value => !value)}>
                    {zoom.percent === 100 ? hmiText.zoomLabel : zoom.percent + '%'}<IconChevronDownOutlineRegular size={12} />
                  </button>}
                  items={zoomPresets.flatMap(percent => {
                    const row = command('hmi.zoom.' + percent)
                    return row ? [{ id: row.id, label: row.title }] : []
                  })}
                  onSelect={id => { setZoomOpen(false); void run(id) }} />
                {commandButton('hmi.zoom.in')}
              </div>
              <button type="button" className={styles.viewPreset} aria-pressed={zoom.fit}
                disabled={!commandAccess.enabled('hmi.zoom.fit')} onClick={() => void run('hmi.zoom.fit')}>{text.zoomFit}</button>
              <button type="button" className={styles.viewPreset} aria-pressed={!zoom.fit && zoom.percent === 100}
                disabled={!commandAccess.enabled('hmi.zoom.100')} onClick={() => void run('hmi.zoom.100')}>{pane.actualSize}</button>
            </div>
          </div>}
          {screenEditor && !activeProposal && <div className={styles.canvasPages}>
            {hmi.project!.pages.length > 1 && <PageSwitcher pages={hmi.project!.pages} pageId={hmi.page?.id ?? ''} open={id => openTreeEditor('screen', id)} />}
            <span className={styles.canvasDimensions} aria-hidden="true">{hmi.resolution.width} × {hmi.resolution.height}</span>
          </div>}
          </div>
          {layout.panelShown && <section className={styles.bottomPanel} aria-label={shell.drawer} style={{ height: layout.panelHeight }}>
            <div className={styles.panelResize} role="separator" aria-orientation="horizontal" aria-label={shell.drawerHeight} tabIndex={0}
              onKeyDown={event => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                event.preventDefault()
                configureLayout({ panelHeight: layout.panelHeight + (event.key === 'ArrowUp' ? 16 : -16) })
              }}
              onPointerDown={event => { const node = event.currentTarget; const start = event.clientY; node.setPointerCapture(event.pointerId); const move = (next: globalThis.PointerEvent) => configureLayout({ panelHeight: layout.panelHeight + start - next.clientY }); node.addEventListener('pointermove', move); node.addEventListener('lostpointercapture', () => node.removeEventListener('pointermove', move), { once: true }) }} />
            <div role="tablist" aria-label={shell.drawerTabs} className={styles.pluginEditorTabs}>{panelViews.map(view => <button key={view.key} type="button" role="tab" aria-selected={activePanel?.key === view.key} onClick={() => configureLayout({ panelView: view.key })}>{view.title}</button>)}
              <button type="button" aria-label={shell.closeDrawer} title={shell.closeDrawer} onClick={() => configureLayout({ panelShown: false })}><IconCloseOutlineRegular size={14} /></button></div>
            {activePanel && renderView('hmi.workbench.panel', { active: true }, { entryKey: activePanel.key })}
          </section>}
        </section>
        {rightDocked && <div className={styles.resizeRail} role="separator" aria-orientation="vertical"
          tabIndex={0} aria-label={shell.propertiesWidth} aria-valuemin={240} aria-valuemax={400} aria-valuenow={effectiveRight} inert={activeDrawer === 'left' || undefined}
          onPointerDown={event => resize(event, 'right')} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            configureLayout({ rightWidth: effectiveRight + (event.key === 'ArrowLeft' ? 16 : -16) })
          }} />}
        <aside id={tabsId + '-right-pane'} aria-label={pane.inspectionTabs} className={styles.rightColumns}
          data-hmi-right-pane data-drawer={!rightDocked || undefined} hidden={!inspectionVisible} style={{ width: effectiveRight }}
          inert={activeDrawer === 'left' || undefined}>
          {!rightDocked && <div className={styles.paneHeading}>
            <span className={styles.paneTitle}>{inspectionTab === 'assistant' ? assistantTitle : shell.properties}</span>
            <button type="button" className={styles.ghostIcon} aria-label={pane.closeInspector}
              title={pane.closeInspector} onClick={() => closeDrawer('right')}><IconCloseOutlineRegular size={16} /></button>
          </div>}
          <div id={tabsId + '-inspection-panel-properties'} aria-label={shell.properties} role="region"
            className={styles.inspectorBody} hidden={inspectionTab !== 'properties'}>
            {activeProposal && hmi.project ? <ProposalInspector original={hmi.project} draft={activeProposal} />
              : inspectorViews.map(view => <section key={view.key} className={styles.inspectorContribution}>
                {view.key !== 'properties' && <h3>{view.title}</h3>}
                {renderView('hmi.workbench.inspector.tab', { selectedIds: publicState.selectedIds }, { only: view.key })}
              </section>)}
          </div>
          <div id={tabsId + '-inspection-panel-assistant'} aria-label={assistantTitle} role="region"
            className={styles.assistantPanel} hidden={inspectionTab !== 'assistant'}>
            {renderView('hmi.workbench.assistant', {})}
          </div>
        </aside>
      </div>}

      {editing && <footer className={styles.statusBar}>
        {renderView('hmi.workbench.status', {})}
          <KitButton className={styles.statusIssue} onClick={() => run('hmi.show-problems')}>
            <WorkbenchIcon name="warning" view={iconView} size={13} />{text.problems} {hmi.issues.length}
          </KitButton>
          <KitButton className={styles.statusIssue} onClick={() => run('hmi.show-output')}>
            {exporting && <span className={styles.outputSpinner} aria-hidden="true" />}
            {text.output}{exporting ? ' · ' + hmiText.exportOutput.status[exporting.job.status] : ''}
          </KitButton>
        <span className={styles.statusSpacer} />
        <span className={styles.statusDimensions}>{hmi.platform.editor}</span>
      </footer>}

      {modal === 'create' && <ProjectWizard workspace={workspace} api={api} weintekName={weintekName}
        weintekAvailable={Boolean(hmi.environment?.weintek?.available)}
        onEnableWeintek={async () => {
          const status = await api.enableWeintek()
          await hmi.loadEnvironment(true)
          if (!status.available) throw new Error(status.reason)
        }}
        onClose={() => { setModal('none'); setWeintekName(undefined) }}
        onCreated={project => {
          setWeintekName(undefined)
          hub?.setPage('overview')
          void openProjectIn(workspace.id, project.id)
          void hmi.refreshProjects()
          setModal('none')
        }} />}
      {(modal === 'rename' || modal === 'rename-page') && <Dialog open
        title={modal === 'rename-page' ? text.renamePage : text.renameProject}
        confirmLabel={modal === 'rename-page' ? text.renamePage : text.renameProject}
        onOpenChange={open => { if (!open && !managerBusy) { setModal('none'); setRenameTarget(null) } }}
        onConfirm={() => {
          const value = rename.trim()
          if (!value || hmi.preview || managerBusy) return
          if (renameTarget) {
            if (value === renameTarget.name) { setModal('none'); setRenameTarget(null); return }
            const scoped = createHmiApi(renameTarget.workspaceId)
            setManagerBusy(true)
            void scoped.getProject(renameTarget.id).then(project => scoped.saveProject({ ...project, name: value })).then(() => {
              void hmi.refreshProjects(); setModal('none'); setRenameTarget(null)
            }).catch(reportError).finally(() => setManagerBusy(false))
            return
          }
          if (modal === 'rename-page') hmi.mutateProject(project => {
            const page = project.pages.find(item => item.id === renamePageId)
            if (page) page.name = value
          }, { recordHistory: true })
          else if (hmi.project?.name !== value) hmi.mutateProject(project => { project.name = value }, { recordHistory: true })
          setModal('none')
        }}>
        <TextField label={modal === 'rename-page' ? hmiText.editorPageName : shell.projectName} value={rename}
          autoFocus required maxLength={modal === 'rename-page' ? 32 : 80} onChange={setRename} />
      </Dialog>}
      {managerTarget && <AlertDialog open
        title={shell.deleteTitle(managerTarget.name)}
        confirmLabel={managerBusy ? shell.removing : shell.delete}
        onOpenChange={open => { if (!open && !managerBusy) setManagerTarget(null) }}
        onConfirm={() => void projectManagement()}>
        <p>{shell.deleteBody}</p>
        {hmi.error && <p role="alert">{hmi.error}</p>}
      </AlertDialog>}
      {modal === 'import' && <ImportExportModals {...modals} />}
      {modal === 'flexem' && <Dialog open title={hmiText.flexem.title} confirmLabel={hmiText.flexem.submit}
        onOpenChange={open => { if (!open) setModal('none') }}
        onConfirm={() => { setModal('none'); void beginExport() }}>
        <p>{hmiText.flexem.description}</p>
      </Dialog>}
      {!!missingExport.length && <ExportPrerequisitesDialog missing={missingExport} labels={hmiText.prerequisites}
        onClose={dismissExport} onEnableWeintek={prepareWeintek} onInstallFlexem={prepareFlexem}
        onActivateLicense={() => { dismissExport(); run('hmi.license') }}
        onRetry={() => { void hmi.refreshLicense().then(beginExport) }} />}
      <CommandContextMenu target={contextMenu} access={commandAccess} icon={iconView} onClose={() => setContextMenu(null)} />
      <CommandPalette open={paletteOpen} commands={commandModel.commands.filter(item => commandAccess.enabled(item.id))}
        recent={commandModel.recent} labels={hmiText.palette} renderIcon={name => <WorkbenchIcon name={name} view={iconView} />}
        onRun={run} onClose={() => setPaletteOpen(false)} />

      {hmi.toast && <div className={styles.toast}>{hmi.toast}</div>}
    </div>
  )
}
