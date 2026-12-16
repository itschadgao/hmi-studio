import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from './snapshot.ts'
import { KitButton } from './ui-kit/index.tsx'
import { hmiFetch, workspacePath } from './workbench/api/hmiApi.ts'
import type { Project } from './workbench/domain/model.ts'
import { getWorkbenchInternal, type HmiWorkbenchService } from './workbench/service.ts'

type DraftChange = { label: string; pageId?: string; controlId?: string }
type Draft = {
  proposalId: string
  baseRevision: number
  project: Project
  changes: DraftChange[]
}

export function createAgentReview(workbench: HmiWorkbenchService) {
  const internal = getWorkbenchInternal(workbench)
  const state = createSnapshotStore<{ draft: Draft | null; pending: boolean; error: string }>({ draft: null, pending: false, error: '' })
  const badge = createSnapshotStore(0)
  let scopeKey = ''
  let visible = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling: AbortController | undefined
  let disposed = false

  const scope = () => {
    const project = internal.getSnapshot()
    const workspaceId = workbench.getSnapshot().workspaceId
    return { workspaceId, projectId: project.workspaceView === 'editor' ? project.project?.id ?? '' : '' }
  }
  const keyOf = (target: ReturnType<typeof scope>) => target.projectId ? target.workspaceId + ':' + target.projectId : ''
  const route = (target: ReturnType<typeof scope>, action: string) =>
    workspacePath('/projects/' + target.projectId + '/ai-edit' + action, target.workspaceId)
  const set = (patch: Partial<ReturnType<typeof state.getSnapshot>>) => {
    const previous = state.getSnapshot()
    const next = { ...previous, ...patch }
    if (previous.draft === next.draft && previous.pending === next.pending && previous.error === next.error) return
    state.set(next)
    badge.set(next.draft ? 1 : 0)
  }
  const schedule = (delay = visible ? 2500 : 15000) => {
    clearTimeout(timer)
    if (scopeKey && !disposed) timer = setTimeout(() => void refresh(), delay)
  }
  async function refresh() {
    const target = scope()
    const key = keyOf(target)
    if (!key || polling || disposed || state.getSnapshot().pending) return
    const query = new AbortController()
    polling = query
    try {
      const response = await hmiFetch<{ draft: Draft | null }>(route(target, ''), 'GET', undefined, query.signal)
      if (query.signal.aborted || key !== scopeKey || disposed) return
      const current = state.getSnapshot().draft
      if (current?.proposalId !== response.draft?.proposalId) {
        workbench.discard(target)
        set({ draft: response.draft, error: '' })
      }
    } catch (error) {
      if (!query.signal.aborted && !disposed) set({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (polling === query) {
        polling = undefined
        schedule()
      }
    }
  }
  const stopPolling = () => {
    polling?.abort()
    polling = undefined
    clearTimeout(timer)
  }
  const unsubscribe = workbench.subscribe(() => {
    const next = keyOf(scope())
    if (next === scopeKey) return
    scopeKey = next
    stopPolling()
    set({ draft: null, pending: false, error: '' })
    schedule(0)
  })

  async function resolveDraft(apply: boolean) {
    const { draft, pending } = state.getSnapshot()
    const target = scope()
    const key = keyOf(target)
    if (!key || !draft || pending || (apply && (!workbench.canApply(target) || workbench.getSnapshot().revision !== draft.baseRevision))) return
    stopPolling()
    set({ pending: true, error: '' })
    try {
      const action = (apply ? '/apply' : '/draft') + '?proposalId=' + encodeURIComponent(draft.proposalId)
      const result = await hmiFetch<Project | null>(route(target, action), apply ? 'POST' : 'DELETE', apply ? {} : undefined)
      if (key !== scopeKey || disposed) return
      workbench.applied(target)
      if (apply && result) internal.controller.actions.receiveRemote(result)
      set({ draft: null })
      internal.getSnapshot().tell(apply ? 'Agent 草案已应用' : '已放弃 Agent 草案')
    } catch (error) {
      if (key === scopeKey && !disposed) set({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (key === scopeKey && !disposed) {
        set({ pending: false })
        schedule()
      }
    }
  }
  return {
    state, badge,
    visible(next: boolean) {
      visible = next
      schedule(next ? 0 : undefined)
    },
    refresh,
    resolveDraft,
    preview(change?: DraftChange) {
      const draft = state.getSnapshot().draft
      const target = scope()
      if (!draft || !target.projectId) return
      if (change?.pageId) workbench.locate(target, change.pageId, change.controlId)
      const current = workbench.getSnapshot()
      if (current.editor.key !== 'screen') workbench.openEditor('screen', current.pageId)
      workbench.preview(target, draft.project)
    },
    dispose() {
      disposed = true
      unsubscribe()
      stopPolling()
    },
  }
}

export function AgentDraftPanel({ review, workbench, openSetup }: {
  review: ReturnType<typeof createAgentReview>
  workbench: HmiWorkbenchService
  openSetup(): void
}) {
  const { draft, pending, error } = useSyncExternalStore(review.state.subscribe, review.state.getSnapshot)
  const context = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot)
  const stale = draft && draft.baseRevision !== context.revision
  const canApply = Boolean(draft && !stale && context.mode === 'edit'
    && workbench.canApply({ workspaceId: context.workspaceId, projectId: draft.project.id }))
  return <section className="agent-review">
    <header>
      <div><h2>Agent 草案</h2><span>{draft ? '基础修订 v' + draft.baseRevision : '本机 MCP'}</span></div>
      <KitButton onClick={openSetup}>接入设置</KitButton>
    </header>
    {error && <p className="desktop-error" role="alert">{error}</p>}
    {!draft ? <p>暂无待审草案。Agent 提交后可在这里预览并应用。</p> : <>
      {stale && <p role="alert">工程修订已更新，请让 Agent 读取最新工程后重新提交。</p>}
      {!stale && !canApply && <p>保存本地编辑并退出模拟后，即可应用草案。</p>}
      <ul aria-label="草案变更">
        {draft.changes.map((entry, index) => <li key={index}>
          <button type="button" onClick={() => review.preview(entry)}>{entry.label}</button>
        </li>)}
      </ul>
      <div className="agent-review-actions">
        <KitButton onClick={() => review.preview()}>预览</KitButton>
        <KitButton disabled={pending} onClick={() => void review.resolveDraft(false)}>放弃</KitButton>
        <KitButton className="desktop-primary" disabled={!canApply || pending} onClick={() => void review.resolveDraft(true)}>应用草案</KitButton>
      </div>
    </>}
  </section>
}
