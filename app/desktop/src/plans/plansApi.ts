import { hmiFetch, workspacePath } from '../workbench/api/hmiApi.ts'

/** Storyboard plans an engineer confirms before programming (hmi/backend/implementation_plans.py). */
export type PlanStatus = 'waiting' | 'ready' | 'confirmed' | 'changed'
export interface Aspect { text: string; signals: string[] }
export interface Beat {
  id: string; name: string; station: string; see: Aspect; act: Aspect; done: Aspect; fault: Aspect; blocks: string[]; note: string
}
export interface Station { id: string; name: string; type: 'sensor' | 'actuator' | 'station' | 'exit'; at: number }
export interface Layout { kind: 'line' | 'cell' | 'none'; length: number; speed: number; part: string; stations: Station[] }
export interface Decision {
  id: string; question: string; why: string; beats: string[]
  options: { id: string; label: string; detail: string; recommended: boolean }[]
}
export interface PlanContent {
  name: string; summary: string; facts: { label: string; value: string }[]; layout: Layout; beats: Beat[]; decisions: Decision[]
}
export interface Answer { option: string; text: string }
export interface SignalMatch {
  name: string; beats: string[]; found: boolean; kind: '' | 'io' | 'seq' | 'hmi' | 'variable'
  owner: string; scope: string; address: string; detail: string
}
export interface PlanChange { kind: 'overview' | 'beat' | 'decision'; id: string; name: string; change: 'added' | 'changed' | 'removed' }
export interface PlanView {
  id: string; updated_at: string; plan: PlanContent; answers: Record<string, Answer>; notes: Record<string, { text: string; at: string }>
  status: PlanStatus; open: string[]; changes: PlanChange[]; approved_at: string
  signals: { items: SignalMatch[]; points: number }
}
export interface PlanRow { id: string; name: string; status: PlanStatus | 'error'; beats: number; open: number; updated_at: string }

export function createPlansApi(workspaceId: string) {
  const at = (tail = '') => workspacePath('/plc/implementation-plans' + tail, workspaceId)
  return {
    list: (signal?: AbortSignal) => hmiFetch<{ plans: PlanRow[] }>(at(), 'GET', undefined, signal).then(result => result.plans),
    read: (id: string, signal?: AbortSignal) => hmiFetch<PlanView>(at('/' + id), 'GET', undefined, signal),
    answer: (id: string, base: string, decision: string, answer: Answer | null) =>
      hmiFetch<PlanView>(at(`/${id}/answer`), 'POST', { base, decision, answer }),
    note: (id: string, base: string, beat: string, text: string) =>
      hmiFetch<PlanView>(at(`/${id}/note`), 'POST', { base, beat, text }),
    approve: (id: string, base: string) => hmiFetch<PlanView>(at(`/${id}/approve`), 'POST', { base }),
    remove: (id: string) => hmiFetch<unknown>(at('/' + id), 'DELETE'),
  }
}

export const statusText: Record<PlanStatus | 'error', string> = {
  waiting: '待你处理', ready: '待确认', confirmed: '已确认', changed: '改动待确认', error: '无法读取',
}

/** Where a beat happens, with the time the part needs to get there when the line speed is known. */
export function placeOf(beat: Beat, layout: Layout): string {
  const station = layout.stations.find(item => item.id === beat.station)
  if (!station) return '整机'
  if (layout.kind !== 'line') return station.name
  const time = arrival(station.at, layout)
  return `${station.at.toLocaleString('zh-CN')} mm${time ? ' · ' + time : ''}`
}
export const arrival = (at: number, layout: Layout) => layout.speed > 0 ? (at / layout.speed).toFixed(1) + ' s' : ''

export function answerText(decision: Decision, answer: Answer | undefined): string {
  if (!answer) return ''
  return [decision.options.find(option => option.id === answer.option)?.label, answer.text].filter(Boolean).join('。')
}

/** What the engineer sends to an agent next. The agent reads the rest of the plan through MCP. */
export function agentPrompt(workspaceId: string, view?: PlanView): string {
  const where = `HMI Studio 项目（workspace_id ${workspaceId}）`
  if (!view) {
    return `请为 ${where} 编写实施方案。先读取工程资料、点表和设备，再用 hmi_save_plan 按动作节拍提交，拿不准的地方列成 decisions。提交后等我在「实施方案」中确认，先不要编程。`
  }
  const plan = `${where} 的实施方案「${view.plan.name}」（plan ${view.id}）`
  return view.status === 'confirmed' ? `${plan}已确认。请用 hmi_get_plan 读取节拍和 answers，按方案开始编程。`
    : `请用 hmi_get_plan 读取${plan}，按我的 answers 和 notes 修改后用 hmi_save_plan 保存。先不要编程。`
}
