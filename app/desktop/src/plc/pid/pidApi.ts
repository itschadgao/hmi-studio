import { projectFetch } from '../projectApi.ts'
import type { PidLoop } from './engine.ts'

/** PID loops stored in the current project. */
export interface PidSummary { id: string; name: string; kind: string; unit: string; kp: number; ti: number; td: number; description: string; updated_at: string }
export interface StoredPidLoop extends PidLoop { id: string; created_at: string; updated_at: string }

const one = (id: string) => '/plc/pid-loops/' + encodeURIComponent(id)

export function createPidApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ loops: PidSummary[]; folder: string }>('/plc/pid-loops'),
    get: (id: string) => request<StoredPidLoop>(one(id)),
    create: (loop: PidLoop) => request<StoredPidLoop>('/plc/pid-loops', 'POST', loop),
    save: (id: string, loop: PidLoop) => request<StoredPidLoop>(one(id), 'POST', loop),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/pid-loops/exports/reveal', 'POST'),
  }
}
