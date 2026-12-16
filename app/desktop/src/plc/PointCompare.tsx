import { useEffect, useState } from 'react'
import { Dialog, Select } from '../ui-kit/index.tsx'
import { errorText, usePlcApi, type ComparedPoint, type PointChange, type PointComparison, type WorkfileSummary } from './api.ts'
import styles from './Plc.module.css'

/** What changed between an earlier version (or another table) and this point table. Points pair up by address. */

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
const label = (name: string) => name.replace(/\.points\.json$/, '')
const FIELD: Record<string, string> = { description: '描述', signal: '信号', data_type: '类型' }

const SECTIONS = [
  ['added', '新增'], ['removed', '删除'], ['renamed', '改名'], ['moved', '移位'], ['changed', '描述或类型变化'],
  ['spare_used', '启用备用点'], ['spare_freed', '改为备用'],
] as const

export function PointCompare({ name, tables, close }: { name: string; tables: WorkfileSummary[]; close(): void }) {
  const plcApi = usePlcApi()
  const [bases, setBases] = useState<{ value: string; label: string }[] | null>(null)
  const [base, setBase] = useState('')
  const [result, setResult] = useState<PointComparison | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void plcApi.history(name).then(history => {
      const options = [
        ...history.versions.map((v, i) => ({ value: v.version, label: `${i === 0 ? '上一版' : '历史版本'} · ${when(v.saved_at)} · ${v.points} 点` })),
        ...tables.filter(t => t.filename !== name).map(t => ({ value: t.filename, label: `点表 ${label(t.filename)} · ${t.points_count} 点` })),
      ]
      setBases(options)
      setBase(options[0]?.value ?? '')
    }).catch(reason => setError(errorText(reason)))
  }, [name])
  useEffect(() => {
    if (!base) return
    setResult(null)
    void plcApi.compare(base, name).then(setResult).catch(reason => setError(errorText(reason)))
  }, [base, name])

  const total = result ? Object.values(result.counts).reduce((a, b) => a + b, 0) : 0
  return <Dialog open title={'对比点表 · ' + label(name)} cancelLabel="关闭" onOpenChange={value => { if (!value) close() }}>
    <div className={`${styles.wide} ${styles.compare}`}>
      {bases === null ? <p className={styles.muted} role="status">正在读取历史版本…</p>
        : bases.length === 0 ? <p className={styles.muted}>这张点表还没有历史版本。重新导入时在“保存为”中选择替换这张点表，旧版会保留下来供对比；也可以与工程中的其他点表对比。</p>
        : <div className={styles.sheetBar}>
          <label className={styles.inline}>对比对象<Select label="对比对象" value={base} options={bases} onChange={setBase} /></label>
          <span className={styles.muted}>按地址对应：同一地址名称不同为改名，同一名称地址不同为移位</span>
        </div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {base && !result && !error && <p className={styles.muted} role="status">正在对比…</p>}
      {result && <>
        <p aria-label="对比结果">{total === 0 ? `两版一致，共 ${result.target.points} 个点。` :
          SECTIONS.filter(([key]) => result.counts[key]).map(([key, text]) => `${text} ${result.counts[key]}`).join(' · ') + ` · 未变 ${result.unchanged}`}</p>
        {result.devices.length > 0 && <p className={styles.muted}>涉及设备：{result.devices.map(d => d.device).join('、')}</p>}
        {result.hmi_projects.map(p => <p key={p.project} className={styles.licence}>
          画面工程“{p.name}”{p.variables_count ? `有 ${p.variables_count} 个变量受影响（${p.variables.slice(0, 5).map(v => v.variable).join('、')}${p.variables_count > 5 ? ' 等' : ''}）` : ''}
          {p.variables_count && p.io_monitor ? '；' : ''}{p.io_monitor ? '有 IO 监控画面，可在“IO 监控画面”中重新生成' : ''}。
        </p>)}
        {SECTIONS.filter(([key]) => result.counts[key]).map(([key, text]) => <section key={key} aria-label={text}>
          <h3>{text}（{result.counts[key]}）</h3>
          <table className={styles.table}>
            <thead><tr><th>地址</th><th>名称</th><th>描述</th><th>变化</th></tr></thead>
            <tbody>{(result[key] as (ComparedPoint | PointChange)[]).map((item, i) => <Row key={i} item={item} kind={key} />)}</tbody>
          </table>
        </section>)}
      </>}
    </div>
  </Dialog>
}

function Row({ item, kind }: { item: ComparedPoint | PointChange; kind: string }) {
  if (!('before' in item)) return <tr><td className={styles.mono}>{item.address}</td><td className={styles.mono}>{item.name}</td>
    <td>{item.description}</td><td className={styles.muted}>{kind === 'added' ? item.signal ?? '' : ''}</td></tr>
  const { before, after } = item
  const change = kind === 'renamed' ? `${before.name} → ${after.name}`
    : kind === 'moved' ? `${before.address} → ${after.address}`
    : kind === 'changed' ? (item.fields ?? []).map(f => `${FIELD[f] ?? f}：${String(before[f as keyof ComparedPoint] ?? '')} → ${String(after[f as keyof ComparedPoint] ?? '')}`).join('；')
    : ''
  return <tr><td className={styles.mono}>{after.address}</td><td className={styles.mono}>{after.name || before.name}</td>
    <td>{after.description}</td><td>{change}</td></tr>
}
