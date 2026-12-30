import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import type { DesktopView } from './DesktopSidebar.tsx'
import type { Layout } from './plc/vsim/assembly/engine.ts'
import { hmiFetch } from './workbench/api/hmiApi.ts'
import { linkageAccess, listenForLinkage, type LinkageCommand } from './linkageControl.ts'
import { dialogOpen, listenForNavigation, type NavigationCommand, type NavigationControls, type NavigationOutcome } from './workbenchNavigation.ts'

interface Focus {
  tab?: string; vsimId?: string | undefined; sequenceId?: string | undefined
  registryId?: string | undefined; motionId?: string | undefined; stepId?: string | undefined
  selectedPartId?: string | undefined; selectedDeviceId?: string | undefined; selectedNode?: string | undefined
  hmiProjectId?: string | undefined; pageId?: string | undefined; plcProjectId?: string | undefined; workfile?: string | undefined; homeKind?: 'hmi' | 'plc'; plcDetailOpen?: boolean
  running?: boolean; busy?: boolean; dirty?: boolean; reportStale?: boolean | undefined; layout?: Layout
}
type Base = { module: DesktopView | 'editor'; workspaceId: string; managementOpen?: boolean
  projectPage?: string; customerProjectId?: string; busy?: boolean; dirty?: boolean; running?: boolean; navigationVisit?: number }
type Snapshot = Omit<Base, 'navigationVisit'> & Focus & { navigationWindow: string; navigationRevision: string; dialogOpen?: boolean }
const token = () => crypto.randomUUID().replaceAll('-', '')

// One ordered queue for the whole window. A slow request must not overwrite a newer selection.
export function createPublisher(send: (data: Snapshot, signal: AbortSignal) => Promise<unknown>) {
  const entries = new Map<symbol, Focus>()
  const observers = new Set<() => void>()
  const navigationWindow = token()
  let navigationRevision = '', lastPosition = ''
  let base: Base | undefined, timer: number | undefined, request: AbortController | undefined
  let changed = false
  const snapshot = (): Snapshot | undefined => {
    if (!base) return
    const { navigationVisit, ...scope } = base
    const focus = [...entries.values()]
    const data = Object.assign({ navigationWindow, navigationRevision }, scope, ...focus)
    for (const flag of ['dirty', 'busy', 'running'] as const) {
      data[flag] = !!scope[flag] || focus.some(entry => entry[flag] === true)
    }
    if (data.projectPage !== 'devices') delete data.registryId
    const position = JSON.stringify([data.module, data.workspaceId, data.projectPage, data.customerProjectId, navigationVisit,
      data.homeKind, data.plcDetailOpen, data.plcProjectId, data.hmiProjectId, data.pageId, data.workfile, data.tab, data.vsimId, data.sequenceId])
    if (position !== lastPosition) {
      lastPosition = position
      navigationRevision = token()
    }
    data.navigationRevision = navigationRevision
    return data
  }
  const publish = async () => {
    timer = undefined
    const data = snapshot()
    if (!data || request || !changed) return
    changed = false
    const controller = new AbortController()
    request = controller
    const timeout = window.setTimeout(() => controller.abort(), 5000)
    try {
      // Omit imported mesh data and node exclusion lists from the window feed.
      if (data.layout) data.layout = { ...data.layout, name: data.layout.name.trim() || '（未命名）', parts: data.layout.parts.map(p => ({
        ...p, isolate: '', excluded: [],
      })) }
      if (dialogOpen()) data.dialogOpen = true
      await send(data, controller.signal)
    } catch {
      // A disconnected kernel must not interrupt editing. The heartbeat retries the latest state.
    } finally {
      window.clearTimeout(timeout)
      request = undefined
      if (changed && base) schedule()
    }
  }
  const schedule = () => {
    changed = true
    if (timer === undefined && !request && base) timer = window.setTimeout(publish, 180)
  }
  const notify = () => {
    snapshot()
    for (const listener of observers) listener()
    schedule()
  }
  return {
    navigationWindow, snapshot,
    // Wait until the kernel knows the latest position. Navigation keeps 500 ms in reserve for its reply.
    async settle() {
      // A dialog opens without a focus change, so send the state again.
      schedule()
      const end = Date.now() + 400
      do await new Promise(done => window.setTimeout(done, 40))
      while ((changed || request) && Date.now() < end)
    },
    subscribe(listener: () => void) {
      observers.add(listener)
      return () => { observers.delete(listener) }
    },
    start(value: Base) {
      base = value
      notify()
      const heartbeat = window.setInterval(schedule, 15000)
      return () => {
        base = undefined
        window.clearInterval(heartbeat)
        window.clearTimeout(timer)
        timer = undefined
      }
    },
    update(key: symbol, next?: Focus) {
      const old = entries.get(key)
      if (next) {
        if (old && Object.keys(next).length === Object.keys(old).length &&
          (Object.keys(next) as (keyof Focus)[]).every(field => next[field] === old[field])) return
        entries.set(key, next)
      } else if (!entries.delete(key)) return
      notify()
    },
  }
}

const Workspace = createContext<string | undefined>(undefined)
export const useWorkspaceId = (fallback = 'local') => useContext(Workspace) ?? fallback

// Keep a stable client in the editor. Even a delayed save after unmount
// must use the project that owned the draft.
export function useProjectApi<T>(create: (workspaceId: string) => T) {
  const id = useWorkspaceId()
  return useMemo(() => create(id), [create, id])
}

const Context = createContext<ReturnType<typeof createPublisher> | null>(null)

export function WorkbenchContext({ module, workspaceId, managementOpen = false, projectPage = '', customerProjectId = '',
  busy = false, dirty = false, running = false, navigationVisit = 0, navigate, linkage, children }: Base & { children: ReactNode
    linkage?: { run(command: LinkageCommand): Promise<object>; revoke(): Promise<void> }
    navigate?(command: NavigationCommand, controls: NavigationControls, signal: AbortSignal): Promise<NavigationOutcome> }) {
  const publisher = useMemo(() => createPublisher((data, signal) =>
    hmiFetch('/workbench-context/current', 'PUT', data, signal)), [])
  const current = useRef(navigate)
  current.current = navigate
  useEffect(() => publisher.start({ module, workspaceId, managementOpen, projectPage, customerProjectId, busy, dirty, running, navigationVisit }),
    [publisher, module, workspaceId, managementOpen, projectPage, customerProjectId, busy, dirty, running, navigationVisit])
  const enabled = !!navigate
  useEffect(() => enabled ? listenForNavigation(publisher.navigationWindow,
    async (command, signal) => {
      const outcome = await current.current?.(command, publisher, signal) ?? 'open_failed'
      // An agent reads the context as soon as it sees the result.
      await publisher.settle()
      return outcome
    }) : undefined, [enabled, publisher])
  const link = useRef(linkage)
  link.current = linkage
  const linked = !!linkage
  const allowed = useSyncExternalStore(linkageAccess.subscribe, linkageAccess.snapshot)
  useEffect(() => { if (linked) void linkageAccess.load().catch(() => {}) }, [linked])
  useEffect(() => {
    if (!linked || !allowed) return
    const stop = listenForLinkage(publisher.navigationWindow,
      async command => {
        const target = link.current
        if (!target) throw Error('窗口尚未就绪。')
        try { return await target.run(command) }
        // A start that finishes after the grant was withdrawn must not stay running.
        finally { if (linkageAccess.snapshot() === false) await target.revoke() }
      })
    return () => { stop(); if (linkageAccess.snapshot() === false) void link.current?.revoke() }
  }, [linked, allowed, publisher])
  return <Workspace.Provider value={workspaceId}><Context.Provider value={publisher}>{children}</Context.Provider></Workspace.Provider>
}

export function useWorkbenchFocus(detail?: Focus) {
  const publisher = useContext(Context)
  const key = useRef(Symbol())
  useEffect(() => { publisher?.update(key.current, detail) })
  useEffect(() => {
    const id = key.current
    return () => publisher?.update(id)
  }, [publisher])
}
