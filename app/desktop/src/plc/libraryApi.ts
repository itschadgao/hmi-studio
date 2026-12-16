import { hmiFetch } from '../workbench/api/hmiApi.ts'

/** Function block library: TIA Portal SCL and CODESYS ST sources with interfaces, versions and dependencies. */

export type BlockPlatform = 'tia' | 'codesys'
export type BlockKind = 'FB' | 'FC' | 'UDT' | 'DB' | 'GVL'
export type MemberSection = 'Input' | 'Output' | 'InOut' | 'Static' | 'Temp' | 'Constant' | 'Member' | 'Global'

export interface BlockMember { section: MemberSection; name: string; type: string; default: string; comment: string }
export interface BlockSummary {
  name: string
  kind: BlockKind
  version: string
  category: string
  description: string
  tags: string[]
  builtin: boolean
  platforms: BlockPlatform[]
  title: string
  inputs: number
  outputs: number
  dependencies: string[]
  updated_at: string
  search: string
}
export interface PlatformSource {
  interface: BlockMember[]
  declared_version: string
  file: string
  imported_at: string
  warnings: string[]
}
export interface BlockDetail {
  name: string
  kind: BlockKind
  version: string
  current: string
  versions: string[]
  category: string
  description: string
  tags: string[]
  builtin: boolean
  title: string
  return_type: string
  instance_of: string
  dependencies: string[]
  missing: string[]
  used_by: string[]
  platforms: Partial<Record<BlockPlatform, PlatformSource>>
  sources: Partial<Record<BlockPlatform, string>>
}
export type ImportStatus = 'new' | 'new_version' | 'new_platform' | 'duplicate' | 'error'
export interface ImportItem {
  id: string
  file: string
  platform: BlockPlatform
  name: string
  kind: BlockKind | ''
  status: ImportStatus
  version: string
  previous: string
  message: string
  warnings: string[]
  title: string
  inputs: number
  outputs: number
}
export interface ExportResult { folder: string; files: string[]; order: string[]; missing: string[]; unresolved: string[] }

const block = (name: string) => '/plc/library/blocks/' + encodeURIComponent(name)

export const libraryApi = {
  list: () => hmiFetch<{ blocks: BlockSummary[]; categories: Record<string, string> }>('/plc/library/blocks'),
  get: (name: string, version?: string) =>
    hmiFetch<BlockDetail>(block(name) + (version ? '?version=' + encodeURIComponent(version) : '')),
  updateMeta: (name: string, meta: { category?: string; description?: string; tags?: string[]; current?: string }) =>
    hmiFetch<BlockDetail>(block(name) + '/meta', 'POST', meta),
  remove: (name: string) => hmiFetch<{ deleted: string; used_by: string[] }>(block(name), 'DELETE'),
  stage: (files: { name: string; text: string }[]) =>
    hmiFetch<{ import_id: string; items: ImportItem[] }>('/plc/library/imports', 'POST', { files }),
  commit: (importId: string, skip: string[]) =>
    hmiFetch<{ added: number; versions: number; platforms: number; skipped: number; names: string[] }>(
      '/plc/library/imports/' + encodeURIComponent(importId) + '/commit', 'POST', { skip }),
  export: (names: string[], platform: BlockPlatform, includeDependencies: boolean) =>
    hmiFetch<ExportResult>('/plc/library/exports', 'POST', { names, platform, include_dependencies: includeDependencies }),
  reveal: () => hmiFetch<unknown>('/plc/library/exports/reveal', 'POST'),
}

export const platformText: Record<BlockPlatform, string> = { tia: '博途', codesys: 'CODESYS' }
export const kindText: Record<BlockKind, string> = { FB: '功能块', FC: '函数', UDT: '数据类型', DB: '数据块', GVL: '全局变量' }
export const sectionText: Record<MemberSection, string> = {
  Input: '输入', Output: '输出', InOut: '输入输出', Static: '静态', Temp: '临时', Constant: '常量', Member: '成员', Global: '全局',
}
export const importStatusText: Record<ImportStatus, string> = {
  new: '新块', new_version: '新版本', new_platform: '补充平台', duplicate: '已存在', error: '不能导入',
}
/** File types offered in the picker: TIA external sources and CODESYS ST text or PLCopen XML exports. */
export const LIBRARY_ACCEPT = '.scl,.udt,.db,.st,.exp,.xml,.txt'
