import type { Job, Project, ProjectDesign } from '../domain/model.ts'
import type { McgsVariableTable } from '../domain/plcPoints.ts'
import type { ProjectSummary } from '../domain/platforms.ts'
import type { ComponentStatus, EnvironmentStatus, LicenseStatusView, NativeImportInfo, WeintekMode } from '../domain/live.ts'

export async function nativePathFor(file: File): Promise<string> {
  const native = window as Window & {
    hmiDesktop?: { pathFor(file: File): string | Promise<string> }
  }
  return native.hmiDesktop?.pathFor(file) ?? ''
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function parseError(r: Response): Promise<never> {
  let d: { detail?: unknown }
  try {
    d = await r.json() as { detail?: unknown }
  } catch {
    throw new ApiError(`服务连接失败 (${r.status})`, r.status)
  }
  const msg = Array.isArray(d.detail)
    ? d.detail.map((e: { message?: string; msg?: string }) => e.message || e.msg || JSON.stringify(e)).join('\n')
    : typeof d.detail === 'string'
      ? d.detail
      : JSON.stringify(d.detail || d)
  throw new ApiError(msg, r.status)
}

export async function hmiFetch<T>(path: string, method: string = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  const normalized = path.startsWith('/api/hmi') ? path : `/api/hmi${path.startsWith('/') ? '' : '/'}${path}`
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  }
  if (data !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(data)
  }
  const r = await fetch(normalized, init)
  if (!r.ok) return parseError(r)
  return r.json() as Promise<T>
}

export interface HmiWorkspace {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly available: boolean
  /** The sample project that ships with the application. */
  readonly starter?: boolean
}

export const localWorkspace: HmiWorkspace = { id: 'local', name: '本机项目', path: '', available: true }

export interface EditorContext {
  workspaceId: string
  projectId: string
  pageId: string
  selection: string[]
  revision: number
}

export interface PortalTarget {
  processId: number
  instanceKey: string
  tiaProject: string
  projectPath: string
  device: string
  screen: string
  screenWindowPath?: string
  pageId: string
}
export interface PortalState {
  connected: boolean
  state: 'connected' | 'disconnected' | 'syncing' | 'paused'
  confirmedRevision: number | null
  reason: string
  target?: PortalTarget | null
}
export interface PortalProject {
  name: string
  path: string
  devices: { name: string; screens: { name: string; width: number; height: number }[] }[]
}

export function workspacePath(path: string, workspaceId: string): string {
  if (workspaceId === 'local') return path
  return `${path}${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}`
}

export function createHmiApi(workspaceId = 'local') {
  const scopedFetch = <T>(path: string, method?: string, data?: unknown): Promise<T> =>
     hmiFetch<T>(workspacePath(path, workspaceId), method, data)
  return {
    portalInstances: () => hmiFetch<{ instances: { id: number; instanceKey: string; projectPath: string }[]; reason?: string }>('/siemens/instances'),
    portalTargets: (pid: number) => hmiFetch<{ projects: PortalProject[] }>(`/siemens/targets/${pid}`),
    portalState: (id: string) => scopedFetch<PortalState>(`/projects/${id}/siemens`),
    comparePortal: (id: string) => scopedFetch<{local: string[]; remote: string[]; baseRevision: number; localRevision: number; canResume: boolean}>(`/projects/${id}/siemens/compare`),
    resumePortal: (id: string, revision: number) => scopedFetch<PortalState>(`/projects/${id}/siemens/resume?expectedRevision=${revision}`,'POST',{}),
    connectPortal: (id: string, target: PortalTarget & {mode: 'existing' | 'create'; expectedRevision: number}) =>
      scopedFetch<{project: Project; status: PortalState}>(`/projects/${id}/siemens/connect`, 'POST', target),
    disconnectPortal: (id: string) => scopedFetch<PortalState>(`/projects/${id}/siemens/disconnect`, 'POST', {}),
    listProjects: () => scopedFetch<ProjectSummary[]>('/projects'),
    getProject: (id: string) => scopedFetch<Project>(`/projects/${id}`),
    createProject: (project: Project) => scopedFetch<Project>('/projects', 'POST', project),
    saveProject: (project: Project) => scopedFetch<Project>(`/projects/${project.id}`, 'PUT', project),
    deleteProject: (id: string) => scopedFetch<{ ok: true }>(`/projects/${id}`, 'DELETE'),
    copyProject: (id: string) => scopedFetch<Project>(`/projects/${id}/copy`, 'POST'),
    revealProject: (id: string) => scopedFetch<{ ok: true }>(`/projects/${id}/reveal`, 'POST'),
    getNativeInfo: (id: string, source: 'mcgs-pro' | 'weintek-ebpro') =>
      scopedFetch<NativeImportInfo>(`/projects/${id}/${source === 'weintek-ebpro' ? 'weintek-import' : 'mcgs-import'}`),
    getEnvironment: (refresh = false) =>
      refresh ? hmiFetch<EnvironmentStatus>('/environment/refresh', 'POST', {}) : hmiFetch<EnvironmentStatus>('/environment'),
    listExports: (projectId: string) => scopedFetch<Job[]>(`/projects/${projectId}/exports`),
    startExport: (projectId: string, expectedRevision: number, validationOnly = false) =>
      scopedFetch<{ id: string; status: string }>(`/projects/${projectId}/exports`, 'POST', { expected_revision: expectedRevision, validation_only: validationOnly }),
    installFlexemTemplate: (source: string) => hmiFetch<{ready: boolean}>('/desktop/install-flexem-template', 'POST', {source}),
    getExport: (jobId: string) => scopedFetch<Job>(`/exports/${jobId}`),
    exportDownloadUrl: (job: Job) => workspacePath(`/api/hmi/exports/${job.id}/download`, workspaceId),

    importMcgsPath: (source: string) =>
      hmiFetch<{ project: Project; info: NativeImportInfo }>('/desktop/import-mcgs', 'POST', { source, workspaceId }),
    importMcgsFile: async (file: File) => {
      const source = await nativePathFor(file)
      if (!source) throw new Error('请选择本机工程文件')
      return hmiFetch<{ project: Project; info: NativeImportInfo }>('/desktop/import-mcgs', 'POST', { source, workspaceId })
    },
    readMcgsVariables: (source: string) =>
      hmiFetch<McgsVariableTable>('/desktop/read-mcgs-variables', 'POST', { source }),
    importWeintekPath: (source: string, mode: WeintekMode) =>
      hmiFetch<{ project: Project; info: NativeImportInfo }>('/desktop/import-weintek', 'POST', { source, mode, workspaceId }),
    importWeintekFile: async (file: File, mode: WeintekMode) => {
      const source = await nativePathFor(file)
      if (!source) throw new Error('请选择本机工程文件')
      return hmiFetch<{ project: Project; info: NativeImportInfo }>('/desktop/import-weintek', 'POST', { source, mode, workspaceId })
    },
    inspectTemplate: (source: string) =>
      hmiFetch<Project['screen']>('/desktop/import-weintek', 'POST', { source, workspaceId, mode: 'inspect' }),
    createFromTemplate: (source: string, settings: { name: string; screen: Project['screen']; design: ProjectDesign; background: string; pages?: Project['pages']; variables?: Project['variables'] }) =>
      hmiFetch<{ project: Project; info: NativeImportInfo }>('/desktop/import-weintek', 'POST', { source, workspaceId, mode: 'template', settings }),
    enableWeintek: () => hmiFetch<ComponentStatus>('/desktop/enable-weintek', 'POST', {}),
    getLicenseStatus: () => hmiFetch<LicenseStatusView>('/license/status'),
    activateLicense: (token: string) => hmiFetch<LicenseStatusView>('/license/activate', 'POST', { token }),
  }
}

export const hmiApi = createHmiApi()
