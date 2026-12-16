import { AnalysisButton } from '../../linkscope/AnalysisButton.tsx'
import { useProjectApi, useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, IconWarningTriangleOutlineRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { usePlcWorkfiles, type PlcWorkfileEntry } from '../usePlcWorkfiles.ts'
import { useOnReturn } from '../useOnReturn.ts'
import { CodeView, isPlcSource } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import tools from '../../tools/Tools.module.css'
import { PathTool } from '../../tools/MotionTools.tsx'
import { AxesTool } from '../../tools/process/ProcessTools.tsx'
import styles from './Motion.module.css'
import { createMotionApi, type MotionSummary } from './motionApi.ts'
import {
  exportFormats, generate, MAX_AXES, nextAxisId, normalize, plan, round, stateAt, syncModes, templates,
  type Axis, type AxisPlan, type ExportFormat, type Motion, type Plan, type SyncMode,
} from './engine.ts'

/** A point-to-point glyph: two points joined by an S-shaped velocity ramp. */
export function IconMotionPath({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="3" cy="12" r="1.6" stroke="currentColor" strokeWidth="1.2" />
    <circle cx="13" cy="4" r="1.6" stroke="currentColor" strokeWidth="1.2" />
    <path d="M4.6 12C8 12 8 4 11.4 4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
type Edit = (next: Motion | ((s: Motion) => Motion)) => void
type Tab = 'axis' | 'plan' | 'segments' | 'check'
const modeLabel = (mode: string) => syncModes.find(m => m.key === mode)?.label ?? mode
const sig = (v: number) => !Number.isFinite(v) ? '—' : Math.abs(v) < 1e-9 ? '0' : String(Number(v.toPrecision(4)))
const ms = (s: number) => Number.isFinite(s) ? `${round(s * 1000, s < 1 ? 1 : 0)}` : '—'

export const motionTabs = { point: '点到点', path: '平面轨迹', axes: '多轴协同' }
export type MotionTab = keyof typeof motionTabs

export function MotionModule({ initial = 'point', ...entry }: PlcWorkfileEntry & { initial?: MotionTab | undefined } = {}) {
  const motionApi = useProjectApi(createMotionApi)
  const initialMode = entry.initialId || entry.initialCreate ? 'point' : initial
  const [mode, setMode] = useState(initialMode)
  const [visited, setVisited] = useState(() => new Set([initialMode]))
  const hasPlans = visited.has('point')
  const listFiles = useCallback(() => motionApi.list().then(result => result.motions), [motionApi])
  const { items, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged } =
    usePlcWorkfiles(listFiles, entry, hasPlans)
  const [motion, setMotion] = useState<Motion | null>(null)
  const loadedId = useRef('')
  const [save, setSave] = useState<SaveState>('saved')
  useWorkbenchFocus({ tab: mode, motionId: mode === 'point' ? openId : undefined, dirty: mode === 'point' && save !== 'saved' })
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; motion: Motion } | null>(null)

  useOnReturn(() => {
    if (!hasPlans) return
    void refresh()
    if (openId && loadedId.current === openId && !pending.current) void motionApi.get(openId).then(data => {
      if (loadedId.current === openId && !pending.current) setMotion(normalize(data))
    }).catch(() => {})
  })

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await motionApi.save(job.id, job.motion)
      setSave(pending.current ? 'dirty' : 'saved')
      const total = plan(normalize(saved)).time
      updateSummary(saved.id, { name: saved.name, mode: saved.mode, axes: saved.axes.length, time: round(total, 4), updated_at: saved.updated_at })
    } catch (reason) { setSave('failed'); setError(errorText(reason)) }
  }, [motionApi, setError, updateSummary])

  useEffect(() => {
    if (!openId) { setMotion(null); return }
    let current = true
    void flush().then(() => motionApi.get(openId)).then(data => {
      if (!current) return
      loadedId.current = openId
      setMotion(normalize(data))
      setSave('saved')
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false; loadedId.current = '' }
  }, [motionApi, openId, flush, setError])

  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [motion, flush])
  useEffect(() => () => { void flush() }, [flush])

  const edit: Edit = next => {
    if (locked || !openId || loadedId.current !== openId) return
    setMotion(current => {
      if (!current) return current
      const value = typeof next === 'function' ? next(current) : next
      pending.current = { id: openId, motion: value }
      return value
    })
    setSave('dirty')
  }

  const create = async (source: Motion) => {
    if (locked) return
    setError('')
    try {
      const created = await motionApi.create(source)
      setCreating(false)
      await refresh(created.id)
      inventoryChanged()
    } catch (reason) { setError(errorText(reason)) }
  }

  const opened = openId && loadedId.current === openId ? motion : null
  return <section className={`${plc.page} ${cam.page} ${styles.page}`} aria-labelledby="motion-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="motion-title">运动规划</h1>
        <span>{mode === 'point' ? '按轴限值规划梯形或 S 曲线，检查多轴同步和直线插补。'
          : mode === 'path' ? '组合直线与圆弧，检查拐角速度并导出运动指令。' : '模拟电子齿轮、同步误差与料段张力，对比各轴响应。'}</span>
      </div>
      <div className={plc.toolbar}>
        <AnalysisButton mode="motion"/>
        <div className={plc.segmented} role="group" aria-label="规划方式">
          {(Object.keys(motionTabs) as MotionTab[]).map(key => <button type="button" key={key} aria-pressed={mode === key}
            onClick={() => { setVisited(previous => new Set(previous).add(key)); setMode(key) }}>{motionTabs[key]}</button>)}
        </div>
        {mode === 'point' && <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}>
          <IconPlusOutlineRegular size={14} />新建规划
        </KitButton>}
      </div>
    </header>
    {visited.has('path') && <div className={`${tools.content} ${styles.experiment}`} hidden={mode !== 'path'}><PathTool /></div>}
    {visited.has('axes') && <div className={`${tools.content} ${styles.experiment}`} hidden={mode !== 'axes'}><AxesTool /></div>}
    <div className={styles.plans} hidden={mode !== 'point'}>
    {locked && <p className={plc.licence} role="status">{locked}。规划可以查看和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {items === null ? <p className={plc.muted} role="status">正在读取规划…</p>
      : items.length === 0 ? <div className={plc.empty}>
        <IconMotionPath size={32} />
        <strong>还没有运动规划</strong>
        <span>从单轴、龙门直线插补、取放同步或定时分度模板开始，填入行程和轴的动态限值。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建规划</KitButton>
      </div>
      : <div className={cam.shell}>
        <nav className={`${plc.libraryNav} ${cam.nav}`} aria-label="规划列表">
          <h2 id="motion-list">规划（{items.length}）</h2>
          <ul aria-labelledby="motion-list">{items.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => setOpenId(c.id)}>
              <IconMotionPath size={16} />
              <span className={cam.navText}><span>{c.name}</span><small>{modeLabel(c.mode)} · {c.axes} 轴 · {ms(c.time)} ms</small></span>
            </button>
          </li>)}</ul>
        </nav>
        {opened ? <MotionWorkspace motion={opened} save={save} locked={locked} items={items} openId={openId} onOpen={setOpenId} edit={edit}
          onExport={() => setExporting(true)} onRemove={() => setRemoving(true)} />
          : !openId || error ? <div className={cam.loading}>
            <Select label="选择规划" value={openId} onChange={setOpenId} options={items.map(file => ({ value: file.id, label: file.name }))} />
          </div> : <p className={`${plc.muted} ${cam.loading}`} role="status">正在读取…</p>}
      </div>}
    </div>
    {creating && !locked && <NewMotionDialog close={() => setCreating(false)} create={create} />}
    {exporting && opened && <ExportDialog id={openId} motion={opened} locked={locked} close={() => setExporting(false)} />}
    {removing && opened && <Dialog open title={`删除“${opened.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void motionApi.remove(openId).then(async () => { await refresh(); inventoryChanged() }).catch(reason => setError(errorText(reason)))
      }}>
      <p>规划文件会移到数据目录 plc\motions 下的回收文件夹（.trash），已经导出的文件不受影响。</p>
    </Dialog>}
  </section>
}

function MotionWorkspace({ motion, save, locked, items, openId, onOpen, edit, onExport, onRemove }: {
  motion: Motion; save: SaveState; locked: string; items: MotionSummary[]; openId: string; onOpen(id: string): void; edit: Edit
  onExport(): void; onRemove(): void
}) {
  const pl = useMemo(() => plan(motion), [motion])
  const [tab, setTab] = useState<Tab>('axis')
  const [selected, setSelected] = useState(motion.axes[0]?.id ?? '')
  const index = Math.max(0, motion.axes.findIndex(a => a.id === selected))
  const axis = motion.axes[index]
  const ap = pl.axes[index]
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const errors = pl.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : pl.issues.length ? 'soft' : 'ok'
  const verdict = errors.length ? `${errors.length} 个错误` : pl.issues.length ? `${pl.issues.length} 个提醒` : '可行'
  const sCost = ap && ap.trapezoid > 0 && ap.jPeak > 0 ? ap.fastest - ap.trapezoid : null
  return <>
    <div className={cam.main}>
      <div className={cam.mainHead}>
        <div className={cam.title}>
          <h2>{motion.name}</h2>
          <span>{modeLabel(motion.mode)} · {motion.timeMode === 'fixed' ? `指定 ${motion.duration} s` : '最快'} · {motion.axes.length} 轴
            <span className={cam.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={cam.narrowPicker}><Select label="选择规划" value={openId} onChange={onOpen} options={items.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <KitButton className={plc.iconAction} aria-label="删除规划" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={`${cam.metrics} ${styles.metrics}`}>
        <div><dt>总时间</dt><dd>{ms(pl.time)} <small>ms</small></dd></div>
        <div><dt>{axis?.name ?? '轴'} 速度</dt><dd>{ap ? sig(ap.vPeak) : '—'} <small>{axis ? `${axis.unit}/s` : ''}</small></dd></div>
        <div><dt>{axis?.name ?? '轴'} 加速度</dt><dd>{ap ? sig(Math.max(ap.aPeak, ap.dPeak)) : '—'} <small>{axis ? `${axis.unit}/s²` : ''}</small></dd></div>
        <div><dt>S 曲线代价</dt><dd>{sCost === null ? '—' : '+' + ms(sCost)} <small>{sCost === null ? (ap && !ap.jPeak ? '梯形' : '') : 'ms'}</small></dd></div>
        <div><dt>规划</dt><dd><button type="button" className={cam.health} data-level={level} onClick={() => setTab('check')}>
          {level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}{verdict}</button></dd></div>
      </dl>
      <ProfileChart motion={motion} pl={pl} selected={index} />
      <AxisTable motion={motion} pl={pl} selected={index} onSelect={id => setSelected(id)} />
    </div>
    <aside className={cam.inspector} aria-label="规划参数">
      <div className={cam.inspectorTabs}>
        <div className={plc.segmented} role="tablist" aria-label="参数">
          {([['axis', axis ? `轴 ${axis.name}` : '轴'], ['plan', '规划'], ['segments', '分段'], ['check', '检查']] as const)
            .map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
      </div>
      <div className={cam.inspectorBody}>
        {tab === 'axis' && <AxisPanel motion={motion} axis={axis} locked={!!locked} edit={edit} onSelect={setSelected} />}
        {tab === 'plan' && <PlanPanel motion={motion} pl={pl} locked={!!locked} edit={edit} />}
        {tab === 'segments' && <SegmentsPanel axis={axis} ap={ap} />}
        {tab === 'check' && <CheckPanel motion={motion} pl={pl} />}
      </div>
    </aside>
  </>
}

// ---------- Chart ----------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 640, height: 300 })
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const read = () => setSize({ width: Math.max(320, node.clientWidth), height: Math.max(240, node.clientHeight) })
    const observer = new ResizeObserver(read)
    observer.observe(node)
    read()
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

const BANDS = [
  { key: 'p', label: '位置 % 行程', lo: 0, hi: 100 },
  { key: 'v', label: '速度 % 限值', lo: 0, hi: 100 },
  { key: 'a', label: '加速度 % 限值', lo: -100, hi: 100 },
] as const

/** Three bands sharing one time axis: travel, speed and acceleration of every axis as a share of its own stroke and limits. */
function ProfileChart({ motion, pl, selected }: { motion: Motion; pl: Plan; selected: number }) {
  const [box, size] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const width = size.width, H = Math.min(size.height, 560), L = 56, R = 16, T = 18, B = 22, GAP = 22
  const w = width - L - R
  const bandH = (H - T - B - GAP * 2) / 3
  const total = Math.max(pl.time, 1e-9)
  const x = (t: number) => L + t / total * w
  const y = (band: number, pct: number) => {
    const b = BANDS[band]!
    const top = T + band * (bandH + GAP)
    return top + bandH - (Math.max(b.lo - 10, Math.min(b.hi + 10, pct)) - b.lo) / (b.hi - b.lo) * bandH
  }
  const N = Math.min(800, Math.max(60, Math.round(w)))
  const curves = useMemo(() => pl.axes.map((p, i) => {
    const a = motion.axes[i]!, stroke = Math.abs(a.end - a.start)
    const pts = Array.from({ length: N + 1 }, (_, k) => {
      const t = k / N * total, s = stateAt(p, t)
      return { t, p: stroke ? s.p * p.sign / stroke * 100 : 0, v: Math.abs(s.v) / a.vmax * 100, a: s.a * p.sign / (s.a * p.sign >= 0 ? a.amax : a.dmax) * 100 }
    })
    return { id: p.id, pts }
  }), [pl, motion.axes, N, total])
  if (!pl.axes.length) return <div className={styles.chart}><p className={`${cam.hint} ${styles.noTrace}`}>参数有错误，无法规划。请在“检查”中查看。</p></div>
  const path = (pts: { t: number; p: number; v: number; a: number }[], band: number, key: 'p' | 'v' | 'a') =>
    pts.map((q, k) => `${k ? 'L' : 'M'}${x(q.t).toFixed(1)},${y(band, q[key]).toFixed(1)}`).join('')
  const sa = motion.axes[selected], sp = pl.axes[selected]
  const st = hover !== null && sp ? stateAt(sp, hover) : null
  const order = curves.map((_, i) => i).filter(i => i !== selected).concat(selected)
  return <div className={styles.chart}>
    <div className={styles.legend} aria-hidden="true">
      {motion.axes.map((a, i) => <span key={a.id} data-axis={i} data-selected={i === selected || undefined}>{a.name}</span>)}
      {st && sa && <b>{ms(hover!)} ms · {sa.name} {sig(sa.start + st.p)} {sa.unit} · {sig(st.v)} {sa.unit}/s · {sig(st.a)} {sa.unit}/s²</b>}
    </div>
    <div className={styles.plot} ref={box}><svg width={width} height={H} role="img"
      aria-label={`位置、速度和加速度曲线，总时间 ${ms(pl.time)} ms`}
      onPointerMove={event => { const r = event.currentTarget.getBoundingClientRect(); const t = (event.clientX - r.left - L) / w * total; setHover(t >= 0 && t <= total ? t : null) }}
      onPointerLeave={() => setHover(null)}>
      <g className={styles.grid}>
        {BANDS.map((b, i) => <g key={b.key}>
          {(b.lo < 0 ? [b.lo, 0, b.hi] : [b.lo, 50, b.hi]).map(v => <g key={v}>
            <line x1={L} x2={L + w} y1={y(i, v)} y2={y(i, v)} data-edge={Math.abs(v) === 100 || undefined} />
            <text x={L - 6} y={y(i, v) + 3.5} textAnchor="end">{v}</text>
          </g>)}
          <text className={styles.bandName} x={L} y={T + i * (bandH + GAP) - 8}>{b.label}</text>
        </g>)}
        {[0, .25, .5, .75, 1].map(f => <text key={f} x={L + w * f} y={H - 6} textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>{ms(total * f)} ms</text>)}
      </g>
      {order.map(i => <g key={curves[i]!.id} className={styles.axis} data-axis={i} data-selected={i === selected || undefined}>
        <path d={path(curves[i]!.pts, 0, 'p')} /><path d={path(curves[i]!.pts, 1, 'v')} /><path d={path(curves[i]!.pts, 2, 'a')} />
      </g>)}
      {hover !== null && <line className={styles.cursor} x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} />}
    </svg></div>
  </div>
}

function AxisTable({ motion, pl, selected, onSelect }: { motion: Motion; pl: Plan; selected: number; onSelect(id: string): void }) {
  return <div className={cam.tableScroll}>
    <table className={`${plc.table} ${styles.axisTable}`} aria-label="各轴结果">
      <thead><tr><th>轴</th><th>行程</th><th>时间 ms</th><th>速度</th><th>加速度</th><th>减速度</th><th>加加速度</th><th>最快 ms</th></tr></thead>
      <tbody>{motion.axes.map((a, i) => {
        const p = pl.axes[i]
        const bad = pl.issues.some(x => x.axis === a.id && x.level === 'error')
        return <tr key={a.id} aria-selected={i === selected} onClick={() => onSelect(a.id)}>
          <td><button type="button" className={styles.axisName} data-axis={i} aria-label={`选择轴 ${a.name}`} onClick={() => onSelect(a.id)}>{a.name}</button></td>
          <td>{sig(a.start)} → {sig(a.end)} <small>{a.unit}</small></td>
          <td data-bad={bad || undefined}>{p ? ms(p.time) : '—'}</td>
          <td>{p ? sig(p.vPeak) : '—'} <small>/ {sig(a.vmax)}</small></td>
          <td>{p ? sig(p.aPeak) : '—'} <small>/ {sig(a.amax)}</small></td>
          <td>{p ? sig(p.dPeak) : '—'} <small>/ {sig(a.dmax)}</small></td>
          <td>{p ? (p.jPeak ? sig(p.jPeak) : '梯形') : '—'}</td>
          <td>{p ? ms(p.fastest) : '—'}</td>
        </tr>
      })}</tbody>
    </table>
  </div>
}

// ---------- Inspector ----------

function NumberCommit({ label, value, onCommit, disabled, unit, min = -1e9, max = 1e12 }: {
  label: string; value: number; onCommit(value: number): void; disabled?: boolean; unit?: string; min?: number; max?: number
}) {
  const shown = String(round(value, 6))
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const parsed = Number(text.trim().replace(',', '.'))
    if (text.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) { if (parsed !== value) onCommit(parsed) } else setText(shown)
  }
  return <label className={cam.field}><span>{label}</span>
    <span className={`${cam.fieldInput} ${styles.unitField}`}>
      <TextField label={label} value={text} onChange={setText} disabled={!!disabled} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(shown) }} />
      {unit && <small>{unit}</small>}
    </span></label>
}

function TextCommit({ label, value, onCommit, disabled, maxLength }: { label: string; value: string; onCommit(value: string): void; disabled?: boolean; maxLength: number }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => { if (text !== value) onCommit(text) }
  return <label className={cam.field}><span>{label}</span>
    <TextField label={label} value={text} maxLength={maxLength} disabled={!!disabled} onChange={setText} onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(value) }} /></label>
}

function AxisPanel({ motion, axis, locked, edit, onSelect }: { motion: Motion; axis: Axis | undefined; locked: boolean; edit: Edit; onSelect(id: string): void }) {
  const add = () => {
    const id = nextAxisId(motion.axes)
    const last = motion.axes.at(-1)
    edit(m => ({ ...m, axes: [...m.axes, { ...(last ?? { unit: 'mm', start: 0, end: 100, vmax: 500, amax: 5000, dmax: 5000, jerk: 100_000 }), id, name: ['X', 'Y', 'Z', 'A', 'B', 'C'][m.axes.length] ?? id.toUpperCase() } as Axis] }))
    onSelect(id)
  }
  const addButton = <div className={cam.segmentActions}>
    <KitButton className={plc.button} disabled={locked || motion.axes.length >= MAX_AXES} onClick={add}><IconPlusOutlineRegular size={14} />添加轴</KitButton>
  </div>
  if (!axis) return <>{addButton}</>
  const set = (patch: Partial<Axis>) => edit(m => ({ ...m, axes: m.axes.map(a => a.id === axis.id ? { ...a, ...patch } : a) }))
  const u = axis.unit
  return <>
    <div className={cam.fieldGrid}>
      <TextCommit label="轴名" value={axis.name} maxLength={24} disabled={locked} onCommit={name => name.trim() && set({ name: name.trim() })} />
      <label className={cam.field}><span>单位</span>
        <Select label="单位" value={u === '°' ? '°' : 'mm'} disabled={locked} options={[{ value: 'mm', label: 'mm（直线）' }, { value: '°', label: '°（旋转）' }]} onChange={unit => set({ unit })} /></label>
    </div>
    <div className={cam.panelHead}><h3>行程</h3><span>从静止到静止。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="起点" value={axis.start} unit={u} disabled={locked} onCommit={start => set({ start })} />
      <NumberCommit label="终点" value={axis.end} unit={u} disabled={locked} onCommit={end => set({ end })} />
    </div>
    <div className={cam.panelHead}><h3>动态限值</h3><span>按工艺对象或驱动器的允许值填写。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="最大速度" value={axis.vmax} unit={`${u}/s`} min={1e-9} disabled={locked} onCommit={vmax => set({ vmax })} />
      <NumberCommit label="加加速度（0 = 梯形）" value={axis.jerk} unit={`${u}/s³`} min={0} disabled={locked} onCommit={jerk => set({ jerk })} />
      <NumberCommit label="最大加速度" value={axis.amax} unit={`${u}/s²`} min={1e-9} disabled={locked} onCommit={amax => set({ amax })} />
      <NumberCommit label="最大减速度" value={axis.dmax} unit={`${u}/s²`} min={1e-9} disabled={locked} onCommit={dmax => set({ dmax })} />
    </div>
    <p className={cam.hint}>加加速度一般取加速度的 10–50 倍；越小越平稳，时间越长。达到最大加速度所需时间 = 加速度 / 加加速度。</p>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || motion.axes.length >= MAX_AXES} onClick={add}><IconPlusOutlineRegular size={14} />添加轴</KitButton>
      <KitButton className={plc.button} disabled={locked || motion.axes.length <= 1} onClick={() => {
        edit(m => ({ ...m, axes: m.axes.filter(a => a.id !== axis.id) }))
        onSelect(motion.axes.find(a => a.id !== axis.id)?.id ?? '')
      }}><IconTrashOutlineRegular size={14} />删除轴 {axis.name}</KitButton>
    </div>
  </>
}

function PlanPanel({ motion, pl, locked, edit }: { motion: Motion; pl: Plan; locked: boolean; edit: Edit }) {
  const fastest = Math.max(0, ...pl.axes.map(a => a.fastest))
  return <>
    <TextCommit label="名称" value={motion.name} maxLength={64} disabled={locked} onCommit={name => name.trim() && edit(m => ({ ...m, name: name.trim() }))} />
    <TextCommit label="说明" value={motion.description} maxLength={500} disabled={locked} onCommit={description => edit(m => ({ ...m, description }))} />
    <div className={cam.panelHead}><h3>多轴</h3></div>
    <div className={styles.choices} role="radiogroup" aria-label="多轴方式">
      {syncModes.map(m => <button key={m.key} type="button" role="radio" aria-checked={motion.mode === m.key} disabled={locked}
        onClick={() => edit(s => ({ ...s, mode: m.key as SyncMode }))}><strong>{m.label}</strong><small>{m.hint}</small></button>)}
    </div>
    <div className={cam.panelHead}><h3>时间</h3><span>指定时间时，轴用更低的速度刚好走完，加速度和加加速度仍按限值。</span></div>
    <div className={cam.fieldGrid}>
      <label className={cam.field}><span>方式</span>
        <Select label="时间方式" value={motion.timeMode} disabled={locked} options={[{ value: 'fastest', label: '最快' }, { value: 'fixed', label: '指定时间' }]}
          onChange={timeMode => edit(m => ({ ...m, timeMode: timeMode as Motion['timeMode'], ...(timeMode === 'fixed' && fastest > 0 ? { duration: Number((Math.ceil(fastest * 1.2 * 100) / 100).toPrecision(4)) } : {}) }))} /></label>
      {motion.timeMode === 'fixed' && <NumberCommit label="指定时间" value={motion.duration} unit="s" min={1e-6} max={86_400} disabled={locked} onCommit={duration => edit(m => ({ ...m, duration }))} />}
    </div>
    {fastest > 0 && <p className={cam.hint}>按当前限值最快需要 {ms(fastest)} ms。</p>}
    <div className={cam.panelHead}><h3>导出</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="设定点采样周期" value={motion.cycle} unit="ms" min={0.01} max={10_000} disabled={locked} onCommit={cycle => edit(m => ({ ...m, cycle }))} />
    </div>
  </>
}

function SegmentsPanel({ axis, ap }: { axis: Axis | undefined; ap: AxisPlan | undefined }) {
  if (!axis || !ap) return <p className={cam.hint}>没有可显示的分段。</p>
  let t = 0
  return <>
    <div className={cam.panelHead}><h3>{axis.name} 分段</h3><span>行程 {sig(ap.distance)} {axis.unit}，共 {ms(ap.time)} ms；梯形曲线 {ms(ap.trapezoid)} ms。</span></div>
    <table className={`${plc.table} ${styles.segTable}`} aria-label={`${axis.name} 分段`}>
      <thead><tr><th>段</th><th>开始 ms</th><th>时长 ms</th><th>结束速度</th></tr></thead>
      <tbody>{ap.segments.map((s, k) => {
        const start = t
        t += s.dt
        return <tr key={k}><td>{s.kind}</td><td>{ms(start)}</td><td>{ms(s.dt)}</td><td>{sig(Math.abs(stateAt(ap, Math.min(t, ap.time) - 1e-12).v))}</td></tr>
      })}</tbody>
    </table>
    <dl className={cam.stats}>
      <dt>MC_MoveAbsolute Velocity</dt><dd>{sig(ap.vPeak)} {axis.unit}/s</dd>
      <dt>Acceleration / Deceleration</dt><dd>{sig(ap.aPeak)} / {sig(ap.dPeak)} {axis.unit}/s²</dd>
      <dt>Jerk</dt><dd>{ap.jPeak ? `${sig(ap.jPeak)} ${axis.unit}/s³` : '0（梯形）'}</dd>
    </dl>
    <p className={cam.hint}>用这组参数调用 MC_MoveAbsolute 即可复现本曲线；同步到达和直线插补时各轴参数不同，见“导出 › 运动参数表”。</p>
  </>
}

function CheckPanel({ motion, pl }: { motion: Motion; pl: Plan }) {
  const errors = pl.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : pl.issues.length ? 'soft' : 'ok'
  const spread = pl.axes.length > 1 ? Math.max(...pl.axes.map(a => a.time)) - Math.min(...pl.axes.map(a => a.time)) : 0
  return <>
    <div className={cam.verdict} data-level={level}>
      {level === 'ok' ? <IconCheckCircleOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}
      <div><strong>{errors.length ? '规划不可行' : pl.issues.length ? '可行，有提醒' : '可行'}</strong>
        <span>{modeLabel(motion.mode)}，总时间 {ms(pl.time)} ms{motion.mode === 'independent' && spread > 1e-9 ? `，各轴到位相差 ${ms(spread)} ms` : ''}。</span></div>
    </div>
    {pl.issues.length > 0 && <ul className={cam.issues}>{pl.issues.map((i, k) => <li key={k} data-kind={i.level}>{i.text}</li>)}</ul>}
    <p className={cam.hint}>曲线为静止到静止的时间最优轮廓。博途工艺对象须启用加加速度限值（平滑）；不同厂家对 S 曲线细节的处理可能略有差异，节拍要求紧时请以实际轴的跟踪曲线核对。</p>
  </>
}

// ---------- Dialogs ----------

function NewMotionDialog({ close, create }: { close(): void; create(motion: Motion): Promise<void> }) {
  const [template, setTemplate] = useState('single')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建运动规划" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.motion), name: name.trim() || chosen.motion.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={cam.newDialog}>
      <label className={cam.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.motion.name} onChange={setName} autoFocus /></label>
      <div className={cam.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <SpeedPreview motion={t.motion} />
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
    </div>
  </Dialog>
}

function SpeedPreview({ motion }: { motion: Motion }) {
  const pl = plan(motion)
  const p = pl.axes[0]
  const d = Math.max(pl.time, 1e-9), top = Math.max(p?.vPeak ?? 1, 1e-9)
  const path = p ? Array.from({ length: 41 }, (_, k) => {
    const t = k / 40 * d
    return `${k ? 'L' : 'M'}${(3 + t / d * 54).toFixed(1)},${(28 - Math.abs(stateAt(p, t).v) / top * 22).toFixed(1)}`
  }).join('') : ''
  return <svg className={cam.templateCurve} width="60" height="32" viewBox="0 0 60 32" aria-hidden="true"><path d={path} /></svg>
}

function ExportDialog({ id, motion, locked, close }: { id: string; motion: Motion; locked: string; close(): void }) {
  const motionApi = useProjectApi(createMotionApi)
  const [format, setFormat] = useState<ExportFormat>('params_md')
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(motion, format), [motion, format])
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  const preview = output.content.length > 20000 ? output.content.slice(0, 20000) + '\n…' : output.content
  return <Dialog open hideActions title="导出运动规划" onOpenChange={value => { if (!value) close() }}>
    <div className={cam.exportDialog}>
      <div className={cam.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={cam.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        {output.warning && <p className={cam.hint} role="status">{output.warning}</p>}
        <CodeView className={cam.preview} label="导出预览" source={preview} plain={!isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void motionApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked} onClick={() => {
            setError('')
            void motionApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
