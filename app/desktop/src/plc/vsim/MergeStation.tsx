import { useEffect, useState } from 'react'
import { Dialog, Select } from '../../ui-kit/index.tsx'
import { errorText } from '../api.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import type { createVSimApi, MergePreview, StoredVSim, VSimSummary } from './vsimApi.ts'
import styles from './VSim.module.css'

type Choice = 'target' | 'source'
function show(value: unknown): string {
  if (value === null || value === undefined) return '无'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.map(show).join('；') || '无'
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => key === 'rate' && typeof item === 'number' ? +(item * 100).toFixed(1) + '%' : show(item)).join(' ')
  return String(value)
}

/** Joins two stations of the same machine after showing what changes. */
export function MergeStation({ api, station, items, close, merged }: {
  api: ReturnType<typeof createVSimApi>; station: StoredVSim; items: VSimSummary[]; close(): void; merged(name: string): Promise<void>
}) {
  const others = items.filter(row => row.id !== station.id)
  const [source, setSource] = useState(others.length === 1 ? others[0]!.id : '')
  const [previews, setPreviews] = useState<Record<Choice, MergePreview> | null>(null)
  const [choice, setChoice] = useState<Choice>('target')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!source) return
    let live = true
    setPreviews(null); setError('')
    void Promise.all([api.merge(station.id, { source, parameters: 'target' }), api.merge(station.id, { source, parameters: 'source' })])
      .then(([target, other]) => {
        if (!live) return
        setPreviews({ target, source: other })
        // Start with the set of parameters that has fewer problems.
        const weight = ({ check }: MergePreview) => check.errors * 1000 + check.warnings
        setChoice(weight(other) < weight(target) ? 'source' : 'target')
      }, reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [api, source, station.id])
  const preview = previews?.[choice]
  const different = preview?.matched.filter(row => row.differences.length) ?? []
  const nothing = !!preview && !preview.matched.length

  async function confirm() {
    if (!preview || busy) return
    setBusy(true); setError('')
    try {
      await api.merge(station.id, { source, parameters: choice, dryRun: false, revision: preview.revision })
      await merged(preview.source)
    } catch (reason) { setError(errorText(reason)); setBusy(false) }
  }

  return <Dialog open title={'合并到「' + station.name + '」'} confirmLabel={busy ? '正在合并…' : '合并'} onOpenChange={open => { if (!open && !busy) close() }}
    {...(preview && !preview.check.errors && !busy ? { onConfirm: () => void confirm() } : {})}>
    <div className={styles.stack}>
      <p className={cam.hint}>两个工站描述同一台设备时，可以合成一个，再在「运行」中切换内部步序和外部程序。</p>
      <label className={cam.field}><span>要并入的工站</span><Select label="要并入的工站" value={source} onChange={setSource} disabled={busy}
        options={[...(source ? [] : [{ value: '', label: '请选择' }]), ...others.map(row => ({ value: row.id, label: row.name }))]} /></label>
      {source && !preview && !error && <p role="status" className={plc.muted}>正在比较两个工站…</p>}
      {preview && <>
        {nothing && <p role="alert" className={plc.error}>两个工站没有相同的设备。合并后，两边的设备会放在同一个工站里。</p>}
        {!!different.length && <>
          <div className={plc.segmented} role="group" aria-label="设备参数取自">
            <button type="button" aria-pressed={choice === 'target'} disabled={busy} onClick={() => setChoice('target')}>用「{preview.name}」的参数</button>
            <button type="button" aria-pressed={choice === 'source'} disabled={busy} onClick={() => setChoice('source')}>用「{preview.source}」的参数</button>
          </div>
          <div className={styles.mergeTable}><table aria-label="参数差异">
            <thead><tr><th scope="col">不同的参数</th><th scope="col">{preview.name}</th><th scope="col">{preview.source}</th></tr></thead>
            <tbody>{different.flatMap(row => row.differences.map(item => <tr key={row.id + item.label}>
              <th scope="row">{row.name} · {item.label}</th>
              <td data-used={choice === 'target' || undefined}>{show(item.target)}</td><td data-used={choice === 'source' || undefined}>{show(item.source)}</td>
            </tr>))}</tbody>
          </table></div>
        </>}
        <ul className={styles.mergeList}>
          <li>相同设备 {preview.matched.length} 台{!!preview.addedDevices.length && `，新增 ${preview.addedDevices.join('、')}`}</li>
          {!!preview.addedSignals.length && <li>步序新增 {preview.addedSignals.length} 个信号：{preview.addedSignals.join('、')}</li>}
          {!!preview.renamed.length && <li>同一信号改用原步序的名称：{preview.renamed.map(row => row.from + ' → ' + row.to).join('、')}</li>}
          {preview.binding && <li>保留 {preview.binding.count} 个外部程序绑定{!!preview.binding.missing.length && `，还需绑定 ${preview.binding.missing.join('、')}`}</li>}
          {preview.notes.map(note => <li key={note}>{note}</li>)}
          <li>「{preview.source}」{preview.removedSequence && `和步序「${preview.removedSequence}」`}移到回收文件夹</li>
        </ul>
        {!!preview.check.issues.length && <ul className={styles.mergeList} role={preview.check.errors ? 'alert' : 'status'}>
          {preview.check.issues.slice(0, 6).map((issue, index) => <li key={index} className={issue.level === 'error' ? plc.error : plc.muted}>{issue.text}</li>)}
        </ul>}
        {!!preview.check.errors && <p className={plc.muted}>{different.length ? '请改用另一边的参数，或先' : '请先'}在工站中修正后再合并。</p>}
      </>}
      {error && <p role="alert" className={plc.error}>{error}</p>}
    </div>
  </Dialog>
}
