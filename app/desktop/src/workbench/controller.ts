import {
  palettes,
  defaultMcgsResolution,
  clone,
  newControl,
  projectFingerprint,
  projectIssues,
  describeProjectIssues,
  type WorkbenchIssue,
  renameReferences,
  uid,
  type Control,
  type Kind,
  type Page,
  type Project,
  type Variable,
} from './domain/model.ts'
import { platformForProject, type ProjectSummary } from './domain/platforms.ts'
import {
  remoteDecision,
  remoteValues,
  type EnvironmentStatus,
  type LicenseStatusView,
  type NativeImportInfo,
  type NativeState,
} from './domain/live.ts'
import { ApiError, hmiApi, workspacePath } from './api/hmiApi.ts'
import { recordRecentProject } from './recentProjects.ts'

const HISTORY_LIMIT = 60

export function createProjectController(api = hmiApi, workspaceId = 'local') {
  let disposed = false
  const lastKey = workspaceId === 'local' ? 'hmi-studio:last' : `hmi-studio:last:${workspaceId}`
  let project: Project | null = null
  const setProject = (next: Project | null | ((previous: typeof project) => typeof project)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof project) => typeof project)(project) : next; if (Object.is(project, value)) return; project = value; publish() }
  let projectList: ProjectSummary[] = []
  const setProjectList = (next: ProjectSummary[] | ((previous: typeof projectList) => typeof projectList)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof projectList) => typeof projectList)(projectList) : next; if (Object.is(projectList, value)) return; projectList = value; publish() }
  let workspaceView: 'projects' | 'editor' = 'projects'
  const setWorkspaceView = (next: 'projects' | 'editor' | ((previous: typeof workspaceView) => typeof workspaceView)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof workspaceView) => typeof workspaceView)(workspaceView) : next; if (Object.is(workspaceView, value)) return; workspaceView = value; publish() }
  let pageId = ''
  const setPageId = (next: string | ((previous: typeof pageId) => typeof pageId)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof pageId) => typeof pageId)(pageId) : next; if (Object.is(pageId, value)) return; pageId = value; publish() }
  let selectedId = ''
  const setSelectedId = (next: string | ((previous: typeof selectedId) => typeof selectedId)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof selectedId) => typeof selectedId)(selectedId) : next; if (Object.is(selectedId, value)) return; selectedId = value; publish() }
  let loading = true
  const setLoading = (next: boolean | ((previous: typeof loading) => typeof loading)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof loading) => typeof loading)(loading) : next; if (Object.is(loading, value)) return; loading = value; publish() }
  let error = ''
  const setError = (next: string | ((previous: typeof error) => typeof error)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof error) => typeof error)(error) : next; if (Object.is(error, value)) return; error = value; publish() }
  let toast = ''
  const setToast = (next: string | ((previous: typeof toast) => typeof toast)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof toast) => typeof toast)(toast) : next; if (Object.is(toast, value)) return; toast = value; publish() }
  let dirty = false
  const setDirty = (next: boolean | ((previous: typeof dirty) => typeof dirty)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof dirty) => typeof dirty)(dirty) : next; if (Object.is(dirty, value)) return; dirty = value; publish() }
  let saving = false
  const setSaving = (next: boolean | ((previous: typeof saving) => typeof saving)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof saving) => typeof saving)(saving) : next; if (Object.is(saving, value)) return; saving = value; publish() }
  let saveFailed = false
  const setSaveFailed = (next: boolean | ((previous: typeof saveFailed) => typeof saveFailed)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof saveFailed) => typeof saveFailed)(saveFailed) : next; if (Object.is(saveFailed, value)) return; saveFailed = value; publish() }
  let preview = false
  const setPreview = (next: boolean | ((previous: typeof preview) => typeof preview)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof preview) => typeof preview)(preview) : next; if (Object.is(preview, value)) return; preview = value; publish() }
  let grid = true
  const setGrid = (next: boolean | ((previous: typeof grid) => typeof grid)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof grid) => typeof grid)(grid) : next; if (Object.is(grid, value)) return; grid = value; publish() }
  let snap = true
  const setSnap = (next: boolean | ((previous: typeof snap) => typeof snap)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof snap) => typeof snap)(snap) : next; if (Object.is(snap, value)) return; snap = value; publish() }
  let values: Record<string, number | string> = {}
  const setValues = (next: Record<string, number | string> | ((previous: typeof values) => typeof values)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof values) => typeof values)(values) : next; if (Object.is(values, value)) return; values = value; publish() }
  let history: string[] = []
  const setHistory = (next: string[] | ((previous: typeof history) => typeof history)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof history) => typeof history)(history) : next; if (Object.is(history, value)) return; history = value; publish() }
  let future: string[] = []
  const setFuture = (next: string[] | ((previous: typeof future) => typeof future)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof future) => typeof future)(future) : next; if (Object.is(future, value)) return; future = value; publish() }
  let liveConnected = false
  const setLiveConnected = (next: boolean | ((previous: typeof liveConnected) => typeof liveConnected)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof liveConnected) => typeof liveConnected)(liveConnected) : next; if (Object.is(liveConnected, value)) return; liveConnected = value; publish() }
  let remotePending: Project | null = null
  const setRemotePending = (next: Project | null | ((previous: typeof remotePending) => typeof remotePending)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof remotePending) => typeof remotePending)(remotePending) : next; if (Object.is(remotePending, value)) return; remotePending = value; publish() }
  let resolvingRemote = false
  const setResolvingRemote = (next: boolean | ((previous: typeof resolvingRemote) => typeof resolvingRemote)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof resolvingRemote) => typeof resolvingRemote)(resolvingRemote) : next; if (Object.is(resolvingRemote, value)) return; resolvingRemote = value; publish() }
  let nativeState: NativeState = { state: 'disconnected' }
  const setNativeState = (next: NativeState | ((previous: typeof nativeState) => typeof nativeState)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof nativeState) => typeof nativeState)(nativeState) : next; if (Object.is(nativeState, value)) return; nativeState = value; publish() }
  let importInfo: NativeImportInfo | null = null
  const setImportInfo = (next: NativeImportInfo | null | ((previous: typeof importInfo) => typeof importInfo)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof importInfo) => typeof importInfo)(importInfo) : next; if (Object.is(importInfo, value)) return; importInfo = value; publish() }
  let environment: EnvironmentStatus | null = null
  const setEnvironment = (next: EnvironmentStatus | null | ((previous: typeof environment) => typeof environment)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof environment) => typeof environment)(environment) : next; if (Object.is(environment, value)) return; environment = value; publish() }
  let environmentBusy = false
  const setEnvironmentBusy = (next: boolean | ((previous: typeof environmentBusy) => typeof environmentBusy)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof environmentBusy) => typeof environmentBusy)(environmentBusy) : next; if (Object.is(environmentBusy, value)) return; environmentBusy = value; publish() }
  let licenseStatus: LicenseStatusView | null = null
  const setLicenseStatus = (next: LicenseStatusView | null | ((previous: typeof licenseStatus) => typeof licenseStatus)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof licenseStatus) => typeof licenseStatus)(licenseStatus) : next; if (Object.is(licenseStatus, value)) return; licenseStatus = value; publish() }
  let switchingProject = false
  const setSwitchingProject = (next: boolean | ((previous: typeof switchingProject) => typeof switchingProject)): void => { if (disposed) return; const value = typeof next === "function" ? (next as (previous: typeof switchingProject) => typeof switchingProject)(switchingProject) : next; if (Object.is(switchingProject, value)) return; switchingProject = value; publish() }

  const projectRef: { current: Project | null } = { current: project }
  const dirtyRef = { current: dirty }
  const savingRef = { current: saving }
  const dragActiveRef = { current: false }
  const remotePendingRef: { current: Project | null } = { current: remotePending }
  const valuesRef = { current: values }
  const pageIdRef = { current: pageId }
  const selectedIdRef = { current: selectedId }
  const saveTimerRef: { current: ReturnType<typeof setTimeout> | undefined } = { current: undefined }
  let autosavePaused = false
  const toastTimerRef: { current: ReturnType<typeof setTimeout> | undefined } = { current: undefined }
  const streamRef: { current: EventSource | null } = { current: null }

  const tell = ((message: string) => {
    setToast(message)
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => { setToast('') }, 3200)
  })

  let issues: string[] = []
  let detailedIssues: readonly WorkbenchIssue[] = []
  let validatedProject: Project | null | undefined
  let page: Page | undefined
  let selected: Control | undefined
  let platform = platformForProject(undefined, undefined)
  let isWeintek = false
  let fromTemplate = false
  let importedNative = false
  let resolution = defaultMcgsResolution
  function derive(): void {
    projectRef.current = project; dirtyRef.current = dirty; savingRef.current = saving
    remotePendingRef.current = remotePending; valuesRef.current = values
    pageIdRef.current = pageId; selectedIdRef.current = selectedId
    if (!dragActiveRef.current && validatedProject !== project) {
      detailedIssues = describeProjectIssues(project)
      issues = detailedIssues.map(issue => issue.message)
      validatedProject = project
    }
    page = project?.pages.find(p => p.id === pageId) ?? project?.pages[0]
    selected = page?.controls.find(c => c.id === selectedId)
    platform = platformForProject(project?.nativeSource, project?.targetPlatform)
    isWeintek = platform.id === 'weintek'
    fromTemplate = isWeintek && importInfo?.mode === 'template'
    importedNative = Boolean(project?.nativeSource) && !fromTemplate
    resolution = page?.screen ?? project?.screen ?? defaultMcgsResolution
  }
  const refreshLicense = (async () => {
    try {
      setLicenseStatus(await api.getLicenseStatus())
    } catch {
      // Ignore if license route is unavailable in standalone unit tests.
    }
  })

  const loadEnvironment = (async (refresh = false) => {
    setEnvironmentBusy(true)
    try {
      setEnvironment(await api.getEnvironment(refresh))
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setEnvironmentBusy(false)
    }
  })

  const refreshProjects = (async () => {
    try {
      setProjectList(await api.listProjects())
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    }
  })

  const resetValues = ((p: Project | null = projectRef.current) => {
    if (!p) return
    setValues(Object.fromEntries(p.variables.map(v => [v.name, v.type === 'string' ? String(v.initial) : Number(v.initial)])))
  })

  const receiveRemote = ((incoming: Project, discardLocal = false) => {
    const cur = projectRef.current
    if (!cur) return
    const decision = remoteDecision(cur, incoming, !discardLocal && (dirtyRef.current || savingRef.current || dragActiveRef.current))
    if (decision === 'ignore') return
    if (decision === 'defer') {
      if (!remotePendingRef.current || incoming.revision > remotePendingRef.current.revision) {
        setRemotePending(incoming)
      }
      clearTimeout(saveTimerRef.current)
      return
    }
    const nextValues = remoteValues(cur, incoming, valuesRef.current)
    setProject(incoming)
    if (!incoming.pages.some(p => p.id === pageIdRef.current)) {
      setPageId(incoming.pages[0]?.id ?? '')
    }
    const activePageId = incoming.pages.some(p => p.id === pageIdRef.current) ? pageIdRef.current : (incoming.pages[0]?.id ?? '')
    if (!incoming.pages.find(p => p.id === activePageId)?.controls.some(c => c.id === selectedIdRef.current)) {
      setSelectedId('')
    }
    setValues(nextValues)
    setRemotePending(null)
    // An AI or external revision is one undo step: undo restores the whole project as it was before it. A
    // revision adopted by discarding local edits starts a fresh history instead.
    const undoable = !discardLocal && cur.id === incoming.id
    setHistory(prev => undoable ? [...prev.slice(-(HISTORY_LIMIT - 1)), JSON.stringify(cur)] : [])
    setFuture([])
    setDirty(false)
    setSaveFailed(false)
    tell(`已同步 AI / 外部修改 · 修订 ${incoming.revision}${undoable ? '（可撤销）' : ''}`)
  })

  const subscribeProjectEvents = ((p: Project) => {
    streamRef.current?.close()
    setLiveConnected(false)
    setNativeState({ state: 'disconnected' })
    const source = new EventSource(workspacePath(`/api/hmi/projects/${p.id}/events?since=${p.revision}`, workspaceId))
    streamRef.current = source
    source.onopen = () => {
      if (streamRef.current === source) setLiveConnected(true)
    }
    source.onerror = () => {
      if (streamRef.current === source) setLiveConnected(false)
    }
    source.addEventListener('project', (e) => {
      if (streamRef.current === source) {
        receiveRemote(JSON.parse((e as MessageEvent).data as string) as Project)
      }
    })
    source.addEventListener('native', (e) => {
      if (streamRef.current === source) {
        setNativeState(JSON.parse((e as MessageEvent).data as string) as NativeState)
      }
    })
  })

  const installProject = ((p: Project, info?: NativeImportInfo, enterEditor = true) => {
    if (disposed) return
    clearTimeout(saveTimerRef.current)
    if (enterEditor) setWorkspaceView('editor')
    setProject(p)
    setPageId(p.pages[0]?.id ?? '')
    setSelectedId('')
    setDirty(false)
    setRemotePending(null)
    setSaveFailed(false)
    setHistory([])
    setFuture([])
    setPreview(false)
    resetValues(p)
    try { localStorage.setItem(lastKey, p.id) } catch {}
    if (enterEditor) recordRecentProject(workspaceId, p.id)
    setError('')
    setImportInfo(info ?? null)
    if (p.nativeSource && !info) {
      void api.getNativeInfo(p.id, p.nativeSource).then((result) => {
        if (projectRef.current?.id === p.id) setImportInfo(result)
      }).catch((e) => {
        if (projectRef.current?.id === p.id) setError(String(e instanceof Error ? e.message : e))
      })
    }
    subscribeProjectEvents(p)
  })

  const save = (async (): Promise<boolean> => {
    if (dragActiveRef.current) return false
    clearTimeout(saveTimerRef.current)
    const cur = projectRef.current
    if (!cur || !dirtyRef.current) return true
    if (remotePendingRef.current) return false
    if (savingRef.current) {
      scheduleSave()
      return false
    }
    const curIssues = projectIssues(cur)
    if (curIssues.length > 0) {
      setSaveFailed(true)
      return false
    }
    setSaving(true)
    const draft = clone(cur)
    const before = projectFingerprint(draft)
    try {
      const stored = await api.saveProject(draft)
      if (projectRef.current?.id !== draft.id) return true
      setProject((prev) => {
        if (!prev || prev.id !== draft.id) return prev
        return { ...prev, revision: stored.revision }
      })
      const stillDirty = projectFingerprint(projectRef.current!) !== before
      setDirty(stillDirty)
      setRemotePending((pending) => (pending && pending.revision <= stored.revision ? null : pending))
      setSaveFailed(false)
      if (stillDirty) scheduleSave()
      return !stillDirty
    } catch (e) {
      if (projectRef.current?.id !== draft.id) return false
      setSaveFailed(true)
      if (e instanceof ApiError && e.status === 409) {
        try {
          const latest = await api.getProject(draft.id)
          if (projectRef.current?.id === draft.id) setRemotePending(latest)
        } catch {}
      }
      if (projectRef.current?.id === draft.id) {
        setError(String(e instanceof Error ? e.message : e))
      }
      return false
    } finally {
      setSaving(false)
      if (remotePendingRef.current && !dirtyRef.current) {
        receiveRemote(remotePendingRef.current)
      }
    }
  })

  /** Save now, waiting for an autosave that is already on its way. */
  const saveNow = async (): Promise<boolean> => {
    const id = projectRef.current?.id
    for (let attempt = 0; attempt < 100 && projectRef.current?.id === id; attempt++) {
      if (await save()) return projectRef.current?.id === id
      if (!savingRef.current && (saveFailed || remotePendingRef.current)) return false
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    return false
  }

  const scheduleSave = (() => {
    clearTimeout(saveTimerRef.current)
    if (!autosavePaused && !remotePendingRef.current) {
      const afterEdit = (): void => {
        if (projectRef.current?.targetPlatform === 'siemens' && (dragActiveRef.current ||
          document.activeElement?.closest('[data-testid="hmi-property-inspector"] input, [data-testid="hmi-property-inspector"] textarea'))) {
          saveTimerRef.current = setTimeout(afterEdit, 300)
        } else {
          void save()
        }
      }
      saveTimerRef.current = setTimeout(afterEdit, 900)
    }
  })
  const pauseAutosave = (paused: boolean) => {
    if (autosavePaused === paused) return
    autosavePaused = paused
    if (paused) clearTimeout(saveTimerRef.current)
    else if (dirtyRef.current && !saveFailed) scheduleSave()
  }

  const mutateProject = ((
    updater: (draft: Project) => void,
    options: { recordHistory?: boolean; immediateSave?: boolean } = {},
  ) => {
    const cur = projectRef.current
    if (!cur) return
    if (options.recordHistory) {
      const snapStr = JSON.stringify(cur)
      setHistory(prev => (prev.at(-1) === snapStr ? prev : [...prev.slice(-(HISTORY_LIMIT - 1)), snapStr]))
      setFuture([])
    }
    const next = clone(cur)
    updater(next)
    setProject(next)
    setDirty(true)
    setSaveFailed(false)
    if (options.immediateSave) {
      setTimeout(() => { if (!autosavePaused) void save() }, 0)
    } else {
      scheduleSave()
    }
  })

  const pushSnapshot = (() => {
    const cur = projectRef.current
    if (!cur) return
    const snapStr = JSON.stringify(cur)
    setHistory(prev => (prev.at(-1) === snapStr ? prev : [...prev.slice(-(HISTORY_LIMIT - 1)), snapStr]))
    setFuture([])
  })

  const undo = (() => {
    const cur = projectRef.current
    if (!cur || history.length === 0) return
    const prevJson = history[history.length - 1]!
    setHistory(prev => prev.slice(0, -1))
    setFuture(prev => [...prev, JSON.stringify(cur)])
    const restored = JSON.parse(prevJson) as Project
    restored.revision = cur.revision
    setProject(restored)
    setSelectedId('')
    setDirty(true)
    scheduleSave()
  })

  const redo = (() => {
    const cur = projectRef.current
    if (!cur || future.length === 0) return
    const nextJson = future[future.length - 1]!
    setFuture(prev => prev.slice(0, -1))
    setHistory(prev => [...prev, JSON.stringify(cur)])
    const restored = JSON.parse(nextJson) as Project
    restored.revision = cur.revision
    setProject(restored)
    setSelectedId('')
    setDirty(true)
    scheduleSave()
  })

  const preserveAndLoadRemote = (async () => {
    const cur = projectRef.current
    const pending = remotePendingRef.current
    if (!cur || !pending || resolvingRemote) return
    const draft = clone(cur)
    const before = projectFingerprint(draft)
    setResolvingRemote(true)
    try {
      const localCopy = clone(draft)
      localCopy.name += ' 本地修改副本'
      await api.createProject(localCopy)
      const current = await api.getProject(draft.id)
      if (projectRef.current?.id !== draft.id) return
      if (projectFingerprint(projectRef.current) !== before) {
        tell('此前的本地修改已另存副本；你又进行了编辑，请再次保留后载入')
        return
      }
      setDirty(false)
      setError('')
      receiveRemote(current, true)
      tell('本地修改已另存副本，已载入最新修订')
    } catch (e) {
      if (projectRef.current?.id === draft.id) {
        setError(String(e instanceof Error ? e.message : e))
      }
    } finally {
      setResolvingRemote(false)
    }
  })

  const openProject = (async (id: string, enterEditor = true, stillRequested: () => boolean = () => true) => {
    if (switchingProject || !stillRequested()) return
    if (projectRef.current?.id === id) {
      if (enterEditor) {
        recordRecentProject(workspaceId, id)
        setWorkspaceView('editor')
      }
      return
    }
    setSwitchingProject(true)
    try {
      if (dirtyRef.current && !(await save())) {
        tell('请先修正并保存当前工程')
        return
      }
      const loaded = await api.getProject(id)
      if (stillRequested()) installProject(loaded, undefined, enterEditor)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setSwitchingProject(false)
    }
  })

  const exitProject = (): void => {
    clearTimeout(saveTimerRef.current)
    autosavePaused = false
    streamRef.current?.close()
    streamRef.current = null
    setPreview(false)
    setLiveConnected(false)
    setRemotePending(null)
    setProject(null)
    setPageId('')
    setSelectedId('')
    setDirty(false)
    setSaveFailed(false)
    setError('')
    setWorkspaceView('projects')
  }

  const showProjects = (async (options?: { discardChanges?: boolean }) => {
    if (dragActiveRef.current || switchingProject || (options?.discardChanges && savingRef.current)) return false
    if (!options?.discardChanges && (dirtyRef.current || savingRef.current) && !await save()) {
      if (!error) setError('无法保存当前工程，请先处理工程问题或修订冲突。')
      return false
    }
    exitProject()
    await refreshProjects()
    return true
  })

  const resizeScreen = ((size: Project['screen']) => {
    const current = projectRef.current
    if (!current || current.nativeSource || (current.screen.width === size.width && current.screen.height === size.height)) return
    for (const page of current.pages) {
      const outside = page.controls.find(control => control.x + control.w > size.width || control.y + control.h > size.height)
      if (outside) {
        setError(`${page.name} 的「${outside.name}」超出 ${size.width} × ${size.height}，请先调整它的位置或尺寸`)
        return
      }
    }
    setError('')
    mutateProject(draft => { draft.screen = { ...size } }, { recordHistory: true })
  })

  const addPage = (() => {
    mutateProject((draft) => {
      let n = draft.pages.length + 1
      while (draft.pages.some(p => p.name === `画面${n}`)) n += 1
      const p: Page = { id: uid(), name: `画面${n}`, background: palettes[draft.design?.style ?? 'light'].background, controls: [] }
      draft.pages.push(p)
      setPageId(p.id)
      setSelectedId('')
    }, { recordHistory: true })
  })

  const copyPage = (() => {
    const activePage = page
    if (!activePage) return
    mutateProject((draft) => {
      const copy = clone(activePage)
      copy.id = uid()
      let n = 1
      while (draft.pages.some(x => x.name === `${activePage.name}副本${n}`)) n += 1
      copy.name = `${activePage.name}副本${n}`
      copy.controls.forEach(c => { c.id = uid() })
      draft.pages.push(copy)
      setPageId(copy.id)
      setSelectedId('')
    }, { recordHistory: true })
  })

  const removePage = (() => {
    const cur = projectRef.current
    const activePage = page
    if (!cur || !activePage || cur.pages.length === 1) return
    if (cur.pages.some(p => p.controls.some(c => c.action.kind === 'navigate' && c.action.pageId === activePage.id))) {
      tell('此页面被跳转按钮引用，请先修改按钮动作')
      return
    }
    mutateProject((draft) => {
      draft.pages = draft.pages.filter(p => p.id !== activePage.id)
      setPageId(draft.pages[0]?.id ?? '')
      setSelectedId('')
    }, { recordHistory: true })
  })

  const addControl = ((kind: Kind) => {
    const cur = projectRef.current
    const activePage = page
    if (!cur || !activePage) return
    const created = newControl(kind, cur.variables, cur.design?.style)
    if (cur.targetPlatform === 'flexem' && (kind === 'numeric-input' || kind === 'numeric-display')) created.decimals = 0
    created.x = 40 + (activePage.controls.length % 5) * 24
    created.y = 100 + (activePage.controls.length % 4) * 24
    if (fromTemplate && kind === 'button') {
      created.action.kind = 'navigate'
      created.action.pageId = cur.pages.find(p => p.id !== activePage.id)?.id || activePage.id
    }
    mutateProject((draft) => {
      const target = draft.pages.find(p => p.id === activePage.id)
      if (!target) return
      target.controls.push(created)
    }, { recordHistory: true })
    setSelectedId(created.id)
  })

  const removeControl = (() => {
    if (importedNative || !page || !selected) return
    const targetId = selected!.id
    mutateProject((draft) => {
      const targetPage = draft.pages.find(p => p.id === page!.id)
      if (targetPage) targetPage.controls = targetPage.controls.filter(c => c.id !== targetId)
    }, { recordHistory: true })
    setSelectedId('')
  })

  const duplicateControl = (() => {
    if (!page || !selected) return
    const copy = clone(selected)
    copy.id = uid()
    copy.name += ' 副本'
    copy.x = Math.min(resolution.width - copy.w, copy.x + 16)
    copy.y = Math.min(resolution.height - copy.h, copy.y + 16)
    mutateProject((draft) => {
      const targetPage = draft.pages.find(p => p.id === page!.id)
      targetPage?.controls.push(copy)
    }, { recordHistory: true })
    setSelectedId(copy.id)
  })

  const layerControl = ((direction: number) => {
    if (!page || !selected) return
    const idx = page.controls.findIndex(c => c.id === selected!.id)
    const nextIdx = idx + direction
    if (idx < 0 || nextIdx < 0 || nextIdx >= page.controls.length) return
    mutateProject((draft) => {
      const targetPage = draft.pages.find(p => p.id === page!.id)
      if (!targetPage) return
      const tmp = targetPage.controls[idx]!
      targetPage.controls[idx] = targetPage.controls[nextIdx]!
      targetPage.controls[nextIdx] = tmp
    }, { recordHistory: true })
  })

  const updateControl = ((controlId: string, updater: (c: Control) => void, recordHistory = false) => {
    if (!page) return
    if (dragActiveRef.current && project) {
      const pageIndex = project.pages.indexOf(page)
      const controlIndex = page.controls.findIndex(control => control.id === controlId)
      if (pageIndex < 0 || controlIndex < 0) return
      const before = page.controls[controlIndex]!
      const updated = { ...before }
      updater(updated)
      if (updated.x === before.x && updated.y === before.y && updated.w === before.w && updated.h === before.h) return
      const controls = page.controls.slice()
      controls[controlIndex] = updated
      const pages = project.pages.slice()
      pages[pageIndex] = { ...page, controls }
      dirty = true
      saveFailed = false
      setProject({ ...project, pages })
      return
    }
    mutateProject((draft) => {
      const targetPage = draft.pages.find(p => p.id === page!.id)
      const target = targetPage?.controls.find(c => c.id === controlId)
      if (target) updater(target)
    }, { recordHistory })
  })

  const finishControlDrag = (): void => {
    if (!dragActiveRef.current) return
    dragActiveRef.current = false
    publish()
    if (dirty) scheduleSave()
  }

  const updatePage = ((updater: (p: Page) => void, recordHistory = false) => {
    if (!page) return
    mutateProject((draft) => {
      const target = draft.pages.find(p => p.id === page!.id)
      if (target) updater(target)
    }, { recordHistory })
  })

  const addVariable = (() => {
    mutateProject((draft) => {
      let n = 1
      while (draft.variables.some(v => v.name === `变量${n}`)) n += 1
      draft.variables.push({ id: uid(), name: `变量${n}`, type: 'number', initial: 0, note: '' })
    }, { recordHistory: true })
  })

  const updateVariable = ((varId: string, patch: Partial<Variable>) => {
    mutateProject((draft) => {
      const target = draft.variables.find(v => v.id === varId)
      if (!target) return
      const previousName = target.name
      Object.assign(target, patch)
      if (patch.name !== undefined && patch.name !== previousName) {
        renameReferences(draft, previousName, patch.name)
        setValues((prev) => {
          if (!(previousName in prev)) return prev
          const copy = { ...prev }
          copy[patch.name!] = copy[previousName]!
          delete copy[previousName]
          return copy
        })
      }
    })
  })

  const removeVariable = ((v: Variable) => {
    const cur = projectRef.current
    if (!cur) return
    const uses = cur.pages.reduce(
      (n, p) => n + p.controls.filter(c =>
        (['numeric-display', 'numeric-input', 'status'].includes(c.kind) && c.binding === v.name)
        || (c.kind === 'button' && c.action.kind === 'set' && c.action.variable === v.name)).length,
      0,
    )
    if (uses > 0) {
      tell('变量正在被控件使用，请先解除绑定')
      return
    }
    mutateProject((draft) => {
      draft.variables = draft.variables.filter(x => x.id !== v.id)
    }, { recordHistory: true })
  })

  const initialLoad = (async (resumeId?: string | null) => {
    setLoading(true)
    try {
      const list = await api.listProjects()
      setProjectList(list)
      let last = resumeId
      if (last === undefined) {
        try { last = localStorage.getItem(lastKey) } catch { last = null }
      }
      if (last && list.some(row => row.id === last)) await openProject(last)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setLoading(false)
      void loadEnvironment()
      void refreshLicense()
    }
  })

  let started = false
  let cleanup: (() => void) | undefined
  const start = (resumeId?: string | null): void => {
    if (started) return
    started = true
    void initialLoad(resumeId)
    const onLicenseUpdated = (): void => { void refreshLicense() }
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (dirtyRef.current) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('hmi-license-updated', onLicenseUpdated)
    window.addEventListener('beforeunload', onBeforeUnload)
    cleanup = () => {
      window.removeEventListener('hmi-license-updated', onLicenseUpdated)
      window.removeEventListener('beforeunload', onBeforeUnload)
      streamRef.current?.close()
      clearTimeout(saveTimerRef.current)
      clearTimeout(toastTimerRef.current)
    }
  }
  const dispose = (): void => { disposed = true; cleanup?.(); streamRef.current?.close(); clearTimeout(saveTimerRef.current); clearTimeout(toastTimerRef.current); listeners.clear() }
  const listeners = new Set<() => void>()
  let snapshot: ReturnType<typeof read>
  function publish(): void {
    derive()
    snapshot = read()
    for (const listener of listeners) listener()
  }
  function read() { return {

    project,
    projectList,
    workspaceView,
    setWorkspaceView,
    pageId,
    setPageId,
    selectedId,
    setSelectedId,
    loading,
    error,
    setError,
    toast,
    tell,
    dirty,
    saving,
    saveFailed,
    preview,
    setPreview,
    grid,
    setGrid,
    snap,
    setSnap,
    values,
    setValues,
    history,
    future,
    liveConnected,
    remotePending,
    resolvingRemote,
    nativeState,
    importInfo,
    environment,
    environmentBusy,
    licenseStatus,
    switchingProject,
    page,
    selected,
    platform,
    isWeintek,
    fromTemplate,
    importedNative,
    resolution,
    resizeScreen,
    issues,
    detailedIssues,
    dragActiveRef,
    receiveRemote,
    refreshProjects,
    refreshLicense,
    loadEnvironment,
    installProject,
    openProject,
    showProjects,
    exitProject,
    pauseAutosave,
    save,
    saveNow,
    mutateProject,
    pushSnapshot,
    undo,
    redo,
    preserveAndLoadRemote,
    resetValues,
    addPage,
    copyPage,
    removePage,
    addControl,
    removeControl,
    duplicateControl,
    layerControl,
    updateControl,
    finishControlDrag,
    updatePage,
    addVariable,
    updateVariable,
    removeVariable,
    initialLoad,
  } }
  derive()
  snapshot = read()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    start, dispose,
    actions: read(),
  }
}

export type ProjectController = ReturnType<typeof createProjectController>
export type ProjectSnapshot = ReturnType<ProjectController['getSnapshot']>
