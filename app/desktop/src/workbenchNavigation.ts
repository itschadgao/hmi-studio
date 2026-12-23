import { ApiError, hmiFetch } from './workbench/api/hmiApi.ts'

const path = '/workbench-context/navigation'
type Target = 'overview' | 'hmi' | 'plc' | 'variables' | 'devices' | 'connections' | 'simulation' | 'plans'
export type NavigationCommand = {
  id: string; target: Target; workspaceId: string; objectId: string | null; revision: string; expiresAt: number
}
export type NavigationOutcome = 'opened' | 'busy' | 'editing' | 'dirty' | 'running' | 'context_changed'
  | 'unsafe_view' | 'unavailable_workspace' | 'unavailable_object' | 'open_failed'
export type NavigationPosition = {
  module: string; workspaceId: string; projectPage?: string
  hmiProjectId?: string | undefined; plcProjectId?: string | undefined; plcDetailOpen?: boolean
  homeKind?: 'hmi' | 'plc'; vsimId?: string | undefined
  dirty?: boolean; busy?: boolean; running?: boolean; navigationRevision?: string
}
export type NavigationControls = {
  snapshot(): NavigationPosition | undefined
  subscribe(listener: () => void): () => void
}

export function opened(command: NavigationCommand, position: NavigationPosition | undefined): boolean {
  if (!position || position.workspaceId !== command.workspaceId) return false
  if (command.objectId) {
    if (command.target === 'hmi') return position.module === 'editor' && position.hmiProjectId === command.objectId
    if (command.target === 'plc') return position.module === 'projects' && position.plcProjectId === command.objectId
    return command.target === 'simulation' && position.module === 'plc-vsim' && position.vsimId === command.objectId
  }
  if (position.module !== 'projects' || position.plcDetailOpen) return false
  if (command.target === 'hmi' || command.target === 'plc') {
    return !position.projectPage && position.homeKind === command.target
  }
  return position.projectPage === command.target
}

export function observeNavigation(command: NavigationCommand, controls: NavigationControls, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(false)
  if (opened(command, controls.snapshot())) return Promise.resolve(true)
  return new Promise<boolean>(resolve => {
    const stop = controls.subscribe(() => {
      if (opened(command, controls.snapshot())) finish(true)
    })
    const timeout = window.setTimeout(() => finish(false), Math.max(0, command.expiresAt - Date.now() - 500))
    const abort = () => finish(false)
    function finish(result: boolean) {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      stop()
      resolve(result)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

// Agents write through the kernel, so this window only learns about it from the claim it keeps open.
const writeObservers = new Set<() => void>()
export function onAgentWrite(listener: () => void) {
  writeObservers.add(listener)
  return () => { writeObservers.delete(listener) }
}

export function listenForNavigation(windowId: string,
  navigate: (command: NavigationCommand, signal: AbortSignal) => Promise<NavigationOutcome>) {
  let active: AbortController | undefined
  let retry: number | undefined
  let stopped = false
  // Starting at zero means a write during the first claim is never taken for the starting point.
  let seen = 0
  const claim = async () => {
    active = new AbortController()
    const { signal } = active
    const start = Date.now()
    let delay = 0
    try {
      const wait = AbortSignal.any([signal, AbortSignal.timeout(25000)])
      const { command, writes } = await hmiFetch<{ command: NavigationCommand | null; writes: number }>(path + '/claim', 'POST',
        { window: windowId, seen }, wait)
      if (signal.aborted) return
      const wrote = writes !== seen
      seen = writes
      if (wrote) writeObservers.forEach(listener => listener())
      if (command && !signal.aborted && command.expiresAt > Date.now()) {
        let code: NavigationOutcome
        try { code = await navigate(command, signal) }
        catch { code = 'open_failed' }
        if (!signal.aborted && command.expiresAt > Date.now()) {
          await hmiFetch(`${path}/${command.id}/complete`, 'POST', { window: windowId, code }, signal)
        }
      } else if (Date.now() - start < 1000) delay = 1000
    } catch (error) {
      delay = error instanceof ApiError && error.status === 403 ? 15000 : 3000
    } finally {
      if (!stopped) retry = window.setTimeout(claim, delay)
    }
  }
  const stop = () => {
    stopped = true
    window.clearTimeout(retry)
    active?.abort()
    window.removeEventListener('pagehide', stop)
  }
  window.addEventListener('pagehide', stop)
  void claim()
  return stop
}
