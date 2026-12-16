import { projectFetch } from '../projectApi.ts'
import type { Sizing } from './engine.ts'

/** Servo sizing studies stored in the current project. */
export interface SizingSummary { id: string; name: string; kind: string; motor: string; peak: number; maxSpeed: number; description: string; updated_at: string }
export interface StoredSizing extends Sizing { id: string; created_at: string; updated_at: string }

const one = (id: string) => '/plc/sizings/' + encodeURIComponent(id)

export function createSizingApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ sizings: SizingSummary[]; folder: string }>('/plc/sizings'),
    get: (id: string) => request<StoredSizing>(one(id)),
    create: (sizing: Sizing) => request<StoredSizing>('/plc/sizings', 'POST', sizing),
    save: (id: string, sizing: Sizing) => request<StoredSizing>(one(id), 'POST', sizing),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/sizings/exports/reveal', 'POST'),
  }
}
