import { useEffect, useState } from 'react'
import { useWorkspaceId } from '../WorkbenchContext.tsx'
import { hmiFetch, workspacePath } from '../workbench/api/hmiApi.ts'
import { KitButton } from '../ui-kit/index.tsx'
import plc from '../plc/Plc.module.css'
import tools from './Tools.module.css'

type Kind = 'path' | 'axes' | 'marks' | 'tension'
type Row = { kind: 'line' | 'cw' | 'ccw'; x: string; y: string; r: string }
type Data = { fields: Record<string, string>; rows: Row[] }
type Stored = Data & { revision: string }

export function ProjectParameters({ kind, fields, rows = [], restore }: {
  kind: Kind; fields: Data['fields']; rows?: Row[]; restore(data: Data): void
}) {
  const workspaceId = useWorkspaceId('unassigned')
  const path = workspacePath('/plc/project-data/parameters/' + kind, workspaceId)
  const [snapshot, setSnapshot] = useState<{ path: string; data: Stored | null }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (workspaceId === 'unassigned') return
    const abort = new AbortController()
    setMessage('')
    setError('')
    void hmiFetch<Stored | null>(path, 'GET', undefined, abort.signal).then(data => {
      if (!abort.signal.aborted) setSnapshot({ path, data })
    }).catch(reason => { if (!abort.signal.aborted) setError(String(reason)) })
    return () => abort.abort()
  }, [path, workspaceId])
  if (workspaceId === 'unassigned') return null
  const current = snapshot?.path === path ? snapshot : undefined
  async function run(save: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const data = save
        ? await hmiFetch<Stored>(path, 'POST', { fields, rows, revision: current?.data?.revision ?? null })
        : await hmiFetch<Stored | null>(path)
      if (!data) throw new Error('当前项目没有保存过这组参数。')
      if (!save) {
        if (!Object.keys(fields).every(k => typeof data.fields[k] === 'string')) throw new Error('参数文件不完整，请核对软件版本。')
        restore(data)
      }
      setSnapshot({ path, data })
      setMessage(save ? '项目参数已保存' : '已载入项目参数')
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(false) }
  }
  return <div className={tools.codeTools}>
    <KitButton className={plc.button} disabled={busy || !current} onClick={() => void run(true)}>保存项目参数</KitButton>
    <KitButton className={plc.button} disabled={busy || (!current?.data && !error)} onClick={() => void run(false)}>载入项目参数</KitButton>
    {error ? <span role="alert" className={plc.error}>{error}</span> : <span className={tools.hint} aria-live="polite">{message}</span>}
  </div>
}
