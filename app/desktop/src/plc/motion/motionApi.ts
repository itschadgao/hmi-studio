import { projectFetch } from '../projectApi.ts'
import type { Motion } from './engine.ts'

/** Motion plans stored in the current project. */
export interface MotionSummary { id: string; name: string; mode: string; axes: number; time: number; description: string; updated_at: string }
export interface StoredMotion extends Motion { id: string; created_at: string; updated_at: string }

const one = (id: string) => '/plc/motions/' + encodeURIComponent(id)

export function createMotionApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ motions: MotionSummary[]; folder: string }>('/plc/motions'),
    get: (id: string) => request<StoredMotion>(one(id)),
    create: (motion: Motion) => request<StoredMotion>('/plc/motions', 'POST', motion),
    save: (id: string, motion: Motion) => request<StoredMotion>(one(id), 'POST', motion),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/motions/exports/reveal', 'POST'),
  }
}
