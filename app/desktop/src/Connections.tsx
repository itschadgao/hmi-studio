import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { hmiFetch, workspacePath } from './workbench/api/hmiApi.ts'
import type { Management } from './ProjectManagement.tsx'
import styles from './Connections.module.css'

type Mode = 'source' | 'suggestion' | 'manual'
type Edge = { id: string; mode: Mode; reason: string }
type Entry = {
  id: string; kind: string; owner: string; scope: string; name: string; detail: string
  links: Edge[]; uses: string[]; issues: string[]; disabled?: boolean
}
type Ref = { id: string; label: string }
type Data = {
  workspaceId: string; revision: string; kinds: Record<string, string>; nodes: Entry[]
  issues: { text: string }[]; broken: { a: Ref; b: Ref; reason: string; canConfirm: boolean }[]
}
type Pair = { a: Ref; b: Ref; action: 'confirm' | 'remove' }
const filters = { all: '全部对象', suggestion: '待确认', manual: '已确认', issue: '需核对' }
const sections: Record<Mode, string> = { manual: '已确认关联', source: '源工程引用', suggestion: '待确认的匹配' }
const editors: Record<string, string> = { io: 'PLC 工程', equipment: 'PLC 工程', hmi: '画面工程', seq: '步序',
  sim: '虚拟调试', probe: '3D 回放', part: '3D 搭建', axis: '运动规划', servo: '伺服选型' }
const label = (row: Entry): Ref => ({ id: row.id, label: row.scope + ' · ' + row.name })
const contains = (x: Entry, query: string) => [x.name, x.scope, x.owner, x.detail, ...x.uses].join(' ').toLowerCase().includes(query.trim().toLowerCase())
const pageSize = 60

function Targets({ data, entry, url, cancel, choose }: {
  data: Data; entry: Entry; url: string; cancel(): void; choose(pair: Pair): void
}) {
  const [ids, setIds] = useState<Set<string>>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [selected, select] = useState('')
  const [max, setMax] = useState(pageSize)
  useEffect(() => {
    const abort = new AbortController()
    void hmiFetch<{ ids: string[]; revision: string }>(url, 'GET', undefined, abort.signal).then(result => {
      if (abort.signal.aborted) return
      if (data.revision !== result.revision) setError('来源已变化，请关闭并刷新后再选。')
      else setIds(new Set(result.ids))
    }).catch(e => { if (!abort.signal.aborted) setError(String(e)) })
    return () => abort.abort()
  }, [url, data.revision])
  const allowed = data.nodes.filter(n => ids?.has(n.id))
  const types = new Set(allowed.map(n => n.kind))
  const rows = allowed.filter(n => (!kind || n.kind === kind) && contains(n, query))
  const target = rows.find(n => n.id === selected)
  return <Dialog open title="添加工程关联" onOpenChange={open => { if (!open) cancel() }} confirmLabel="核对关联"
    {...(target ? { onConfirm: () => choose({ a: label(entry), b: label(target), action: 'confirm' }) } : {})}>
    <div className={styles.picker}>
      <strong>{entry.scope} · {entry.name}</strong>
      <div className={styles.search}>
        <NativeSelect aria-label="目标类型" value={kind} onChange={e => { setKind(e.target.value); setMax(pageSize) }}>
          <option value="">全部类型</option>{[...types].map(k => <option key={k} value={k}>{data.kinds[k]}</option>)}
        </NativeSelect>
        <input aria-label="查找关联目标" placeholder="搜索目标名称、地址或工程" value={query} onChange={e => { setQuery(e.target.value); setMax(pageSize) }} />
      </div>
      {error ? <p role="alert">{error}</p> : !ids ? <p>正在核对可选对象…</p> : !rows.length
        ? <p>{allowed.length ? '没有匹配项。' : '当前项目没有可选目标。请核对类型、方向、PLC 归属和已有关系。'}</p>
        : <div className={styles.options}>{rows.slice(0, max).map(n => <label key={n.id} data-selected={selected === n.id}>
          <input type="radio" name="target" checked={selected === n.id} onChange={() => select(n.id)} />
          <span><strong>{n.name}</strong><small>{data.kinds[n.kind]} · {n.scope} · {n.owner.slice(0, 8)}</small><small>{n.detail}</small></span>
        </label>)}
        {rows.length > max && <button type="button" onClick={() => setMax(max + pageSize)}>继续显示 · 共 {rows.length} 项</button>}
        </div>}
    </div>
  </Dialog>
}

export default function Connections({ hub, workspaceId }: { hub: Management; workspaceId: string }) {
  const [data, setData] = useState<Data>()
  const [error, setError] = useState('')
  const [notice, notify] = useState('')
  const [kind, setKind] = useState('')
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const [query, setQuery] = useState('')
  const target = hub.crossRef?.workspaceId === workspaceId ? hub.crossRef : undefined
  const [route, navigate] = useState<string[]>(() => target?.source ? [target.source] : [])
  const [max, setMax] = useState(pageSize)
  const [picker, setPicker] = useState(false)
  const [pair, setPair] = useState<Pair>()
  const [loading, setLoading] = useState(false)
  const serial = useRef(0)
  const url = workspacePath('/plc/connections', workspaceId)
  const refresh = useCallback(async () => {
    const round = ++serial.current
    setLoading(true)
    setError('')
    try {
      const result = await hmiFetch<Data>(url)
      if (round === serial.current && result.workspaceId === workspaceId) setData(result)
    } catch (e) { if (round === serial.current) { setError(String(e)); setData(undefined) } }
    finally { if (round === serial.current) setLoading(false) }
  }, [url, workspaceId])
  useEffect(() => {
    notify(''); setPair(undefined); setPicker(false)
    void refresh()
    return () => { serial.current++ }
  }, [refresh, hub.refreshKey])
  const index = useMemo(() => new Map(data?.nodes.map(n => [n.id, n])), [data])
  const { counts, rows } = useMemo(() => {
    const counts = { all: 0, manual: 0, suggestion: 0, issue: 0 }
    const rows: Entry[] = []
    for (const row of data?.nodes ?? []) {
      if ((kind && row.kind !== kind) || (query && !contains(row, query))) continue
      const states = { all: true, issue: !!row.issues.length, manual: row.links.some(l => l.mode === 'manual'),
        suggestion: row.links.some(l => l.mode === 'suggestion') }
      for (const k of Object.keys(filters) as (keyof typeof filters)[]) if (states[k]) counts[k]++
      if (states[filter]) rows.push(row)
    }
    // A linked object can be beyond the first page of a large IO table.
    if (target?.source) {
      const i = rows.findIndex(n => n.id === target.source)
      if (i > 0) rows.unshift(...rows.splice(i, 1))
    }
    return { counts, rows }
  }, [data, kind, filter, query, target?.source])
  function reset() { setMax(pageSize); navigate([]); notify('') }
  async function save() {
    if (!data || !pair || hub.busy || loading) return
    hub.setBusy(true); setError(''); notify('')
    try {
      await hmiFetch(url, 'POST', { revision: data.revision, action: pair.action, source: pair.a.id, target: pair.b.id })
      notify(pair.action === 'confirm' ? '已保存关联' : '已解除关联')
      await refresh()
    } catch (e) { setError(String(e)) }
    finally { setPair(undefined); hub.setBusy(false) }
  }
  const selectedId = route.at(-1)
  const current = selectedId ? index.get(selectedId) : rows[0]
  if (!data) return <p role={error ? 'alert' : 'status'}>{error || '正在读取项目引用…'}</p>
  const messages = data.issues.length + data.broken.length
  const busy = loading || hub.busy
  const change = (value: Pair) => { setPicker(false); setPair(value) }
  return <div className={styles.center}>
    <div className={styles.search}>
      <NativeSelect value={kind} aria-label="对象类型" onChange={e => { setKind(e.target.value); reset() }}>
        <option value="">全部类型</option>{Object.entries(data.kinds).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
      </NativeSelect>
      <input type="search" value={query} aria-label="搜索工程关联" placeholder="搜索名称、地址、工程或使用位置"
        onChange={e => { setQuery(e.target.value); reset() }} />
      <small>{loading ? '刷新中…' : '按已保存的工程核对'}</small>
    </div>
    <div className={styles.filters} role="group" aria-label="关联状态">
      {(Object.keys(filters) as (keyof typeof filters)[]).map(k => <button type="button" key={k}
        aria-pressed={filter === k} onClick={() => { setFilter(k); reset() }}>{filters[k]} <span>{counts[k]}</span></button>)}
      {!!notice && <small role="status">{notice}</small>}
    </div>
    {error && <p className={styles.warning} role="alert">{error}</p>}
    {!!messages && <details className={styles.warning}>
      <summary>来源异常 {data.issues.length} 项 · 失效关联 {data.broken.length} 条</summary>
      <div className={styles.alerts}>
        {data.issues.map((issue, i) => <div key={i}>{issue.text}</div>)}
        {data.broken.map(({ a, b, reason, canConfirm }, i) => <div key={i}>
          <strong>{a.label} ↔ {b.label}</strong><div>{reason}</div>
          {canConfirm && <button type="button" disabled={busy} onClick={() => change({ a, b, action: 'confirm' })}>重新核对</button>}
          <button type="button" disabled={busy} onClick={() => change({ a, b, action: 'remove' })}>解除失效关联</button>
        </div>)}
      </div>
    </details>}
    {route.length > 0 && !current ? <p role="alert" className={styles.warning}>
      找不到对应的工程对象，请核对来源文件。<button type="button" onClick={reset}>返回列表</button>
    </p> : !current ? <div className={styles.empty}>{data.nodes.length ? '没有符合条件的对象，请调整筛选。' :
      '当前项目暂无可核对对象。先添加 PLC 点表、画面变量、步序或仿真，再回到这里查看关联。'}</div> :
    <div className={styles.panes}>
      <div className={styles.list} aria-label="工程对象" role="group">
        {rows.slice(0, max).map(n => <button type="button" key={n.id} aria-pressed={n.id === current.id}
          onClick={() => { navigate([n.id]); notify('') }}>
          <span className={styles.title}><b>{n.name}</b>{n.issues.length > 0 && <em>需核对</em>}</span>
          <small title={n.scope}>{data.kinds[n.kind]} · {n.scope}</small>
          {n.detail && <small title={n.detail}>{n.detail}</small>}
        </button>)}
        {!rows.length && <small>当前筛选下没有其他对象</small>}
        {rows.length > max && <button type="button" onClick={() => setMax(max + pageSize)}>继续显示 · 共 {rows.length} 项</button>}
      </div>
      <div className={styles.inspector} key={current.id}>
        <div className={styles.bar}>
          {route.length > 1 && <button type="button" onClick={() => navigate(route.slice(0, -1))}>‹ 上一对象</button>}
          <span>{data.kinds[current.kind]}</span>
          <button type="button" disabled={busy} onClick={() => hub.openDevice(workspaceId, current.id,
            current.id === target?.source ? target.device : undefined)}>设备台账</button>
          <button type="button" disabled={busy} onClick={() => hub.openLinked(workspaceId, current.kind, current.owner)}>打开{editors[current.kind]} ↗</button>
        </div>
        <div className={styles.summary}>
          <strong>{current.name}</strong>
          <small>{current.scope} · {current.owner.slice(0, 8)}</small>
          <div>{current.detail}</div>
          {current.issues.map((msg, i) => <p className={styles.warning} key={i}>{msg}</p>)}
        </div>
        <div className={styles.bar}>
          <b>关联对象</b>
          <KitButton className="desktop-button desktop-primary" disabled={busy || !!current.disabled}
            onClick={() => setPicker(true)}>添加关联</KitButton>
        </div>
        {!current.links.length && <small>暂无直接引用或匹配项，可手动核对同项目内的对象。</small>}
        {(Object.keys(sections) as Mode[]).map(mode => {
          const edges = current.links.filter(e => e.mode === mode)
          return edges.length > 0 && <section key={mode}>
            <h4>{sections[mode]} · {edges.length}</h4>
            {edges.map((edge, i) => {
              const target = index.get(edge.id)!
              return <div className={styles.edge} key={i}>
                <button type="button" title="继续追溯" onClick={() => { notify(''); navigate([...(route.length ? route : [current.id]).slice(-20), target.id]) }}>
                  <b>{target.name} ›</b>
                  <small>{data.kinds[target.kind]} · {target.scope} · {target.owner.slice(0, 8)}</small>
                  <small>{edge.reason}{target.detail && ' · ' + target.detail}</small>
                </button>
                {mode !== 'source' && <button type="button" disabled={busy} onClick={() => change({
                  a: label(current), b: label(target), action: mode === 'manual' ? 'remove' : 'confirm',
                })}>{mode === 'manual' ? '解除' : '核对'}</button>}
              </div>
            })}
          </section>
        })}
        {!!current.uses.length && <section><h4>使用位置与依据</h4>
          {current.uses.map((s, i) => <div className={styles.use} key={i}>{s}</div>)}
        </section>}
      </div>
    </div>}
    {picker && current && <Targets data={data} entry={current} url={workspacePath('/plc/connections?source=' + current.id, workspaceId)}
      cancel={() => setPicker(false)} choose={change} />}
    {pair && <Dialog open title={pair.action === 'confirm' ? '核对工程关联' : '解除工程关联'}
      onOpenChange={open => { if (!open && !busy) setPair(undefined) }} confirmLabel={pair.action === 'confirm' ? '确认关联' : '确认解除'}
      onConfirm={() => void save()}>
      <div className={styles.picker}>
        {[pair.a, pair.b].map(ref => {
          const n = index.get(ref.id)
          return <div key={ref.id}><strong>{ref.label}</strong>
            {n && <small>{data.kinds[n.kind]} · {n.scope} · {n.owner.slice(0, 8)} · {n.name} · {n.detail}</small>}</div>
        })}
        <span>仅{pair.action === 'confirm' ? '保存' : '移除'}当前项目的关联记录。画面地址、PLC 程序和仿真运行配置保持原样。</span>
      </div>
    </Dialog>}
  </div>
}
