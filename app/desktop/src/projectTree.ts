import { useCallback, useEffect, useMemo, useState } from 'react'
import { createHmiApi, hmiFetch, workspacePath } from './workbench/api/hmiApi.ts'
import { platformForProject } from './workbench/domain/platforms.ts'
import { createPlcProjectsApi, platformText } from './plc/api.ts'
import { createTimingApi } from './plc/timing/timingApi.ts'
import { createSequenceApi, isSignalTable, type SequenceSummary } from './plc/sequence/sequenceApi.ts'
import { createCamApi } from './plc/cam/camApi.ts'
import { createPidApi } from './plc/pid/pidApi.ts'
import { createMotionApi } from './plc/motion/motionApi.ts'
import { deleteDesign, listDesigns } from './plc/vsim/assembly/files.ts'
import { createVSimApi } from './plc/vsim/vsimApi.ts'
import { forgetRecentProject } from './workbench/recentProjects.ts'
import { pathKey, plcSelection, projectCall, projectSelection, workspaceDirectory, type ProjectRow } from './projectCatalog.ts'

export type Group = { id: string; name: string; path: string }
type GroupData = { groups: Group[]; assignments: Record<string, string> }
export const localGroup: Group = { id: 'local', name: '本机工作区', path: '' }
const localVisibilityKey = 'hmi-studio:hide-local-workspace'
const ungrouped = { ...localGroup, name: '未分组项目' }
function localIsHidden() {
  try { return localStorage.getItem(localVisibilityKey) === 'true' } catch { return false }
}
export const editorViews = {
  pid: 'plc-pid', timing: 'plc-timing', sequence: 'plc-sequence', cam: 'plc-cam', motion: 'plc-motion',
} as const
export type EditorKind = keyof typeof editorViews
export type EngineeringKind = EditorKind | 'sim' | 'design'
/** Order of the simulation and calculation files in the project menu. A 3D scene is built inside its station. */
export const engineeringKinds = ['sequence', 'sim', 'pid', 'cam', 'motion', 'timing'] as const satisfies readonly EngineeringKind[]
export function isEditor(kind: ItemKind): kind is EditorKind {
  return Object.hasOwn(editorViews, kind)
}
export function canAddEngineering(row: ProjectRow) {
  return row.available && !row.projectOnly && !row.supportId && !row.id.startsWith('catalog:')
}
export const itemTypes = {
  hmi: 'HMI 工程', plc: 'PLC 工程', software: '软件工程', sim: '工站', design: '3D 场景',
  pid: 'PID 调参', timing: '时序图', sequence: '逻辑', cam: '凸轮曲线', motion: '运动规划', script: '脚本工程', docs: '项目文档',
}
const noLogic = '未关联逻辑'
export type ItemKind = keyof typeof itemTypes
export type Item = { kind: ItemKind; id: string; name: string; detail: string; location: string; directory?: string; missing?: boolean
  /** The logic and 3D scene a station is linked to. */
  parts?: { sequence: string; design: string }
  /** The PLC project chosen for a logic file. */
  plc?: string }

const toolKinds: readonly ItemKind[] = ['pid', 'cam', 'timing', 'motion']
/** The groups under a project: screens, PLC projects with their logic, stations in processing order, other projects, and calculation files.
 * Scenes are chosen and edited in a station, so the tree leaves them out. The inventory of the project lists them all.
 * Without a station they stay with the other projects. */
export function stationTree(items: readonly Item[]) {
  const stations = items.filter(item => item.kind === 'sim'), tools = items.filter(item => toolKinds.includes(item.kind))
  const scene = (item: Item) => !!stations.length && item.kind === 'design'
  const hmi = items.filter(item => item.kind === 'hmi'), plc = items.filter(item => item.kind === 'plc')
  const logic = items.filter(item => item.kind === 'sequence')
  const grouped = new Set([...hmi, ...plc, ...logic, ...stations, ...tools])
  return { hmi, plc, logic, stations, tools, nodes: items.filter(item => !grouped.has(item) && !scene(item)) }
}
/** The station a 3D scene belongs to. */
export const ownerOf = (items: readonly Item[], part: Pick<Item, 'kind' | 'id'>) =>
  part.kind === 'design' ? items.find(item => item.parts?.design === part.id) : undefined
/** The PLC project a logic file is listed under. The only PLC project takes the files that name none. */
export function plcOf<T extends { id: string }>(projects: readonly T[], chosen: string | undefined): T | undefined {
  return projects.find(project => project.id === chosen) ?? (projects.length === 1 ? projects[0] : undefined)
}
/** Every station belongs to the line of its project. */
export const hasLine = (items: readonly Item[]) => items.some(item => item.kind === 'sim')
export type CreateKind = 'hmi' | 'plc' | 'import'
export type AddKind = CreateKind | EngineeringKind
export type TreeAction = { kind: 'hmi' | 'plc'; id?: string; workspace: string; create?: CreateKind }

export const projectKey = (row: ProjectRow) => row.project ? projectSelection(row.project) : row.id
export const rowLabel = (row: ProjectRow) => row.id === 'local' ? '本机项目' : row.name

export function groupProjects(data: GroupData, rows: readonly ProjectRow[], hideLocal = false) {
  const groups = [localGroup, ...data.groups].map(group => ({ ...group, projects: [] as ProjectRow[] }))
  const byDepth = groups.filter(g => g.path).sort((a, b) => b.path.length - a.path.length)
  for (const row of rows) {
    const path = pathKey(row.project?.path || row.path)
    const assigned = groups.find(g => g.id === data.assignments[projectKey(row)])
    const parent = byDepth.find(g => path.startsWith(pathKey(g.path) + '\\'))
    const group = row.id === 'local' ? groups[0]! : assigned ?? parent ?? groups[0]!
    group.projects.push(row)
  }
  if (!hideLocal) return groups
  // Only the built-in project belongs to the hidden store. Other registrations are still accessible.
  const projects = groups[0]!.projects.filter(project => project.id !== 'local')
  return [...groups.slice(1), ...(projects.length ? [{ ...ungrouped, projects }] : [])]
}

export function useGroups(rows: ProjectRow[], row: ProjectRow | undefined, setError: (message: string) => void) {
  const [index, setIndex] = useState<GroupData>({ groups: [], assignments: {} })
  const [selection, select] = useState('')
  const [localHidden, setLocalHidden] = useState(localIsHidden)
  function showLocal(visible: boolean) {
    try {
      if (visible) localStorage.removeItem(localVisibilityKey)
      else localStorage.setItem(localVisibilityKey, 'true')
    } catch {
      setError('无法保存工作区显示设置，本次选择仅对当前窗口生效。')
    }
    setLocalHidden(!visible)
  }
  const reload = useCallback(async () => setIndex(await hmiFetch<GroupData>('/project-tree')), [])
  useEffect(() => { void reload().catch(e => setError(String(e))) }, [reload, setError])
  const groups = useMemo(() => groupProjects(index, rows, localHidden), [index, rows, localHidden])
  const owner = groups.find(g => g.projects.some(p => p.id === row?.id)) ?? groups[0]
    ?? { ...ungrouped, name: '工作区', projects: [] as ProjectRow[] }
  const selected = groups.find(g => g.id === selection) ?? owner
  const assign = useCallback(async (target: ProjectRow, group: string) => {
    setIndex(await hmiFetch<GroupData>('/project-tree/assign', 'POST', { project: projectKey(target), group }))
  }, [])
  async function detach(target: Group) {
    if (target.id === 'local' && !localHidden) { showLocal(false); return }
    if (!target.path || target.id === 'local') throw new Error('请选择已登记的工作区。')
    setIndex(await hmiFetch<GroupData>('/project-tree/folders/' + encodeURIComponent(target.id), 'DELETE'))
    select(previous => previous === target.id ? 'local' : previous)
  }
  async function forgetAssignments(target: ProjectRow) {
    const keys = [projectKey(target)]
    if (target.project && !target.id.startsWith('catalog:')) keys.push(target.id)
    for (const project of keys) {
      if (index.assignments[project]) {
        setIndex(await hmiFetch<GroupData>('/project-tree/assign', 'POST', { project, group: '' }))
      }
    }
  }
  const assignment = row && index.assignments[projectKey(row)]
  const localInactive = localHidden && row?.id === 'local'
  return { groups, selected, owner, select, assign, reload, detach, forgetAssignments, assignment,
    localHidden, localInactive, restoreLocal: () => showLocal(true), browsing: !!selection || localInactive }
}
export type Groups = ReturnType<typeof useGroups>

/** Folders from the project configuration are source files. Only engineering data can be deleted here. */
/** PLC and HMI projects have a folder under 工程 that can go to the customer. Simulations stay internal. */
export const hasDeliverables = (item: Item) => canDeleteItem(item) && (item.kind === 'hmi' || item.kind === 'plc')

export const revealDeliverables = (row: ProjectRow, item?: Item): Promise<unknown> =>
  !item ? hmiFetch('/engineering-folders/reveal?workspaceId=' + encodeURIComponent(row.id), 'POST')
    : item.kind === 'plc' ? createPlcProjectsApi(row.id).reveal(item.id) : createHmiApi(row.id).revealProject(item.id)

export const canDeleteItem = (item: Item) => !item.directory && !item.missing

const itemApis = {
  plc: createPlcProjectsApi, sim: createVSimApi, pid: createPidApi, timing: createTimingApi,
  sequence: createSequenceApi, cam: createCamApi, motion: createMotionApi,
} as const

export async function deleteItem(row: ProjectRow, item: Item) {
  if (!canDeleteItem(item)) throw new Error('此项是项目目录，不能在这里删除。')
  if (item.kind === 'hmi') {
    await createHmiApi(row.id).deleteProject(item.id)
    forgetRecentProject(row.id, item.id)
  } else if (item.kind === 'design') {
    const design = (await listDesigns(row.id)).items.find(candidate => candidate.id === item.id)
    if (!design) throw new Error('3D 场景已不存在，请刷新后核对。')
    await deleteDesign(design, row.id)
  } else if (Object.hasOwn(itemApis, item.kind)) await itemApis[item.kind as keyof typeof itemApis](row.id).remove(item.id)
  else throw new Error('此项不能在这里删除。')
}

export function legacySimulationIds(id: string) {
  return hmiFetch<{ ids: string[] }>(workspacePath('/project-tree/simulations', id))
}

export function sourceItems(row: ProjectRow, directories: string[]) {
  const config = row.project?.config
  const result: Item[] = []
  const add = (component: string, directory: string, kind: ItemKind, name: string, detail: string) => {
    const exists = directories.includes(directory)
    if (!exists && !config?.components?.includes(component)) return
    result.push({ id: directory, kind, name, detail: exists ? detail : '项目配置已包含，未找到目录',
      location: directory + '/', directory, missing: !exists })
  }
  add('desktop_app', 'app', 'software', '桌面应用', config?.desktop_app?.stack || '应用源码与资料')
  add('web_app', 'web', 'software', 'Web 应用', config?.web_app?.stack || 'Web 源码与资料')
  add('script', 'scripts', 'script', '脚本工具', config?.script?.stack || '脚本与工具文件')
  add('docs_only', 'docs', 'docs', '项目文档', '需求、设计、决定与手册')
  if (row.project?.config?.components?.includes('plc')) add('plc', 'plc', 'docs', 'PLC 原厂程序', config?.plc ? plcSelection(config.plc) || '原厂文件与规范' : '原厂文件与规范')
  return result
}

export function useInventory(row: ProjectRow | undefined, only: boolean, version: number, visit: number) {
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(v => v + 1), [])
  const key = row && projectKey(row) + ':' + row.id + ':' + only
  const [result, setResult] = useState<{ key: string; items: Item[]; errors: string[]; pending: string[]; simulationError: string }>()
  useEffect(() => {
    if (!row || !key) return
    let live = true
    const errors: string[] = []
    const items: Item[] = []
    const pending: string[] = []
    let simulationError = ''
    let stationOrder: string[] = []
    let logic: SequenceSummary[] = []
    const root = workspaceDirectory(row)
    const list: Promise<void>[] = []
    const read = (fn: () => Promise<void>) => list.push(fn().catch(reason => { errors.push(String(reason)) }))
    if (!only && !row.projectOnly && row.available) {
      read(async () => {
        const screens = await createHmiApi(row.id).listProjects()
        for (const p of screens) items.push({ kind: 'hmi', id: p.id, name: p.name, location: '画面编辑器',
          detail: platformForProject(p.nativeSource, p.targetPlatform).editor + ' · ' + p.pages + ' 个画面' })
      })
      read(async () => {
        const { projects } = await createPlcProjectsApi(row.id).list()
        for (const p of projects) items.push({ kind: 'plc', id: p.id, name: p.name, location: 'PLC 编辑器',
          detail: [platformText[p.platform], p.cpu, p.points + ' 点'].filter(Boolean).join(' · ') })
      })
      function include(kind: EditorKind | 'design', data: { id: string; name: string }, detail: string) {
        items.push({ kind, id: data.id, name: data.name, detail, location: itemTypes[kind] })
      }
      read(async () => {
        for (const p of (await createPidApi(row.id).list()).loops) include('pid', p, 'Kp ' + p.kp + ' · Ti ' + p.ti + ' · Td ' + p.td)
      })
      read(async () => {
        for (const p of (await createTimingApi(row.id).list()).timings) include('timing', p, p.mechanisms + ' 个机构 · ' + p.actions + ' 个动作')
      })
      read(async () => {
        logic = (await createSequenceApi(row.id).list()).sequences
      })
      read(async () => {
        for (const p of (await createCamApi(row.id).list()).cams) include('cam', p, p.segments + ' 段 · ' + p.rpm + ' rpm')
      })
      read(async () => {
        for (const p of (await createMotionApi(row.id).list()).motions) include('motion', p, p.axes + ' 轴')
      })
      read(async () => {
        for (const p of (await listDesigns(row.id)).items) include('design', p, p.count + ' 个部件')
      })
      read(async () => {
        const { vsims, order = [] } = await createVSimApi(row.id).list().catch(reason => {
          simulationError = reason instanceof Error ? reason.message : String(reason)
          throw reason
        })
        stationOrder = order
        for (const s of vsims) items.push({
          kind: 'sim', id: s.id, name: s.name, detail: (s.sequenceName || noLogic) + (s.hasScene ? ' · 有 3D 场景' : ' · 未选 3D 场景'),
          location: row.id === 'local' ? '本机项目' : '项目目录',
          parts: { sequence: s.sequenceId, design: s.assemblyId ?? '' },
        })
        if (row.id !== 'local') {
          const { ids } = await legacySimulationIds(row.id)
          pending.push(...ids.filter(id => !vsims.some(item => item.id === id)))
        }
      })
    }
    if (root) read(async () => {
      const dir = await projectCall<{ entries: { kind: string; name: string }[] }>('BrowseWorkspace', root, '')
      items.push(...sourceItems(row, dir.entries.filter(x => x.kind === 'directory').map(x => x.name)))
    })
    void Promise.all(list).then(() => {
      const order = Object.keys(itemTypes)
      const used = new Set(items.map(item => item.parts?.sequence))
      const tables = new Set(logic.filter(p => isSignalTable(p, used.has(p.id))).map(p => p.id))
      for (const item of items) if (item.parts && tables.has(item.parts.sequence)) item.detail = item.detail.replace(/^.* · /, noLogic + ' · ')
      for (const p of logic) if (!tables.has(p.id)) items.push({ kind: 'sequence', id: p.id, name: p.name, location: itemTypes.sequence,
        plc: p.plcId ?? '', detail: (p.rules ? p.rules + ' 条常驻逻辑 · ' : '') + p.steps + ' 步 · ' + p.transitions + ' 个转移' })
      for (const item of items) if (item.kind === 'design' && !ownerOf(items, item)) item.detail += ' · 没有工站使用'
      if (live) setResult({ key, items: items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) ||
        (a.kind === 'sim' ? stationOrder.indexOf(a.id) - stationOrder.indexOf(b.id) : 0) ||
        a.name.localeCompare(b.name, 'zh-CN')), errors, pending, simulationError })
    })
    return () => { live = false }
  }, [key, row, only, version, visit, revision])
  const current = result?.key === key ? result : undefined
  return { items: current?.items ?? [], pending: current?.pending ?? [],
    errors: current?.errors ?? [], simulationError: current?.simulationError ?? '', loading: !current, refresh }
}
