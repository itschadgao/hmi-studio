import { useEffect, useState } from 'react'
import { createAssistantApi, type Review, type Step } from './assistantApi.ts'
import type { Management } from './ProjectManagement.tsx'
import { KitButton } from './ui-kit/index.tsx'
import styles from './NextSteps.module.css'

const visibleSteps = 3
const skipKey = (workspaceId: string) => 'hmi-studio:next-skip:' + workspaceId

function readSkipped(workspaceId: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(skipKey(workspaceId)) ?? '[]')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
  } catch { return [] }
}

/** Missing project kinds are suggested only when the project definition asks for them. */
export function relevantSteps(steps: readonly Step[], components: readonly string[] | undefined): Step[] {
  return steps.filter(step => !step.component || !!components?.includes(step.component))
}

const actionLabel: Record<Step['action'], string> = {
  create: '新建', open: '打开工程', review: '查看检查结果', simulation: '打开虚拟调试',
}

/** Overview card: what to do next, derived from saved project content only. */
export function NextSteps({ hub, workspaceId }: { hub: Management; workspaceId: string }) {
  const [review, setReview] = useState<Review>()
  const [failed, setFailed] = useState(false)
  const [skipped, setSkipped] = useState(() => readSkipped(workspaceId))
  useEffect(() => {
    const abort = new AbortController()
    setFailed(false)
    void createAssistantApi(workspaceId).read(abort.signal).then(result => {
      if (!abort.signal.aborted) setReview(result)
    }).catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [workspaceId, hub.refreshKey, hub.visit])

  function skip(next: string[]) {
    setSkipped(next)
    try { localStorage.setItem(skipKey(workspaceId), JSON.stringify(next)) } catch { /* preference only */ }
  }
  function run(step: Step) {
    if (step.action === 'open' && step.target) hub.openFinding(workspaceId, step.target)
    else if (step.action === 'review') hub.setPage('assistant')
    else if (step.action === 'simulation') hub.setPage('simulation')
  }

  if (failed) return <p className={styles.note} role="status">暂时无法读取下一步建议，可稍后刷新。</p>
  if (!review) return null
  const steps = relevantSteps(review.steps ?? [], hub.project?.config?.components)
  const open = steps.filter(step => !skipped.includes(step.id))
  const hidden = steps.length - open.length
  return <section className={styles.card} aria-label="下一步">
    <header>
      <h4>下一步</h4>
      {hidden > 0 && <button type="button" className={styles.link} onClick={() => skip([])}>显示已忽略的 {hidden} 项</button>}
    </header>
    {open.length ? <ol>{open.slice(0, visibleSteps).map((step, index) => <li key={step.id} data-first={index === 0 || undefined}>
      <div><strong>{step.title}</strong><p>{step.detail}</p></div>
      <div className={styles.actions}>
        {step.id !== 'errors' && step.id !== 'start' && <button type="button" className={styles.link}
          aria-label={'忽略 ' + step.title} onClick={() => skip([...skipped, step.id])}>忽略</button>}
        {step.action === 'create' ? <>
          {step.component !== 'hmi' && <KitButton className={'desktop-button' + (index ? '' : ' desktop-primary')} disabled={hub.busy}
            onClick={() => hub.create('plc')}>新建 PLC 工程</KitButton>}
          {step.component !== 'plc' && <KitButton className={'desktop-button' + (index || !step.component ? '' : ' desktop-primary')} disabled={hub.busy}
            onClick={() => hub.create('hmi')}>新建画面工程</KitButton>}
        </> : <KitButton className={'desktop-button' + (index ? '' : ' desktop-primary')} disabled={hub.busy}
          onClick={() => run(step)}>{actionLabel[step.action]}</KitButton>}
      </div>
    </li>)}</ol> : <p className={styles.note}>已保存的内容没有待办事项。现场测试和原厂编译仍需另行核对。</p>}
    {open.length > visibleSteps && <p className={styles.note}>完成后再显示其余 {open.length - visibleSteps} 项。</p>}
  </section>
}
