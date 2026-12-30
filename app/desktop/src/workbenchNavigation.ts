import { ApiError, hmiFetch } from './workbench/api/hmiApi.ts'

const path = '/workbench-context/navigation'
type Target = 'overview' | 'hmi' | 'plc' | 'variables' | 'devices' | 'connections' | 'simulation' | 'plans' | 'sequence'
export type NavigationCommand = {
  id: string; target: Target; workspaceId: string; objectId: string | null; revision: string; expiresAt: number
  /** A page, a point table or tab, or a step inside the object. */
  place?: string | null
}
export type NavigationOutcome = 'opened' | 'busy' | 'dialog' | 'editing' | 'dirty' | 'running' | 'context_changed'
  | 'unsafe_view' | 'unavailable_workspace' | 'hidden_workspace' | 'unavailable_object' | 'unavailable_place' | 'open_failed'
export type NavigationPosition = {
  module: string; workspaceId: string; projectPage?: string
  hmiProjectId?: string | undefined; plcProjectId?: string | undefined; plcDetailOpen?: boolean
  homeKind?: 'hmi' | 'plc'; vsimId?: string | undefined
  pageId?: string | undefined; workfile?: string | undefined; tab?: string; sequenceId?: string | undefined; stepId?: string | undefined
  dirty?: boolean; busy?: boolean; running?: boolean; navigationRevision?: string
}
export type NavigationControls = {
  snapshot(): NavigationPosition | undefined
  subscribe(listener: () => void): () => void
}

/** A dialog waiting for the engineer. The 3D view of a station is an open <dialog> in the page, so only modal ones count. */
export function dialogOpen(): boolean {
  return !!document.querySelector('[aria-modal="true"], .hmi-modal [role="dialog"], [role="alertdialog"]')
    || [...document.querySelectorAll('dialog[open]')].some(item => item.matches(':modal'))
}

export function opened(command: NavigationCommand, position: NavigationPosition | undefined): boolean {
  if (!position || position.workspaceId !== command.workspaceId) return false
  if (command.objectId) {
    const { place } = command
    switch (command.target) {
      case 'hmi': return position.module === 'editor' && position.hmiProjectId === command.objectId && (!place || position.pageId === place)
      case 'plc': return position.module === 'projects' && position.plcProjectId === command.objectId &&
        (!place || (place.startsWith('#') ? '#' + position.tab === place : position.workfile === place))
      case 'sequence': return position.module === 'plc-sequence' && position.sequenceId === command.objectId && (!place || position.stepId === place)
      case 'simulation': return position.module === 'plc-vsim' && position.vsimId === command.objectId && (!place || position.tab === place)
      default: return false
    }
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
