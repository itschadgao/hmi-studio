import { projectFetch } from '../projectApi.ts'
import { workspacePath } from '../../workbench/api/hmiApi.ts'
import type { DebugReport } from './kernel/analysis.ts'
import type { CheckResult, VSim } from './kernel/model.ts'
import type { SceneInfo } from './scene/types.ts'

export interface VSimSummary { id: string; name: string; sequenceId: string; sequenceName: string; updatedAt: string; hasScene: boolean }
export interface VSimReference extends VSimSummary { reportVerdict: 'passed' | 'issues' | 'not_run' }
export interface StoredVSim extends VSim { id: string; updatedAt: string; sceneInfo?: SceneInfo }
export interface StoredReport extends DebugReport { savedAt: string }

const one = (id: string) => '/plc/vsims/' + encodeURIComponent(id)

export function createVSimApi(workspaceId: string) {
  const request = projectFetch(workspaceId)
  return {
    list: () => request<{ vsims: VSimSummary[] }>('/plc/vsims'),
    references: (sequenceId: string, signal?: AbortSignal) => request<{ vsims: VSimReference[] }>(
      '/plc/vsims?sequenceId=' + encodeURIComponent(sequenceId), 'GET', undefined, signal),
    get: (id: string, signal?: AbortSignal) => request<StoredVSim>(one(id), 'GET', undefined, signal),
    create: (data: VSim, sample?: 'pick-place' | 'filling' | 'flying-saw' | 'labeling') => request<StoredVSim>('/plc/vsims' + (sample ? '?sample=' + sample : ''), 'POST', data),
    save: (id: string, data: VSim) => request<StoredVSim>(one(id), 'POST', data),
    check: (data: VSim) => request<{ config: VSim | null; check: CheckResult }>('/plc/vsims/check', 'POST', data),
    remove: (id: string) => request<{ deleted: string }>(one(id), 'DELETE'),
    importScene: (id: string, path: string, assemblyId?: string) =>
      request<StoredVSim>(one(id) + '/scene', 'POST', { path, assemblyId }),
    sceneUrl: (id: string, revision = '') => workspacePath('/api/hmi' + one(id) + '/scene.glb?rev=' + encodeURIComponent(revision), workspaceId),
    report: (id: string, signal?: AbortSignal) => request<StoredReport | null>(one(id) + '/report', 'GET', undefined, signal),
    saveReport: (id: string, data: DebugReport) => request<{ savedAt: string }>(one(id) + '/report', 'POST', data),
    exportReport: (id: string, data: DebugReport) => request<{ file: string; folder: string }>(one(id) + '/report/export', 'POST', data),
  }
}
