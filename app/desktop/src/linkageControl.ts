import type { LineStore } from './line/controller.ts'
import { lineReport } from './line/diagnostics.ts'
import { pathFor, runningPlan, warningsFor, type LineControl, type LineDoc } from './line/types.ts'
import { createVSimApi } from './plc/vsim/vsimApi.ts'
import type { VariableStore } from './projectVariables/store.ts'
import { ApiError, hmiFetch } from './workbench/api/hmiApi.ts'

const path = '/workbench-context/linkage'
const hideCode = (text: string) => text.replace(/LS[234]-[a-f0-9]{32}/gi, '[已隐藏]').slice(0, 600)
const valueLimit = 200

export type LinkageCommand = {
  id: string; op: 'status' | 'share' | 'unshare' | 'start_line' | 'stop_line' | 'control' | 'save_report' | 'apply_scene'; workspaceId: string
  vsimId?: string | null; assemblyId?: string | null
  variableIds?: string[] | null; pair: boolean; values: boolean; control: LineControl | null; expiresAt: number
}

// The grant is stored by the kernel. Only the settings page of this window can change it.
let allowed: boolean | undefined
const observers = new Set<() => void>()
function setAllowed(next: boolean) {
  if (next === allowed) return
  allowed = next
  observers.forEach(fn => fn())
}
export const linkageAccess = {
  snapshot: () => allowed,
  subscribe(fn: () => void) { observers.add(fn); return () => { observers.delete(fn) } },
  async load() { setAllowed((await hmiFetch<{ allowed: boolean }>(path + '/access')).allowed) },
  async save(next: boolean) { setAllowed((await hmiFetch<{ allowed: boolean }>(path + '/access', 'PUT', { allowed: next })).allowed) },
}

export function createLinkage(vars: VariableStore, line: LineStore, hasDraft: () => boolean = () => false,
  request: typeof hmiFetch = hmiFetch, hooks: { lineStarted?(): void; sceneApplied?(vsimId: string): void } = {}) {
  // Withdrawing the grant ends what an agent started and leaves the operator's own sessions alone.
  let sharedCode = '', startedPlan: object | null = null
  const failed = (message: string): never => { throw Error(message) }

  // Another client may have changed the saved definitions since this window read them.
  async function prepare() {
    const view = vars.snapshot()
    if (view.history) failed('窗口正在回放历史片段，请先退出回放。')
    if (view.loop) failed('窗口正在进行隔离闭环联调，请先结束。')
    if (view.busy || view.sharing) failed('项目变量正在处理其他操作，请稍后重试。')
    if (!view.share && !view.line && !await vars.actions.refresh()) failed(vars.snapshot().error || '项目变量读取失败。')
  }

  async function status(values = false) {
    const view = vars.snapshot(), run = line.snapshot(), live = run.live
    const missingSteps: string[] = []
    if (!view.share) missingSteps.push('调用 hmi_share_variables 共享变量并连接 LinkScope。')
    else if (view.share.status !== 'connected') missingSteps.push('LinkScope 尚未连接。请打开 LinkScope 后再次调用 hmi_share_variables。')
    if (!run.active) missingSteps.push('调用 hmi_start_line 启动仿真，单个工站传 station_id。')
    const shown = values ? view.variables.filter(v => view.share?.ids.includes(v.id) || live?.values[v.id]) : []
    return {
      workspaceId: vars.workspaceId, missingSteps, variableCount: view.variables.length, error: hideCode(run.error || view.error),
      share: view.share ? { status: view.share.status, count: view.share.ids.length, syncs: view.share.syncs } : null,
      line: {
        active: run.active, paused: !!live?.paused, reason: live?.reason ?? '', ticks: live?.ticks ?? 0, timeMs: live?.timeMs ?? 0,
        issues: live?.issues ?? [], forces: live?.forces ?? {}, faults: live?.faults ?? {}, breakpoint: live?.breakpoint ?? null,
        stations: (live?.stations ?? []).map(({ id, cycles, issues }) => {
          const config = run.models.find(m => m.config.id === id)?.config
          return { id, name: config?.name ?? '', cycles, issues,
            availableFaults: (config?.faults ?? []).map(f => ({ id: f.id, name: f.name })) }
        }),
        recentEvents: (live?.events ?? []).slice(-10),
      },
      ...(values ? {
        values: shown.slice(0, valueLimit).map(v => {
          const point = view.currentFrame?.values[v.id]
          return { id: v.id, name: v.name, value: point?.value ?? null, quality: point?.q ?? 'bad' }
        }),
        valuesTruncated: shown.length > valueLimit,
      } : {}),
    }
  }

  async function share(ids: string[] | null | undefined, pair: boolean) {
    if (!vars.snapshot().share) {
      await prepare()
      const { variables } = vars.snapshot()
      if (!variables.length) failed('项目还没有变量，请先用 hmi_save_project_variables 创建。')
      if (!await vars.actions.startShare(ids ?? variables.map(v => v.id))) failed(vars.snapshot().error || '变量共享未能开始。')
      sharedCode = vars.snapshot().share?.code ?? ''
    } else if (ids) {
      const current = new Set(vars.snapshot().share!.ids)
      if (ids.some(id => !current.has(id))) failed('已有共享不包含所选的部分变量。请先调用 hmi_stop_sharing，再重新共享。')
    }
    if (pair) {
      try { await vars.actions.pairLinkScope() }
      catch (error) { failed('变量已共享，但尚未连接 LinkScope。' + (error instanceof Error ? error.message : '')) }
    }
  }

  async function startLine(station = '') {
    if (line.snapshot().active) {
      const running = line.snapshot().plan?.stations ?? []
      if (!station || running.length === 1 && running[0]!.vsimId === station) return
      failed('另一个仿真正在运行，请先调用 hmi_stop_line。')
    }
    if (line.snapshot().busy) failed('整线仿真正在处理其他操作，请稍后重试。')
    if (hasDraft()) failed('窗口中有未保存的修改，请用户保存或放弃后再启动。')
    await prepare()
    const doc = await request<LineDoc>(pathFor(vars.workspaceId))
    if (!doc.plan) failed('项目还没有整线配置，请先用 hmi_save_line_plan 保存。')
    const { stations } = runningPlan(doc.plan!, station)
    if (!stations.length) failed(station ? '该工站还没有外部程序绑定，请先用 hmi_save_line_plan 保存。' : '没有参加整线的工位，请用 station_id 指定要运行的工站。')
    const warnings = warningsFor(doc, stations.map(row => row.vsimId))
    if (warnings.length) failed('整线绑定需要核对：' + warnings.slice(0, 4).join('；'))
    if (!await line.actions.start(doc, station)) failed(line.snapshot().error || '整线仿真未能启动。')
    startedPlan = line.snapshot().plan
    hooks.lineStarted?.()
  }

  async function run(command: LinkageCommand) {
    if (command.workspaceId !== vars.workspaceId) failed('窗口当前不在目标项目，请先用 hmi_navigate_workbench 打开。')
    if (command.op === 'share') await share(command.variableIds, command.pair)
    else if (command.op === 'unshare') {
      if (!await vars.actions.stopShare()) failed(vars.snapshot().error || '变量共享正在处理其他操作，请稍后重试。')
    } else if (command.op === 'start_line') await startLine(command.vsimId ?? '')
    else if (command.op === 'stop_line') {
      if (line.snapshot().busy) failed('整线仿真正在处理其他操作，请稍后重试。')
      await line.actions.stop()
      if (line.snapshot().error) failed(line.snapshot().error)
    } else if (command.op === 'control') {
      if (!line.snapshot().active) failed('整线仿真未运行，请先调用 hmi_start_line。')
      const { control } = command
      const target = control?.op === 'force' ? control.id : control?.op === 'breakpoint' ? control.point?.id : undefined
      if (target && !line.snapshot().live?.values[target]) {
        failed('该变量未绑定到整线仿真，不能强制或设断点。需要改变它的值时，请用 LinkScope 的 hmiWrite 写入。')
      }
      if (!control || !await line.actions.control(control)) failed(line.snapshot().error || '整线仿真正在处理其他操作，请稍后重试。')
    } else if (command.op === 'apply_scene') {
      const { vsimId, assemblyId } = command
      if (!vsimId || !assemblyId) return failed('缺少工站或装配编号。')
      if (line.snapshot().active || line.snapshot().busy) failed('整线仿真正在运行，请先调用 hmi_stop_line。')
      if (hasDraft()) failed('窗口中有未保存的修改，请用户保存或放弃后再使用装配。')
      // The model exporter is large, so it is loaded on demand.
      const { applyDesign, appliedText } = await import('./plc/vsim/assembly/apply.ts')
      const vsim = await createVSimApi(vars.workspaceId).get(vsimId)
      const { config, ...result } = await applyDesign(vars.workspaceId, assemblyId, vsim)
      hooks.sceneApplied?.(vsimId)
      return { ...await status(command.values), scene: { vsimId, assemblyId, bindings: config.scene.bindings.length, ...result, message: appliedText(result) } }
    } else if (command.op === 'save_report') {
      const { live, plan, models, error } = line.snapshot()
      if (!live || !plan) return failed('没有可保存的仿真数据，请先调用 hmi_start_line。')
      const { id, name, passed } = await request<{ id: string; name: string; passed: boolean }>(
        pathFor(vars.workspaceId, '/reports'), 'POST', lineReport(live, models, plan, error))
      return { ...await status(command.values), report: { id, name, passed } }
    }
    return status(command.values)
  }

  async function revoke() {
    const run = line.snapshot()
    if (startedPlan && run.active && run.plan === startedPlan) await line.actions.stop()
    if (sharedCode && vars.snapshot().share?.code === sharedCode) await vars.actions.stopShare()
    startedPlan = null
    sharedCode = ''
  }
  const startedByAgent = () => !!startedPlan && line.snapshot().plan === startedPlan
  return { run, revoke, startedByAgent }
}

export function listenForLinkage(windowId: string, run: (command: LinkageCommand) => Promise<object>) {
  let active: AbortController | undefined
  let retry: number | undefined
  let stopped = false
  const claim = async () => {
    active = new AbortController()
    const { signal } = active
    const start = Date.now()
    let delay = 0
    try {
      const { command } = await hmiFetch<{ command: LinkageCommand | null }>(path + '/claim', 'POST', { window: windowId },
        AbortSignal.any([signal, AbortSignal.timeout(25000)]))
      if (command && !signal.aborted) {
        let reply: { ok: boolean; message?: string; result?: object }
        try { reply = { ok: true, result: await run(command) } }
        catch (error) { reply = { ok: false, message: hideCode(error instanceof Error ? error.message : '联动操作未完成。') } }
        await hmiFetch(`${path}/${command.id}/complete`, 'POST', { window: windowId, ...reply }, AbortSignal.timeout(5000))
      } else if (Date.now() - start < 1000) delay = 1000
    } catch (error) {
      delay = error instanceof ApiError && error.status === 403 ? 15000 : 3000
    } finally {
      if (!stopped) retry = window.setTimeout(claim, delay)
    }
  }
  const stop = () => {
    stopped = true
    window.clearTimeout(retry)
    active?.abort()
    window.removeEventListener('pagehide', stop)
  }
  window.addEventListener('pagehide', stop)
  void claim()
  return stop
}
