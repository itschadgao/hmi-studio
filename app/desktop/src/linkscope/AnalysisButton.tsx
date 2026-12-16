import { lazy, Suspense, useState } from 'react'
import { useWorkspaceId } from '../WorkbenchContext.tsx'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import styles from './SignalAnalysis.module.css'

const SignalAnalysis = lazy(() => import('./SignalAnalysis.tsx'))

export function AnalysisButton({mode}: {mode:'pid'|'motion'}) {
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()
  const title = mode === 'pid' ? 'PID 信号分析' : '运动信号分析'
  return <>
    <KitButton className="desktop-button" onClick={() => setOpen(true)}>{title}</KitButton>
    {open && <Dialog open bare onOpenChange={setOpen} title={title}>
      <section className={styles.overlay}>
        <div className={styles.line}><strong>{title}</strong><KitButton className="desktop-button" onClick={() => setOpen(false)}>关闭</KitButton></div>
        <Suspense fallback={<p>正在读取项目采样…</p>}>
          <SignalAnalysis workspaceId={workspaceId} initial={mode}/>
        </Suspense>
      </section>
    </Dialog>}
  </>
}
