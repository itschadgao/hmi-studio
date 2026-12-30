import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ICON_SYMBOLS } from './ui-primitives.ts'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { DesktopSidebar, homeShortcut, sidebarShortcut, useDesktopSidebar, workspaceLabel, type DesktopView } from './DesktopSidebar.tsx'
import { HMI_THEME_TOKENS } from './brand/tokens.ts'
import { readAppearance, resolveAppearance, writeAppearance, type Appearance, type ResolvedTheme } from './appearance.ts'
import { SettingsPage, type SettingsSection } from './settings.tsx'
import { SoftwareUpdateCloseGuard, SoftwareUpdateNotice, SoftwareUpdatesProvider } from './softwareUpdates.tsx'
import { ApiError, hmiFetch, localWorkspace, workspacePath, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import { HmiWorkbenchRoot } from './workbench/components/HmiWorkbenchRoot.tsx'
import { ProjectHome } from './workbench/components/ProjectHome.tsx'
import { createDesktopWorkbench } from './workbench.tsx'
import { createLoop, LoopContext } from './closedLoop/controller.ts'
import { createLine, LineContext } from './line/controller.ts'
import { VariableContext } from './projectVariables/useVariables.ts'
import { createVariables } from './projectVariables/store.ts'
import { SourceContext, createSource } from './linkscope/source.ts'
import { WorkbenchContext } from './WorkbenchContext.tsx'
import { createLinkage } from './linkageControl.ts'
import { LineBanner } from './line/LineBanner.tsx'
import { dialogOpen, observeNavigation, onAgentWrite, opened, type NavigationCommand, type NavigationControls, type NavigationOutcome } from './workbenchNavigation.ts'
import { PmRequest, PmSummary } from './PmWorkspace.tsx'
import { ProjectContext, useProjectManagement, type Removal } from './ProjectManagement.tsx'
import { rowLabel, canAddEngineering, deleteItem, editorViews, isEditor, revealDeliverables, type AddKind, type EngineeringKind, type Item } from './projectTree.ts'
import { RemoveRegistration, folderRemoval } from './ProjectInventory.tsx'
import { OpenIndexDialog, identifyIndex, indexSuffix, listedAt, newProjects, parentFolder, registerProjects, updateIndex, useIndexRequests, type FolderIdentity } from './OpenIndex.tsx'
import { startEngineering } from './startEngineering.ts'
import type { ProjectStart } from './NewProject.tsx'
import { SupportWorkbench } from './SupportProject.tsx'
import deviceStyles from './DeviceSupport.module.css'
import type { SupportClient, SupportTab } from '../support/src/preferences.ts'
import { supportRoot } from './projectCatalog.ts'
import { enterProject, verifyProject, unregisterProject, recycleFolder, projectCall, globalPage, workspaceKey, projectFolder, type ProjectPage, type ProjectRow, type WorkspaceTarget } from './projectCatalog.ts'
import { LibraryModule } from './plc/LibraryModule.tsx'
import { CamModule } from './plc/cam/CamModule.tsx'
import { TemplateModule } from './plc/framework/TemplateModule.tsx'
import { ToolsModule } from './tools/ToolsModule.tsx'
import { ToolTransfer } from './tools/CopyToolResult.tsx'
import { TimingModule } from './plc/timing/TimingModule.tsx'
import { SequenceModule } from './plc/sequence/SequenceModule.tsx'
import { usePlcLeave, type PlcLink, type RegisterPlcLeave, type VSimTab } from './plc/navigation.tsx'
import { SizingModule } from './plc/sizing/SizingModule.tsx'
import { PidModule } from './plc/pid/PidModule.tsx'
import { MotionModule } from './plc/motion/MotionModule.tsx'
import './ui/design-platform.css'
import './ui/scrollbar.css'
import './desktop.css'

const VSimModule = lazy(() => import('./plc/vsim/VSimModule.tsx'))

const systemDark = () => matchMedia('(prefers-color-scheme: dark)')
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

function installIcons() {
  const ns = 'http://www.w3.org/2000/svg'
  const sprite = document.createElementNS(ns, 'svg')
  sprite.setAttribute('aria-hidden', 'true')
  sprite.classList.add('desktop-icons')
  const parser = new DOMParser()
  for (const [id, svg] of Object.entries(ICON_SYMBOLS)) {
    const artwork = parser.parseFromString(svg, 'image/svg+xml').documentElement
    const symbol = document.createElementNS(ns, 'symbol')
    symbol.id = id
    for (const attr of artwork.attributes) {
      if (!['width', 'height', 'xmlns', 'class', 'aria-hidden'].includes(attr.name)) symbol.setAttribute(attr.name, attr.value)
    }
    symbol.append(...Array.from(artwork.childNodes, node => document.importNode(node, true)))
    sprite.append(symbol)
  }
  document.body.prepend(sprite)
}

function paintTheme(theme: ResolvedTheme) {
  document.body.toggleAttribute('data-studio-dark-theme', theme === 'dark')
  document.documentElement.style.colorScheme = theme
  for (const [name, values] of Object.entries(HMI_THEME_TOKENS)) document.body.style.setProperty(name, values[theme])
}

/** Empty title-bar space moves the window; a double click maximizes, as with a system title bar. */
function dragWindow(event: ReactMouseEvent) {
  const control = window.hmiDesktop.windowControl
  if (!control || event.button !== 0) return
  if ((event.target as Element).closest('button, a, input, select, textarea, [role=button], [role=menu], [role=dialog], [data-no-drag]')) return
  void control(event.detail === 2 ? 'toggle-maximize' : 'drag').catch(() => {})
}

/** Caption buttons for the app-drawn title bar (Tauri). Hidden when the shell offers no window control. */
function WindowControls() {
  const control = window.hmiDesktop.windowControl
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!control) return
    const sync = () => void control('state').then(setMaximized).catch(() => {})
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [control])
  if (!control) return null
  const act = (action: 'minimize' | 'toggle-maximize' | 'close') => () => void control(action).then(setMaximized).catch(() => {})
  return <div className="window-controls">
    <button type="button" aria-label="最小化" title="最小化" onClick={act('minimize')}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5h10" /></svg>
    </button>
    <button type="button" aria-label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'} onClick={act('toggle-maximize')}>
      {maximized
        ? <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
        : <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5h9v9h-9z" /></svg>}
    </button>
    <button type="button" className="window-close" aria-label="关闭" title="关闭" onClick={act('close')}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5l9 9M9.5.5l-9 9" /></svg>
    </button>
  </div>
}

function DesktopApp() {
  const [view, setView] = useState<DesktopView>('projects')
  // Clicking a module's sidebar entry again returns it to its list page.
  const [moduleVisit, setModuleVisit] = useState(0)
  type Entry = PlcLink | { to: 'workfile'; id?: string; plcId?: string }
    | { to: 'servo' | 'axis'; id: string } | { to: 'part'; id: string; partId?: string }
  const [entry, setEntry] = useState<{ workspaceId: string; link: Entry }>()
  const leave = useRef<{ request: Parameters<RegisterPlcLeave>[0]; blocked: Parameters<RegisterPlcLeave>[1] } | null>(null)
  const registerPlcLeave = useCallback<RegisterPlcLeave>((request, blocked) => {
    const guard = { request, blocked }
    leave.current = guard
    return () => { if (leave.current === guard) leave.current = null }
  }, [])
  const [settingsFocus, setSettingsFocus] = useState<SettingsSection>()
  const [supportBinding, setSupportBinding] = useState<{ id: string; client: SupportClient }>()
  const [supportTab, setSupportTab] = useState<SupportTab>('pack')
  const openSupportSettings = useCallback((tab: SupportTab) => {
    setSupportTab(tab)
    setSettingsFocus('support')
    setView('settings')
  }, [])
  const [settingsDialog, setSettingsDialog] = useState(false)
  const [appearance, setAppearance] = useState<Appearance>(() => readAppearance(localStorage))
  const [titlebarSlot, setTitlebarSlot] = useState<HTMLDivElement | null>(null)
  const [workspaces, setWorkspaces] = useState<HmiWorkspace[]>([])
  const [summary, setSummary] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [runtime] = useState(() => createDesktopWorkbench(() => openSettings('license'), () => openSettings('mcp')))
  const route = useSyncExternalStore(runtime.route.subscribe, runtime.route.getSnapshot)
  const editing = useSyncExternalStore(runtime.editing.subscribe, runtime.editing.getSnapshot)
  const current = route?.workspace
  // Workspace selection can render before the new view is committed.
  const plcLink = entry && entry.workspaceId === current?.id ? entry.link : undefined
  const [folder, setFolder] = useState<FolderIdentity>()
  const [indexed, setIndexed] = useState<string[]>()
  const [pendingProject, setPendingProject] = useState<{ target: WorkspaceTarget; row: ProjectRow }>()
  const management = useProjectManagement(workspaces, current, chooseProject, () => runtime.goodbye(), () => setSummary(true),
    moduleVisit, openItem, refreshWorkspaces, openLinked, createProject, openMotion,
    () => { if (management.row) addToProject('sim', management.row) })
  const managementClose = management.handleClose
  const only = management.projectOnly
  const visibleWorkspaces = useMemo(() => management.tree.localHidden
    ? workspaces.filter(workspace => workspace.id !== 'local') : workspaces, [workspaces, management.tree.localHidden])
  const focusedWorkspace = management.row ?? current
  const simulationWorkspace = current?.available && !only && !management.tree.localInactive
    && focusedWorkspace?.available && !management.row?.projectOnly && current.id === focusedWorkspace.id ? current : undefined
  const sidebar = useDesktopSidebar()
  const { requestLeave: leaveEditor, prompt: editorPrompt } = usePlcLeave(undefined, {
    hasDraft: runtime.hasDraft, saving: runtime.waitForSave, save: runtime.saveForNavigation, pauseAutosave: runtime.pauseAutosave,
  })
  const editorNavigation = useRef(false)

  function leavePlc(next: () => void) {
    if (management.busy) { setError('项目操作进行中，请稍后再试。'); return }
    if (leave.current) leave.current.request(() => {
      if (management.deviceVisit) management.setDeviceVisit(undefined)
      next()
    })
    else next()
  }

  function backToDevice() {
    const origin = deviceVisit?.route.source
    if (!origin || current?.id !== origin.workspaceId) return
    afterLeaving(() => {
      management.openDevice(origin.workspaceId, '', origin.deviceId)
      setView('projects')
    })
  }

  function showView(next: DesktopView, link?: Entry, workspaceId = current?.id) {
    setView(next)
    setEntry(link && workspaceId ? { workspaceId, link } : undefined)
    setModuleVisit(n => n + 1)
  }
  async function leaveProject(next: DesktopView, discardChanges = false) {
    if (editorNavigation.current) return
    editorNavigation.current = true
    try { if (await runtime.showProjects({ discardChanges })) showView(next) }
    catch (reason) { setError(errorText(reason)) }
    finally { editorNavigation.current = false }
  }
  const selectModule = (next: DesktopView) => {
    if (support && next === 'tools') { showView('tools'); return }
    if ((!current || only || management.tree.localInactive) && [...Object.values(editorViews), 'plc-sizing'].includes(next)) {
      setError('请先选择具体项目，并在项目概览启用画面与 PLC。')
      return
    }
    if (runtime.editing.getSnapshot()) {
      if (!editorNavigation.current) leaveEditor(keep => void leaveProject(next, !keep))
    } else leavePlc(() => showView(next))
  }
  const goHome = () => {
    if (editorPrompt || management.busy || management.deviceEditing) return
    if (deviceVisit && view === 'projects') { backToDevice(); return }
    if (support) { setView('projects'); return }
    if (runtime.editing.getSnapshot()) {
      management.setPage('overview')
      void leaveProject('projects')
    } else openHomePage('overview')
  }
  function afterLeaving(action: () => void) {
    if (busy || management.busy || editorPrompt) return
    if (runtime.editing.getSnapshot()) {
      leaveEditor(keep => {
        void runtime.showProjects({ discardChanges: !keep }).then(ok => { if (ok) action() })
          .catch(reason => setError(errorText(reason)))
      })
    } else leavePlc(action)
  }
  function openHomePage(page: ProjectPage) {
    afterLeaving(() => {
      management.setPage(page)
      showView('projects')
    })
  }
  function openMotion() {
    if (!simulationWorkspace) return
    afterLeaving(() => {
      if (runtime.route.getSnapshot()?.workspace.id !== simulationWorkspace.id) return
      management.setPage('overview')
      showView('plc-motion')
    })
  }
  function createProject(name: string, parent: string, start: ProjectStart) {
    if (management.page !== 'templates' || management.draftOpen) return
    afterLeaving(() => { void openNewProject(name, parent, start) })
  }

  async function openNewProject(name: string, parent: string, start: ProjectStart) {
    management.setBusy(true)
    setError('')
    try {
      const workspace = await hmiFetch<HmiWorkspace>('/workspaces/new', 'POST', { name, ...(parent ? { parent } : {}) })
      void updateIndex(workspace.path, { create: true })
      await refreshWorkspaces()
      // Before the project opens, so its lists already hold the new files.
      const { plcId, hmiId, failed } = await startEngineering(workspace.id, name, start)
      if (!await enter(workspace)) return
      management.activate(null, 'overview')
      showView('projects')
      const wizard = start.hmi?.platform === 'weintek'
      if (failed) setError(failed)
      else if (wizard) management.setRequest({ kind: 'hmi', workspace: workspace.id, create: 'hmi', weintek: name })
      else if (hmiId && !plcId) await runtime.openIn(workspace, hmiId)
      else if (plcId && !hmiId) management.setRequest({ kind: 'plc', id: plcId, workspace: workspace.id })
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      management.setBusy(false)
    }
  }

  /** Simulation and calculation files always belong to an existing project. */
  async function openEngineering(kind: EngineeringKind, target: ProjectRow, plcId?: string) {
    management.setBusy(true)
    setError('')
    try {
      const row = management.rows.find(p => p.id === target.id)
      if (!row || !canAddEngineering(row)) throw new Error('所属项目已变化，请重新选择。')
      if (row.project) {
        const link = await verifyProject(row)
        if (link.create || link.workspaceId !== row.id) throw new Error('请先在项目概览启用画面与 PLC。')
        await enterProject(link)
      }
      const available = (await refreshWorkspaces()).find(w => w.id === row.id && w.available && w.path === row.path)
      if (!available) throw new Error('项目已移除或目录不可用，请重新选择。')
      const workspace = { ...available, name: row.name }
      if (workspace.id !== runtime.route.getSnapshot()?.workspace.id && !await enter(workspace)) return
      if (workspace.id !== runtime.route.getSnapshot()?.workspace.id) return
      localStorage.setItem(workspaceKey, workspace.id)
      management.activate(null, isEditor(kind) ? 'overview' : 'simulation')
      if (isEditor(kind)) showView(editorViews[kind], { to: 'workfile', ...(plcId ? { plcId } : {}) }, workspace.id)
      else showView('plc-vsim', kind === 'design' ? { to: 'vsim', startTab: 'design' }
        : { to: 'vsim', newSimulation: true }, workspace.id)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      management.setBusy(false)
    }
  }
  function openLinked(workspace: string, kind: string, id: string, focus?: string) {
    if (!current || only || management.tree.localInactive || current.id !== workspace) return
    if (kind === 'io' || kind === 'equipment' || kind === 'hmi') {
      const item = management.inventory.items.find(v => v.kind === (kind === 'hmi' ? 'hmi' : 'plc') && v.id === id)
      if (item) openItem(item)
      else setError('来源工程不可用，请刷新后重试。')
      return
    }
    afterLeaving(() => {
      if (runtime.route.getSnapshot()?.workspace.id !== workspace) return
      if (kind === 'seq') showView('plc-sequence', { to: 'sequence', sequenceId: id, ...(focus ? { stepId: focus } : {}) })
      else if (kind === 'servo') showView('plc-sizing', { to: kind, id })
      else if (kind === 'axis') showView('plc-motion', { to: kind, id })
      else if (simulationWorkspace && kind === 'part') showView('plc-vsim', { to: kind, id, ...(focus ? { partId: focus } : {}) })
      else if (simulationWorkspace && (kind === 'sim' || kind === 'probe' || kind === 'report')) {
        showView('plc-vsim', { to: 'vsim', vsimId: id, tab: kind === 'probe' ? '3d' : kind === 'report' ? 'report' : 'config' })
      }
    })
  }
  function openItem(item: Item) {
    const simulation = item.kind === 'sim' || item.kind === 'design'
    if (!focusedWorkspace || item.missing || ((simulation || isEditor(item.kind)) && !simulationWorkspace)) return
    afterLeaving(() => {
      if (!item.directory && runtime.route.getSnapshot()?.workspace.id !== focusedWorkspace.id) return
      management.setPage(item.directory ? 'folders' : simulation ? 'simulation' : 'overview', item.directory)
      management.setActiveItem(item)
      if (item.directory) { showView('projects'); return }
      if (only || !current || current.id !== focusedWorkspace.id) return
      if (isEditor(item.kind)) { showView(editorViews[item.kind], { to: 'workfile', id: item.id }); return }
      if (item.kind === 'design') { showView('plc-vsim', { to: 'part', id: item.id }); return }
      if (item.kind === 'sim') { showView('plc-vsim', { to: 'vsim', vsimId: item.id }); return }
      showView('projects')
      if (item.kind === 'plc') management.setRequest({ kind: 'plc', id: item.id, workspace: current.id })
      else if (item.kind === 'hmi') void openInWorkspace(current, item.id)
    })
  }
  const commands = useRef({ home: goHome, sidebar })
  commands.current = { home: goHome, sidebar }
  useEffect(() => runtime.props.registerCommand({
    id: 'hmi.home', title: '工程主页', category: '视图', icon: 'folder', shortcut: homeShortcut, global: true,
    run: () => commands.current.home(),
  }), [runtime])
  useEffect(() => runtime.props.registerCommand({
    id: 'hmi.desktop-sidebar', title: sidebar.toggleLabel, category: '视图', icon: 'folder', shortcut: sidebarShortcut, global: true,
    when: () => commands.current.sidebar.canToggle, run: () => commands.current.sidebar.toggle(),
  }), [runtime, sidebar.toggleLabel])
  function navigatePlc(link: PlcLink) {
    if (!current || current.id !== runtime.route.getSnapshot()?.workspace.id || (link.to === 'vsim' && !simulationWorkspace)) return
    showView(link.to === 'sequence' ? 'plc-sequence' : 'plc-vsim', link)
  }

  function openSettings(section?: SettingsSection) {
    if (support) {
      if (view === 'settings') {
        document.getElementById('settings-' + (section ?? 'support'))?.scrollIntoView({ block: 'start' })
      } else if (!section) openSupportSettings('pack')
      else { setSettingsFocus(section); setView('settings') }
      return
    }
    setSettingsFocus(section)
    if (section === 'updates') {
      if (view === 'settings' && !runtime.editing.getSnapshot()) {
        document.getElementById('settings-updates')?.scrollIntoView({ block: 'start' })
      } else setSettingsDialog(true)
    } else if (runtime.editing.getSnapshot()) setSettingsDialog(true)
    else selectModule('settings')
  }

  async function refreshWorkspaces() {
    const list = (await hmiFetch<HmiWorkspace[]>('/workspaces')).map(item => ({ ...item, name: workspaceLabel(item) }))
    setWorkspaces(list)
    return list
  }

  async function loadWorkspace() {
    setBusy(true)
    setError('')
    try {
      const list = await refreshWorkspaces()
      const remembered = localStorage.getItem(workspaceKey)
      await runtime.switchWorkspace(list.find(item => item.available && (remembered ? item.id === remembered : item.starter))
        ?? list.find(item => item.id === 'local') ?? localWorkspace)
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  useEffect(() => {
    void loadWorkspace()
    return () => runtime.dispose()
  }, [runtime])

  const closeWorkbench = useCallback(() => {
    if (managementClose()) return
    void runtime.goodbye().catch(reason => {
      setError(errorText(reason))
      window.hmiDesktop.finishClose(false)
    })
  }, [runtime, managementClose])

  useEffect(() => {
    writeAppearance(localStorage, appearance)
    const media = systemDark()
    const paint = () => paintTheme(resolveAppearance(appearance, media.matches))
    paint()
    if (appearance !== 'system') return
    media.addEventListener('change', paint)
    return () => media.removeEventListener('change', paint)
  }, [appearance])

  async function enter(workspace: HmiWorkspace, stillRequested?: () => boolean) {
    if (!await runtime.switchWorkspace(workspace, stillRequested)) return false
    localStorage.setItem(workspaceKey, workspace.id)
    return true
  }

  async function showWorkspace(workspace: HmiWorkspace, stillRequested?: () => boolean) {
    if (stillRequested && !stillRequested()) return
    if (workspace.id === runtime.route.getSnapshot()?.workspace.id) {
      if (runtime.editing.getSnapshot() && !await runtime.showProjects()) return
    } else if (!await enter(workspace, stillRequested)) return
    localStorage.setItem(workspaceKey, workspace.id)
    management.activate(null, 'overview')
    showView('projects')
    return true
  }

  // The same selection owns engineering data and project administration. Project-only
  // entries never silently fall through to the last customer's HMI workspace.
  function chooseProject(row: ProjectRow, page: ProjectPage | null = 'overview', ready?: () => void) {
    if (busy || management.busy || !row.available) return
    if (deviceVisit && row.id === current?.id && page === 'overview') { backToDevice(); return }
    if (!deviceVisit && support?.id === row.id) { setView('projects'); return }
    const proceed = async (keep: boolean) => {
      setBusy(true)
      setError('')
      try {
        if (runtime.editing.getSnapshot() && !await runtime.showProjects({ discardChanges: !keep })) return
        if (row.supportId) {
          management.activate(row, 'overview')
          showView('projects')
          return
        }
        if (!row.project) {
          if (await showWorkspace(row)) { management.setPage(page ?? 'overview'); ready?.() }
          return
        }
        const catalogOnly = () => {
          management.activate(row, page ?? 'overview')
          showView('projects')
        }
        if (!row.project.config?.components?.includes('hmi')) { catalogOnly(); return }
        const target = await verifyProject(row)
        if (target.create) {
          catalogOnly()
          if (page === null) setPendingProject({ target, row })
          return
        }
        const attached = await enterProject(target)
        const list = await refreshWorkspaces()
        const selected = list.find(w => w.id === attached.id && w.available)
        if (!selected) throw new Error('项目已变化，请重新选择。')
        if (await showWorkspace({ ...selected, name: row.name })) { management.setPage(page ?? 'overview'); ready?.() }
      } catch (reason) {
        if (row.project) { management.activate(row, page && globalPage(page) ? page : 'overview'); showView('projects') }
        setError(errorText(reason))
      } finally { setBusy(false) }
    }
    if (runtime.editing.getSnapshot()) leaveEditor(keep => void proceed(keep))
    else leavePlc(() => void proceed(true))
  }

  /** Menu actions on any listed project. It becomes the current project before something is added to it. */
  function addToProject(kind: AddKind, row: ProjectRow, plcId?: string) {
    if (busy || management.busy || !canAddEngineering(row)) return
    if (kind === 'hmi' || kind === 'plc' || kind === 'import') {
      chooseProject(row, 'overview', () => management.setRequest({ kind: kind === 'plc' ? 'plc' : 'hmi', workspace: row.id, create: kind }))
    } else if (management.draftOpen) setError('当前项目还有未保存的内容。请先保存或取消编辑，再添加工程。')
    else afterLeaving(() => { void openEngineering(kind, row, plcId) })
  }

  async function createCustomerWorkspace() {
    if (busy || !pendingProject) return
    setBusy(true)
    try {
      const target = await verifyProject(pendingProject.row)
      if (target.projectId !== pendingProject.target.projectId || target.path !== pendingProject.target.path || !target.create) {
        throw new Error('项目或目录已变化，请刷新后重新确认。')
      }
      const created = await enterProject(target)
      await refreshWorkspaces()
      if (await showWorkspace(created)) management.setPage('overview')
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false); setPendingProject(undefined) }
  }

  async function openInWorkspace(workspace: HmiWorkspace, projectId: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (await runtime.openIn(workspace, projectId)) localStorage.setItem(workspaceKey, workspace.id)
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }

  async function openCopy(path: string) {
    const { id } = await hmiFetch<HmiWorkspace>('/workspaces/reidentify', 'POST', { path })
    void updateIndex(path)
    const workspace = (await refreshWorkspaces()).find(item => item.id === id)
    if (!workspace) throw new Error('项目登记已变化，请刷新后重试。')
    if (await showWorkspace(workspace)) { management.setPage('overview'); showView('projects') }
  }

  async function useFolder(action: (identity: FolderIdentity) => Promise<void>) {
    if (!folder || busy) return
    setBusy(true)
    setError('')
    try { await action(folder) }
    catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false); setFolder(undefined) }
  }

  async function addProjects(identity: FolderIdentity) {
    const failed = await registerProjects(identity, management.rows)
    await Promise.all([refreshWorkspaces(), management.reload()])
    for (const item of identity.projects) void updateIndex(item.path, { own: true })
    void updateIndex(identity.path, { create: true })
    setIndexed(identity.projects.map(item => item.path))
    if (failed.length) setError('有 ' + failed.length + ' 个项目没有加入。' + failed.join('；'))
  }

  /** Pick an index file. The page gets the file, and the window tells its full path. */
  function pickIndex() {
    if (busy) return
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = indexSuffix
    input.onchange = () => {
      const file = input.files?.[0]
      if (file) void Promise.resolve(window.hmiDesktop.pathFor(file)).then(path => openIndex(path, false), reason => setError(errorText(reason)))
    }
    input.click()
  }

  /** Chosen in the window, the projects go straight to the list. From outside, the window asks first. */
  async function openIndex(path: string, ask: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const identity = await identifyIndex(path)
      const { add, copies } = newProjects(identity, management.rows)
      if (ask && add.length || !identity.projects.length || copies.length || identity.missing?.length) setFolder(identity.copyOf ? identity : { ...identity, kind: 'several' })
      else {
        if (add.length) await addProjects(identity)
        else {
          void updateIndex(identity.path)
          setIndexed(identity.projects.map(item => item.path))
        }
      }
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  // Registering refreshes the list first. Then one of the index's projects is shown, unless one already is.
  useEffect(() => {
    if (!indexed || busy || management.busy) return
    setIndexed(undefined)
    const listed = indexed.map(path => listedAt(management.rows, path)).filter(row => row?.available)
    if (listed[0] && (management.tree.localInactive || !listed.some(row => row!.id === management.row?.id))) chooseProject(listed[0])
  }, [indexed, busy, management.busy])

  // Projects from older versions get their index when they are opened.
  const openedFolder = management.row?.available && management.row.id !== 'local' ? projectFolder(management.row) : ''
  useEffect(() => { if (openedFolder) void updateIndex(openedFolder, { own: true }) }, [openedFolder])

  async function addStarter() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { id } = await hmiFetch<HmiWorkspace>('/workspaces/starter', 'POST')
      const workspace = (await refreshWorkspaces()).find(item => item.id === id)
      await management.reload()
      if (workspace) await showWorkspace(workspace)
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  function openFromPm({ workspaceId, path }: { workspaceId: string; path: string }) {
    const proceed = async (keep: boolean) => {
      setBusy(true); setError('')
      try {
        const target = (await refreshWorkspaces()).find(w => w.id === workspaceId && w.available && w.path === path)
        if (!target) throw new Error('目标项目已变化，请重新从 PM Studio 打开。')
        if (runtime.editing.getSnapshot() && !await runtime.showProjects({ discardChanges: !keep })) return
        await showWorkspace(target)
      } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
    }
    if (runtime.editing.getSnapshot()) leaveEditor(keep => void proceed(keep))
    else leavePlc(() => void proceed(true))
  }

  async function workspaceAction(action: string, workspace: ProjectRow, item?: Item) {
    setError('')
    try {
      if (action === 'deliverables') { await revealDeliverables(workspace, item); return }
      if (action === 'reveal' && workspace.supportId) {
        await hmiFetch(supportRoot + '/' + workspace.supportId + '/reveal', 'POST')
        return
      }
      if (action === 'reveal' && workspace.project) { await projectCall('OpenProjectFolder', workspace.project.path); return }
      if (action === 'reveal') await hmiFetch('/workspaces/' + encodeURIComponent(workspace.id) + '/reveal', 'POST')
      if (action === 'detach') management.setRemoval({ kind: 'project', row: workspace })
    } catch (reason) { setError(errorText(reason)) }
  }

  async function deleteFolder(row: ProjectRow) {
    const folder = folderRemoval({ kind: 'project', row })
    if (!folder) return
    const local = workspaces.find(item => item.id === 'local') ?? localWorkspace
    if (focusedWorkspace?.id === row.id) {
      if (!await showWorkspace(local)) return
    } else if (row.id === runtime.route.getSnapshot()?.workspace.id && !await runtime.switchWorkspace(local)) return
    try {
      await recycleFolder(folder, [row])
      void updateIndex(parentFolder(folder.path))
    } finally { await Promise.all([refreshWorkspaces(), management.reload()]) }
  }

  async function removeRegistration(target: Removal, linked = false) {
    management.setBusy(true)
    setError('')
    try {
      if (target.kind !== 'project') {
        try {
          if (target.kind === 'item') await deleteItem(target.row, target.item, linked)
          else for (const item of target.items) await deleteItem(target.row, item)
        } finally {
          // Project pages keep their own lists, so refresh them along with the tree.
          if (target.kind === 'item' && target.item.kind === 'hmi' && !runtime.editing.getSnapshot()) await runtime.showProjects()
          await management.reload()
          management.inventory.refresh()
        }
        return
      }
      const { row } = target
      if (row.id === 'local') { management.tree.hideLocal(); return }
      if (linked) { await deleteFolder(row); return }
      const local = workspaces.find(item => item.id === 'local') ?? localWorkspace
      if (focusedWorkspace?.id === row.id) {
        if (!await showWorkspace(local)) return
      } else if (runtime.route.getSnapshot()?.workspace.id === row.id) {
        // A management-only selection can still have another HMI store in the background.
        if (!await runtime.switchWorkspace(local)) return
      }
      // Its index is the way back to the list.
      await updateIndex(projectFolder(row), { own: true })
      try { await unregisterProject(row) }
      finally {
        // Either registry can change independently, including on a partial failure.
        await Promise.all([refreshWorkspaces(), management.reload()])
      }
    } catch (reason) { setError(errorText(reason)) }
    finally { management.setBusy(false) }
  }

  function confirmRemoval(target: Removal, linked: boolean) {
    if (busy || management.busy) return
    management.setRemoval(undefined)
    if (target.kind === 'project' && deviceVisit?.project.id === target.row.id) {
      setError('请先返回设备台账，再移除当前受理工单的技术支持项目。')
      return
    }
    if (target.kind !== 'project') {
      if (target.row.id !== focusedWorkspace?.id) { setError('当前项目已切换，请重新选择要删除的工程。'); return }
      if (management.draftOpen) { setError('当前项目还有未保存的内容。请先保存或取消编辑，再删除工程。'); return }
      const { activeItem } = management
      const targets = target.kind === 'item' ? [target.item] : target.items
      const open = targets.some(item => activeItem?.id === item.id && activeItem.kind === item.kind)
      // Engineering modules keep a list of their own, and a screen can be opened without selecting its tree row.
      if (open || (runtime.editing.getSnapshot() ? targets[0]?.kind === 'hmi' : view !== 'projects')) {
        afterLeaving(() => {
          management.setPage('overview')
          showView('projects')
          void removeRegistration(target, linked)
        })
      } else void removeRegistration(target, linked)
      return
    }
    const leavesCurrent = target.row.id === focusedWorkspace?.id
    if (leavesCurrent && management.draftOpen) {
      setError('当前项目还有未保存的内容。请先保存或取消编辑，再移除项目。')
      return
    }
    if (leavesCurrent) {
      afterLeaving(() => {
        if (target.row.id === 'local') { management.setPage('welcome'); showView('projects') }
        void removeRegistration(target, linked)
      })
    } else void removeRegistration(target, linked)
  }

  const { setActiveItem } = management
  const onActive = useCallback((id: string) => {
    const kind = view === 'plc-vsim' ? 'sim' : view === 'plc-pid' ? 'pid' : view === 'plc-sequence' ? 'sequence'
      : view === 'plc-timing' ? 'timing' : view === 'plc-cam' ? 'cam' : view === 'plc-motion' ? 'motion' : undefined
    if (kind) setActiveItem(id ? { kind, id } : undefined)
  }, [view, setActiveItem])
  const onDesign = useCallback((id: string) => {
    setActiveItem(id ? { kind: 'design', id } : undefined)
  }, [setActiveItem])
  const fileEntry = {
    initialId: plcLink?.to === 'workfile' || plcLink?.to === 'axis' ? plcLink.id : undefined,
    initialCreate: plcLink?.to === 'workfile' && !plcLink.id, onActive, onInventoryChange: management.inventory.refresh,
  }
  const homePage = view === 'projects' && !editing
  const activePage = management.page ?? (only ? 'overview' : null)
  // Keep the original document mounted behind Settings. Returning must preserve drafts and navigation.
  // A service visit does not switch workspace stores or tear down an active simulation.
  const keepSupport = !editing && (homePage || view === 'settings' || view === 'tools')
  const deviceVisit = keepSupport && activePage === 'devices' &&
    simulationWorkspace && management.deviceVisit?.route.source.workspaceId === simulationWorkspace.id
    ? management.deviceVisit : undefined
  const support = deviceVisit?.project ?? (keepSupport && activePage === 'overview' && management.row?.supportId
    ? management.row : undefined)
  const supportKey = support?.id
  const bindSupportClient = useCallback((client: SupportClient | undefined) => {
    setSupportBinding(client && supportKey ? { id: supportKey, client } : undefined)
  }, [supportKey])
  const supportClient = supportBinding?.id === supportKey ? supportBinding?.client : undefined
  const transfer = view === 'tools' && !management.busy ? supportClient?.toolTarget() : undefined
  function selectSupportSettings(id: string) {
    const target = management.rows.find(row => row.id === id && row.available && row.supportId)
    if (!target || view !== 'settings' || editing) return
    if (id === supportKey) { openSupportSettings('pack'); return }
    afterLeaving(() => {
      management.activate(target, 'overview')
      openSupportSettings('pack')
    })
  }
  const previousSettings = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (homePage && support && previousSettings.current === support.id) supportClient?.resume()
    previousSettings.current = view === 'settings' ? support?.id : undefined
  }, [view, support, supportClient, homePage])
  const projectPage = homePage && activePage && !globalPage(activePage) ? activePage : ''
  const groupOnly = homePage && activePage === 'welcome'
  const sourceId = (!groupOnly && simulationWorkspace?.id) || 'unassigned'
  const source = useMemo(() => createSource(sourceId), [sourceId])
  const variables = useMemo(() => createVariables(sourceId,source,undefined,
    management.row?.id === sourceId ? rowLabel(management.row) : simulationWorkspace?.name ?? ''), [sourceId,source])
  const loop = useMemo(() => createLoop(sourceId,variables,source),[sourceId,variables,source])
  const line = useMemo(() => createLine(sourceId,variables,source),[sourceId,variables,source])
  const hasDraft = useRef<() => boolean>(() => false)
  hasDraft.current = () => management.draftOpen || runtime.hasDraft() || leave.current?.blocked() === 'dirty'
  // What an agent does shows up in the window: the running line, or the scene it just built.
  function openLine() { management.setPage('simulation'); showView('projects') }
  /** One station runs on its own page. Several stations share the line page. */
  function showLine() {
    const models = line.snapshot().models
    if (models.length === 1 && simulationWorkspace) showView('plc-vsim', { to: 'vsim', vsimId: models[0]!.config.id, tab: 'run', external: true })
    else openLine()
  }
  const reveal = useRef<{ lineStarted(): void; sceneApplied(vsimId: string): void }>(null!)
  reveal.current = {
    lineStarted: () => showLine(),
    sceneApplied: vsimId => {
      management.inventory.refresh()
      if (simulationWorkspace) showView('plc-vsim', { to: 'vsim', vsimId, tab: '3d' })
    },
  }
  // The project tree is the only way to a station, so it must list what an agent just saved.
  const refreshInventory = management.inventory.refresh
  useEffect(() => onAgentWrite(refreshInventory), [refreshInventory])
  const linkage = useMemo(() => createLinkage(variables, line, () => hasDraft.current(), undefined, {
    lineStarted: () => reveal.current.lineStarted(), sceneApplied: id => reveal.current.sceneApplied(id),
  }), [variables, line])
  const lineRunning = () => line.snapshot().active || line.snapshot().busy
  const loopRunning = () => ['starting', 'running', 'stopping', 'halted'].includes(loop.snapshot().phase)
  const replaying = () => !!variables.snapshot().history || !!source.snapshot().replay
  const activeLine = useSyncExternalStore(line.subscribe, lineRunning)
  const activeLoop = useSyncExternalStore(loop.subscribe, loopRunning)
  const variableReplay = useSyncExternalStore(variables.subscribe, () => !!variables.snapshot().history)
  const sourceReplay = useSyncExternalStore(source.subscribe, () => !!source.snapshot().replay)
  const variableBusy = useSyncExternalStore(variables.subscribe, () => variables.snapshot().busy || variables.snapshot().sharing)
  const sourceBusy = useSyncExternalStore(source.subscribe, () => source.snapshot().busy)
  const navigationBusy = busy || management.busy || !!deviceVisit || !!editorPrompt || summary || settingsDialog
    || !!pendingProject || !!management.removal || variableBusy || sourceBusy

  async function navigateWorkbench(command: NavigationCommand, controls: NavigationControls,
    signal: AbortSignal): Promise<NavigationOutcome> {
    const userAction = new AbortController()
    const interrupt = (event: Event) => { if (event.isTrusted) userAction.abort() }
    const navigationSignal = AbortSignal.any([signal, userAction.signal,
      AbortSignal.timeout(Math.max(0, command.expiresAt - Date.now() - 500))])
    const stillRequested = () => !navigationSignal.aborted && Date.now() < command.expiresAt - 500
    // Leaving the canvas moves the window by itself. From then on only the engineer's own input cancels the request.
    let left = false
    const unchangedPosition = () => stillRequested() && (left || controls.snapshot()?.navigationRevision === command.revision)
    const blocked = (): NavigationOutcome | undefined => {
      if (!unchangedPosition()) return 'context_changed'
      const state = controls.snapshot()
      if (lineRunning() || loopRunning() || replaying() || state?.running) return 'running'
      if (management.draftOpen || state?.dirty || runtime.hasDraft()) return 'dirty'
      if (dialogOpen()) return 'dialog'
      if (navigationBusy || editorNavigation.current || state?.busy || variables.snapshot().busy || source.snapshot().busy) return 'busy'
      if (!state || !['projects', 'editor', 'settings', 'plc-vsim', 'plc-sequence'].includes(state.module)) return 'unsafe_view'
      if (command.workspaceId !== state.workspaceId &&
        (variables.snapshot().share || variables.snapshot().sharing || source.snapshot().status === 'live')) return 'busy'
      return leave.current?.blocked()
    }
    // Already there, for example because applying a 3D scene has just opened the station.
    if (stillRequested() && opened(command, controls.snapshot())) return 'opened'
    const first = blocked()
    if (first) return first

    window.addEventListener('pointerdown', interrupt, true)
    window.addEventListener('keydown', interrupt, true)
    let acting = false
    try {
      const list = (await hmiFetch<HmiWorkspace[]>('/workspaces', 'GET', undefined, navigationSignal))
        .map(item => ({ ...item, name: workspaceLabel(item) }))
      const target = list.find(item => item.id === command.workspaceId && item.available)
      if (!target) return 'unavailable_workspace'
      if (target.id === 'local' && management.tree.localHidden) return 'hidden_workspace'
      if (command.objectId) {
        const resource = { hmi: '/projects/', plc: '/plc/projects/', sequence: '/plc/sequences/' }[command.target as string] ?? '/plc/vsims/'
        const read = <T,>(tail = '') => hmiFetch<T>(workspacePath(resource + command.objectId + tail, target.id), 'GET', undefined, navigationSignal)
        const found = await read<{ pages?: { id: string }[]; steps?: { id: string }[] }>()
        const { place } = command
        if (place && (command.target === 'hmi' && !found.pages?.some(page => page.id === place) ||
          command.target === 'sequence' && !found.steps?.some(step => step.id === place) ||
          command.target === 'plc' && !place.startsWith('#') &&
            !(await read<{ workfiles: { filename: string }[] }>('/workfiles')).workfiles.some(file => file.filename === place))) return 'unavailable_place'
      }
      const second = blocked()
      if (second) return second
      let permitted = false
      leavePlc(() => { permitted = true })
      if (!permitted) return 'busy'
      setBusy(true)
      acting = true
      if (runtime.editing.getSnapshot()) {
        left = true
        // Refused while a control is being dragged.
        if (!await runtime.showProjects()) return 'editing'
      }
      setWorkspaces(list)
      const canSwitch = () => unchangedPosition() && !runtime.hasDraft() && !lineRunning() && !loopRunning() && !replaying()
      if (target.id !== controls.snapshot()?.workspaceId && !await showWorkspace(target, canSwitch)) {
        return unchangedPosition() ? 'open_failed' : 'context_changed'
      }
      if (!stillRequested() || runtime.route.getSnapshot()?.workspace.id !== target.id) return 'context_changed'
      if (command.target === 'hmi' && command.objectId) {
        management.setPage('overview')
        showView('projects')
        if (!await runtime.openIn(target, command.objectId, stillRequested)) return 'context_changed'
        if (command.place) runtime.showPage(command.place)
      } else if (command.target === 'hmi' || command.target === 'plc') {
        management.setPage(null)
        showView('projects')
        management.setRequest({ kind: command.target, workspace: target.id, ...(command.objectId ? { id: command.objectId } : {}),
          ...(command.place ? { place: command.place } : {}) })
      } else if (command.target === 'sequence') {
        management.setPage('overview')
        showView('plc-sequence', { to: 'sequence', sequenceId: command.objectId!, ...(command.place ? { stepId: command.place } : {}) }, target.id)
      } else {
        management.setPage(command.target)
        if (command.target === 'simulation' && command.objectId) {
          showView('plc-vsim', { to: 'vsim', vsimId: command.objectId, ...(command.place ? { tab: command.place as VSimTab } : {}) }, target.id)
        } else showView('projects')
      }
      if (await observeNavigation(command, controls, navigationSignal)) return 'opened'
      return userAction.signal.aborted ? 'context_changed' : 'open_failed'
    } catch (error) {
      if (navigationSignal.aborted) return 'context_changed'
      return error instanceof ApiError && error.status === 404 ? 'unavailable_object' : 'open_failed'
    } finally {
      if (acting) setBusy(false)
      window.removeEventListener('pointerdown', interrupt, true)
      window.removeEventListener('keydown', interrupt, true)
    }
  }
  useEffect(() => {
    const release = () => { line.dispose(); loop.dispose(); variables.dispose(); source.dispose() }
    window.addEventListener('pagehide', release)
    return () => {window.removeEventListener('pagehide', release);release()}
  }, [source,variables,loop,line])
  const customerId = groupOnly ? '' : management.project?.config?.project_id ?? ''
  // Requests from outside wait until nothing else in the window needs an answer.
  const outsideBlocked = management.busy || management.deviceEditing || !!management.removal || !!pendingProject || !current || busy || summary || settingsDialog || !!editorPrompt
  useIndexRequests(outsideBlocked || !!folder, path => void openIndex(path, true))
  return <WorkbenchContext module={editing ? 'editor' : view} workspaceId={only || groupOnly || management.tree.localInactive || !current ? 'unassigned' : current?.id ?? localWorkspace.id}
    projectPage={projectPage}
    customerProjectId={/^[a-zA-Z0-9_-]{1,64}$/.test(customerId) ? customerId : ''}
    managementOpen={view === 'projects' && !editing && (only || !!management.page)}
    navigationVisit={moduleVisit} busy={navigationBusy} dirty={management.draftOpen}
    running={activeLine || activeLoop || variableReplay || sourceReplay} navigate={navigateWorkbench} linkage={linkage}>
  <SourceContext.Provider value={source}>
  <VariableContext.Provider value={variables}>
  <LoopContext.Provider value={loop}>
  <LineContext.Provider value={line}>
  <ProjectContext.Provider value={management}>
  <div className="desktop-shell" data-editing={editing || undefined}>
    <DesktopSidebar sidebar={sidebar} view={view} editing={editing} workspaces={management.rows} current={focusedWorkspace} busy={busy || management.busy}
      dragWindow={dragWindow} goHome={goHome} selectModule={selectModule} settings={() => openSettings()}
      selectWorkspace={workspace => chooseProject(workspace, 'overview')}
      activePage={homePage ? management.page : null} projectPage={openHomePage}
      openLine={() => afterLeaving(openLine)}
      addWorkspace={action => afterLeaving(() => {
        if (action === 'starter') void addStarter()
        else pickIndex()
      })}
      workspaceAction={(action, workspace, item) => {
        if (action === 'open') chooseProject(workspace, 'overview')
        else if (action === 'reveal' || action === 'detach' || action === 'deliverables') void workspaceAction(action, workspace, item)
        else if (action === 'import' || action === 'copy') {
          chooseProject(workspace, 'overview', () => management.setPicker({ kind: action, row: workspace.id }))
        } else chooseProject(workspace, action)
      }} addToProject={addToProject} />
    <div className="desktop-main">
      <header className="desktop-header" onMouseDown={dragWindow}>
        <div ref={setTitlebarSlot} className="desktop-header-slot" />
        <WindowControls />
      </header>
      <SoftwareUpdateNotice hidden={view !== 'projects' || editing || management.draftOpen || settingsDialog}
        onOpen={() => openSettings('updates')} />
      <LineBanner line={line} byAgent={linkage.startedByAgent} open={() => afterLeaving(showLine)} />
      {error && <div className="desktop-banner" role="alert"><span>{error}</span>
        <KitButton className="desktop-button" onClick={() => setError('')}>关闭</KitButton></div>}
      {management.error && <div className="desktop-banner" role="alert">{management.error}
        <KitButton className="desktop-button" onClick={() => void management.reload()}>重新读取</KitButton>
        <KitButton className="desktop-button" onClick={() => management.setError('')}>关闭</KitButton></div>}
      <div className="desktop-workbench" hidden={view !== 'projects' && !editing}>
        {support ? <div className={deviceStyles.visit}>
          {deviceVisit && <div className={deviceStyles.return} aria-label="来源设备">
            <KitButton className="desktop-button" disabled={management.busy} onClick={backToDevice}>‹ 返回设备台账</KitButton>
            <strong>{deviceVisit.route.source.workspaceName} · {deviceVisit.route.source.code} {deviceVisit.route.source.name}</strong>
            <span>技术支持 · {support.name}</span>
            {(activeLine || activeLoop) && <small>仿真仍在运行</small>}
          </div>}
          <SupportWorkbench key={support.id} row={support} device={deviceVisit?.route} setBusy={management.setBusy}
          bindClient={bindSupportClient} openSettings={openSupportSettings}
          setDraft={management.setDraft} registerLeave={registerPlcLeave} />
        </div> : only && !editing
          ? <ProjectHome workspaceName={focusedWorkspace?.name ?? ''} projects={[]} loading={false}
              onOpen={() => {}} onDelete={() => {}} onRename={() => {}} onClone={() => {}} onRevealProject={() => {}} />
          : route ? <HmiWorkbenchRoot {...runtime.props} titlebarSlot={titlebarSlot} workspaces={visibleWorkspaces} homeVisit={moduleVisit} onHome={goHome}
          onOpenInWorkspace={(workspace, projectId) => void openInWorkspace(workspace, projectId)} /> :<div className="desktop-loading" role="status">
          {busy ? '正在读取本机工程…' : <KitButton className="desktop-button" onClick={() => void loadWorkspace()}>重新读取项目</KitButton>}
        </div>}
      </div>
      {view === 'plc-library' && !editing && <main className="desktop-plc"><LibraryModule key={moduleVisit} /></main>}
      {view === 'plc-template' && !editing && <main className="desktop-plc"><TemplateModule key={moduleVisit} /></main>}
      {view === 'plc-cam' && !editing && <main className="desktop-plc"><CamModule {...fileEntry} key={String(current?.id) + ':' + moduleVisit} /></main>}
      {view === 'plc-timing' && !editing && <main className="desktop-plc"><TimingModule {...fileEntry} key={String(current?.id) + ':' + moduleVisit} /></main>}
      {view === 'plc-sequence' && !editing && <main className="desktop-plc">
        <SequenceModule {...fileEntry} key={String(current?.id) + ':' + moduleVisit} workspaceId={current?.id ?? localWorkspace.id}
          initial={plcLink?.to === 'sequence' ? plcLink : undefined} plcId={plcLink?.to === 'workfile' ? plcLink.plcId : undefined} onNavigate={navigatePlc} registerLeave={registerPlcLeave} />
      </main>}
      {view === 'plc-vsim' && !editing && <main className="desktop-plc">
        {simulationWorkspace && (plcLink?.to === 'vsim' || plcLink?.to === 'part') ? <Suspense fallback={<p role="status">正在打开工站…</p>}>
          <VSimModule designId={plcLink.to === 'part' ? plcLink.id : undefined} partId={plcLink.to === 'part' ? plcLink.partId : undefined}
            key={simulationWorkspace.id + ':' + moduleVisit} workspaceId={simulationWorkspace.id}
            projectName={management.row ? rowLabel(management.row) : simulationWorkspace.name} onProjectHome={() => openHomePage('simulation')} onSources={() => openHomePage('sources')}
            onLine={() => afterLeaving(openLine)} onNavigate={navigatePlc}
            onCreated={management.inventory.refresh} onActive={onActive} onDesign={onDesign}
            onVariables={() => openHomePage('variables')}
            initial={plcLink.to === 'vsim' ? plcLink : undefined} registerLeave={registerPlcLeave} />
        </Suspense> : <div className="desktop-loading" role="status">
          当前项目不可用，请返回工程主页重新选择。
          <KitButton className="desktop-button" onClick={goHome}>返回工程主页</KitButton>
        </div>}
      </main>}
      {view === 'plc-sizing' && !editing && <main className="desktop-plc"><SizingModule initialId={plcLink?.to === 'servo' ? plcLink.id : undefined} key={String(current?.id) + ':' + moduleVisit} /></main>}
      {view === 'plc-pid' && !editing && <main className="desktop-plc"><PidModule {...fileEntry} key={String(current?.id) + ':' + moduleVisit} /></main>}
      {view === 'plc-motion' && !editing && <main className="desktop-plc">
        {simulationWorkspace
          ? <MotionModule {...fileEntry} key={simulationWorkspace.id + ':' + moduleVisit} />
          : <div className="desktop-loading" role="status">当前项目不可用，请返回工程主页重新选择。
            <KitButton className="desktop-button" onClick={goHome}>返回工程主页</KitButton></div>}
      </main>}
      {view === 'tools' && !editing && <main className="desktop-plc">
        <ToolTransfer.Provider value={transfer && { label: transfer.label, append(text) {
          if (transfer.append(text)) setView('projects')
          else setError('草稿已变化或内容过长，请复制摘要后返回技术支持核对。')
        } }}>
          <ToolsModule key={String(current?.id) + ':' + moduleVisit} returnToSupport={support ? () => setView('projects') : undefined} />
        </ToolTransfer.Provider>
      </main>}
      {view === 'settings' && !editing && <main className="desktop-settings">
        <SettingsPage appearance={appearance} onAppearance={setAppearance} focus={settingsFocus}
          supportProjects={{ projects: management.rows.filter(row => row.supportId), busy: busy || management.busy, openProject: selectSupportSettings }}
          support={support ? { id: support.id, name: support.name, client: supportClient, initialTab: supportTab,
            busy: management.busy, back: () => setView('projects') } : undefined} />
      </main>}
    </div>
    {folder && <OpenIndexDialog identity={folder} rows={management.rows} busy={busy} close={() => setFolder(undefined)}
      asCopy={() => void useFolder(identity => openCopy(identity.path))} addAll={() => void useFolder(addProjects)} />}
    {management.removal && <RemoveRegistration target={management.removal} rows={management.rows} items={management.inventory.items}
      cancel={() => management.setRemoval(undefined)} confirm={linked => confirmRemoval(management.removal!, linked)} />}
    {settingsDialog && <Dialog open hideActions title="设置" onOpenChange={open => { if (!open) setSettingsDialog(false) }}>
      <div className="settings-dialog">
        <SettingsPage appearance={appearance} onAppearance={setAppearance} focus={settingsFocus} />
        <div className="settings-row-end settings-dialog-actions">
          <KitButton className="desktop-button desktop-primary" onClick={() => setSettingsDialog(false)}>完成</KitButton>
        </div>
      </div>
    </Dialog>}
    {editorPrompt}
    <SoftwareUpdateCloseGuard onClose={closeWorkbench} />
    {summary && current && !only && <PmSummary key={current.id} workspace={current} close={() => { setSummary(false); void management.reload() }} />}
    {pendingProject && <Dialog open title="启用画面与 PLC" confirmLabel={busy ? '创建中…' : '启用工程'}
      onConfirm={() => void createCustomerWorkspace()} onOpenChange={open => { if (!open && !busy) setPendingProject(undefined) }}>
      <p>在当前项目的 hmi 目录中建立画面和 PLC 工程存储。已有文件将保留。</p>
      <p style={{ overflowWrap: 'anywhere' }}>{pendingProject.target.path}</p>
    </Dialog>}
    <PmRequest disabled={outsideBlocked}
      pause={runtime.pauseAutosave} accept={openFromPm} fail={setError} />
  </div>
  {management.confirmation}
  </ProjectContext.Provider>
  </LineContext.Provider>
  </LoopContext.Provider>
  </VariableContext.Provider>
  </SourceContext.Provider>
  </WorkbenchContext>
}

paintTheme(resolveAppearance(readAppearance(localStorage), systemDark().matches))
installIcons()
createRoot(document.getElementById('app')!).render(<SoftwareUpdatesProvider><DesktopApp /></SoftwareUpdatesProvider>)
