import { createContext, useContext } from 'react'
import { ApiError, hmiFetch, workspacePath } from '../workbench/api/hmiApi.ts'

/** IO point tables merged from PLC Studio. Shapes follow hmi/plc_kernel. */

export type Signal = 'DI' | 'DO' | 'AI' | 'AO'
export type NameStatus = 'auto' | 'pending' | 'ai' | 'confirmed' | 'manual'

export interface PointAddress { area: string; width: string; byte: number; bit: number | null; raw: string }
export interface PointIssue { code: string; level: 'error' | 'warning'; message: string }
export interface Point {
  id: string
  source: { sheet: string; row: number }
  description: string
  signal: Signal | null
  address: PointAddress | null
  data_type: string | null
  spare: boolean
  name: string | null
  name_status: NameStatus
  issues: PointIssue[]
}
/** Something to check before the exported file is used, with the first 50 points it concerns. */
export interface ExportWarning {
  format: PointFormat; kind: string; text: string; count: number
  points: { id: string; name: string; description: string; address: string }[]
}
export interface PendingTerm { term: string; count: number; examples: string[] }
export interface Workfile {
  source: { path: string; sheet_names: string[] }
  points: Point[]
  pending_terms: PendingTerm[]
}
export interface WorkfileSummary {
  path: string
  filename: string
  source_file: string
  points_count: number
  signal_counts: Partial<Record<Signal | 'UNKNOWN', number>>
  named_count: number
  pending_count: number
  error_count: number
  warning_count: number
  updated_at: string
}

export type ColumnRole = 'address' | 'description' | 'signal' | 'data_type' | 'byte' | 'bit' | 'name' | 'comment'
export interface SheetMapping {
  name: string
  header_row: number
  data_start_row: number
  data_end_row?: number | null
  columns: Partial<Record<string, string | null>>
  default_signal?: Signal | null
  address_style?: 'auto' | 'siemens' | 'codesys'
  [key: string]: unknown
}
export interface Mapping { sheets: SheetMapping[] }
export interface ColumnGuess { col: string; header: string; role: string; confidence: number }
export interface SheetInspection {
  name: string
  rows: number
  cols: number
  column_guesses: ColumnGuess[]
  sample_rows: unknown[][]
  notes: string[]
}
export interface UploadResult {
  source: string
  filename: string
  inspection: { sheets: SheetInspection[] }
  mapping: Mapping
}
export interface ValidationSummary { total_points: number; error_count: number; warning_count: number }
export interface CreatedWorkfile {
  workfile: string; points: number; pending: number; pending_terms: number; summary: ValidationSummary
  /** Set when the import replaced an existing point table: its old version and how many manual names carried over. */
  replaced?: string; history?: string; names_kept?: number
}
export interface PointHistory { workfile: string; updated_at: string; versions: { version: string; saved_at: string; points: number; source: string }[] }
export interface ComparedPoint { id: string; address: string; name: string; description: string; signal: string | null; data_type: string; spare: boolean }
export interface PointChange { before: ComparedPoint; after: ComparedPoint; fields?: string[] }
export interface PointComparison {
  base: { ref: string; points: number; saved_at: string }; target: { ref: string; points: number; saved_at: string }
  counts: Record<'added' | 'removed' | 'renamed' | 'changed' | 'moved' | 'spare_used' | 'spare_freed', number>; unchanged: number
  added: ComparedPoint[]; removed: ComparedPoint[]; renamed: PointChange[]; changed: PointChange[]; moved: PointChange[]
  spare_used: PointChange[]; spare_freed: PointChange[]
  devices: { device: string; changes: string[] }[]
  hmi_projects: { project: string; name: string; variables: { variable: string; address: string; change: string }[]; variables_count: number; io_monitor: boolean }[]
  notes: string[]
}
export interface Term { zh: string; en: string; abbr: string }

export type CheckStatus = 'pass' | 'fail' | 'skip' | ''
export interface CheckPoint {
  key: string; id: string; address: string; signal: Signal | null; name: string; description: string; spare: boolean
  device: string; cabinet: string; module: string; method: string; duplicate?: boolean
  status: CheckStatus; value: string; note: string; at: string; by: string
}
export interface CheckProgress {
  total: number; pass: number; fail: number; skip: number; open: number; done: number; percent: number; spare: number
  by_signal: Partial<Record<Signal, { total: number; pass: number; fail: number; skip: number; open: number }>>
}
export interface CheckSheet { workfile: string; tester: string; progress: CheckProgress; points: CheckPoint[] }
export interface CheckRecord { key: string; status?: CheckStatus; value?: string; note?: string }

export type PlcPlatform = 'tia' | 'codesys' | 's7_200_smart'
export type PointFormat = PlcPlatform | 'organized'
export interface PlcProjectInfo {
  name: string
  platform: PlcPlatform
  platform_version: string
  cpu: string
  address: string
  station: string
  description: string
}
export interface PlcProject extends PlcProjectInfo {
  id: string
  created_at: string
  updated_at: string
  workfiles: number
  points: number
  pending: number
  errors: number
  hmi_projects?: { id: string; name: string }[]
}

/** PLC projects of one workspace. */
export function createPlcProjectsApi(workspaceId: string) {
  const at = (path: string) => workspacePath(path, workspaceId)
  const one = (id: string, tail = '') => at('/plc/projects/' + encodeURIComponent(id) + tail)
  return {
    list: () => hmiFetch<{ projects: PlcProject[] }>(at('/plc/projects')),
    get: (id: string) => hmiFetch<PlcProject>(one(id)),
    create: (info: PlcProjectInfo) => hmiFetch<PlcProject>(at('/plc/projects'), 'POST', info),
    update: (id: string, info: Partial<PlcProjectInfo>) => hmiFetch<PlcProject>(one(id), 'POST', info),
    remove: (id: string) => hmiFetch<{ deleted: string; trash: string }>(one(id), 'DELETE'),
    reveal: (id: string) => hmiFetch<unknown>(one(id, '/reveal'), 'POST'),
  }
}

/** Point tables of one PLC project. */
export function createPlcApi(workspaceId: string, projectId: string) {
  const base = '/plc/projects/' + encodeURIComponent(projectId)
  const at = (tail: string) => workspacePath(base + tail, workspaceId)
  const path = (name: string, tail = '') => at('/workfiles/' + encodeURIComponent(name) + tail)
  return {
    list: () => hmiFetch<{ workfiles: WorkfileSummary[]; corrupted?: { filename: string; error: string }[] }>(at('/workfiles')),
    get: (name: string) => hmiFetch<Workfile>(path(name)),
    remove: (name: string) => hmiFetch<unknown>(path(name), 'DELETE'),
    async upload(file: File): Promise<UploadResult> {
      const url = '/api/hmi' + workspacePath(base + '/sources?name=' + encodeURIComponent(file.name), workspaceId)
      const reply = await fetch(url, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      })
      if (!reply.ok) {
        const detail = await reply.json().then((d: { detail?: unknown }) => d.detail).catch(() => '')
        throw new ApiError(typeof detail === 'string' && detail ? detail : `上传失败 (${reply.status})`, reply.status)
      }
      return reply.json() as Promise<UploadResult>
    },
    create: (source: string, mapping: Mapping, replace = '') =>
      hmiFetch<CreatedWorkfile>(at('/workfiles'), 'POST', { source, mapping, ...(replace ? { replace } : {}) }),
    history: (name: string) => hmiFetch<PointHistory>(path(name, '/history')),
    compare: (base: string, target: string) =>
      hmiFetch<PointComparison>(at('/compare?' + new URLSearchParams({ base, target }).toString())),
    setNames: (name: string, names: { id: string; name: string; status?: 'manual' | 'confirmed' }[]) =>
      hmiFetch<{ summary: ValidationSummary }>(path(name, '/names'), 'POST', { names }),
    rename: (name: string) => hmiFetch<{ pending: number; summary: ValidationSummary }>(path(name, '/rename'), 'POST'),
    addTerms: (name: string, terms: Term[]) =>
      hmiFetch<{ pending: number; summary: ValidationSummary }>(path(name, '/terms'), 'POST', { terms }),
    export: (name: string, formats: PointFormat[], force: boolean) =>
      hmiFetch<{ folder: string; files: string[]; warnings?: ExportWarning[] }>(path(name, '/exports'), 'POST', { formats, force }),
    reveal: (name: string) => hmiFetch<unknown>(path(name, '/reveal'), 'POST'),
    checks: (name: string) => hmiFetch<CheckSheet>(at('/checks?' + new URLSearchParams({ workfile: name }).toString())),
    saveChecks: (body: { workfile?: string; records?: CheckRecord[]; tester?: string }) =>
      hmiFetch<{ progress?: CheckProgress; points?: CheckPoint[]; tester?: string }>(at('/checks'), 'POST', body),
    exportChecks: (name: string) => hmiFetch<{ file: string; folder: string }>(at('/checks/export'), 'POST', { workfile: name }),
    revealRules: () => hmiFetch<unknown>('/plc/rules/reveal', 'POST'),
    rules: () => hmiFetch<{ path: string; terms: number; warnings: string[] }>('/plc/rules'),
  }
}
export type PlcApi = ReturnType<typeof createPlcApi>

/** The point table API of the PLC project on screen; the point table views read it from here. */
export const PlcApiContext = createContext<PlcApi | null>(null)
export function usePlcApi(): PlcApi {
  const api = useContext(PlcApiContext)
  if (!api) throw new Error('PLC project scope is missing')
  return api
}

export const platformText: Record<PlcPlatform, string> = { tia: '博途', codesys: 'CODESYS', s7_200_smart: 'S7-200 SMART' }

export const signals: Signal[] = ['DI', 'DO', 'AI', 'AO']

export const statusText: Record<NameStatus, string> = {
  auto: '自动', pending: '待命名', ai: 'AI', confirmed: '已确认', manual: '手动',
}

export const roleText: Record<ColumnRole | 'ignore', string> = {
  ignore: '不导入', address: '地址', description: '描述', signal: '信号类型', data_type: '数据类型',
  byte: '字节号', bit: '位号', name: '原变量名', comment: '备注',
}

/** Display form of a point address, as the source table wrote it. */
export function addressText(address: PointAddress | null): string {
  return address?.raw ?? ''
}

export const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
