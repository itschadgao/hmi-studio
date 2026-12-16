import { projectFetch } from '../projectApi.ts'
import type { CamProfile } from './engine.ts'

/** Electronic cams stored in the current project. */
export interface CamSummary { id: string; name: string; cycle: number; unit: string; rpm: number; segments: number; description: string; updated_at: string }
export interface StoredCam extends CamProfile { id: string; created_at: string; updated_at: string }

const cam = (id: string) => '/plc/cams/' + encodeURIComponent(id)

export function createCamApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ cams: CamSummary[]; folder: string }>('/plc/cams'),
    get: (id: string) => request<StoredCam>(cam(id)),
    create: (profile: CamProfile) => request<StoredCam>('/plc/cams', 'POST', profile),
    save: (id: string, profile: CamProfile) => request<StoredCam>(cam(id), 'POST', profile),
    remove: (id: string) => request<{ deleted: string }>(cam(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(cam(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/cams/exports/reveal', 'POST'),
  }
}
