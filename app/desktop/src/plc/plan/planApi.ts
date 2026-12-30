import { hmiFetch, workspacePath } from '../../workbench/api/hmiApi.ts'

/** Implementation plan, device list and project documents of a PLC project (hmi/backend/plc_plan.py). */

export interface Plan { path: string; exists: boolean; updated_at: string; text: string; history: number }

export type DeviceType = 'motor_dol' | 'motor_vfd' | 'valve_onoff' | 'valve_control' | 'measurement' | 'operator' | 'sensor' | 'other'
export interface Device {
  name: string; type: string; description: string; points: string[]; block: string; cabinet: string; comment: string; confirmed: boolean
}
export interface DeviceList {
  path: string; exists: boolean; updated_at: string; author: '' | 'agent' | 'engineer'; devices: Device[]; types: Record<string, string>
}
export interface DetectedDevice {
  device: string; type: DeviceType; type_text: string; signature: Record<string, number>; cabinet: string[]; module: string[]
  /** `ref` names the table as well when several tables use the same point ID. */
  points: { id: string; ref?: string; signal: string; address: string; name: string; description: string }[]
}
export interface DocumentFile { name: string; size: number; type: string; readable: boolean; modified: string }

export function createPlanApi(workspaceId: string, projectId: string) {
  const at = (tail: string) => workspacePath('/plc/projects/' + projectId + tail, workspaceId)
  return {
    plan: () => hmiFetch<Plan>(at('/plan')),
    savePlan: (text: string, base: string) => hmiFetch<Plan>(at('/plan'), 'POST', { text, base_updated_at: base, author: 'engineer' }),
    devices: () => hmiFetch<DeviceList>(at('/devices')),
    saveDevices: (devices: Device[], base: string) =>
      hmiFetch<DeviceList>(at('/devices'), 'POST', { devices, base_updated_at: base, author: 'engineer' }),
    detected: () => hmiFetch<{ devices: DetectedDevice[]; unassigned: unknown[] }>(at('/devices/detected')),
    documents: () => hmiFetch<{ folder: string; documents: DocumentFile[]; note: string }>(at('/documents')),
    revealDocuments: () => hmiFetch<unknown>(at('/documents/reveal'), 'POST'),
    revealPlan: () => hmiFetch<unknown>(at('/plan/reveal'), 'POST'),
  }
}
export type PlanApi = ReturnType<typeof createPlanApi>

/** A device list entry from what the point tables say, for the engineer to start from without an agent. */
export function fromDetected(d: DetectedDevice): Device {
  return { name: d.device, type: d.type, description: '', points: d.points.map(p => p.ref ?? p.id), block: '', cabinet: d.cabinet.join('、'), comment: '', confirmed: false }
}
