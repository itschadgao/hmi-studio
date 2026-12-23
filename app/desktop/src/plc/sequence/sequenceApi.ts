import { projectFetch } from '../projectApi.ts'
import type { Sequence } from './engine.ts'

/** Step sequences stored in the current project. */
export interface SequenceSummary { id: string; name: string; steps: number; transitions: number; rules?: number; variables: number; errors: number; description: string; updated_at: string }
export interface StoredSequence extends Sequence { id: string; created_at: string; updated_at: string }

const one = (id: string) => '/plc/sequences/' + encodeURIComponent(id)

export function createSequenceApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ sequences: SequenceSummary[]; folder: string }>('/plc/sequences'),
    get: (id: string, signal?: AbortSignal) => request<StoredSequence>(one(id), 'GET', undefined, signal),
    create: (seq: Sequence) => request<StoredSequence>('/plc/sequences', 'POST', seq),
    save: (id: string, seq: Sequence) => request<StoredSequence>(one(id), 'POST', seq),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/sequences/exports/reveal', 'POST'),
  }
}
