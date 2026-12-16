import { hmiFetch, workspacePath } from '../../workbench/api/hmiApi.ts'

/** PLC program structure templates (hmi/backend/frameworks.py). Templates are shared by every workspace. */

export type Platform = 'tia' | 'codesys'
export type EntryKind = 'main' | 'cyclic' | 'startup' | 'diagnostic'
export interface TemplateParameter {
  key: string; label: string; kind: 'text' | 'int'; default: string | number; min?: number | null; max?: number | null; help?: string
}
export interface TemplateMember { name: string; type: string; default?: string; comment?: string }
export interface TemplateBlock {
  id: string; kind: 'FC' | 'DB' | 'UDT'; name: string; title: string; folder: string; repeat?: string | null
  regions: string[]; members: TemplateMember[]; calls: string[]; retain?: boolean
}
export interface TemplateInstance { id: string; block: string; name: string; count: string; caller: string; db: string; comment: string }
export interface TemplateEntry { id: string; kind: EntryKind; name: string; title: string; interval: string; calls: string[] }
export interface TemplateBody {
  name: string; description: string; parameters: TemplateParameter[]; blocks: TemplateBlock[]
  instances: TemplateInstance[]; entries: TemplateEntry[]
}
export interface ProgramTemplate extends TemplateBody { id: string; builtin: boolean; updated_at: string; based_on: string }

export interface FrameworkCheck { level: 'error' | 'warning'; message: string; item: string }
export type BlockKind = 'FC' | 'ENTRY' | 'DB' | 'UDT' | 'IDB'
export interface FrameworkBlock {
  name: string; kind: BlockKind; title: string; folder: string; source_id: string; calls: string[]
  instances: { instance: string; fb: string }[]; members: number; entry: { kind: EntryKind; interval: number } | null
  hint: string; source: string
}
export interface GeneratedAlarm { no: number; id: string; point: string; address: string; text: string; class: string; word: string; bit: number; workfile: string }
/** IO mapping and alarms written from the project's point tables (hmi/backend/io_program.py). */
export interface IoSummary {
  workfiles: string[]; mapping: boolean; full_scale: number; inputs: number; outputs: number; scaled: number; raw: number
  skipped: { point: string; address: string; workfile: string; reason: string }[]; skipped_count: number; alarms: GeneratedAlarm[]; blocks: string[]
}
export interface IoOptions { io_workfiles: string[]; alarms: boolean; full_scale: number }
export interface FrameworkPreview {
  template: string; platform: Platform; values: Record<string, string>; ok: boolean; checks: FrameworkCheck[]
  blocks: FrameworkBlock[]; library: { name: string; kind: string; version: string; source: string }[]
  counts: Partial<Record<BlockKind, number>>; files: { name: string; size: number }[]; guide: string; io?: IoSummary | Record<string, never>
}
export interface FrameworkRecord {
  template: string; template_name: string; platform: Platform; values: Record<string, string>
  folder: string; files: number; blocks: number; created_at: string
  io?: { workfiles: string[]; inputs: number; outputs: number; alarms: number }
}

const one = (id: string) => '/plc/templates/' + encodeURIComponent(id)

export const templateApi = {
  list: () => hmiFetch<{ templates: ProgramTemplate[] }>('/plc/templates'),
  get: (id: string) => hmiFetch<ProgramTemplate>(one(id)),
  create: (body: TemplateBody, basedOn: string) => hmiFetch<ProgramTemplate>('/plc/templates', 'POST', { ...body, based_on: basedOn }),
  save: (id: string, body: TemplateBody) => hmiFetch<ProgramTemplate>(one(id), 'POST', body),
  remove: (id: string) => hmiFetch<{ deleted: string }>(one(id), 'DELETE'),
  preview: (id: string, platform: Platform, values: Record<string, string>) => hmiFetch<FrameworkPreview>(
    one(id) + '/preview?' + new URLSearchParams({ platform, values: JSON.stringify(values) }).toString()),
}

export function createFrameworkApi(workspaceId: string, projectId: string) {
  const at = (tail: string) => workspacePath('/plc/projects/' + encodeURIComponent(projectId) + '/frameworks' + tail, workspaceId)
  return {
    list: () => hmiFetch<{ frameworks: FrameworkRecord[]; platform: Platform }>(at('')),
    generate: (template: string, values: Record<string, string>, io?: IoOptions) =>
      hmiFetch<FrameworkRecord & { checks: FrameworkCheck[] }>(at(''), 'POST', { template, values, ...io }),
    /** Preview for this project's platform, with IO mapping and alarms from its point tables when asked for. */
    preview: (template: string, values: Record<string, string>, io: IoOptions) => hmiFetch<FrameworkPreview>(at('/preview?' + new URLSearchParams({
      template, values: JSON.stringify(values), io: io.io_workfiles.join(','), alarms: String(io.alarms), full_scale: String(io.full_scale),
    }).toString())),
    reveal: (folder?: string) => hmiFetch<unknown>(at('/reveal' + (folder ? '?folder=' + encodeURIComponent(folder.split(/[\\/]/).pop() ?? '') : '')), 'POST'),
  }
}

export function templateBody(t: ProgramTemplate): TemplateBody {
  return { name: t.name, description: t.description, parameters: t.parameters, blocks: t.blocks, instances: t.instances, entries: t.entries }
}

export function defaults(t: Pick<TemplateBody, 'parameters'>): Record<string, string> {
  return Object.fromEntries(t.parameters.map(p => [p.key, String(p.default)]))
}

export const platformText: Record<Platform, string> = { tia: '博途', codesys: 'CODESYS' }
export const entryText: Record<EntryKind, string> = { main: '主循环', cyclic: '循环中断', startup: '启动', diagnostic: '诊断' }
export const kindText: Record<BlockKind, string> = { FC: 'FC', ENTRY: '入口', DB: 'DB', UDT: 'UDT', IDB: '实例' }
