import { projectFetch } from '../projectApi.ts'
import type { Sequence } from './engine.ts'

/** Step sequences stored in the current project. */
export interface SequenceSummary { id: string; name: string; steps: number; transitions: number; rules?: number; variables: number; errors: number; description: string; updated_at: string
  /** The PLC project it was assigned to. */
  plcId?: string
  /** Nothing is programmed yet. */
  empty?: boolean
  /** The table only holds the device signals of a station that is not linked to any logic. */
  signals?: boolean | null }
export interface StoredSequence extends Sequence { id: string; created_at: string; updated_at: string }
/** Stations made before the mark existed keep an empty program with their signals. */
export const isSignalTable = (row: Pick<SequenceSummary, 'signals' | 'empty'>, usedByStation: boolean) =>
  row.signals === true || row.signals == null && !!row.empty && usedByStation

const one = (id: string) => '/plc/sequences/' + encodeURIComponent(id)

export function createSequenceApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ sequences: SequenceSummary[]; folder: string }>('/plc/sequences'),
    get: (id: string, signal?: AbortSignal) => request<StoredSequence>(one(id), 'GET', undefined, signal),
    create: (seq: Sequence & { plcId?: string; signals?: boolean }) => request<StoredSequence>('/plc/sequences', 'POST', seq),
    save: (id: string, seq: Sequence) => request<StoredSequence>(one(id), 'POST', seq),
    /** Lists the logic under another PLC project. The program and its version stay the same. */
    assign: (id: string, plcId: string) => request<SequenceSummary>(one(id) + '/project', 'POST', { plcId }),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    export: (id: string, filename: string, content: string) =>
      request<{ file: string; folder: string }>(one(id) + '/exports', 'POST', { filename, content }),
    reveal: () => request<unknown>('/plc/sequences/exports/reveal', 'POST'),
  }
}
