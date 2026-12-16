import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Target } from './assistantApi.ts'
import { useGroups, useInventory, type Group, type Item, type CreateKind, type TreeAction, type EngineeringKind, type EngineeringTarget } from './projectTree.ts'
import { Dialog } from './ui-kit/index.tsx'
import { hmiFetch, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import { supportRoot, supportRow } from './projectCatalog.ts'
import type { SupportVisit } from './deviceSupport.ts'
import type { MotionTab } from './plc/motion/MotionModule.tsx'
import { globalPage, projectCall, projectRows, projectSelection, workspaceKey, pathKey, type Catalog, type ProjectPage, type ProjectRow } from './projectCatalog.ts'

export type Removal = { kind: 'group'; group: Group } | { kind: 'project'; row: ProjectRow }
  | { kind: 'item'; row: ProjectRow; item: Item }

export function useProjectManagement(workspaces: readonly HmiWorkspace[], current: HmiWorkspace | undefined,
    onSelect: (row: ProjectRow, page: ProjectPage | null) => void, goodbye: () => Promise<void>, publish: () => void,
    visit: number, onItem: (item: Item) => void,
    refreshWorkspaces: () => Promise<HmiWorkspace[]>, openLinked: (workspace: string, kind: string, id: string, focus?: string) => void,
    startEngineering: (kind: EngineeringKind, target: EngineeringTarget, motionTab?: MotionTab) => void,
    openMotion: () => void) {
  const [data, setData] = useState<Catalog>()
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [requestedPage, choosePage] = useState<ProjectPage | null>('overview')
  const [deviceVisit, setDeviceVisit] = useState<SupportVisit>()
  const [lineTarget, setLineTarget] = useState<string | null>(null)
  const [crossRef, setCrossRef] = useState<{ workspaceId: string; source: string; device?: string }>()
  const [directory, setDirectory] = useState('')
  const [request, setRequest] = useState<TreeAction>()
  const native = useRef<((kind: CreateKind) => void) | null>(null)
  const [activeItem, setActiveItem] = useState<Pick<Item, 'kind' | 'id'>>()
  const [assigning, setAssigning] = useState<ProjectRow>()
  const [removal, setRemoval] = useState<Removal>()
  const [only, setOnly] = useState(() => {
    const value = localStorage.getItem(workspaceKey)
    return value?.startsWith('catalog:') || value?.startsWith('support:') ? value : ''
  })
  const [busy, setBusy] = useState(false)
  const guard = useRef({ draft: false, busy: false })
  const [draftOpen, setDraftOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const requests = useRef(0)
  const latest = useRef<Catalog | undefined>(undefined)
  const [support, setSupport] = useState<ProjectRow[]>([])
  const [supportError, setSupportError] = useState('')
  const supportRequest = useRef(0)
  const reloadSupport = useCallback(async () => {
    const key = ++supportRequest.current
    try {
      const entries = await hmiFetch<HmiWorkspace[]>(supportRoot)
      if (key === supportRequest.current) {
        setSupport(entries.map(supportRow))
        setSupportError('')
      }
    } catch (reason) {
      if (key === supportRequest.current) setSupportError('技术支持项目列表读取失败。' + String(reason))
    }
  }, [])
  const reload = useCallback(async () => {
    void reloadSupport()
    const key = ++requests.current
    try {
      const next = await projectCall<Catalog>('GetBootstrap')
      if (key !== requests.current) return
      latest.current = next
      setData(next)
      setRefreshKey(x => x + 1)
      setError('')
    } catch (reason) {
      if (key !== requests.current) return
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [reloadSupport])
  useEffect(() => { void reload(); return () => { requests.current++ } }, [reload])
  const rows = useMemo(() => [...projectRows(workspaces, data?.projects ?? []), ...support], [data, workspaces, support])
  const picked = only && rows.find(r => r.supportId ? r.id === only : r.project && projectSelection(r.project) === only)
  const row = picked || rows.find(r => r.id === current?.id)
  const project = row?.project
  const projectOnly = !!picked
  const tree = useGroups(rows, row, setError)
  // The runtime always needs a fallback store. Never present it as an open project when hidden.
  const page = tree.localInactive && (!requestedPage || !globalPage(requestedPage)) ? 'group' : requestedPage
  const inventory = useInventory(tree.localInactive ? undefined : row, projectOnly, refreshKey, visit)
  function setPage(next: ProjectPage | null, folder = '') {
    setDeviceVisit(undefined)
    setLineTarget(null)
    if (next !== 'group' && next !== 'templates' && next !== 'register') tree.select('')
    setCrossRef(undefined)
    setDirectory(folder)
    setActiveItem(undefined)
    choosePage(next === 'loop' ? 'variables' : next)
  }
  function openLine(id='') {
    setPage('simulation')
    setLineTarget(id)
  }
  function openConnection(workspaceId: string, source: string, device: string) {
    if (projectOnly || row?.id !== workspaceId || busy) return
    setPage('connections')
    setCrossRef({ workspaceId, source, device })
  }
  function openDevice(workspaceId: string, source: string, device = '') {
    if (projectOnly || row?.id !== workspaceId || busy) return
    setPage('devices')
    setCrossRef({ workspaceId, source, device })
  }
  function openFinding(workspaceId: string, target: Target) {
    if (busy || projectOnly || row?.id !== workspaceId || tree.browsing) return
    if (target.kind === 'device') openDevice(workspaceId, '', target.id)
    else if (target.kind === 'connection') openConnection(workspaceId, target.id, '')
    else if (['plc', 'io', 'hmi', 'seq', 'part', 'sim', 'report', 'probe', 'servo', 'axis'].includes(target.kind)) {
      openLinked(workspaceId, target.kind === 'plc' ? 'io' : target.kind, target.id, target.kind === 'part' ? target.part : target.step)
    }
  }
  function create(kind: CreateKind) {
    native.current?.(kind)
  }
  const setDraft = useCallback((value: boolean) => { guard.current.draft = value; setDraftOpen(value) }, [])
  const writeBusy = useCallback((value: boolean) => { guard.current.busy = value; setBusy(value) }, [])
  const handleClose = useCallback(() => {
    if (guard.current.busy) {
      setBlocked(true)
      window.hmiDesktop.finishClose(false)
    } else if (guard.current.draft) setClosing(true)
    else return false
    return true
  }, [])
  function activate(selected: ProjectRow | null, next: ProjectPage | null = null) {
    const selection = selected?.supportId ? selected.id : selected?.project ? projectSelection(selected.project) : ''
    if (selection) localStorage.setItem(workspaceKey, selection)
    setOnly(selection)
    tree.select('')
    setRequest(undefined)
    setPage(next)
  }
  async function registerSupport(input: { name: string; parent: string } | { path: string }) {
    const entry = await hmiFetch<HmiWorkspace>(supportRoot + ('path' in input ? '/attach' : ''), 'POST', input)
    const target = supportRow(entry)
    supportRequest.current++
    setSupport(list => [...list.filter(item => item.id !== target.id), target])
    if (tree.selected.id !== 'local') {
      try { await tree.assign(target, tree.selected.id) }
      catch (reason) { setError('项目已打开，所属工作区未保存。' + String(reason)) }
    }
    activate(target, 'overview')
  }
  async function assignRegistered(path: string, inherited?: string) {
    if (!inherited && tree.selected.id === 'local') return
    const item = projectRows(workspaces, latest.current?.projects ?? []).find(r => r.project && pathKey(r.project.path) === pathKey(path))
    if (item) await tree.assign(item, inherited ?? tree.selected.id)
  }
  function navigate(next: ProjectPage, path: string) {
    if (!path || (project && pathKey(project.path) === pathKey(path))) { setPage(next); return }
    // Generation and registration can finish before React has painted the new registry.
    const item = projectRows(workspaces, latest.current?.projects ?? []).find(r => r.project && pathKey(r.project.path) === pathKey(path))
    if (!item) { setError('项目尚未登记，请刷新后重试。'); return }
    onSelect(item, next)
  }
  function cancelClose() {
    setClosing(false)
    window.hmiDesktop.finishClose(false)
  }
  const confirmation = <>
    {closing && <Dialog open title="退出画面工坊" confirmLabel="放弃草稿并退出" cancelLabel="继续编辑"
      onOpenChange={open => { if (!open) cancelClose() }}
      onConfirm={() => {
        if (guard.current.busy) { cancelClose(); return }
        setClosing(false)
        void goodbye().catch(reason => { setError(String(reason)); window.hmiDesktop.finishClose(false) })
      }}>当前项目还有未保存的内容。退出后将丢弃这份草稿。</Dialog>}
    {blocked && <Dialog open title="项目操作尚未结束" cancelLabel="知道了" onOpenChange={() => setBlocked(false)}>
      请等待项目读写完成后再关闭工作台。</Dialog>}
  </>
  return { tree, startEngineering, openMotion, openFinding, openLinked, openConnection, openDevice, openLine, lineTarget, crossRef: crossRef?.workspaceId === row?.id ? crossRef : undefined, refreshWorkspaces, assignRegistered, inventory, visit, native, create, onItem, activeItem, setActiveItem, request, setRequest, directory,
    assigning, setAssigning, removal, setRemoval, draftOpen, data, error: error || supportError,
    setError: (value: string) => { setError(value); if (!value) setSupportError('') },
    refreshKey, rows, row, project, projectOnly, page, setPage, activate, navigate, deviceVisit, setDeviceVisit,
    busy, setBusy: writeBusy, setDraft, deviceEditing: page === 'devices' && !deviceVisit && draftOpen, reload, registerSupport, handleClose, confirmation, publish, onSelect }
}

export type Management = ReturnType<typeof useProjectManagement>
export const ProjectContext = createContext<Management | null>(null)
