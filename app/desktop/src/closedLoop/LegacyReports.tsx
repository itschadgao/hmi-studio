import { useEffect, useState } from 'react'
import { hmiFetch } from '../workbench/api/hmiApi.ts'
import { apiPath, type Directory, type Result } from './types.ts'
import styles from './ClosedLoop.module.css'

type Report = Result & { detail: string; workspaceId: string }

export default function LegacyReports({ workspaceId, refresh }: { workspaceId: string; refresh: number }) {
  const [reports, setReports] = useState<Result[]>([])
  const [selected, setSelected] = useState<Report | null>(null)
  const [reportId, setReportId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const ac = new AbortController()
    setReports([]); setSelected(null); setReportId(''); setError('')
    void hmiFetch<Directory>(apiPath(workspaceId), 'GET', undefined, ac.signal).then(data => {
      if (data.workspaceId !== workspaceId) throw Error('报告不属于当前项目。')
      if (!ac.signal.aborted) {
        setReports(data.reports)
        setError(data.warnings.filter(warning => warning.startsWith('报告')).join('；'))
      }
    }).catch(reason => { if (!ac.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => ac.abort()
  }, [workspaceId, refresh])
  useEffect(() => {
    if (!reportId) return
    const ac = new AbortController()
    setSelected(null); setError('')
    void hmiFetch<Report>(apiPath(workspaceId, '/reports/' + reportId), 'GET', undefined, ac.signal).then(data => {
      if (data.id !== reportId || data.workspaceId !== workspaceId) throw Error('报告不属于当前项目。')
      if (!ac.signal.aborted) setSelected(data)
    }).catch(reason => { if (!ac.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => ac.abort()
  }, [workspaceId, reportId])
  if (!reports.length && !error) return null
  return <details>
    <summary>历史联调报告{reports.length ? ' · ' + reports.length : ''}</summary>
    {error && <p role="alert">无法读取历史报告：{error}</p>}
    {!!reports.length && <div className={styles.reports}>
      <div className={styles.entries}>{reports.map(report => <button type="button" key={report.id}
        aria-pressed={selected?.id === report.id} onClick={() => setReportId(report.id)}>{report.name}</button>)}</div>
      <article>{selected ? <><strong>{selected.name}</strong>
        <p>{selected.passed ? '通过' : '需复核'} · {selected.cycles} 次往返 · {selected.elapsedMs / 1000} s</p>
        <pre>{selected.detail}</pre></> : <p>选择报告查看详情。</p>}</article>
    </div>}
  </details>
}
