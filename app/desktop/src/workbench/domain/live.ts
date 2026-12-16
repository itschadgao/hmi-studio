import type { LicenseStatus } from '../../license/types.ts'
import type { Project } from './model.ts'

export interface NativeState {
  state: string
  native_revision?: number
  web_revision?: number
  error?: string
  project_path?: string
  pid?: number
  supported?: boolean
  unsupported?: string[]
}

export type WeintekMode = 'import' | 'template'

export interface ComponentStatus {
  available: boolean
  version: string
  reason: string
}

export interface NativeImportInfo {
  filename: string
  editable_controls: number
  native_controls: number
  hidden_controls: number
  animated_controls?: number
  mode?: WeintekMode
  extension?: '.emtp' | '.cmtp'
  skipped_pages: string[]
  variables_read: boolean
  controls: Record<string, { kind: string; name: string; fields: string[] }>
}

export interface EnvironmentStatus {
  flexem?: { ready: boolean; vendor_validated: boolean }
  offline: { available: boolean; provider?: string; reason?: string }
  online: { available: boolean; reason?: string }
  weintek: ComponentStatus
}

export type LicenseStatusView = LicenseStatus

export function remoteDecision(current: Project, incoming: Project, busy: boolean): 'ignore' | 'defer' | 'apply' {
  if (current.id !== incoming.id || incoming.revision <= current.revision) return 'ignore'
  return busy ? 'defer' : 'apply'
}

export function remoteValues(
  previous: Project,
  next: Project,
  values: Record<string, number | string>,
): Record<string, number | string> {
  const old = new Map(previous.variables.map(v => [v.id, v]))
  return Object.fromEntries(
    next.variables.map((v) => {
      const prior = old.get(v.id)
      const val = prior && prior.type === v.type && prior.name in values
        ? values[prior.name]!
        : v.type === 'string'
          ? String(v.initial)
          : Number(v.initial)
      return [v.name, val]
    }),
  )
}
