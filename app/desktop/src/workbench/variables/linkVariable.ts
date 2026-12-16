import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useWorkspaceId } from '../../WorkbenchContext.tsx'
import { compatible, reference, type Target, type Variable as ProjectVariable } from '../../projectVariables/model.ts'
import { VariableContext } from '../../projectVariables/useVariables.ts'
import type { VariableStore } from '../../projectVariables/store.ts'
import { uid, type Project, type Variable } from '../domain/model.ts'
import { VARIABLE_LIMIT } from '../domain/plcPoints.ts'

type Assign = (draft: Project, name: string) => void
export interface ProjectVariableChoices {
  /** Screen variable name and project variable name, for the ones already linked to this screen. */
  readonly linked: readonly (readonly [string, string])[]
  /** Project variables this screen does not have yet. */
  readonly available: readonly { id: string; name: string; type: Variable['type'] }[]
  readonly busy: boolean
  readonly message: string
  readonly link: (id: string, assign: Assign) => Promise<void>
}
/** The part of the HMI editor that linking needs. */
export interface ScreenEditor {
  readonly project: Readonly<Project> | null
  readonly importedNative: boolean
  readonly mutateProject: (updater: (draft: Project) => void, options?: { recordHistory?: boolean }) => void
  readonly saveNow: () => Promise<boolean>
}

const PREFIX = 'project-variable:'
const screenType = (variable: Pick<ProjectVariable, 'type'>): Variable['type'] => variable.type === 'bool' ? 'switch' : 'number'
const owned = (target: Target | null | undefined, projectId: string) => target?.kind === 'hmi' && target.owner === projectId

/** Turn a free-form project variable name into one every HMI platform accepts. */
export function screenName(name: string, taken: ReadonlySet<string>): string {
  let base = name.trim()
  if (/[^A-Za-z0-9_一-鿿]/.test(base)) base = base.replace(/[^A-Za-z0-9_一-鿿]+/g, '_').replace(/^_+|_+$/g, '')
  if (/^[0-9]/.test(base)) base = '_' + base
  base = base.slice(0, 32) || '变量'
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '_' + n
    const candidate = base.slice(0, 32 - suffix.length) + suffix
    if (!taken.has(candidate)) return candidate
  }
}

/** Add a project variable to the screen project, then link the two in the variable centre. Returns what went wrong, or ''. */
export async function linkProjectVariable(store: VariableStore, editor: () => ScreenEditor, id: string, assign: Assign): Promise<string> {
  const projectId = editor().project?.id
  const before = store.snapshot()
  if (!projectId) return ''
  if (before.share || before.sharing) return '请先停止变量共享，再关联新变量。'
  if (before.line || before.loop) return '请先停止产线仿真或隔离联调，再关联新变量。'
  if (before.history) return '请先退出历史回放，再关联新变量。'
  if (!await store.actions.refresh()) return store.snapshot().error || '变量中心正忙，请稍后重试。'
  const { variables, targets } = store.snapshot()
  const item = variables.find(variable => variable.id === id)
  const project = editor().project
  if (!item || project?.id !== projectId) return '变量已变化，请重新选择。'

  const type = screenType(item)
  const used = new Set(variables.flatMap(variable => variable.targets.map(ref => ref.id)))
  const taken = new Set(targets.filter(target => owned(target, projectId) && used.has(target.id)).map(target => target.ref))
  const plain = screenName(item.name, new Set())
  // An unclaimed screen variable with the same name and type is the one the person means.
  const existing = project.variables.find(variable => variable.name === plain && variable.type === type && !taken.has(variable.id))
  if (!existing && project.variables.length >= VARIABLE_LIMIT) return `画面变量已达到 ${VARIABLE_LIMIT} 个，无法继续添加。`
  const variableId = existing?.id ?? uid()
  const name = existing?.name ?? screenName(item.name, new Set(project.variables.map(variable => variable.name)))
  // A single PLC point carries its address over, so the exported screen can talk to the controller.
  const points = item.targets.flatMap(ref => targets.filter(target => target.kind === 'io' && target.id === ref.id && target.stamp === ref.stamp))
  const point = points.length === 1 && points[0]!.address.trim().length <= 32 ? points[0] : undefined
  editor().mutateProject(draft => {
    if (!existing) {
      draft.variables.push({
        id: variableId, name, type, initial: Number(item.manual), note: '来自变量中心',
        ...(point ? { address: point.address.trim(), plcType: point.nativeType.slice(0, 16) } : {}),
      })
      if (point && !draft.plcProjects?.includes(point.owner)) draft.plcProjects = [...(draft.plcProjects ?? []), point.owner]
    }
    assign(draft, name)
  }, { recordHistory: true })

  const retry = '控件已绑定，但还没有与变量中心关联。'
  if (!await editor().saveNow()) return retry + '请先处理画面的保存问题，再重新选择。'
  if (!await store.actions.refresh()) return retry + (store.snapshot().error || '请稍后重新选择。')
  const latest = store.snapshot()
  const target = latest.targets.find(candidate => owned(candidate, projectId) && candidate.ref === variableId)
  const current = latest.variables.find(variable => variable.id === id)
  if (!target || !current || !compatible(current, target)) return retry + '变量已变化，请核对后重新选择。'
  const live = new Set(latest.targets.map(candidate => candidate.id))
  const next = latest.variables.map(variable => variable.id === id ? {
    ...variable,
    // Undo or deletion on the screen can leave a reference to a variable that is gone.
    targets: [...variable.targets.filter(ref => ref.id !== target.id && (live.has(ref.id) || !owned(ref.last, projectId))), reference(target)],
  } : variable)
  if (!await store.actions.save(next, latest.routes, latest.revision)) return retry + store.snapshot().error
  return ''
}

const noSubscription = () => () => {}
const noState = () => null

export function useProjectVariableChoices(workspaceId: string, editor: ScreenEditor): ProjectVariableChoices | null {
  const active = useWorkspaceId('unassigned')
  const owner = useContext(VariableContext)
  const store = owner && owner.workspaceId === workspaceId && active === workspaceId && workspaceId !== 'unassigned' ? owner : null
  // Sampling republishes the store many times a second; only definitions matter here.
  const read = useMemo(() => {
    let prev: Pick<ReturnType<VariableStore['snapshot']>, 'variables' | 'targets'> | null = null
    return () => {
      if (!store) return null
      const { variables, targets } = store.snapshot()
      if (!prev || prev.variables !== variables || prev.targets !== targets) prev = { variables, targets }
      return prev
    }
  }, [store])
  const state = useSyncExternalStore(store?.subscribe ?? noSubscription, store ? read : noState)
  useEffect(() => { store?.ensure() }, [store])
  const latest = useRef(editor)
  latest.current = editor
  const [progress, setProgress] = useState({ project: '', busy: false, message: '' })
  const { project, importedNative } = editor
  const lists = useMemo(() => {
    const linked: [string, string][] = []
    const available: { id: string; name: string; type: Variable['type'] }[] = []
    if (!state || !project) return { linked, available }
    const targets = new Map(state.targets.map(target => [target.id, target]))
    const names = new Map(project.variables.map(variable => [variable.id, variable.name]))
    for (const variable of state.variables) {
      const own = variable.targets.flatMap(ref => {
        const target = targets.get(ref.id) ?? ref.last
        const name = target && owned(target, project.id) ? names.get(target.ref) : undefined
        return name === undefined ? [] : [name]
      })
      for (const name of own) linked.push([name, variable.name])
      // An imported vendor project only accepts variables that already exist in its source.
      if (!own.length && !importedNative) available.push({ id: PREFIX + variable.id, name: variable.name, type: screenType(variable) })
    }
    return { linked, available }
  }, [state, project, importedNative])
  if (!store || !project) return null
  const mine = progress.project === project.id
  return {
    ...lists, busy: mine && progress.busy, message: mine ? progress.message : '',
    async link(id, assign) {
      setProgress({ project: project.id, busy: true, message: '' })
      let message: string
      try { message = await linkProjectVariable(store, () => latest.current, id.slice(PREFIX.length), assign) }
      catch (error) { message = error instanceof Error ? error.message : String(error) }
      setProgress({ project: project.id, busy: false, message })
    },
  }
}
