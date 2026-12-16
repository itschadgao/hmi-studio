import { useProjectApi } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, IconWarningTriangleOutlineRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { usePlcLicence } from '../PlcModule.tsx'
import { useOnReturn } from '../useOnReturn.ts'
import { CodeView, isPlcSource } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './Sizing.module.css'
import { createSizingApi, type SizingSummary } from './sizingApi.ts'
import {
  analyze, exportFormats, generate, MAX_MOTORS, MAX_MOVES, mechKinds, nextId, normalize, phaseTorque, round, rpm, templates,
  type Analysis, type Drive, type ExportFormat, type Mechanism, type MechKind, type Motor, type Move, type Sizing,
} from './engine.ts'

/** A servo motor glyph: square flange, round body and shaft. */
export function IconServo({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="1.5" y="3.5" width="5" height="9" rx="1" stroke="currentColor" strokeWidth="1.2" />
    <rect x="6.5" y="4.5" width="6" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
    <path d="M12.5 8h2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="4" cy="8" r="1" fill="currentColor" />
  </svg>
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
type Edit = (next: Sizing | ((s: Sizing) => Sizing)) => void
type Tab = 'mechanism' | 'motion' | 'motors' | 'result'
const kindLabel = (kind: string) => mechKinds.find(k => k.key === kind)?.label ?? kind
const fmt = (v: number | null, digits = 3) => v !== null && Number.isFinite(v) ? String(round(v, digits)) : '—'

/** Servo sizing: study list | requirement metrics, speed/torque chart and motor comparison | mechanism, motion, motors and result. */
export function SizingModule({ initialId }: { initialId?: string | undefined } = {}) {
  const sizingApi = useProjectApi(createSizingApi)
  const locked = usePlcLicence()
  const [items, setItems] = useState<SizingSummary[] | null>(null)
  const [openId, setOpenId] = useState('')
  const [sizing, setSizing] = useState<Sizing | null>(null)
  const [save, setSave] = useState<SaveState>('saved')
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; sizing: Sizing } | null>(null)

  const refresh = useCallback(async (select?: string) => {
    try {
      const list = (await sizingApi.list()).sizings
      setItems(list)
      setOpenId(current => select ?? (list.some(c => c.id === current) ? current : list[0]?.id ?? ''))
    } catch (reason) { setError(errorText(reason)); setItems([]) }
  }, [])
  useEffect(() => { void refresh(initialId) }, [refresh, initialId])
  useOnReturn(() => {
    void refresh()
    if (openId && !pending.current) void sizingApi.get(openId).then(data => { if (!pending.current) setSizing(normalize(data)) }).catch(() => {})
  })

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await sizingApi.save(job.id, job.sizing)
      setSave(pending.current ? 'dirty' : 'saved')
      const a = analyze(normalize(saved))
      setItems(list => list?.map(c => c.id === saved.id ? { ...c, name: saved.name, kind: saved.mechanism.kind,
        motor: saved.motors.find(m => m.id === saved.selected)?.name ?? '', peak: round(a.peak), maxSpeed: round(a.maxSpeed, 0), updated_at: saved.updated_at } : c) ?? list)
    } catch (reason) { setSave('failed'); setError(errorText(reason)) }
  }, [])

  useEffect(() => {
    if (!openId) { setSizing(null); return }
    let current = true
    void flush().then(() => sizingApi.get(openId)).then(data => {
      if (!current) return
      setSizing(normalize(data))
      setSave('saved')
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false }
  }, [openId, flush])

  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [sizing, flush])
  useEffect(() => () => { void flush() }, [flush])

  const edit: Edit = next => {
    if (locked || !openId) return
    setSizing(current => {
      if (!current) return current
      const value = typeof next === 'function' ? next(current) : next
      pending.current = { id: openId, sizing: value }
      return value
    })
    setSave('dirty')
  }

  const create = async (source: Sizing) => {
    setError('')
    try {
      const created = await sizingApi.create(source)
      setCreating(false)
      await refresh(created.id)
    } catch (reason) { setError(errorText(reason)) }
  }

  return <section className={`${plc.page} ${cam.page} ${styles.page}`} aria-labelledby="sizing-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="sizing-title">伺服选型</h1>
        <span>按机构和运动算出负载惯量、峰值和有效转矩、转速与再生能量，逐个校核候选电机。</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}>
          <IconPlusOutlineRegular size={14} />新建选型
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。选型可以查看和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {items === null ? <p className={plc.muted} role="status">正在读取选型…</p>
      : items.length === 0 ? <div className={plc.empty}>
        <IconServo size={32} />
        <strong>还没有伺服选型</strong>
        <span>从丝杠、同步带、转盘等模板开始，填入负载和运动，再把样本上的电机数据加进来比较。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建选型</KitButton>
      </div>
      : <div className={cam.shell}>
        <nav className={`${plc.libraryNav} ${cam.nav}`} aria-label="选型列表">
          <h2 id="sizing-list">选型（{items.length}）</h2>
          <ul aria-labelledby="sizing-list">{items.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => setOpenId(c.id)}>
              <IconServo size={16} />
              <span className={cam.navText}><span>{c.name}</span><small>{kindLabel(c.kind)} · {c.motor || '未选电机'}</small></span>
            </button>
          </li>)}</ul>
        </nav>
        {sizing ? <SizingWorkspace sizing={sizing} save={save} locked={locked} items={items} openId={openId} onOpen={setOpenId} edit={edit}
          onExport={() => setExporting(true)} onRemove={() => setRemoving(true)} />
          : <p className={`${plc.muted} ${cam.loading}`} role="status">正在读取…</p>}
      </div>}
    {creating && <NewSizingDialog close={() => setCreating(false)} create={create} />}
    {exporting && sizing && <ExportDialog id={openId} sizing={sizing} locked={locked} close={() => setExporting(false)} />}
    {removing && sizing && <Dialog open title={`删除“${sizing.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void sizingApi.remove(openId).then(() => refresh()).catch(reason => setError(errorText(reason)))
      }}>
      <p>选型文件会移到数据目录 plc\sizings 下的回收文件夹（.trash），已经导出的文件不受影响。</p>
    </Dialog>}
  </section>
}

function SizingWorkspace({ sizing, save, locked, items, openId, onOpen, edit, onExport, onRemove }: {
  sizing: Sizing; save: SaveState; locked: string; items: SizingSummary[]; openId: string; onOpen(id: string): void; edit: Edit
  onExport(): void; onRemove(): void
}) {
  const a = useMemo(() => analyze(sizing), [sizing])
  const [tab, setTab] = useState<Tab>('mechanism')
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const motor = sizing.motors.find(m => m.id === sizing.selected)
  const check = a.motors.find(m => m.id === sizing.selected)
  const inputErrors = a.issues.filter(i => i.level === 'error').length
  const level = inputErrors || (check && !check.ok) ? 'rigid' : check?.issues.length || !motor ? 'soft' : 'ok'
  const verdict = inputErrors ? `${inputErrors} 个输入错误` : !motor ? '未选电机' : !check!.ok ? '不可用' : check!.issues.length ? `${check!.issues.length} 个提醒` : '可用'
  return <>
    <div className={cam.main}>
      <div className={cam.mainHead}>
        <div className={cam.title}>
          <h2>{sizing.name}</h2>
          <span>{kindLabel(sizing.mechanism.kind)} · 减速比 {sizing.drive.ratio} · 循环 {fmt(a.cycle, 0)} ms
            <span className={cam.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={cam.narrowPicker}><Select label="选择选型" value={openId} onChange={onOpen} options={items.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <KitButton className={plc.iconAction} aria-label="删除选型" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={`${cam.metrics} ${styles.metrics}`}>
        <div><dt>最高转速</dt><dd>{fmt(a.maxSpeed, 0)} <small>rpm</small></dd></div>
        <div><dt>峰值转矩{motor ? '' : '（不含转子）'}</dt><dd>{fmt(check?.peak ?? a.peak)} <small>N·m</small></dd></div>
        <div><dt>有效转矩</dt><dd>{fmt(check?.rms ?? a.rms)} <small>N·m</small></dd></div>
        <div data-over={check && check.ratio !== null && check.ratio > sizing.inertiaLimit || undefined}><dt>惯量比</dt>
          <dd>{check ? fmt(check.ratio, 1) : '—'} <small>{check ? `上限 ${sizing.inertiaLimit}` : `负载 ${fmt(a.loadInertia)} kg·cm²`}</small></dd></div>
        <div><dt>{motor ? motor.name : '结论'}</dt><dd><button type="button" className={cam.health} data-level={level} onClick={() => setTab('result')}>
          {level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}{verdict}</button></dd></div>
      </dl>
      <SpeedTorqueChart a={a} motor={motor} />
      <MotorTable sizing={sizing} a={a} locked={!!locked} onSelect={id => edit(s => ({ ...s, selected: id }))} onEdit={() => setTab('motors')} />
    </div>
    <aside className={cam.inspector} aria-label="选型参数">
      <div className={cam.inspectorTabs}>
        <div className={plc.segmented} role="tablist" aria-label="参数">
          {([['mechanism', '机构'], ['motion', '运动'], ['motors', `电机（${sizing.motors.length}）`], ['result', '结论']] as const)
            .map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
      </div>
      <div className={cam.inspectorBody}>
        {tab === 'mechanism' && <MechanismPanel sizing={sizing} a={a} locked={!!locked} edit={edit} />}
        {tab === 'motion' && <MotionPanel sizing={sizing} a={a} locked={!!locked} edit={edit} />}
        {tab === 'motors' && <MotorsPanel sizing={sizing} locked={!!locked} edit={edit} />}
        {tab === 'result' && <ResultPanel sizing={sizing} a={a} />}
      </div>
    </aside>
  </>
}

// ---------- Chart ----------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 640, height: 240 })
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const read = () => setSize({ width: Math.max(320, node.clientWidth), height: Math.max(200, node.clientHeight) })
    const observer = new ResizeObserver(read)
    observer.observe(node)
    read()
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

function niceMax(v: number) {
  if (v <= 0) return 1
  const base = 10 ** Math.floor(Math.log10(v))
  return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(f => f * base).find(s => s >= v) ?? 10 * base)
}

/** Motor speed (area, left axis) and motor torque (steps, right axis) over one cycle, with the selected motor's limits. */
function SpeedTorqueChart({ a, motor }: { a: Analysis; motor: Motor | undefined }) {
  const [box, size] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const width = size.width, H = Math.min(size.height, 420), L = 52, R = 56, T = 14, B = 24
  const w = width - L - R, h = H - T - B
  const cycle = Math.max(a.cycle, 1)
  const speedMax = niceMax(a.maxSpeed * 1.05)
  const torques = a.phases.map(p => phaseTorque(p, motor))
  const tAbs = niceMax(Math.max(...torques.map(Math.abs), motor ? Math.min(motor.peakTorque, Math.max(...torques.map(Math.abs), 0) * 3) : 0, 0.001) * 1.05)
  const x = (t: number) => L + t / cycle * w
  const ys = (n: number) => T + h - Math.abs(n) / speedMax * h
  const zero = T + h / 2
  const yt = (v: number) => zero - v / tAbs * (h / 2)
  const speedPath = a.phases.length ? `M${x(0)},${ys(0)} ` + a.phases.map(p => `L${x(p.t0)},${ys(rpm(p.w0))} L${x(p.t1)},${ys(rpm(p.w1))}`).join(' ') + ` L${x(a.cycle)},${ys(0)} Z` : ''
  const torquePath = a.phases.map((p, i) => `${i ? 'L' : 'M'}${x(p.t0)},${yt(torques[i]!)} L${x(p.t1)},${yt(torques[i]!)}`).join(' ')
  const at = hover === null ? null : a.phases.findIndex(p => hover >= p.t0 && hover <= p.t1)
  const phase = at !== null && at >= 0 ? a.phases[at]! : null
  const speedAt = phase ? rpm(phase.w0 + (phase.w1 - phase.w0) * ((hover! - phase.t0) / Math.max(phase.t1 - phase.t0, 1e-9))) : 0
  const ticks = [0, .25, .5, .75, 1]
  return <div className={styles.chart}>
    <div className={styles.legend} aria-hidden="true">
      <span data-series="speed">电机转速 rpm</span><span data-series="torque">电机转矩 N·m{motor ? `（含 ${motor.name} 转子）` : '（不含转子）'}</span>
      {motor && <span data-series="limit">额定 / 最大转矩</span>}
      {phase && <b>{fmt(hover!, 0)} ms · {fmt(Math.abs(speedAt), 0)} rpm · {fmt(torques[at!]!)} N·m</b>}
    </div>
    <div className={styles.plot} ref={box}><svg width={width} height={H} role="img" aria-label={`转速与转矩曲线，最高 ${fmt(a.maxSpeed, 0)} rpm`}
      onPointerMove={event => { const r = event.currentTarget.getBoundingClientRect(); const t = (event.clientX - r.left - L) / w * cycle; setHover(t >= 0 && t <= cycle ? t : null) }}
      onPointerLeave={() => setHover(null)}>
      <g className={styles.grid}>
        {ticks.map(f => <g key={f}>
          <line x1={L} x2={L + w} y1={T + h * f} y2={T + h * f} />
          <text x={L - 6} y={T + h * f + 3.5} textAnchor="end">{fmt(speedMax * (1 - f), 0)}</text>
          <text x={L + w + 6} y={T + h * f + 3.5}>{fmt(tAbs * (1 - 2 * f), 2)}</text>
        </g>)}
        {ticks.map(f => <text key={'x' + f} x={L + w * f} y={H - 6} textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>{fmt(cycle * f, 0)} ms</text>)}
      </g>
      <path className={styles.speed} d={speedPath} />
      {motor && <g className={styles.limits}>
        {[motor.ratedTorque, -motor.ratedTorque].map(v => Math.abs(v) <= tAbs && <line key={'r' + v} x1={L} x2={L + w} y1={yt(v)} y2={yt(v)} />)}
        {[motor.peakTorque, -motor.peakTorque].map(v => Math.abs(v) <= tAbs && <line key={'p' + v} data-peak x1={L} x2={L + w} y1={yt(v)} y2={yt(v)} />)}
      </g>}
      <line className={styles.zero} x1={L} x2={L + w} y1={zero} y2={zero} />
      <path className={styles.torque} d={torquePath} />
      {hover !== null && <line className={styles.cursor} x1={x(hover)} x2={x(hover)} y1={T} y2={T + h} />}
    </svg></div>
  </div>
}

function MotorTable({ sizing, a, locked, onSelect, onEdit }: { sizing: Sizing; a: Analysis; locked: boolean; onSelect(id: string): void; onEdit(): void }) {
  if (!sizing.motors.length) return <div className={styles.motorEmpty}>
    <span className={cam.hint}>还没有候选电机。需求：峰值 {fmt(a.peak)} N·m、有效 {fmt(a.rms)} N·m（不含转子），{fmt(a.maxSpeed, 0)} rpm，转子惯量不小于 {fmt(a.minRotor)} kg·cm²。</span>
    <KitButton className={plc.button} onClick={onEdit}><IconPlusOutlineRegular size={14} />添加电机</KitButton>
  </div>
  return <div className={cam.tableScroll}>
    <table className={`${plc.table} ${styles.motorTable}`} aria-label="候选电机">
      <thead><tr><th>选用</th><th>电机</th><th>峰值 N·m</th><th>有效 N·m</th><th>转速 rpm</th><th>惯量比</th><th>再生 W</th><th>结论</th></tr></thead>
      <tbody>{sizing.motors.map((m, i) => {
        const c = a.motors[i]!
        const state = !c.ok ? 'bad' : c.issues.length ? 'warn' : 'ok'
        return <tr key={m.id} aria-selected={m.id === sizing.selected}>
          <td><input type="radio" name="selected-motor" aria-label={`选用 ${m.name}`} checked={m.id === sizing.selected} disabled={locked} onChange={() => onSelect(m.id)} /></td>
          <td>{m.name}<small>{m.ratedPower ? ` · ${m.ratedPower} W` : ''}</small></td>
          <td data-bad={c.issues.some(x => x.kind === 'peak') || undefined}>{fmt(c.peak)} <small>/ {m.peakTorque}</small></td>
          <td data-bad={c.issues.some(x => x.kind === 'rms') || undefined}>{fmt(c.rms)} <small>/ {m.ratedTorque}</small></td>
          <td data-bad={c.issues.some(x => x.kind === 'speed' || x.kind === 'field') || undefined}>{fmt(a.maxSpeed, 0)} <small>/ {m.ratedSpeed}</small></td>
          <td data-bad={c.issues.some(x => x.kind === 'inertia') || undefined}>{fmt(c.ratio, 1)}</td>
          <td>{fmt(c.regenPower, 1)}</td>
          <td><span className={styles.verdict} data-state={state} title={c.issues.map(x => x.text).join('\n')}>
            {state === 'ok' ? '可用' : state === 'warn' ? `${c.issues.length} 个提醒` : '不可用'}</span></td>
        </tr>
      })}</tbody>
    </table>
  </div>
}

// ---------- Inspector ----------

function NumberCommit({ label, value, onCommit, disabled, unit, min = 0, max = 1e9, hidden }: {
  label: string; value: number; onCommit(value: number): void; disabled?: boolean; unit?: string; min?: number; max?: number; hidden?: boolean
}) {
  const shown = String(round(value, 6))
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const parsed = Number(text.trim().replace(',', '.'))
    if (text.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) { if (parsed !== value) onCommit(parsed) } else setText(shown)
  }
  return <label className={cam.field}>{!hidden && <span>{label}</span>}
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

function MechanismPanel({ sizing, a, locked, edit }: { sizing: Sizing; a: Analysis; locked: boolean; edit: Edit }) {
  const m = sizing.mechanism, d = sizing.drive
  const setM = (patch: Partial<Mechanism>) => edit(s => ({ ...s, mechanism: { ...s.mechanism, ...patch } }))
  const setD = (patch: Partial<Drive>) => edit(s => ({ ...s, drive: { ...s.drive, ...patch } }))
  const field = (label: string, key: keyof Mechanism, unit: string, max = 1e9, min = 0) =>
    <NumberCommit label={label} value={m[key] as number} unit={unit} min={min} max={max} disabled={locked} onCommit={v => setM({ [key]: v } as Partial<Mechanism>)} />
  const linear = m.kind !== 'rotary'
  return <>
    <div className={cam.fieldGrid}>
      <TextCommit label="名称" value={sizing.name} maxLength={64} disabled={locked} onCommit={name => name.trim() && edit(s => ({ ...s, name: name.trim() }))} />
      <label className={cam.field}><span>机构</span>
        <Select label="机构" value={m.kind} disabled={locked} options={mechKinds.map(k => ({ value: k.key, label: k.label }))} onChange={kind => setM({ kind: kind as MechKind })} /></label>
    </div>
    <TextCommit label="说明" value={sizing.description} maxLength={500} disabled={locked} onCommit={description => edit(s => ({ ...s, description }))} />
    <div className={cam.panelHead}><h3>负载</h3><span>负载轴惯量 {fmt(a.shaftInertia)} kg·cm²</span></div>
    <div className={cam.fieldGrid}>
      {linear && field('负载质量（含工作台）', 'mass', 'kg', 100_000)}
      {m.kind === 'ballscrew' && <>{field('导程', 'lead', 'mm', 10_000)}{field('丝杠直径', 'screwDiameter', 'mm', 1000)}{field('丝杠长度', 'screwLength', 'mm', 20_000)}</>}
      {m.kind === 'belt' && <>{field('带轮直径', 'pulleyDiameter', 'mm', 10_000)}{field('带轮惯量（主从合计）', 'pulleyInertia', 'kg·cm²')}{field('皮带质量', 'beltMass', 'kg', 10_000)}</>}
      {m.kind === 'rack' && <>{field('齿轮分度圆直径', 'pulleyDiameter', 'mm', 10_000)}{field('齿轮惯量', 'pulleyInertia', 'kg·cm²')}</>}
      {m.kind === 'rotary' && <>{field('负载惯量', 'loadInertia', 'kg·cm²')}{field('摩擦转矩', 'frictionTorque', 'N·m')}</>}
      {linear && <>{field('安装角度（90 竖直）', 'angle', '°', 90, -90)}{field('摩擦系数', 'friction', '', 2)}{field('外部阻力', 'force', 'N', 1e9, -1e9)}</>}
      {field('机械效率', 'efficiency', '', 1)}
    </div>
    {m.kind === 'rotary' && <p className={cam.hint}>圆盘惯量 = ½·m·r²：Φ400 mm、10 kg 的圆盘约 2000 kg·cm²，夹具按质量 × 到中心距离² 另加。</p>}
    <div className={cam.panelHead}><h3>传动</h3><span>减速比 = 电机转数 / 负载轴转数；惯量在电机侧。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="减速比" value={d.ratio} min={0.001} max={10_000} disabled={locked} onCommit={ratio => setD({ ratio })} />
      <NumberCommit label="减速机效率" value={d.gearEfficiency} min={0.01} max={1} disabled={locked} onCommit={gearEfficiency => setD({ gearEfficiency })} />
      <NumberCommit label="减速机惯量" value={d.gearInertia} unit="kg·cm²" disabled={locked} onCommit={gearInertia => setD({ gearInertia })} />
      <NumberCommit label="联轴器惯量" value={d.couplingInertia} unit="kg·cm²" disabled={locked} onCommit={couplingInertia => setD({ couplingInertia })} />
    </div>
    <div className={cam.panelHead}><h3>校核标准</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="安全系数" value={sizing.safety} min={0.1} max={10} disabled={locked} onCommit={safety => edit(s => ({ ...s, safety }))} />
      <NumberCommit label="惯量比上限" value={sizing.inertiaLimit} min={0.1} max={1000} disabled={locked} onCommit={inertiaLimit => edit(s => ({ ...s, inertiaLimit }))} />
    </div>
    <p className={cam.hint}>惯量比一般 10 以内，高响应场合 5 以内；安全系数常取 1.2–2。</p>
  </>
}

function MotionPanel({ sizing, a, locked, edit }: { sizing: Sizing; a: Analysis; locked: boolean; edit: Edit }) {
  const unit = mechKinds.find(k => k.key === sizing.mechanism.kind)!.unit
  const setMove = (id: string, patch: Partial<Move>) => edit(s => ({ ...s, moves: s.moves.map(m => m.id === id ? { ...m, ...patch } : m) }))
  const add = (kind: Move['kind']) => edit(s => {
    const last = [...s.moves].reverse().find(m => m.kind === 'move')
    const move: Move = kind === 'dwell' ? { id: nextId('v', s.moves), kind, distance: 0, time: 300, accel: 0 }
      : { id: nextId('v', s.moves), kind, distance: last ? -last.distance : (unit === '°' ? 90 : 100), time: last?.time ?? 500, accel: last?.accel ?? 100 }
    return { ...s, moves: [...s.moves, move] }
  })
  return <>
    <div className={cam.panelHead}><h3>一个循环（{fmt(a.cycle, 0)} ms）</h3>
      <span>距离带正负号表示方向（竖直轴正为向上）；加减速时间相同，不超过段时间的一半。</span></div>
    <div className={styles.moveHead} aria-hidden="true"><span /><span>距离 {unit}</span><span>时间 ms</span><span>加减速 ms</span><span /></div>
    <ol className={styles.moves}>
      {sizing.moves.map((mv, i) => {
        const issues = a.issues.filter(x => x.move === i)
        return <li key={mv.id} data-kind={mv.kind}>
          <span className={styles.moveNo}>{i + 1}</span>
          {mv.kind === 'move' ? <>
            <NumberCommit label={`第 ${i + 1} 段距离`} hidden value={mv.distance} min={-1e9} disabled={locked} onCommit={distance => setMove(mv.id, { distance })} />
            <NumberCommit label={`第 ${i + 1} 段时间`} hidden value={mv.time} max={3_600_000} disabled={locked} onCommit={time => setMove(mv.id, { time })} />
            <NumberCommit label={`第 ${i + 1} 段加减速`} hidden value={mv.accel} max={3_600_000} disabled={locked} onCommit={accel => setMove(mv.id, { accel })} />
          </> : <>
            <span className={styles.dwell}>停顿</span>
            <NumberCommit label={`第 ${i + 1} 段时间`} hidden value={mv.time} max={3_600_000} disabled={locked} onCommit={time => setMove(mv.id, { time })} />
            <span />
          </>}
          <KitButton className={plc.iconAction} aria-label={`删除第 ${i + 1} 段`} disabled={locked}
            onClick={() => edit(s => ({ ...s, moves: s.moves.filter(x => x.id !== mv.id) }))}><IconTrashOutlineRegular size={14} /></KitButton>
          {issues.map((x, k) => <p key={k} className={styles.inlineIssue}>{x.text}</p>)}
        </li>
      })}
    </ol>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || sizing.moves.length >= MAX_MOVES} onClick={() => add('move')}><IconPlusOutlineRegular size={14} />添加运动</KitButton>
      <KitButton className={plc.button} disabled={locked || sizing.moves.length >= MAX_MOVES} onClick={() => add('dwell')}><IconPlusOutlineRegular size={14} />添加停顿</KitButton>
    </div>
    {sizing.mechanism.kind !== 'rotary' && <label className={styles.check}>
      <input type="checkbox" checked={sizing.brake} disabled={locked} onChange={e => edit(s => ({ ...s, brake: e.target.checked }))} />
      停顿时抱闸（竖直轴停顿时电机不承担重力）</label>}
  </>
}

function MotorsPanel({ sizing, locked, edit }: { sizing: Sizing; locked: boolean; edit: Edit }) {
  const setMotor = (id: string, patch: Partial<Motor>) => edit(s => ({ ...s, motors: s.motors.map(m => m.id === id ? { ...m, ...patch } : m) }))
  const fields: [keyof Motor, string, string][] = [['ratedPower', '额定功率', 'W'], ['inertia', '转子惯量', 'kg·cm²'], ['ratedTorque', '额定转矩', 'N·m'],
    ['peakTorque', '最大转矩', 'N·m'], ['ratedSpeed', '额定转速', 'rpm'], ['maxSpeed', '最高转速', 'rpm']]
  return <>
    <div className={cam.panelHead}><h3>候选电机（{sizing.motors.length}）</h3><span>按厂家样本填写；模板里的“示例”电机只是常见量级，须换成实际型号。</span></div>
    {sizing.motors.map(m => <fieldset key={m.id} className={styles.motorCard} data-selected={m.id === sizing.selected || undefined}>
      <div className={styles.motorHead}>
        <TextCommit label="型号" value={m.name} maxLength={40} disabled={locked} onCommit={name => setMotor(m.id, { name: name.trim() || '电机' })} />
        <KitButton className={plc.button} disabled={locked || m.id === sizing.selected} onClick={() => edit(s => ({ ...s, selected: m.id }))}>
          {m.id === sizing.selected ? '已选用' : '选用'}</KitButton>
        <KitButton className={plc.iconAction} aria-label={`删除 ${m.name}`} disabled={locked}
          onClick={() => edit(s => ({ ...s, motors: s.motors.filter(x => x.id !== m.id), selected: s.selected === m.id ? '' : s.selected }))}><IconTrashOutlineRegular size={14} /></KitButton>
      </div>
      <div className={cam.fieldGrid}>
        {fields.map(([key, label, unit]) => <NumberCommit key={key} label={label} value={m[key] as number} unit={unit} disabled={locked}
          onCommit={v => setMotor(m.id, { [key]: v } as Partial<Motor>)} />)}
      </div>
    </fieldset>)}
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || sizing.motors.length >= MAX_MOTORS} onClick={() => edit(s => {
        const id = nextId('m', s.motors)
        const motor: Motor = { id, name: `电机 ${s.motors.length + 1}`, ratedPower: 0, ratedTorque: 0, peakTorque: 0, ratedSpeed: 3000, maxSpeed: 6000, inertia: 0 }
        return { ...s, motors: [...s.motors, motor], selected: s.selected || id }
      })}><IconPlusOutlineRegular size={14} />添加电机</KitButton>
    </div>
  </>
}

function ResultPanel({ sizing, a }: { sizing: Sizing; a: Analysis }) {
  const motor = sizing.motors.find(m => m.id === sizing.selected)
  const check = a.motors.find(m => m.id === sizing.selected)
  const errors = a.issues.filter(i => i.level === 'error')
  const issues = [...a.issues, ...(check?.issues ?? [])]
  const level = errors.length || (check && !check.ok) ? 'rigid' : issues.length || !motor ? 'soft' : 'ok'
  return <>
    <div className={cam.verdict} data-level={level}>
      {level === 'ok' ? <IconCheckCircleOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}
      <div><strong>{errors.length ? '输入有错误' : !motor ? '还没有选用电机' : !check!.ok ? `${motor.name} 不可用` : issues.length ? `${motor.name} 可用，有提醒` : `${motor.name} 可用`}</strong>
        <span>{errors.length ? '先修正机构或运动参数，结果才有意义。' : !motor ? '在“电机”中添加样本数据并选用一个。' : `安全系数 ${sizing.safety}，惯量比上限 ${sizing.inertiaLimit}。`}</span></div>
    </div>
    {issues.length > 0 && <ul className={cam.issues}>{issues.map((i, k) => <li key={k} data-kind={i.level}>{i.text}</li>)}</ul>}
    <div className={cam.panelHead}><h3>需求（不含转子）</h3></div>
    <dl className={cam.stats}>
      <dt>负载惯量（负载轴）</dt><dd>{fmt(a.shaftInertia)} kg·cm²</dd>
      <dt>负载惯量（电机轴）</dt><dd>{fmt(a.loadInertia)} kg·cm²</dd>
      <dt>最高转速</dt><dd>{fmt(a.maxSpeed, 0)} rpm</dd>
      <dt>峰值 / 有效转矩</dt><dd>{fmt(a.peak)} / {fmt(a.rms)} N·m</dd>
      <dt>峰值功率</dt><dd>{fmt(a.peakPower, 0)} W</dd>
      <dt>再生能量 / 平均功率</dt><dd>{fmt(a.regenEnergy, 2)} J / {fmt(a.regenPower, 1)} W</dd>
      <dt>惯量比 {sizing.inertiaLimit} 所需转子</dt><dd>≥ {fmt(a.minRotor)} kg·cm²</dd>
    </dl>
    {a.best && motor && <>
      <div className={cam.panelHead}><h3>减速比建议（按 {motor.name}）</h3></div>
      <dl className={cam.stats}>
        <dt>惯量匹配最佳</dt><dd>{fmt(a.best.inertiaRatio, 2)}</dd>
        {a.best.speedRatio !== null && <><dt>不超额定转速的最大值</dt><dd>{fmt(a.best.speedRatio, 2)}</dd></>}
        <dt>当前</dt><dd>{sizing.drive.ratio}</dd>
      </dl>
      <p className={cam.hint}>减速比在两者之间取整到标准规格；改减速比后转矩和惯量比会重新计算。</p>
    </>}
    {check && <>
      <div className={cam.panelHead}><h3>选用电机</h3></div>
      <dl className={cam.stats}>
        <dt>峰值转矩 / 余量</dt><dd>{fmt(check.peak)} N·m / {fmt(check.peakMargin, 2)}</dd>
        <dt>有效转矩 / 余量</dt><dd>{fmt(check.rms)} N·m / {fmt(check.rmsMargin, 2)}</dd>
        <dt>峰值功率</dt><dd>{fmt(check.peakPower, 0)} W</dd>
        <dt>平均再生功率</dt><dd>{fmt(check.regenPower, 1)} W</dd>
      </dl>
      <p className={cam.hint}>平均再生功率超过驱动器内置制动电阻的允许值时，需要外接制动电阻。转矩—转速曲线和温升请以样本复核。</p>
    </>}
  </>
}

// ---------- Dialogs ----------

function NewSizingDialog({ close, create }: { close(): void; create(sizing: Sizing): Promise<void> }) {
  const [template, setTemplate] = useState('screw')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建伺服选型" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.sizing), name: name.trim() || chosen.sizing.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={cam.newDialog}>
      <label className={cam.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.sizing.name} onChange={setName} autoFocus /></label>
      <div className={cam.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <SpeedPreview sizing={t.sizing} />
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
      <p className={cam.hint}>模板附带三台“示例”电机，数值是常见量级，请换成样本上的实际型号。</p>
    </div>
  </Dialog>
}

function SpeedPreview({ sizing }: { sizing: Sizing }) {
  const a = analyze(sizing)
  const cycle = Math.max(a.cycle, 1), top = Math.max(a.maxSpeed, 1)
  const path = a.phases.map((p, i) => `${i ? 'L' : 'M'}${3 + p.t0 / cycle * 54},${16 - rpm(p.w0) / top * 12} L${3 + p.t1 / cycle * 54},${16 - rpm(p.w1) / top * 12}`).join(' ')
  return <svg className={cam.templateCurve} width="60" height="32" viewBox="0 0 60 32" aria-hidden="true"><path d={path} /></svg>
}

function ExportDialog({ id, sizing, locked, close }: { id: string; sizing: Sizing; locked: string; close(): void }) {
  const sizingApi = useProjectApi(createSizingApi)
  const [format, setFormat] = useState<ExportFormat>('report_md')
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(sizing, format), [sizing, format])
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  return <Dialog open hideActions title="导出选型" onOpenChange={value => { if (!value) close() }}>
    <div className={cam.exportDialog}>
      <div className={cam.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={cam.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        <CodeView className={cam.preview} label="导出预览" source={output.content} plain={!isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void sizingApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked} onClick={() => {
            setError('')
            void sizingApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
