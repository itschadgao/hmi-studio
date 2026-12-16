import { projectFetch } from '../projectApi.ts'
import type { TimingChart } from './engine.ts'

/** Timing charts stored in the current project. */
export interface TimingSummary { id: string; name: string; targetCycle: number; cycle: number; mechanisms: number; actions: number; description: string; updated_at: string }
export interface StoredTiming extends TimingChart { id: string; created_at: string; updated_at: string }

const one = (id: string) => '/plc/timings/' + encodeURIComponent(id)

export function createTimingApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ timings: TimingSummary[]; folder: string }>('/plc/timings'),
    get: (id: string) => request<StoredTiming>(one(id)),
    create: (chart: TimingChart) => request<StoredTiming>('/plc/timings', 'POST', chart),
    save: (id: string, chart: TimingChart) => request<StoredTiming>(one(id), 'POST', chart),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/timings/exports/reveal', 'POST'),
  }
}
