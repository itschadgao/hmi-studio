import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import type { Management } from './ProjectManagement.tsx'
import { useWorkbenchFocus } from './WorkbenchContext.tsx'
import DeviceEditor from './DeviceEditor.tsx'
import { DeviceSupport } from './DeviceSupport.tsx'
import { newDraft, registryApi, type Data, type Device, type Draft, type Source } from './deviceRegistry.ts'
import styles from './DeviceRegistry.module.css'

type Props = { hub: Management; workspaceId: string }
type Editor = { initial: Draft; device?: Device; snapshot: Data }
const validStates = { ok: '已关联', changed: '来源有变', missing: '来源缺失' }
const categories = { all: '全部设备', linked: '有工程映射', independent: '无工程映射', issue: '需核对' }
const show = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
const warnings = (d: Device) => d.issues.length > 0 || d.bindings.some(b => b.state !== 'ok')
const marker = (d: Device) => warnings(d) ? 'issue' : d.bindings.length ? 'linked' : 'independent'
function displayTime(iso: string) {
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '时间未知'
}
const connection = (d: Device) => show(d.protocol, d.network, d.address)
const match = (s: string, q: string) => s.toLowerCase().includes(q.trim().toLowerCase())
const eligible = (n: Source) => !!n.suggestion && !n.disabled

function SourcePicker({ data, initial, onStart, close }: {
  data: Data; initial: string; onStart(draft: Draft): void; close(): void
}) {
  const [query, setQuery] = useState('')
  const [kind, filter] = useState('')
  const [limit, expand] = useState(40)
  const [selected, select] = useState(initial)
  const [include, setInclude] = useState<string[]>([])
  const used = new Set(data.devices.flatMap(d => d.bindings.map(b => b.id)))
  const options = data.objects.filter(n => eligible(n) && !used.has(n.id))
  const kinds = [...new Set(options.map(n => n.kind))]
  const rows = options.filter(n => (!kind || n.kind === kind) && match(show(n.scope, n.name, n.detail, n.owner), query))
  const primary = rows.find(n => n.id === selected)
  const index = new Map(data.objects.map(n => [n.id, n]))
  const related = new Map<string, Source>()
  for (const edge of primary?.links ?? []) {
    const row = index.get(edge.id)
    if (row && !row.disabled && edge.mode !== 'suggestion' && (edge.mode === 'manual' || !row.suggestion)
      && (!row.suggestion || !used.has(row.id)) && row.id !== primary?.id) related.set(row.id, row)
  }
  function start(row: Source) {
    // Suggestions fill a private draft only. Persist only explicitly selected references.
    const picked = [row, ...Array.from(related.values()).filter(other => include.includes(other.id))]
    const initial = newDraft(row.suggestion)
    initial.bindings = picked.map(n => ({ id: n.id, stamp: n.stamp, role: data.kinds[n.kind] ?? '' }))
    onStart(initial)
  }
  const selectPrimary = (id: string) => { select(id); setInclude([]) }
  return <Dialog open title="从工程添加设备" onOpenChange={open => { if (!open) close() }}
    confirmLabel="填写设备资料" {...(primary ? { onConfirm: () => start(primary) } : {})}>
    <div className={styles.picker}>
      <span>选择当前项目中尚未登记的对象。核对编号和参数后保存，原工程保持不变。</span>
      <div className={styles.search}>
        <NativeSelect aria-label="来源类型" value={kind} onChange={e => { filter(e.target.value); selectPrimary(''); expand(40) }}>
          <option value="">全部来源</option>{kinds.map(k => <option key={k} value={k}>{data.kinds[k]}</option>)}
        </NativeSelect>
        <input type="search" aria-label="搜索设备来源" placeholder="搜索工程、名称或型号" value={query}
          onChange={e => { setQuery(e.target.value); selectPrimary(''); expand(40) }} />
      </div>
      <div className={styles.choices} role="group" aria-label="设备来源">
        {rows.slice(0, limit).map(row => <label key={row.id} data-active={row.id === selected}>
          <input type="radio" name="equipment-source" checked={row.id === selected} onChange={() => selectPrimary(row.id)} />
          <span><strong>{row.name}</strong><small>{show(data.kinds[row.kind], row.scope, row.owner.slice(0, 8))}</small>
            <small>{row.detail}</small></span>
        </label>)}
        {!rows.length && <small>{options.length ? '没有符合条件的来源。' : '没有可登记的工程对象，可直接新建设备。'}</small>}
        {limit < rows.length && <KitButton className="desktop-button" onClick={() => expand(limit + 40)}>显示更多 · 共 {rows.length} 个</KitButton>}
      </div>
      {primary && <div className={styles.preview}>
        <b>{primary.name}</b><small>{show(primary.suggestion?.category, primary.suggestion?.model,
          primary.suggestion?.parameters?.length ? primary.suggestion.parameters.length + ' 项参数' : '')}</small>
        {!!primary.issues.length && <p className={styles.warn}>{primary.issues.join('。')}</p>}
        {related.size > 0 && <>
          <span>同时关联已有引用或已确认对象</span>
          <div className={styles.related}>{[...related.values()].map(n => <label key={n.id}>
            <input type="checkbox" checked={include.includes(n.id)} disabled={include.length >= 47 && !include.includes(n.id)}
              onChange={e => setInclude(e.target.checked ? [...include, n.id] : include.filter(id => id !== n.id))} />
            <span>{n.name}<small>{show(data.kinds[n.kind], n.scope, n.detail)}</small></span>
          </label>)}</div>
        </>}
      </div>}
    </div>
  </Dialog>
}

function Details({ entry, sources, data, hub, busy, edit, remove }: {
  entry: Device; sources: Map<string, Source>; data: Data; hub: Management; busy: boolean; edit(): void; remove(): void
}) {
  const specs = [['设备类型', entry.category], ['安装位置', entry.location], ['品牌', entry.brand], ['型号', entry.model],
    ['通讯协议', entry.protocol], ['网络 / 总线', entry.network], ['通讯地址', entry.address], ['设备编号', entry.code]]
  return <div className={styles.details} role="region" aria-label="设备详情">
    <div className={styles.heading}>
      <div><strong>{entry.name}</strong><small>{show(entry.code, entry.category, entry.location)}</small></div>
      <KitButton className="desktop-button" disabled={busy} onClick={edit}>编辑设备</KitButton>
      <KitButton className="desktop-button" disabled={busy} onClick={remove}>移除设备</KitButton>
    </div>
    {!!entry.issues.length && <div className={styles.warn}>{entry.issues.map((issue, i) => <div key={i}>{issue}</div>)}</div>}
    <dl className={styles.specs}>{specs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}</dl>
    {hub.row?.id === data.workspaceId && <DeviceSupport key={data.revision} hub={hub} data={data} device={entry} busy={busy} />}
    <h4>技术参数 <span>{entry.parameters.length}</span></h4>
    {entry.parameters.length ? <dl className={styles.params}>{entry.parameters.map(p => <div key={p.name}>
      <dt>{p.name}</dt><dd>{p.value} {p.unit}</dd>
    </div>)}</dl> : <small>可在「编辑设备」中添加参数与单位。</small>}
    <h4>工程与变量映射 <span>{entry.bindings.length}</span></h4>
    {!entry.bindings.length && <small>还没有映射，可在编辑时选择设备、IO 点、画面或步序变量。</small>}
    {entry.bindings.map(b => {
      const n = sources.get(b.id)
      return <div key={b.id} className={styles.mapping}>
        <div>
          <b>{b.role || data.kinds[b.kind]}</b> <span data-state={b.state}>{validStates[b.state]}</span>
          <div>{b.label}</div>
          {n && <small>{show(data.kinds[n.kind], n.owner.slice(0, 8), n.detail)}</small>}
          {n && b.state === 'changed' && <small>当前来源 · {n.scope} / {n.name}</small>}
          {!n && <small>编辑设备可解除旧映射，重新选择来源。</small>}
        </div>
        {n && <div className={styles.links}>
          <button disabled={busy} type="button" onClick={() => hub.openConnection(data.workspaceId, n.id, entry.id)}>查看关联</button>
          <button disabled={busy} type="button" onClick={() => hub.openLinked(data.workspaceId, n.kind, n.owner)}>打开来源 ↗</button>
        </div>}
      </div>
    })}
    {entry.notes && <><h4>备注</h4><p className={styles.note}>{entry.notes}</p></>}
    <small className={styles.time}>更新于 {displayTime(entry.updatedAt)} · 通讯配置仅作记录</small>
  </div>
}

export default function DeviceRegistry({ hub, workspaceId }: Props) {
  // Keep modal state and selection tied to the originating project even when rendering outside the shell.
  return <Registry key={workspaceId} workspaceId={workspaceId} hub={hub} />
}

function Registry({ hub, workspaceId }: Props) {
  const api = useMemo(() => registryApi(workspaceId), [workspaceId])
  const focus = hub.crossRef?.workspaceId === workspaceId ? hub.crossRef : undefined
  const [pinned, pin] = useState(focus?.source ?? '')
  const [selection, select] = useState(focus?.device ?? '')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<keyof typeof categories>('all')
  const [category, setCategory] = useState('')
  const [data, setData] = useState<Data>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [failure, setFailure] = useState('')
  const [notice, notify] = useState('')
  const [editor, setEditor] = useState<Editor>()
  const [picker, setPicker] = useState<string>()
  const [removing, remove] = useState<{ device: Device; revision: string }>()
  const [writing, setWriting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const saving = useRef(false)
  const current = useRef(true)
  const reload = useCallback(async () => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    setLoading(true); setError('')
    try {
      const snapshot = await api.read(request.signal)
      if (!request.signal.aborted) setData(snapshot)
    } catch (e) {
      if (!request.signal.aborted) { setError(String(e)); setData(undefined) }
    } finally { if (!request.signal.aborted) setLoading(false) }
  }, [api])
  useEffect(() => {
    current.current = true
    void reload()
    return () => { current.current = false; pending.current?.abort() }
  }, [reload, hub.refreshKey])
  useEffect(() => {
    if (!editor) return
    hub.setDraft(true)
    return () => hub.setDraft(false)
  }, [!!editor, hub.setDraft])
  const index = useMemo(() => new Map(data?.objects.map(obj => [obj.id, obj])), [data])
  const used = useMemo(() => new Set(data?.devices.flatMap(d => d.bindings.map(b => b.id))), [data])
  const available = useMemo(() => data?.objects.filter(obj => eligible(obj) && !used.has(obj.id)) ?? [], [data, used])
  const deviceTypes = [...new Set(data?.devices.map(d => d.category))]
  const base = (data?.devices ?? []).filter(d =>
    (!pinned || d.bindings.some(b => b.id === pinned)) && (!category || category === d.category) &&
    (!query || match(show(d.code, d.name, d.category, d.brand, d.model, d.location, connection(d), d.notes,
      ...d.parameters.map(p => show(p.name, p.value, p.unit)), ...d.bindings.map(b => {
        const source = index.get(b.id)
        return show(b.role, b.label, data?.kinds[b.kind], source?.detail, source?.scope, source?.owner)
      })), query)))
  const counts = { all: base.length, issue: base.filter(warnings).length,
    linked: base.filter(d => d.bindings.some(b => b.state === 'ok')).length, independent: base.filter(d => !d.bindings.length).length }
  const rows = base.filter(d => filter === 'all' || (filter === 'issue' && warnings(d)) ||
    (filter === 'linked' && d.bindings.some(b => b.state === 'ok')) || (filter === 'independent' && !d.bindings.length))
  const active = rows.find(d => d.id === selection) ?? rows[0]
  const origin = index.get(pinned)
  useWorkbenchFocus(editor ? { registryId: editor.device?.id, dirty: true } : active ? { registryId: active.id } : undefined)

  function clearFilters() { setQuery(''); setFilter('all'); setCategory(''); pin('') }
  function start(draft: Draft, device?: Device) {
    if (!data) return
    setFailure(''); setPicker(undefined); notify('')
    setEditor(device ? { initial: draft, device, snapshot: data } : { initial: draft, snapshot: data })
  }
  async function commit(draft?: Draft) {
    if (!data || saving.current || hub.busy || (draft ? !editor : !removing)) return
    saving.current = true
    setFailure(''); setWriting(true); hub.setBusy(true)
    try {
      // A background refresh must not make an old dialog current.
      const result = draft && editor ? await api.save(editor.snapshot.revision, editor.device?.id ?? '', draft)
        : await api.remove(removing!.revision, removing!.device.id)
      if (!current.current) return
      setEditor(undefined); remove(undefined); clearFilters()
      select(draft ? result.id : ''); notify(draft ? '设备资料已保存' : '已移除台账记录')
      await reload()
    } catch (e) { if (current.current) setFailure(String(e)) }
    finally { saving.current = false; hub.setBusy(false); if (current.current) setWriting(false) }
  }
  const busy = hub.busy || loading || writing
  if (!data) return <div role={error ? 'alert' : 'status'}>{error || '正在读取设备台账…'}
    {error && <KitButton className="desktop-button" disabled={busy} onClick={() => void reload()}>重试</KitButton>}</div>
  const ready = origin && eligible(origin) && !used.has(origin.id)
  return <div className={styles.registry}>
    <div className={styles.top}>
      <strong>项目设备 <span>{data.devices.length}</span></strong>
      <small role="status">{loading ? '刷新中…' : notice}</small>
      <KitButton className="desktop-button" disabled={busy || !available.length}
        onClick={() => setPicker(ready ? pinned : '')}>从工程添加</KitButton>
      <KitButton className="desktop-button desktop-primary" disabled={busy} onClick={() => start(newDraft())}>新建设备</KitButton>
    </div>
    {!!data.issues.length && <details className={styles.warn}>
      <summary>需核对的工程来源 · {data.issues.length}</summary>
      {data.issues.map((issue, i) => <div key={i}>{issue}</div>)}
    </details>}
    {pinned && <div className={styles.context}>
      <span>{origin ? '关联对象 · ' + show(origin.scope, origin.name) : '来源对象已不可用'}</span>
      {ready && <button type="button" disabled={busy} onClick={() => setPicker(pinned)}>登记此对象</button>}
      {origin && !origin.disabled && !origin.suggestion && <button type="button" disabled={busy}
        onClick={() => start(newDraft({ bindings: [{ id: origin.id, stamp: origin.stamp, role: '' }] }))}>用此信号新建</button>}
      <button type="button" onClick={clearFilters}>显示全部</button>
    </div>}
    {!!data.devices.length && <div className={styles.toolbar}>
      <div className={styles.search}>
        <NativeSelect aria-label="按设备类型筛选" value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">全部类型</option>{deviceTypes.map(kind => <option key={kind} value={kind}>{kind}</option>)}
        </NativeSelect>
        <input type="search" aria-label="搜索设备" value={query} placeholder="编号、名称、型号或地址" onChange={e => setQuery(e.target.value)} />
      </div>
      <div className={styles.filters} role="group" aria-label="设备状态">
        {(Object.keys(categories) as (keyof typeof categories)[]).map(k => <button key={k} type="button"
          aria-pressed={filter === k} onClick={() => setFilter(k)}>{categories[k]} <span>{counts[k]}</span></button>)}
      </div>
    </div>}
    {active ? <div className={styles.panes}>
      <div className={styles.list} role="group" aria-label="项目设备列表">
        {rows.map(d => <button type="button" key={d.id} disabled={busy} aria-pressed={active.id === d.id} onClick={() => { select(d.id); notify('') }}>
          <div><b>{d.code}</b><span data-state={marker(d)}>{categories[marker(d)]}</span></div>
          <strong>{d.name}</strong><small>{show(d.category, d.model || d.brand, d.location)}</small>
          {!!connection(d) && <small>{connection(d)}</small>}
        </button>)}
      </div>
      <Details key={active.id} entry={active} data={data} sources={index} hub={hub} busy={busy}
        edit={() => start(newDraft(active), active)} remove={() => { remove({ device: active, revision: data.revision }); setFailure('') }} />
    </div> : !data.devices.length && !pinned ? <div className={styles.empty}>
      <h3>建立项目设备台账</h3>
      <p>可直接新建设备，记录型号、安装位置、通讯地址和参数。已有 PLC 设备、仿真或选型时，可从工程中选取来源。</p>
      {!!available.length && <>
        <h4>可登记的来源 <span>{available.length}</span></h4>
        {available.slice(0, 6).map(n => <button key={n.id} type="button" disabled={busy} onClick={() => setPicker(n.id)}>
          <span>{data.kinds[n.kind]}</span><div><strong>{n.name}</strong><small>{show(n.scope, n.detail)}</small></div><b>选择 ›</b>
        </button>)}
      </>}
    </div> : <div className={styles.nothing}>
      <span>{pinned ? '这个对象还没有关联设备。' : '没有符合条件的设备。'}</span>
      <button type="button" onClick={clearFilters}>清除筛选</button>
    </div>}
    {picker !== undefined && <SourcePicker initial={picker} data={data} onStart={start} close={() => setPicker(undefined)} />}
    {editor && <DeviceEditor data={editor.snapshot} initial={editor.initial} device={editor.device} busy={writing}
      error={failure} onClose={() => setEditor(undefined)} onSave={draft => void commit(draft)} />}
    {removing && <Dialog open title="移除设备" confirmLabel="确认移除" onConfirm={() => void commit()}
      onOpenChange={open => { if (!open && !writing) remove(undefined) }}>
      <p>从当前台账移除「{removing.device.code} · {removing.device.name}」及其 {removing.device.bindings.length} 条映射？</p>
      <p>源工程文件和关联追溯的记录会保留。</p>
      {failure && <p role="alert">{failure}</p>}
    </Dialog>}
  </div>
}
