import { useEffect, useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../ui-kit/index.tsx'
import { IconDownloadOutlineRegular, IconFolderOpenOutlineRegular, IconSearchOutlineRegular } from '../ui-primitives.ts'
import {
  createPlcApi, errorText, signals,
  type CheckPoint, type CheckProgress, type CheckRecord, type CheckSheet, type CheckStatus, type Signal, type WorkfileSummary,
} from './api.ts'
import plc from './Plc.module.css'
import styles from './IoChecks.module.css'
import { useOnReturn } from './useOnReturn.ts'
import { useWorkbenchFocus } from '../WorkbenchContext.tsx'

/** IO commissioning: every point of a table with how to test it, a pass / fail / skip result, a reading and a note.
 *  Results are kept per address in the project (hmi/backend/io_checks.py) and exported as an Excel record. */

type StatusFilter = 'all' | 'open' | 'fail' | 'pass' | 'skip'
type GroupBy = 'none' | 'cabinet' | 'module' | 'device' | 'signal'
const RESULTS: { status: Exclude<CheckStatus, ''>; label: string }[] = [
  { status: 'pass', label: '通过' }, { status: 'fail', label: '不通过' }, { status: 'skip', label: '跳过' },
]
const GROUPS: { key: GroupBy; label: string }[] = [
  { key: 'none', label: '不分组' }, { key: 'cabinet', label: '按柜号' }, { key: 'module', label: '按模块' },
  { key: 'device', label: '按设备' }, { key: 'signal', label: '按信号' },
]
const time = (at: string) => at ? at.slice(5, 16).replace('T', ' ') : ''

export function IoChecksPanel({ workspaceId, projectId, locked }: { workspaceId: string; projectId: string; locked: string }) {
  const api = useMemo(() => createPlcApi(workspaceId, projectId), [workspaceId, projectId])
  const [tables, setTables] = useState<WorkfileSummary[] | null>(null)
  const [workfile, setWorkfile] = useState('')
  const [sheet, setSheet] = useState<CheckSheet | null>(null)
  const [tester, setTester] = useState('')
  const [query, setQuery] = useState('')
  const [signal, setSignal] = useState<Signal | 'all'>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [groupBy, setGroupBy] = useState<GroupBy>('none')
  const [spares, setSpares] = useState(false)
  const [error, setError] = useState('')
  const [exported, setExported] = useState('')

  useEffect(() => {
    void api.list().then(r => {
      setTables(r.workfiles)
      setWorkfile(current => r.workfiles.some(w => w.filename === current) ? current : r.workfiles[0]?.filename ?? '')
    }).catch(reason => { setError(errorText(reason)); setTables([]) })
  }, [api])
  const load = () => {
    if (!workfile) { setSheet(null); return }
    void api.checks(workfile).then(data => { setSheet(data); setTester(data.tester) }).catch(reason => setError(errorText(reason)))
  }
  useEffect(() => { setExported(''); load() }, [workfile, api])
  useOnReturn(load)

  const save = async (records: CheckRecord[], optimistic: (p: CheckPoint) => CheckPoint) => {
    if (!sheet) return
    const keys = new Set(records.map(r => r.key))
    const before = sheet
    setSheet({ ...sheet, points: sheet.points.map(p => keys.has(p.key) ? optimistic(p) : p) })
    setError('')
    try {
      const reply = await api.saveChecks({ workfile, records })
      const fresh = new Map((reply.points ?? []).map(p => [p.key, p]))
      setSheet(current => current && { ...current, progress: reply.progress ?? current.progress,
        points: current.points.map(p => fresh.get(p.key) ?? p) })
    } catch (reason) { setSheet(before); setError(errorText(reason)) }
  }
  const setResult = (p: CheckPoint, next: CheckStatus) => void save([{ key: p.key, status: p.status === next ? '' : next }],
    q => ({ ...q, status: q.status === next ? '' : next }))
  const setText = (p: CheckPoint, field: 'value' | 'note', text: string) => {
    if (text.trim() === p[field]) return
    void save([{ key: p.key, [field]: text }], q => ({ ...q, [field]: text.trim() }))
  }
  const commitTester = () => {
    if (!sheet || tester.trim() === sheet.tester) return
    void api.saveChecks({ tester }).then(() => setSheet(s => s && { ...s, tester: tester.trim() })).catch(reason => setError(errorText(reason)))
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (sheet?.points ?? []).filter(p => (spares || !p.spare)
      && (signal === 'all' || p.signal === signal)
      && (status === 'all' || (status === 'open' ? !p.status : p.status === status))
      && (!q || [p.address, p.name, p.description, p.device, p.note, p.value].some(t => t.toLowerCase().includes(q))))
  }, [sheet, query, signal, status, spares])
  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ name: '', points: shown }]
    const map = new Map<string, CheckPoint[]>()
    for (const p of shown) {
      const name = (groupBy === 'signal' ? p.signal ?? '' : p[groupBy]) || '未标注'
      map.set(name, [...(map.get(name) ?? []), p])
    }
    return [...map].map(([name, points]) => ({ name, points }))
  }, [shown, groupBy])
  const hasRole = (role: 'cabinet' | 'module' | 'device') => sheet?.points.some(p => p[role]) ?? false
  const groupOptions = GROUPS.filter(g => g.key === 'none' || g.key === 'signal' || hasRole(g.key))

  if (tables === null) return <p className={plc.muted} role="status">正在读取点表…</p>
  if (!tables.length) return <div className={plc.placeholder}><strong>还没有点表</strong><span>先导入 IO 点表，再在这里逐点记录打点结果。</span></div>
  const p = sheet?.progress
  return <section className={plc.detailPane} aria-labelledby="io-checks-title">
    <header className={plc.inspectorHead}>
      <div className={plc.inspectorTitle}>
        <h2 id="io-checks-title">IO 打点</h2>
        <span>{p ? `${p.total} 点 · 已完成 ${p.done}（${p.percent}%）${p.fail ? ` · ${p.fail} 不通过` : ''}${p.spare ? ` · 备用 ${p.spare} 点不计入` : ''}` : '正在读取…'}</span>
      </div>
      <div className={plc.toolbar}>
        {tables.length > 1 && <label className={styles.inline}>点表<Select label="点表" value={workfile}
          options={tables.map(t => ({ value: t.filename, label: t.filename.replace(/\.points\.json$/, '') }))} onChange={setWorkfile} /></label>}
        <label className={styles.inline}>调试人<span className={styles.tester}><TextField label="调试人" value={tester} maxLength={40} disabled={!!locked}
          placeholder="姓名" onChange={setTester} onBlur={commitTester} onKeyDown={event => { if (event.key === 'Enter') commitTester() }} /></span></label>
        {exported && <KitButton className={plc.button} onClick={() => void api.reveal(workfile)}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton>}
        <KitButton className={plc.primary} disabled={!!locked || !sheet} onClick={() => {
          setError('')
          void api.exportChecks(workfile).then(r => setExported(r.file), reason => setError(errorText(reason)))
        }}><IconDownloadOutlineRegular size={14} />导出 Excel 记录</KitButton>
      </div>
    </header>
    {p && <ProgressStrip progress={p} />}
    <div className={plc.detailTools}>
      <div className={plc.search}><IconSearchOutlineRegular size={14} />
        <TextField label="筛选点" placeholder="地址、名称、描述、设备或备注" value={query} onChange={setQuery} /></div>
      <div className={plc.segmented} role="group" aria-label="信号">
        {(['all', ...signals] as const).map(s => <button key={s} type="button" aria-pressed={signal === s} onClick={() => setSignal(s)}>{s === 'all' ? '全部' : s}</button>)}
      </div>
      <div className={plc.segmented} role="group" aria-label="结果">
        {([['all', '全部'], ['open', '未测'], ['fail', '不通过'], ['pass', '通过'], ['skip', '跳过']] as const).map(([key, label]) =>
          <button key={key} type="button" aria-pressed={status === key} onClick={() => setStatus(key)}>{label}</button>)}
      </div>
      <label className={styles.inline}>分组<Select label="分组" value={groupBy} options={groupOptions.map(g => ({ value: g.key, label: g.label }))}
        onChange={v => setGroupBy(v as GroupBy)} /></label>
      {!!p?.spare && <label className={plc.check}><input type="checkbox" checked={spares} onChange={e => setSpares(e.currentTarget.checked)} />显示备用点</label>}
      <span className={plc.muted}>{shown.length} 点</span>
    </div>
    <Methods points={shown} />
    {error && <p className={plc.error} role="alert">{error}</p>}
    {exported && !error && <p className={plc.notice} role="status">已导出 {exported}</p>}
    <div className={plc.detailScroll}>
      {!sheet ? <p className={plc.muted} role="status">正在读取打点记录…</p> : <table className={`${plc.table} ${styles.sheet}`} aria-label="打点记录">
        <thead><tr><th>地址</th><th>信号</th><th>名称 / 描述</th><th>结果</th><th>实测值</th><th>备注</th><th>记录</th></tr></thead>
        {groups.map(g => <tbody key={g.name}>
          {g.name && <tr className={styles.group}><th colSpan={7} scope="rowgroup">{g.name}
            <span>{g.points.filter(x => x.status).length} / {g.points.length}</span></th></tr>}
          {g.points.map(point => <CheckRow key={point.key} point={point} locked={!!locked}
            onResult={next => setResult(point, next)} onText={(field, text) => setText(point, field, text)} />)}
        </tbody>)}
      </table>}
      {sheet && shown.length === 0 && <p className={plc.muted}>没有符合筛选条件的点。</p>}
    </div>
  </section>
}

/** How to test each kind of point on screen, said once instead of on every row (the Excel record keeps it per row). */
function Methods({ points }: { points: CheckPoint[] }) {
  const seen = new Map<string, string>()
  for (const p of points) {
    const label = p.spare ? '备用' : p.signal ?? '其他'
    if (!seen.has(label)) seen.set(label, p.method)
  }
  if (!seen.size) return null
  return <dl className={styles.methods} aria-label="测试方法">
    {[...seen].map(([label, method]) => <div key={label}><dt>{label}</dt><dd>{method}</dd></div>)}
  </dl>
}

function ProgressStrip({ progress: p }: { progress: CheckProgress }) {
  const part = (n: number) => p.total ? `${n / p.total * 100}%` : '0'
  return <div className={styles.progress}>
    <div className={styles.bar} role="img" aria-label={`通过 ${p.pass}，不通过 ${p.fail}，跳过 ${p.skip}，未测 ${p.open}`}>
      <span data-status="pass" style={{ width: part(p.pass) }} /><span data-status="fail" style={{ width: part(p.fail) }} />
      <span data-status="skip" style={{ width: part(p.skip) }} />
    </div>
    <dl className={styles.counts}>
      <div data-status="pass"><dt>通过</dt><dd>{p.pass}</dd></div>
      <div data-status="fail"><dt>不通过</dt><dd>{p.fail}</dd></div>
      <div data-status="skip"><dt>跳过</dt><dd>{p.skip}</dd></div>
      <div data-status="open"><dt>未测</dt><dd>{p.open}</dd></div>
      {signals.filter(s => p.by_signal[s]).map(s => {
        const b = p.by_signal[s]!
        return <div key={s} className={styles.signal}><dt>{s}</dt><dd>{b.total - b.open} / {b.total}</dd></div>
      })}
    </dl>
  </div>
}

function CheckRow({ point, locked, onResult, onText }: {
  point: CheckPoint; locked: boolean; onResult(status: CheckStatus): void; onText(field: 'value' | 'note', text: string): void
}) {
  const analog = point.signal === 'AI' || point.signal === 'AO'
  return <tr data-status={point.status || undefined} data-spare={point.spare || undefined}>
    <td className={plc.mono}>{point.address}</td>
    <td>{point.signal}</td>
    <td><span className={styles.name}>{point.name || '—'}{point.duplicate && <small className={styles.dup}>地址重复</small>}</span>
      <span className={plc.sub}>{point.description}{point.spare ? '（备用）' : ''}</span></td>
    <td><div className={styles.results} role="group" aria-label={`${point.address} 结果`}>
      {RESULTS.map(r => <button key={r.status} type="button" data-result={r.status} aria-pressed={point.status === r.status} disabled={locked}
        onClick={() => onResult(r.status)}>{r.label}</button>)}
    </div></td>
    <td><TextCell label={`${point.address} 实测值`} value={point.value} placeholder={analog ? '如 12 mA → 50.0' : ''} disabled={locked} onCommit={t => onText('value', t)} /></td>
    <td><TextCell label={`${point.address} 备注`} value={point.note} placeholder="" disabled={locked} onCommit={t => onText('note', t)} /></td>
    <td className={styles.stamp}>{time(point.at)}{point.by && <span className={plc.sub}>{point.by}</span>}</td>
  </tr>
}

function TextCell({ label, value, placeholder, disabled, onCommit }: { label: string; value: string; placeholder: string; disabled: boolean; onCommit(text: string): void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  useWorkbenchFocus(text === value ? undefined : { dirty: true })
  return <span className={styles.cell}><TextField label={label} value={text} maxLength={200} placeholder={placeholder} disabled={disabled}
    onChange={setText} onBlur={() => onCommit(text)} onKeyDown={event => { if (event.key === 'Enter') onCommit(text); if (event.key === 'Escape') setText(value) }} /></span>
}
