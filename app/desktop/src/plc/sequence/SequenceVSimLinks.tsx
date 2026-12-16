import { useProjectApi } from '../../WorkbenchContext.tsx'
import { useEffect, useState } from 'react'
import { Dialog, KitButton } from '../../ui-kit/index.tsx'
import { IconPlusOutlineRegular } from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { createVSimApi, type VSimReference } from '../vsim/vsimApi.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './Sequence.module.css'

const verdicts = { passed: '通过', issues: '发现问题', not_run: '未运行' }
const updated = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

function useReferences(sequenceId: string) {
  const vsimApi = useProjectApi(createVSimApi)
  const [rows, setRows] = useState<VSimReference[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    setRows(null); setError('')
    void vsimApi.references(sequenceId, request.signal).then(({ vsims }) => {
      if (!request.signal.aborted) setRows(vsims)
    }, reason => {
      if (!request.signal.aborted) setError(errorText(reason))
    })
    return () => request.abort()
  }, [sequenceId, attempt])
  return { rows, error, retry: () => setAttempt(value => value + 1) }
}

export function SequenceVSimLinks({ sequenceId, locked, open, create }: {
  sequenceId: string; locked: boolean; open(id: string): void; create(): void
}) {
  const { rows, error, retry } = useReferences(sequenceId)
  return <>
    <div className={plc.toolbar}>
      <KitButton className={plc.button} disabled={locked} onClick={create}>
        <IconPlusOutlineRegular size={14} />新建虚拟调试
      </KitButton>
    </div>
    {error ? <div><p className={plc.error} role="alert">读取引用失败。{error}</p>
      <KitButton className={plc.button} onClick={retry}>重试</KitButton></div>
      : rows === null ? <p className={cam.hint} role="status">正在读取引用…</p>
        : !rows.length ? <p className={cam.hint}>还没有虚拟调试引用此步序。</p>
          : <ul className={styles.references} aria-label="引用此步序的虚拟调试">
            {rows.map(row => <li key={row.id}>
              <button type="button" className={styles.reference} onClick={() => open(row.id)}>
                <strong title={row.name}>{row.name}</strong>
                <span>更新于 <time dateTime={row.updatedAt}>{updated.format(new Date(row.updatedAt))}</time></span>
                <span className={styles.referenceVerdict} data-verdict={row.reportVerdict}>{verdicts[row.reportVerdict]}</span>
              </button>
            </li>)}
          </ul>}
  </>
}

export function DeleteSequenceDialog({ sequenceId, name, locked, remove, close }: {
  sequenceId: string; name: string; locked: boolean; remove(): Promise<void>; close(): void
}) {
  const { rows, error, retry } = useReferences(sequenceId)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const confirm = async () => {
    if (busy || locked || !rows) return
    setBusy(true); setFailure('')
    try { await remove() } catch (reason) { setFailure(errorText(reason)) }
    finally { setBusy(false) }
  }
  return <Dialog open title={`删除“${name}”？`} hideActions onOpenChange={open => { if (!open && !busy) close() }}>
    {error ? <p className={plc.error} role="alert">读取引用失败。{error}</p>
      : rows === null ? <p role="status">正在检查虚拟调试引用…</p>
        : rows.length > 0 && <>
          <p>有 {rows.length} 份虚拟调试引用此步序，删除后它们将无法运行。</p>
          <ul className={styles.deleteReferences}>{rows.slice(0, 5).map(row => <li key={row.id}>{row.name}</li>)}</ul>
        </>}
    <p>步序文件会移到数据目录 plc\sequences 下的回收文件夹（.trash）。</p>
    {failure && <p className={plc.error} role="alert">{failure}</p>}
    <footer>
      <KitButton disabled={busy} onClick={close}>取消</KitButton>
      {error ? <KitButton onClick={retry}>重试</KitButton>
        : <KitButton className={styles.deleteAction} disabled={busy || locked || rows === null} onClick={() => void confirm()}>
          {busy ? '正在删除…' : '删除'}
        </KitButton>}
    </footer>
  </Dialog>
}
