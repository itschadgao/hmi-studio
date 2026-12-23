import { useEffect, useState } from 'react'
import { Dialog, KitButton } from '../../ui-kit/index.tsx'
import { hmiFetch } from '../../workbench/api/hmiApi.ts'
import { errorText } from '../api.ts'
import type { VSimSummary } from './vsimApi.ts'
import plc from '../Plc.module.css'
import css from './DebugPackages.module.css'

type Mode = 'export' | 'import'
type Design = { id: string; name: string; count: number; revision: string }
type Archive = { file: string; size: number }
type Catalog = { project: string; linkId: string; folder: string; packages: Archive[]; assemblies: Design[] }
const kinds = { vsims: '工站', sequences: '逻辑', cams: '凸轮', assemblies: '3D 场景' }
const states = { current: '报告版本一致', missing: '无报告', unknown: '报告版本未知', stale: '报告已过期' }
type Entry = { kind: keyof typeof kinds; name: string; id: string; revision: string; copy?: boolean; restoredId?: string
  report?: keyof typeof states; sensors?: number; scene?: boolean }
type Review = { review: string; items: Entry[]; size: number; files: number; models: number; reuse: number; notes: string[]
  checksum?: string; file?: string; packedSize?: number; vsimIds?: string[]; appVersion?: string; createdAt?: string }
const bytes = (size: number) => size < 1048576 ? Math.ceil(size / 1024) + ' KiB' : (size / 1048576).toFixed(1) + ' MiB'
const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(value => value !== id) : [...list, id]

export function DebugPackages({ workspaceId, items, locked, close, restored }: {
  workspaceId: string; items: VSimSummary[]; locked: boolean; close(): void; restored(id: string): void
}) {
  const [mode, setMode] = useState<Mode>(items.length ? 'export' : 'import')
  const [catalog, setCatalog] = useState<Catalog>()
  const [chosen, setChosen] = useState<string[]>([])
  const [designs, setDesigns] = useState<string[]>([])
  const [file, setFile] = useState('')
  const [review, setReview] = useState<Review>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const base = '/plc/debug-packages'
  const query = '?workspaceId=' + encodeURIComponent(workspaceId)
  const exporting = mode === 'export'
  const done = !!(review?.file || review?.vsimIds)
  const canRun = !locked && !busy && !!catalog && (exporting ? chosen.length > 0 && chosen.length <= 64 && designs.length <= 128 : !!file)
  useEffect(() => {
    if (workspaceId === 'local') return
    const stop = new AbortController()
    void hmiFetch<Catalog>(base + query, 'GET', undefined, stop.signal).then(data => {
      if (!stop.signal.aborted) setCatalog(data)
    }).catch(e => { if (!stop.signal.aborted) setError(errorText(e)) })
    return () => stop.abort()
  }, [workspaceId, query])
  const execute = async () => {
    if (!canRun || !catalog || done) return
    setError(''); setBusy(true)
    try {
      const selection = exporting ? { vsimIds: chosen, assemblyIds: designs } : { file }
      const data = await hmiFetch<Review>(base + '/' + mode + query, 'POST',
        { ...selection, linkId: catalog.linkId, review: review?.review })
      setReview(data)
    } catch (e) { setError(errorText(e)); setReview(undefined) }
    finally { setBusy(false) }
  }
  const finish = () => {
    if (busy) return
    if (review?.vsimIds?.[0]) restored(review.vsimIds[0])
    else close()
  }
  return <Dialog open hideActions title="项目调试包" onOpenChange={v => { if (!v) finish() }}>
    <div className={css.panel}>
      {!catalog && !error && workspaceId !== 'local' && <p role="status">正在核对 PM 工程…</p>}
      {!catalog && (error || workspaceId === 'local') && <div className={css.tip}>
        <strong>请先打开已关联的客户工作区</strong>
        <p>在画面工坊选择「工作区 → 打开已有文件夹」，打开客户工程里的 hmi 目录。首次使用时，在 PM 的「概览 → 自动化工程」关联 PLC 或画面。</p>
        <p>换机恢复时，先把 PM 快照中的 files 目录复制到新的工程目录，再从这里打开其中的 hmi 文件夹。</p>
      </div>}
      {catalog && <>
        <div className={css.top}>
          <strong>{catalog.project}</strong>
          {!review && <div className={plc.segmented} role="group" aria-label="调试包操作">
            <button type="button" aria-pressed={exporting} disabled={busy} onClick={() => { setMode('export'); setError('') }}>导出</button>
            <button type="button" aria-pressed={!exporting} disabled={busy} onClick={() => { setMode('import'); setError('') }}>恢复</button>
          </div>}
        </div>
        <div className={css.path}>{catalog.folder}</div>
        {!review && (exporting ? <>
          <strong>选择本项目的仿真 · 已选 {chosen.length} / 64</strong>
          <p>仅包含勾选的保存版与所需依赖。工站与 3D 场景均来自当前项目。</p>
          {!items.length ? <p>暂无可导出的仿真。</p> : <div className={css.list}>
            {items.map(item => <label key={item.id}><input type="checkbox" checked={chosen.includes(item.id)} disabled={busy}
              onChange={() => setChosen(toggle(chosen, item.id))} />
              <span>{item.name}<small>{item.sequenceName || '逻辑缺失'} · {item.id}</small></span>
              {item.hasScene && <b>3D</b>}
            </label>)}
          </div>}
          {catalog.assemblies.length > 0 && <details>
            <summary>附加可编辑 3D 场景 · {designs.length} 份</summary>
            <p>已关联的 3D 场景会自动加入。旧工站没有场景编号时可在此补选。</p>
            <div className={css.list}>{catalog.assemblies.map(row => <label key={row.id}>
              <input type="checkbox" disabled={busy} checked={designs.includes(row.id)} onChange={() => setDesigns(toggle(designs, row.id))} />
              <span>{row.name}<small>{row.count} 件 · {row.id}</small></span>
            </label>)}</div>
          </details>}
        </> : <>
          <strong>选择要恢复的调试包</strong>
          {catalog.packages.length === 0 ? <p>当前工程还没有调试包。请先导出，或将该工程原有的调试包放回上述目录。</p>
            : <div className={css.list}>{catalog.packages.map(row => <label key={row.file}>
              <input type="radio" name="debug-package" disabled={busy} checked={file === row.file} onChange={() => setFile(row.file)} />
              <span>{row.file}<small>{bytes(row.size)}</small></span>
            </label>)}</div>}
          <p>先在隔离目录校验文件。恢复到当前项目。已有编号另存副本，模型按内容复用。附带的独立凸轮进入本机曲线库。</p>
        </>)}
        {review && <div className={css.review}>
          <strong role="status">{done ? exporting ? '调试包已导出' : '恢复完成' : exporting ? '请核对导出内容' : '所有文件已通过 SHA-256 校验'}</strong>
          {review.file && <div>{review.file} · {bytes(review.packedSize!)}</div>}
          {!exporting && <p>{file} · HMI Studio {review.appVersion}</p>}
          <div>{review.files} 个文件 · 展开后 {bytes(review.size)} · 自定义模型 {review.models} 个
            {!!review.reuse && ' · 复用 ' + review.reuse + ' 个'}</div>
          <div className={css.list}>{review.items.map(entry => <div className={css.row} key={entry.kind + entry.id}>
            <b>{kinds[entry.kind]}</b>
            <span>{entry.name}<small>{entry.restoredId ?? entry.id} · {entry.revision.replace('T', ' ').slice(0,19)}</small>
              {entry.report && <small data-warning={entry.report !== 'current'}>{entry.scene ? '3D · ' + entry.sensors + ' 个探头 · ' : ''}{states[entry.report]}</small>}
            </span>
            {entry.copy && <b>{done ? '已建副本' : '另存副本'}</b>}
          </div>)}</div>
          {review.notes.map((note,i) => <p key={i}>{note}</p>)}
          {!done && <p>{exporting ? '导出到客户工程的调试包目录，原有文件保留。' : '确认后才写入本机。恢复不会覆盖已有对象，过期报告需重新运行。'}</p>}
          {review.checksum && <details><summary>压缩包 SHA-256</summary><code>{review.checksum}</code></details>}
          {done && <p>{exporting ? '请在 PM 保存工程快照时核对该文件。Excel 报告可在报告页另行导出。' : '请重跑试验并重新选择 PM 摘要中的仿真，核对实际结果。'}</p>}
        </div>}
      </>}
      {error && <p className="desktop-error" role="alert">{error}</p>}
    </div>
    <footer className={css.actions}>
      {(review?.file || (!review && !exporting && !!catalog?.packages.length)) && <KitButton className={plc.button}
        disabled={busy} onClick={() => void hmiFetch(base + '/reveal' + query, 'POST').catch(e => setError(errorText(e)))}>
        打开目录
      </KitButton>}
      <KitButton className={plc.button} disabled={busy} onClick={finish}>{done ? exporting ? '完成' : '打开恢复的仿真' : '关闭'}</KitButton>
      {review && !done && <KitButton className={plc.button} disabled={busy} onClick={() => setReview(undefined)}>重新选择</KitButton>}
      {catalog && !done && <KitButton className={plc.primary} disabled={!canRun} onClick={() => void execute()}>
        {busy ? '处理中…' : review ? exporting ? '确认导出' : '确认恢复' : exporting ? '检查依赖' : '校验调试包'}
      </KitButton>}
    </footer>
  </Dialog>
}
