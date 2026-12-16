import { useProjectApi } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Dialog, KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconFolderOpenOutlineRegular,
  IconPlusOutlineRegular, IconTrashOutlineRegular, IconWarningTriangleOutlineRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { usePlcWorkfiles, type PlcWorkfileEntry } from '../usePlcWorkfiles.ts'
import { useOnReturn } from '../useOnReturn.ts'
import { CodeView, isPlcSource } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './Timing.module.css'
import { createTimingApi, type TimingSummary } from './timingApi.ts'
import {
  actionName, analyze, createsLoop, exportFormats, generate, MAX_ACTIONS, MAX_MECHANISMS, mechKinds, nextId, normalize, removeAction,
  removeMechanism, round, templates, type Action, type Analysis, type ExportFormat, type MechKind, type TimingChart,
} from './engine.ts'

/** A timing chart glyph for the sidebar: staggered bars on three rows. */
export function IconTimingChart({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="1.5" y="2.5" width="6" height="2.6" rx="1" fill="currentColor" />
    <rect x="6" y="6.7" width="5.5" height="2.6" rx="1" fill="currentColor" opacity=".7" />
    <rect x="10" y="10.9" width="4.5" height="2.6" rx="1" fill="currentColor" opacity=".5" />
    <path d="M7.5 5.1v1.6M11.5 9.3v1.6" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
  </svg>
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
type Edit = (next: TimingChart | ((c: TimingChart) => TimingChart)) => void
const ms = (value: number) => `${round(value)} ms`

/** Machine timing chart editor: chart list | Gantt of mechanism actions | action, chart and diagnosis inspector. */
export function TimingModule(entry: PlcWorkfileEntry = {}) {
  const timingApi = useProjectApi(createTimingApi)
  const listFiles = useCallback(() => timingApi.list().then(result => result.timings), [timingApi])
  const { items: charts, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged } =
    usePlcWorkfiles(listFiles, entry)
  const [chart, setChart] = useState<TimingChart | null>(null)
  const loadedId = useRef('')
  const [selected, setSelected] = useState('')
  const [save, setSave] = useState<SaveState>('saved')
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; chart: TimingChart } | null>(null)

  // An agent may have saved charts meanwhile; reload the open one unless it has unsaved edits.
  useOnReturn(() => {
    void refresh()
    if (openId && loadedId.current === openId && !pending.current) void timingApi.get(openId).then(data => {
      if (loadedId.current === openId && !pending.current) setChart(normalize(data))
    }).catch(() => {})
  })

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await timingApi.save(job.id, job.chart)
      setSave(pending.current ? 'dirty' : 'saved')
      const cycle = analyze(normalize(saved)).cycle
      updateSummary(saved.id, { name: saved.name, cycle, targetCycle: saved.targetCycle,
        mechanisms: saved.mechanisms.length, actions: saved.actions.length, updated_at: saved.updated_at })
    } catch (reason) { setSave('failed'); setError(errorText(reason)) }
  }, [timingApi, setError, updateSummary])

  useEffect(() => {
    if (!openId) { setChart(null); return }
    let current = true
    void flush().then(() => timingApi.get(openId)).then(data => {
      if (!current) return
      loadedId.current = openId
      const next = normalize(data)
      setChart(next)
      setSelected(next.actions[0]?.id ?? '')
      setSave('saved')
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false; loadedId.current = '' }
  }, [timingApi, openId, flush, setError])

  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [chart, flush])
  useEffect(() => () => { void flush() }, [flush])

  const edit: Edit = next => {
    if (locked || !openId || loadedId.current !== openId) return
    setChart(current => {
      if (!current) return current
      const value = typeof next === 'function' ? next(current) : next
      pending.current = { id: openId, chart: value }
      return value
    })
    setSave('dirty')
  }

  const create = async (source: TimingChart) => {
    if (locked) return
    setError('')
    try {
      const created = await timingApi.create(source)
      setCreating(false)
      await refresh(created.id)
      inventoryChanged()
    } catch (reason) { setError(errorText(reason)) }
  }

  const opened = openId && loadedId.current === openId ? chart : null
  return <section className={`${plc.page} ${cam.page} ${styles.page}`} aria-labelledby="timing-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="timing-title">时序图</h1>
        <span>排各机构动作的先后和重叠，算出节拍、关键路径和冲突，生成步序功能块。</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}>
          <IconPlusOutlineRegular size={14} />新建时序图
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。时序图可以查看和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {charts === null ? <p className={plc.muted} role="status">正在读取时序图…</p>
      : charts.length === 0 ? <div className={plc.empty}>
        <IconTimingChart size={32} />
        <strong>还没有时序图</strong>
        <span>从取放单元、压装工位等模板开始，或建一张空白图，逐个添加机构和动作。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建时序图</KitButton>
      </div>
      : <div className={cam.shell}>
        <nav className={`${plc.libraryNav} ${cam.nav}`} aria-label="时序图列表">
          <h2 id="timing-list">时序图（{charts.length}）</h2>
          <ul aria-labelledby="timing-list">{charts.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => setOpenId(c.id)}>
              <IconTimingChart size={16} />
              <span className={cam.navText}><span>{c.name}</span><small>{c.actions} 个动作 · {ms(c.cycle)}</small></span>
            </button>
          </li>)}</ul>
        </nav>
        {opened ? <TimingWorkspace chart={opened} selected={selected} setSelected={setSelected} save={save} locked={locked}
          charts={charts} openId={openId} onOpen={setOpenId} edit={edit}
          onExport={() => setExporting(true)} onRemove={() => setRemoving(true)} />
          : !openId || error ? <div className={cam.loading}>
            <Select label="选择时序图" value={openId} onChange={setOpenId} options={charts.map(file => ({ value: file.id, label: file.name }))} />
          </div> : <p className={`${plc.muted} ${cam.loading}`} role="status">正在读取…</p>}
      </div>}
    {creating && !locked && <NewTimingDialog close={() => setCreating(false)} create={create} />}
    {exporting && opened && <ExportDialog id={openId} chart={opened} locked={locked} close={() => setExporting(false)} />}
    {removing && opened && <Dialog open title={`删除“${opened.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void timingApi.remove(openId).then(async () => { await refresh(); inventoryChanged() }).catch(reason => setError(errorText(reason)))
      }}>
      <p>时序图文件会移到数据目录 plc\timings 下的回收文件夹（.trash），已经导出的文件不受影响。</p>
    </Dialog>}
  </section>
}

function TimingWorkspace({ chart, selected, setSelected, save, locked, charts, openId, onOpen, edit, onExport, onRemove }: {
  chart: TimingChart; selected: string; setSelected(id: string): void; save: SaveState; locked: string
  charts: TimingSummary[]; openId: string; onOpen(id: string): void; edit: Edit; onExport(): void; onRemove(): void
}) {
  const analysis = useMemo(() => analyze(chart), [chart])
  const [tab, setTab] = useState<'action' | 'chart' | 'diagnosis'>('action')
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const errors = analysis.issues.filter(i => i.level === 'error').length
  const level = errors ? 'rigid' : analysis.issues.length ? 'soft' : 'ok'
  const over = chart.targetCycle > 0 ? analysis.cycle - chart.targetCycle : 0
  const choose = (id: string) => { setSelected(id); setTab('action') }

  const addAction = (mechanism: string, afterId?: string) => {
    if (chart.actions.length >= MAX_ACTIONS) return
    const id = nextId('a', chart.actions)
    const anchor = afterId ?? [...chart.actions].filter(a => a.mechanism === mechanism && analysis.times[a.id])
      .sort((a, b) => analysis.times[b.id]!.end - analysis.times[a.id]!.end)[0]?.id
    const action: Action = { id, mechanism, label: '动作', duration: 300, delay: 0, deps: anchor ? [{ action: anchor, edge: 'end' }] : [], zone: '', code: '' }
    edit(c => ({ ...c, actions: [...c.actions, action] }))
    choose(id)
  }

  return <>
    <div className={cam.main}>
      <div className={cam.mainHead}>
        <div className={cam.title}>
          <h2>{chart.name}</h2>
          <span>{chart.mechanisms.length} 个机构 · {chart.actions.length} 个动作 · 功能块 {chart.blockName}
            <span className={cam.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={cam.narrowPicker}><Select label="选择时序图" value={openId} onChange={onOpen}
          options={charts.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <KitButton className={plc.iconAction} aria-label="删除时序图" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={`${cam.metrics} ${styles.metrics}`}>
        <div><dt>节拍</dt><dd>{round(analysis.cycle)} <small>ms</small></dd></div>
        <div data-over={over > 0.5 || undefined}><dt>目标节拍</dt><dd>{chart.targetCycle > 0 ? <>{round(chart.targetCycle)} <small>ms · {over > 0.5 ? `超 ${round(over)}` : `余 ${round(-over)}`}</small></> : <small>未设</small>}</dd></div>
        <div><dt>关键路径</dt><dd>{analysis.criticalCount} <small>个动作</small></dd></div>
        <div><dt>诊断</dt><dd><button type="button" className={cam.health} data-level={level} onClick={() => setTab('diagnosis')}>
          {level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}
          {level === 'ok' ? '无冲突' : errors ? `${errors} 个错误` : `${analysis.issues.length} 个提醒`}</button></dd></div>
      </dl>
      <Gantt chart={chart} analysis={analysis} selected={selected} locked={!!locked} onSelect={choose} edit={edit} onAdd={addAction} />
    </div>
    <aside className={cam.inspector} aria-label="时序图属性">
      <div className={cam.inspectorTabs}>
        <div className={plc.segmented} role="tablist" aria-label="属性">
          {([['action', '动作'], ['chart', '机构与参数'], ['diagnosis', `诊断${analysis.issues.length ? `（${analysis.issues.length}）` : ''}`]] as const)
            .map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
      </div>
      <div className={cam.inspectorBody}>
        {tab === 'action' && <ActionPanel chart={chart} analysis={analysis} id={selected} locked={!!locked} edit={edit}
          onSelect={setSelected} onAddAfter={(m, id) => addAction(m, id)} />}
        {tab === 'chart' && <ChartPanel chart={chart} locked={!!locked} edit={edit} />}
        {tab === 'diagnosis' && <DiagnosisPanel analysis={analysis} chart={chart} onSelect={choose} />}
      </div>
    </aside>
  </>
}

// ---------- Gantt ----------

const ROW = 40, AXIS = 28, PAD = 12, SNAP = 10
function niceStep(raw: number) {
  const base = 10 ** Math.floor(Math.log10(Math.max(raw, 1)))
  return [1, 2, 5, 10].map(f => f * base).find(s => s >= raw) ?? base * 10
}

function Gantt({ chart, analysis, selected, locked, onSelect, edit, onAdd }: {
  chart: TimingChart; analysis: Analysis; selected: string; locked: boolean
  onSelect(id: string): void; edit: Edit; onAdd(mechanism: string): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    const observer = new ResizeObserver(() => setWidth(Math.max(320, node.clientWidth)))
    observer.observe(node)
    setWidth(Math.max(320, node.clientWidth))
    return () => observer.disconnect()
  }, [])
  const drag = useRef<{ id: string; mode: 'move' | 'resize'; x: number; value: number } | null>(null)
  // Keep the time scale steady while dragging; rescale when the drag ends.
  const wanted = Math.max(analysis.cycle, chart.targetCycle, 100) * 1.08
  const [span, setSpan] = useState(wanted)
  useEffect(() => { if (!drag.current) setSpan(wanted) }, [wanted])
  const scale = (width - PAD * 2) / span
  const x = (t: number) => PAD + t * scale
  const rows = chart.mechanisms
  const rowOf = new Map(rows.map((m, i) => [m.id, i]))
  const height = AXIS + Math.max(rows.length, 1) * ROW + 22
  const step = niceStep(span / Math.max(2, width / 90))
  // Hide tick labels under the cycle label.
  const cycleX = x(analysis.cycle), cycleEnd = cycleX + 90 > width
  const covered = (tx: number) => cycleEnd ? tx + 3 < cycleX && tx + 34 > cycleX - 96 : tx + 34 > cycleX && tx < cycleX + 96
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step)
  const flagged = new Set(analysis.issues.filter(i => i.kind === 'zone' || i.kind === 'overlap').flatMap(i => i.actions))
  const yMid = (mechanism: string) => AXIS + (rowOf.get(mechanism) ?? 0) * ROW + ROW / 2

  const down = (event: ReactPointerEvent<SVGRectElement>, a: Action) => {
    onSelect(a.id)
    if (locked || event.button !== 0) return
    const t = analysis.times[a.id]
    if (!t) return
    const rect = event.currentTarget.getBoundingClientRect()
    const mode = event.clientX > rect.right - 8 ? 'resize' : 'move'
    drag.current = { id: a.id, mode, x: event.clientX, value: mode === 'resize' ? a.duration : a.delay }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const move = (event: ReactPointerEvent<SVGRectElement>) => {
    const d = drag.current
    if (!d) return
    const raw = d.value + (event.clientX - d.x) / scale
    const value = Math.max(d.mode === 'resize' ? SNAP : 0, Math.round(raw / SNAP) * SNAP)
    edit(c => ({ ...c, actions: c.actions.map(a => a.id !== d.id ? a : d.mode === 'resize' ? { ...a, duration: value } : { ...a, delay: value }) }))
  }
  const up = () => { drag.current = null; setSpan(Math.max(analysis.cycle, chart.targetCycle, 100) * 1.08) }

  return <div className={styles.gantt}>
    <div className={styles.labels} style={{ height }}>
      <div className={styles.labelAxis} style={{ height: AXIS }}>机构</div>
      {rows.map(m => <div key={m.id} className={styles.label} style={{ height: ROW }}>
        <span><strong>{m.name}</strong><small>{mechKinds.find(k => k.key === m.kind)?.label}</small></span>
        <button type="button" className={styles.addAction} aria-label={`给“${m.name}”添加动作`} title="添加动作" disabled={locked}
          onClick={() => onAdd(m.id)}><IconPlusOutlineRegular size={13} /></button>
      </div>)}
    </div>
    <div className={styles.timeline} ref={box}>
      <svg width={width} height={height} role="img" aria-label={`时序图，节拍 ${round(analysis.cycle)} 毫秒`}>
        <defs>
          <marker id="timing-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L8 4L0 8z" className={styles.arrowHead} />
          </marker>
        </defs>
        {rows.map((m, i) => <rect key={m.id} className={styles.rowBand} data-odd={i % 2 || undefined} x={0} y={AXIS + i * ROW} width={width} height={ROW} />)}
        <g className={styles.axis}>
          {ticks.map(t => <g key={t}><line x1={x(t)} x2={x(t)} y1={AXIS - 4} y2={height} />{!covered(x(t)) && <text x={x(t) + 3} y={AXIS - 9}>{t >= 1000 && step >= 100 ? `${round(t / 1000, 2)} s` : `${round(t)}`}</text>}</g>)}
        </g>
        {chart.targetCycle > 0 && <g className={styles.target} data-over={analysis.cycle > chart.targetCycle + 0.5 || undefined}>
          <line x1={x(chart.targetCycle)} x2={x(chart.targetCycle)} y1={AXIS - 4} y2={height} />
          <text x={x(chart.targetCycle) - 4} y={height - 6} textAnchor="end">目标 {round(chart.targetCycle)}</text>
        </g>}
        <g className={styles.cycle}>
          <line x1={x(analysis.cycle)} x2={x(analysis.cycle)} y1={AXIS - 4} y2={height} />
        </g>
        <g className={styles.links}>
          {chart.actions.flatMap(a => {
            const t = analysis.times[a.id]
            if (!t) return []
            return a.deps.filter(d => analysis.times[d.action]).map(d => {
              const from = chart.actions.find(b => b.id === d.action)!, ft = analysis.times[d.action]!
              const x1 = x(d.edge === 'end' ? ft.end : ft.start), y1 = yMid(from.mechanism)
              const x2 = x(t.start), y2 = yMid(a.mechanism)
              const active = a.id === selected || d.action === selected
              const path = y1 === y2 ? `M${x1},${y1}H${x2}` : `M${x1},${y1 + (y2 > y1 ? 12 : -12)}V${y2}H${x2}`
              return <path key={a.id + d.action + d.edge} d={path} data-active={active || undefined} data-critical={(t.critical && ft.critical) || undefined}
                markerEnd={x2 - x1 > 4 || y1 !== y2 ? 'url(#timing-arrow)' : undefined} />
            })
          })}
        </g>
        {chart.actions.map(a => {
          const t = analysis.times[a.id]
          if (!t || !rowOf.has(a.mechanism)) return null
          const y = AXIS + rowOf.get(a.mechanism)! * ROW + 8
          const w = Math.max(3, x(t.end) - x(t.start))
          const label = a.label || a.id
          return <g key={a.id} className={styles.bar} data-critical={t.critical || undefined} data-selected={a.id === selected || undefined}
            data-flagged={flagged.has(a.id) || undefined}>
            {a.delay > 0 && <line className={styles.wait} x1={x(t.start - a.delay)} x2={x(t.start)} y1={y + 12} y2={y + 12} />}
            {!t.critical && t.slack > 0.5 && <rect className={styles.slack} x={x(t.end)} y={y + 9} width={t.slack * scale} height={6} rx={3} />}
            <rect className={styles.body} x={x(t.start)} y={y} width={w} height={ROW - 16} rx={5}
              tabIndex={0} role="button" aria-label={`${actionName(chart, a.id)}，${round(t.start)} 到 ${round(t.end)} 毫秒`}
              onClick={() => onSelect(a.id)} onPointerDown={event => down(event, a)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(a.id) }
                if (locked || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
                event.preventDefault()
                const delta = (event.key === 'ArrowRight' ? 1 : -1) * SNAP
                edit(c => ({ ...c, actions: c.actions.map(b => b.id !== a.id ? b : event.shiftKey
                  ? { ...b, duration: Math.max(SNAP, b.duration + delta) } : { ...b, delay: Math.max(0, b.delay + delta) }) }))
              }}>
              <title>{`${actionName(chart, a.id)}\n${round(t.start)}–${round(t.end)} ms，时长 ${round(a.duration)} ms${t.critical ? '，关键路径' : `，余量 ${round(t.slack)} ms`}`}</title>
            </rect>
            {w > label.length * 12 + 12 && <text className={styles.barText} x={x(t.start) + 7} y={y + 16}>{label}</text>}
            <rect className={styles.grip} x={x(t.start) + w - 3} y={y + 6} width={2} height={ROW - 28} rx={1} />
          </g>
        })}
        <text className={styles.cycleText} x={cycleEnd ? cycleX - 4 : cycleX + 4} y={AXIS - 9}
          textAnchor={cycleEnd ? 'end' : 'start'}>节拍 {round(analysis.cycle)} ms</text>
      </svg>
    </div>
  </div>
}

// ---------- Inspector ----------

function MsField({ label, value, onCommit, disabled }: { label: string; value: number; onCommit(value: number): void; disabled?: boolean }) {
  const shown = String(round(value))
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const parsed = Number(text.trim().replace(',', '.'))
    if (Number.isFinite(parsed) && parsed >= 0 && text.trim() !== '') { if (parsed !== value) onCommit(Math.min(parsed, 3_600_000)) } else setText(shown)
  }
  return <label className={cam.field}>
    <span>{label}</span>
    <span className={cam.fieldInput}>
      <TextField label={label} value={text} onChange={setText} disabled={!!disabled} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(shown) }} />
      <small>ms</small>
    </span>
  </label>
}

function TextCommit({ label, value, onCommit, disabled, maxLength, placeholder }: {
  label: string; value: string; onCommit(value: string): void; disabled?: boolean; maxLength: number; placeholder?: string
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => { if (text !== value) onCommit(text) }
  return <label className={cam.field}><span>{label}</span>
    <TextField label={label} value={text} maxLength={maxLength} disabled={!!disabled} onChange={setText} onBlur={commit}
      {...(placeholder ? { placeholder } : {})}
      onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(value) }} /></label>
}

function ActionPanel({ chart, analysis, id, locked, edit, onSelect, onAddAfter }: {
  chart: TimingChart; analysis: Analysis; id: string; locked: boolean; edit: Edit
  onSelect(id: string): void; onAddAfter(mechanism: string, id: string): void
}) {
  const action = chart.actions.find(a => a.id === id)
  if (!action) return <p className={cam.hint}>在时序图上点一个动作查看和修改；点机构名右侧的 + 添加动作。拖动动作条改延时，拖右边缘改时长；选中后用 ← → 改延时，Shift + ← → 改时长。</p>
  const t = analysis.times[action.id]
  const set = (patch: Partial<Action>) => edit(c => ({ ...c, actions: c.actions.map(a => a.id === action.id ? { ...a, ...patch } : a) }))
  const candidates = chart.actions.filter(a => a.id !== action.id && !createsLoop(chart, action.id, a.id))
  const options = (current: string) => [...(chart.actions.some(a => a.id === current) && !candidates.some(a => a.id === current) ? [chart.actions.find(a => a.id === current)!] : []), ...candidates]
    .map(a => ({ value: a.id, label: actionName(chart, a.id) }))
  const free = candidates.find(c => !action.deps.some(d => d.action === c.id))
  return <>
    <div className={cam.panelHead}>
      <h3>{actionName(chart, action.id)}</h3>
      <span>{t ? <>{ms(t.start)} – {ms(t.end)} · {t.critical ? <strong className={styles.criticalTag}>关键路径</strong> : `余量 ${ms(t.slack)}`}</> : '未排入（前置条件有误）'}</span>
    </div>
    <div className={cam.fieldGrid}>
      <label className={cam.field}><span>机构</span>
        <Select label="机构" value={action.mechanism} disabled={locked} onChange={mechanism => set({ mechanism })}
          options={chart.mechanisms.map(m => ({ value: m.id, label: m.name }))} /></label>
      <TextCommit label="动作名称" value={action.label} maxLength={40} disabled={locked} onCommit={label => set({ label })} />
      <MsField label="时长" value={action.duration} disabled={locked} onCommit={duration => set({ duration })} />
      <MsField label="延时" value={action.delay} disabled={locked} onCommit={delay => set({ delay })} />
    </div>
    <div className={cam.panelHead}>
      <h3>开始条件</h3>
      <span>{action.deps.length ? '下列条件全部满足后，再等延时开始。' : '没有前置条件：循环开始后按延时开始。'}</span>
    </div>
    <ul className={styles.deps}>
      {action.deps.map((d, i) => <li key={i}>
        <Select label={`前置动作 ${i + 1}`} value={d.action} disabled={locked} options={options(d.action)}
          onChange={value => set({ deps: action.deps.map((x, j) => j === i ? { ...x, action: value } : x) })} />
        <Select label={`前置时刻 ${i + 1}`} value={d.edge} disabled={locked} options={[{ value: 'end', label: '结束后' }, { value: 'start', label: '开始后' }]}
          onChange={value => set({ deps: action.deps.map((x, j) => j === i ? { ...x, edge: value as 'end' | 'start' } : x) })} />
        <KitButton className={plc.iconAction} aria-label={`删除前置条件 ${i + 1}`} disabled={locked}
          onClick={() => set({ deps: action.deps.filter((_, j) => j !== i) })}><IconTrashOutlineRegular size={14} /></KitButton>
      </li>)}
    </ul>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || !free || action.deps.length >= 20}
        onClick={() => free && set({ deps: [...action.deps, { action: free.id, edge: 'end' }] })}><IconPlusOutlineRegular size={14} />添加条件</KitButton>
    </div>
    <div className={cam.panelHead}><h3>其他</h3></div>
    <div className={cam.fieldGrid}>
      <TextCommit label="干涉区" value={action.zone} maxLength={32} disabled={locked} placeholder="如 压装区" onCommit={zone => set({ zone })} />
      <TextCommit label="程序名" value={action.code} maxLength={32} disabled={locked} placeholder="默认 A01…" onCommit={code => set({ code })} />
    </div>
    <p className={cam.hint}>同名干涉区里不同机构的动作不能同时进行。程序名用于生成的 _Cmd / _Done 变量，须为字母开头的标识符。</p>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || chart.actions.length >= MAX_ACTIONS} onClick={() => onAddAfter(action.mechanism, action.id)}>
        <IconPlusOutlineRegular size={14} />在此后添加</KitButton>
      <KitButton className={plc.button} disabled={locked} onClick={() => {
        const next = chart.actions.find(a => a.deps.some(d => d.action === action.id))?.id ?? ''
        edit(c => removeAction(c, action.id)); onSelect(next)
      }}><IconTrashOutlineRegular size={14} />删除动作</KitButton>
    </div>
  </>
}

function ChartPanel({ chart, locked, edit }: { chart: TimingChart; locked: boolean; edit: Edit }) {
  const [removing, setRemoving] = useState('')
  const victim = chart.mechanisms.find(m => m.id === removing)
  const count = chart.actions.filter(a => a.mechanism === removing).length
  const setMech = (id: string, patch: { name?: string; kind?: MechKind }) =>
    edit(c => ({ ...c, mechanisms: c.mechanisms.map(m => m.id === id ? { ...m, ...patch } : m) }))
  const move = (index: number, delta: number) => edit(c => {
    const list = [...c.mechanisms]
    const [item] = list.splice(index, 1)
    list.splice(index + delta, 0, item!)
    return { ...c, mechanisms: list }
  })
  return <>
    <div className={cam.fieldGrid}>
      <TextCommit label="名称" value={chart.name} maxLength={64} disabled={locked} onCommit={name => name.trim() && edit(c => ({ ...c, name: name.trim() }))} />
      <MsField label="目标节拍（0 为不设）" value={chart.targetCycle} disabled={locked} onCommit={targetCycle => edit(c => ({ ...c, targetCycle }))} />
      <TextCommit label="功能块名" value={chart.blockName} maxLength={64} disabled={locked} onCommit={blockName => edit(c => ({ ...c, blockName: blockName.trim() || 'FB_Sequence' }))} />
    </div>
    <TextCommit label="说明" value={chart.description} maxLength={500} disabled={locked} onCommit={description => edit(c => ({ ...c, description }))} />
    <div className={cam.panelHead}><h3>机构（{chart.mechanisms.length}）</h3><span>一个机构占时序图的一行，可上下调整顺序。</span></div>
    <ul className={styles.mechs}>
      {chart.mechanisms.map((m, i) => <li key={m.id}>
        <TextField label={`机构 ${i + 1} 名称`} value={m.name} maxLength={40} disabled={locked}
          onChange={name => setMech(m.id, { name })} onBlur={() => { if (!m.name.trim()) setMech(m.id, { name: '机构' }) }} />
        <Select label={`机构 ${i + 1} 类型`} value={m.kind} disabled={locked} options={mechKinds.map(k => ({ value: k.key, label: k.label }))}
          onChange={kind => setMech(m.id, { kind: kind as MechKind })} />
        <span className={styles.mechTools}>
          <KitButton className={plc.iconAction} aria-label={`上移 ${m.name}`} disabled={locked || i === 0} onClick={() => move(i, -1)}>↑</KitButton>
          <KitButton className={plc.iconAction} aria-label={`下移 ${m.name}`} disabled={locked || i === chart.mechanisms.length - 1} onClick={() => move(i, 1)}>↓</KitButton>
          <KitButton className={plc.iconAction} aria-label={`删除 ${m.name}`} disabled={locked || chart.mechanisms.length <= 1} onClick={() => setRemoving(m.id)}>
            <IconTrashOutlineRegular size={14} /></KitButton>
        </span>
      </li>)}
    </ul>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || chart.mechanisms.length >= MAX_MECHANISMS}
        onClick={() => edit(c => ({ ...c, mechanisms: [...c.mechanisms, { id: nextId('m', c.mechanisms), name: `机构 ${c.mechanisms.length + 1}`, kind: 'cylinder' }] }))}>
        <IconPlusOutlineRegular size={14} />添加机构</KitButton>
    </div>
    {victim && <Dialog open title={`删除机构“${victim.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving('') }}
      onConfirm={() => { edit(c => removeMechanism(c, victim.id)); setRemoving('') }}>
      <p>{count ? `它的 ${count} 个动作也会删除，等待这些动作的开始条件一并去掉。` : '这个机构还没有动作。'}</p>
    </Dialog>}
  </>
}

function DiagnosisPanel({ analysis, chart, onSelect }: { analysis: Analysis; chart: TimingChart; onSelect(id: string): void }) {
  const errors = analysis.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : analysis.issues.length ? 'soft' : 'ok'
  const critical = analysis.order.filter(id => analysis.times[id]!.critical).sort((a, b) => analysis.times[a]!.start - analysis.times[b]!.start)
  return <>
    <div className={cam.verdict} data-level={level}>
      {level === 'ok' ? <IconCheckCircleOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}
      <div><strong>{level === 'ok' ? '没有冲突' : errors.length ? `${errors.length} 个错误需要修正` : '有需要留意的地方'}</strong>
        <span>{level === 'ok' ? '没有循环等待、干涉和同机构重叠。' : errors.length ? '循环等待和缺失的条件会使步序无法生成；干涉区冲突会撞机。' : '同机构动作重叠通常是条件漏设；超目标节拍时可缩短关键路径上的动作。'}</span></div>
    </div>
    {analysis.issues.length > 0 && <ul className={cam.issues}>
      {analysis.issues.map((issue, i) => <li key={i} data-kind={issue.level}>
        <button type="button" onClick={() => issue.actions[0] && onSelect(issue.actions[0])}>{issue.text}</button>
      </li>)}
    </ul>}
    <div className={cam.panelHead}><h3>关键路径</h3><span>这些动作决定节拍，缩短其中任何一个都会缩短节拍。</span></div>
    <ol className={styles.path}>
      {critical.map(id => <li key={id}><button type="button" onClick={() => onSelect(id)}>
        <span>{actionName(chart, id)}</span><small>{ms(analysis.times[id]!.start)} – {ms(analysis.times[id]!.end)}</small></button></li>)}
    </ol>
  </>
}

// ---------- Dialogs ----------

function NewTimingDialog({ close, create }: { close(): void; create(chart: TimingChart): Promise<void> }) {
  const [template, setTemplate] = useState('pick')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建时序图" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.chart), name: name.trim() || chosen.chart.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={cam.newDialog}>
      <label className={cam.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.chart.name} onChange={setName} autoFocus /></label>
      <div className={cam.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <TemplatePreview chart={t.chart} />
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
    </div>
  </Dialog>
}

function TemplatePreview({ chart }: { chart: TimingChart }) {
  const { times, cycle } = analyze(chart)
  const rows = new Map(chart.mechanisms.map((m, i) => [m.id, i]))
  const h = 26 / Math.max(rows.size, 1)
  return <svg className={cam.templateCurve} width="60" height="32" viewBox="0 0 60 32" aria-hidden="true">
    {chart.actions.map(a => times[a.id] && <rect key={a.id} className={styles.previewBar} x={3 + times[a.id]!.start / Math.max(cycle, 1) * 54}
      y={3 + (rows.get(a.mechanism) ?? 0) * h} width={Math.max(1.5, a.duration / Math.max(cycle, 1) * 54)} height={Math.max(2, h - 1.5)} rx={1} />)}
  </svg>
}

function ExportDialog({ id, chart, locked, close }: { id: string; chart: TimingChart; locked: string; close(): void }) {
  const timingApi = useProjectApi(createTimingApi)
  const [format, setFormat] = useState<ExportFormat>('siemens_scl')
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(chart, format), [chart, format])
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  return <Dialog open hideActions title="导出时序图" onOpenChange={value => { if (!value) close() }}>
    <div className={cam.exportDialog}>
      <div className={cam.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={cam.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        {output.help && <p className={cam.hint}>{output.help}</p>}
        <CodeView className={cam.preview} label="导出预览" source={output.content} plain={!isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} disabled={!output.help} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void timingApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked || !output.help} onClick={() => {
            setError('')
            void timingApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
