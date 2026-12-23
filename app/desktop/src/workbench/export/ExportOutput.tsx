import type { Job } from '../domain/model.ts'
import type { ExportTask } from './tracker.ts'
import styles from '../components/Workbench.module.css'

export interface OutputLabels {
  started: string; elapsed: string; logs: string; download: string; seconds: string
  connectionFailed?: string; retry?: string; saved?: string; reveal?: string
  status: Record<Job['status'], string>
}
export function ExportOutput({tasks, downloadUrl, labels, onRetry, onReveal}: {tasks: readonly ExportTask[]; downloadUrl: (job: Job) => string; labels: OutputLabels; onRetry?: (id: string) => void; onReveal?: (job: Job) => void}) {
  return <div className={styles.outputFeed}>{tasks.map(task => {
    const reveal = !!task.job.saved && !!onReveal
    const download = task.job.status === 'succeeded' && !!task.job.download
    return <article className={styles.outputTask} key={task.job.id}>
    <strong>{task.job.projectName} · {labels.status[task.job.status]}</strong>
    <div>{labels.started}: {new Date(task.startedAt).toLocaleString()} · {labels.elapsed}: {Math.max(0, Math.floor(((task.finishedAt ?? Date.now()) - task.startedAt) / 1000))} {labels.seconds}</div>
    {task.warnings?.map(warning => <div className={styles.outputWarning} role="note" key={warning}>{warning}</div>)}
    {task.connectionFailed && <div role="alert">{labels.connectionFailed}{onRetry && <button type="button" className={styles.btnSecondary} onClick={() => onRetry(task.job.id)}>{labels.retry}</button>}</div>}
    {task.job.error && <div role="alert">{task.job.error}</div>}
    {task.job.saved && <div className={styles.outputPath}>{labels.saved}：{task.job.saved}</div>}
    {task.job.savedError && <div className={styles.outputWarning} role="note">{task.job.savedError}</div>}
    {(reveal || download) && <div className={styles.outputActions}>
      {reveal && <button type="button" className={styles.btnSecondary} onClick={() => onReveal(task.job)}>{labels.reveal}</button>}
      {download && <a className={styles.btnSecondary} href={downloadUrl(task.job)} download>{labels.download}</a>}
    </div>}
    <details><summary>{labels.logs}</summary><pre>{task.logs.map(line => labels.status[line as Job['status']] ?? line).join('\n')}</pre>
      {task.job.validation && <pre>{JSON.stringify(task.job.validation, null, 2)}</pre>}
    </details>
  </article>})}</div>
}
