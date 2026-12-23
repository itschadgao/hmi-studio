import type { MaterialCatalog } from '../pm-module/components/project-tools.js'
import { hmiFetch, type HmiWorkspace } from './workbench/api/hmiApi.ts'

export const workspaceKey = 'hmi-studio:desktop-workspace'
export function projectSelection(project: Customer) {
  return 'catalog:' + JSON.stringify([pathKey(project.path), project.config?.project_id ?? ''])
}

export type ProjectPage = 'overview' | 'plans' | 'assistant' | 'devices' | 'connections' | 'sources' | 'loop' | 'variables' | 'trends' | 'simulation' | 'folders' | 'rules' | 'git' | 'collaboration' | 'plc' | 'handoffs'
  | 'templates' | 'group' | 'register' | 'health' | 'snapshots' | 'analysis' | 'prompts'

export function globalPage(page: ProjectPage) {
  return page === 'templates' || page === 'group' || page === 'register'
}

export function directoryPage(page: ProjectPage) {
  return page === 'folders' || page === 'analysis' || page === 'git'
}

// Local is the application store. Only a real project or an explicitly attached folder is a tool target.
export function workspaceDirectory(row: ProjectRow | undefined) {
  if (row?.supportId) return ''
  if (row?.project) return row.project.error ? '' : row.project.path
  return row?.available && row.id !== 'local' && !row.projectOnly ? row.path : ''
}

export interface ProjectFile {
  file: string; task_id: string; title: string; time: string; kind: string
}
export interface Handoff {
  entry: ProjectFile; raw: string; sections: Record<string, string>; error: string
}
interface Software { stack: string; os: string; ui_language: string }
const components: Record<string, string> = {
  desktop_app: '桌面应用', web_app: 'Web 应用', script: '脚本工具', plc: 'PLC', hmi: 'HMI', docs_only: '文档',
}
export function componentName(key: string) {
  return components[key] ?? key
}
export interface Customer {
  path: string; error: string; handoff_count: number; latest_handoff?: Handoff
  config?: { name: string; goal: string; components: string[]; project_id?: string; created: string; rules?: { use_git?: boolean }
    agents?: { planner: string; executors: string[]; reviewer: string }
    desktop_app?: Software; web_app?: Software; script?: Software
    plc?: { platform: string; controller: string; language?: string }; hmi?: { platform: string } }
}
export function plcSelection(plc: NonNullable<NonNullable<Customer['config']>['plc']>) {
  const platform = plc.platform === 's7_200_smart' ? '西门子 S7-200 SMART'
    : plc.platform === 'siemens' ? '西门子 TIA Portal' : plc.platform?.toUpperCase()
  return [platform, plc.platform === 's7_200_smart' && plc.language === 'lad' && '梯形图（LAD）', plc.controller].filter(Boolean).join(' · ')
}
export interface Catalog { resources?: MaterialCatalog; projects: Customer[]; warnings: string[] }
export interface ProjectRow extends HmiWorkspace { project?: Customer; projectOnly?: boolean; supportId?: string }

export const supportRoot = '/project-tree/support'

export function supportRow(entry: HmiWorkspace): ProjectRow {
  if (!/^[a-f0-9]{32}$/.test(entry.id)) throw new Error('技术支持项目编号无效')
  return { ...entry, id: 'support:' + entry.id, supportId: entry.id, projectOnly: true }
}

export function pathKey(path: string) {
  return path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
}

// The directory identifies the candidate. The marker, registration and project IDs must still match at entry.
export function projectRows(workspaces: readonly HmiWorkspace[], projects: readonly Customer[]): ProjectRow[] {
  const index = new Map<string, Customer>()
  for (const p of projects) index.set(pathKey(p.path), p)
  const rows: ProjectRow[] = workspaces.map(w => {
    const key = pathKey(w.path)
    const project = key.endsWith('\\hmi') ? index.get(key.slice(0, -4)) : undefined
    if (!project?.config?.components?.includes('hmi')) return w
    index.delete(pathKey(project.path))
    return { ...w, project, name: project.config.name || w.name, projectOnly: !w.available, available: true }
  })
  for (const [key, project] of index) {
    rows.push({ id: 'catalog:' + key, path: project.path, name: project.config?.name || key.split('\\').at(-1) || key,
      project, available: true, projectOnly: true })
  }
  const names = new Map<string, number>()
  for (const item of rows) names.set(item.name, (names.get(item.name) ?? 0) + 1)
  return rows.map(item => {
    if (!item.project || names.get(item.name) === 1) return item
    const parts = item.project.path.split(/[\\/]+/).filter(Boolean)
    return { ...item, name: item.name + ' · ' + parts.slice(-2).join(' / ') }
  })
}

export async function projectCall<T>(method: string, ...args: unknown[]) {
  const reply = await hmiFetch<{ value: T; error?: string }>('/management/call', 'POST', { method, args })
  if (reply.error) throw new Error(reply.error)
  return reply.value
}

// The project tree combines two registrations. Recheck the displayed identity before changing either.
async function currentRegistration(row: ProjectRow) {
  if (row.id === 'local') throw new Error('本机项目是工作台的内置存储，不能移除。')
  const [workspaces, catalog] = await Promise.all([
    hmiFetch<HmiWorkspace[]>('/workspaces'),
    row.project || pathKey(row.path).endsWith('\\hmi')
      ? projectCall<Catalog>('GetBootstrap') : Promise.resolve({ projects: [] }),
  ])
  const fresh = projectRows(workspaces, catalog.projects).find(item => item.id === row.id)
  const selection = (item: ProjectRow) => item.project && projectSelection(item.project)
  if (!fresh || pathKey(fresh.path) !== pathKey(row.path) || selection(fresh) !== selection(row)) {
    throw new Error('项目登记已变化，已停止移除。请核对名称和目录后重试。')
  }
  return fresh
}

async function dropRegistration(fresh: ProjectRow) {
  const registeredHmi = !fresh.id.startsWith('catalog:')
  if (registeredHmi) await hmiFetch('/workspaces/' + encodeURIComponent(fresh.id), 'DELETE')
  if (fresh.project) {
    try { await projectCall('UnregisterProject', fresh.project.path) }
    catch (reason) {
      if (!registeredHmi) throw reason
      throw new Error('已移除画面与 PLC 登记，项目管理登记未能确认。请在刷新后的列表中核对并重试。' + String(reason))
    }
  }
}

export async function unregisterProject(row: ProjectRow) {
  if (row.supportId) await hmiFetch(supportRoot + '/' + row.supportId, 'DELETE')
  else await dropRegistration(await currentRegistration(row))
}

export type FolderRemoval = { kind: 'project' | 'support' | 'group'; id: string; projectId: string; path: string }
export type FolderContents = { blocked: string; files: number; bytes: number; tickets: boolean; entries: string[] }
const removalRoot = '/project-tree/removal'
export const projectFolder = (row: ProjectRow) => row.project?.path ?? row.path

export function projectRemoval(row: ProjectRow): FolderRemoval {
  if (row.supportId) return { kind: 'support', id: row.supportId, projectId: '', path: row.path }
  return { kind: 'project', id: row.id.startsWith('catalog:') ? '' : row.id,
    projectId: row.project?.config?.project_id ?? '', path: projectFolder(row) }
}

export const inspectRemoval = (target: FolderRemoval) => hmiFetch<FolderContents>(removalRoot + '/inspect', 'POST', target)

/** Recycle one folder, then drop every registration inside it. A refused folder leaves all registrations alone. */
export async function recycleFolder(target: FolderRemoval, rows: readonly ProjectRow[]) {
  // The support registration lives with its tickets and goes to the bin together with them.
  const registered: ProjectRow[] = []
  for (const row of rows) if (!row.supportId) registered.push(await currentRegistration(row))
  await hmiFetch(removalRoot, 'POST', target)
  const failed: string[] = []
  for (const row of registered) {
    try { await dropRegistration(row) } catch (reason) { failed.push(row.name + '：' + String(reason)) }
  }
  if (failed.length) throw new Error('文件夹已移到回收站，但有登记未能清除，请在列表中移除。' + failed.join('；'))
}

export type WorkspaceTarget = { path: string; projectId: string; workspaceId: string | null; linkId: string | null; create: boolean }
type View = { projectId: string; workspaceId: string; location: string; status: string; link?: { linkId: string } }
export async function verifyProject(row: ProjectRow): Promise<WorkspaceTarget> {
  const p = row.project
  if (!p?.config?.components?.includes('hmi')) throw new Error('请先在项目配置中启用 HMI 组成。')
  const v = await projectCall<View>('Automation', p.path)
  if (!v?.projectId || !v.location || pathKey(v.location) !== pathKey(p.path + '/hmi') ||
      (p.config.project_id && p.config.project_id !== v.projectId) ||
      (!row.projectOnly && (row.id !== v.workspaceId || pathKey(row.path) !== pathKey(v.location))) ||
      (!row.id.startsWith('catalog:') && row.id !== v.workspaceId) ||
      !['pending', 'saved', 'stale', 'unbound', 'missing'].includes(v.status) ||
      (v.status === 'missing') !== !v.workspaceId) {
    throw new Error('工作区离线或项目关联已变化，请核对目录和工作区编号，再刷新。')
  }
  return { path: v.location, projectId: v.projectId, workspaceId: v.workspaceId || null,
    linkId: v.link?.linkId ?? null, create: v.status === 'missing' }
}

export function enterProject(target: WorkspaceTarget) {
  return hmiFetch<HmiWorkspace>('/pm/enter', 'POST', target)
}
