import { AnalysisButton } from '../../linkscope/AnalysisButton.tsx'
import PvImport from '../../linkscope/PvImport.tsx'
import { useProjectApi } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, MultilineField, Select, TextField } from '../../ui-kit/index.tsx'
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
import styles from './Pid.module.css'
import { createPidApi, type PidSummary } from './pidApi.ts'
import {
  exportFormats, generate, identify, normalize, parseSeries, processKinds, round, roundGains, rules, simulate, templates,
  type Controller, type ExportFormat, type Gains, type Metrics, type PidLoop, type Process, type ProcessKind, type Rule, type Scenario, type Simulation,
} from './engine.ts'

/** A feedback loop glyph: a block with an arrow returning underneath. */
export function IconPid({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5" y="2.5" width="6" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
    <path d="M1.5 5h3.5M11 5h3.5M13 5v6.5H3V5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5 9.8 3 11.5l2 1.7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
type Edit = (next: PidLoop | ((s: PidLoop) => PidLoop)) => void
type Tab = 'process' | 'controller' | 'scenario' | 'check'
const kindLabel = (kind: string) => processKinds.find(k => k.key === kind)?.label ?? kind
const fmt = (v: number | null | undefined, digits = 3) => v === null || v === undefined || !Number.isFinite(v) ? '—' : String(round(v, digits))
const sig = (v: number) => Number.isFinite(v) ? String(Number(v.toPrecision(4))) : '—'
const time = (v: number | null) => v === null ? '—' : v >= 100 ? fmt(v, 0) : v >= 10 ? fmt(v, 1) : fmt(v, 2)
const gainsText = (g: Gains) => `Kp ${sig(g.kp)} · Ti ${g.ti ? sig(g.ti) + ' s' : '—'} · Td ${g.td ? sig(g.td) + ' s' : '—'}`

/** PID tuning: loop list | response metrics, SP/PV/output chart and tuning rules | process, controller, scenario and check. */
export function PidModule(entry: PlcWorkfileEntry = {}) {
  const pidApi = useProjectApi(createPidApi)
  const listFiles = useCallback(() => pidApi.list().then(result => result.loops), [pidApi])
  const { items, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged } =
    usePlcWorkfiles(listFiles, entry)
  const [loop, setLoop] = useState<PidLoop | null>(null)
  const loadedId = useRef('')
  const [save, setSave] = useState<SaveState>('saved')
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; loop: PidLoop } | null>(null)

  useOnReturn(() => {
    void refresh()
    if (openId && loadedId.current === openId && !pending.current) void pidApi.get(openId).then(data => {
      if (loadedId.current === openId && !pending.current) setLoop(normalize(data))
    }).catch(() => {})
  })

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await pidApi.save(job.id, job.loop)
      setSave(pending.current ? 'dirty' : 'saved')
      updateSummary(saved.id, { name: saved.name, kind: saved.process.kind, unit: saved.unit,
        kp: saved.controller.kp, ti: saved.controller.ti, td: saved.controller.td, updated_at: saved.updated_at })
    } catch (reason) { setSave('failed'); setError(errorText(reason)) }
  }, [pidApi, setError, updateSummary])

  useEffect(() => {
    if (!openId) { setLoop(null); return }
    let current = true
    void flush().then(() => pidApi.get(openId)).then(data => {
      if (!current) return
      loadedId.current = openId
      setLoop(normalize(data))
      setSave('saved')
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false; loadedId.current = '' }
  }, [pidApi, openId, flush, setError])

  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [loop, flush])
  useEffect(() => () => { void flush() }, [flush])

  const edit: Edit = next => {
    if (locked || !openId || loadedId.current !== openId) return
    setLoop(current => {
      if (!current) return current
      const value = typeof next === 'function' ? next(current) : next
      pending.current = { id: openId, loop: value }
      return value
    })
    setSave('dirty')
  }

  const create = async (source: PidLoop) => {
    if (locked) return
    setError('')
    try {
      const created = await pidApi.create(source)
      setCreating(false)
      await refresh(created.id)
      inventoryChanged()
    } catch (reason) { setError(errorText(reason)) }
  }

  const opened = openId && loadedId.current === openId ? loop : null
  return <section className={`${plc.page} ${cam.page} ${styles.page}`} aria-labelledby="pid-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="pid-title">PID 调参</h1>
        <span>按对象模型离线仿真闭环，比较整定公式，导出与仿真一致的 PID 功能块和参数表。</span>
      </div>
      <div className={plc.toolbar}>
        <AnalysisButton mode="pid"/>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}>
          <IconPlusOutlineRegular size={14} />新建回路
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。回路可以查看、仿真和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {items === null ? <p className={plc.muted} role="status">正在读取回路…</p>
      : items.length === 0 ? <div className={plc.empty}>
        <IconPid size={32} />
        <strong>还没有 PID 回路</strong>
        <span>从温度、流量、液位、转速模板开始，或用阶跃试验数据辨识对象，再比较几组整定参数。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建回路</KitButton>
      </div>
      : <div className={cam.shell}>
        <nav className={`${plc.libraryNav} ${cam.nav}`} aria-label="回路列表">
          <h2 id="pid-list">回路（{items.length}）</h2>
          <ul aria-labelledby="pid-list">{items.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => setOpenId(c.id)}>
              <IconPid size={16} />
              <span className={cam.navText}><span>{c.name}</span><small>{kindLabel(c.kind)} · Kp {sig(c.kp)}</small></span>
            </button>
          </li>)}</ul>
        </nav>
        {opened ? <PidWorkspace loop={opened} save={save} locked={locked} items={items} openId={openId} onOpen={setOpenId} edit={edit}
          onExport={() => setExporting(true)} onRemove={() => setRemoving(true)} />
          : !openId || error ? <div className={cam.loading}>
            <Select label="选择回路" value={openId} onChange={setOpenId} options={items.map(file => ({ value: file.id, label: file.name }))} />
          </div> : <p className={`${plc.muted} ${cam.loading}`} role="status">正在读取…</p>}
      </div>}
    {creating && !locked && <NewLoopDialog close={() => setCreating(false)} create={create} />}
    {exporting && opened && <ExportDialog id={openId} loop={opened} locked={locked} close={() => setExporting(false)} />}
    {removing && opened && <Dialog open title={`删除“${opened.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void pidApi.remove(openId).then(async () => { await refresh(); inventoryChanged() }).catch(reason => setError(errorText(reason)))
      }}>
      <p>回路文件会移到数据目录 plc\pid-loops 下的回收文件夹（.trash），已经导出的文件不受影响。</p>
    </Dialog>}
  </section>
}

function PidWorkspace({ loop, save, locked, items, openId, onOpen, edit, onExport, onRemove }: {
  loop: PidLoop; save: SaveState; locked: string; items: PidSummary[]; openId: string; onOpen(id: string): void; edit: Edit
  onExport(): void; onRemove(): void
}) {
  const sim = useMemo(() => simulate(loop), [loop])
  const ref = useMemo(() => loop.reference ? simulate(loop, loop.reference) : null, [loop])
  // Rules depend only on the model and the scenario, so dragging the gains does not rerun them.
  const ruleKey = JSON.stringify([loop.process, loop.scenario, loop.lambda, { ...loop.controller, kp: 0, ti: 0, td: 0 }])
  const ruleRuns = useMemo(() => rules(loop).map(rule => ({ rule, m: simulate(loop, rule.gains).metrics })), [ruleKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState<Tab>('controller')
  const [identifying, setIdentifying] = useState(false)
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const m = sim.metrics, unit = loop.unit
  const errors = sim.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : sim.issues.length ? 'soft' : 'ok'
  const verdict = errors.some(i => i.kind === 'unstable') ? '不稳定' : errors.length ? `${errors.length} 个错误` : sim.issues.length ? `${sim.issues.length} 个提醒` : '良好'
  const apply = (g: Gains) => edit(s => ({ ...s, controller: { ...s.controller, ...roundGains(g) } }))
  const p = loop.process
  const model = p.kind === 'integrating' ? `K ${sig(p.gain)}${p.t1 ? ` · T ${sig(p.t1)} s` : ''} · L ${sig(p.deadTime)} s`
    : `K ${sig(p.gain)} · T${p.kind === 'sopdt' ? '1' : ''} ${sig(p.t1)} s${p.kind === 'sopdt' ? ` · T2 ${sig(p.t2)} s` : ''} · L ${sig(p.deadTime)} s`
  return <>
    <div className={cam.main}>
      <div className={cam.mainHead}>
        <div className={cam.title}>
          <h2>{loop.name}</h2>
          <span>{kindLabel(p.kind)} · {model}
            <span className={cam.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={cam.narrowPicker}><Select label="选择回路" value={openId} onChange={onOpen} options={items.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <KitButton className={plc.iconAction} aria-label="删除回路" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={`${cam.metrics} ${styles.metrics}`}>
        <div><dt>上升时间</dt><dd>{time(m.rise)} <small>s</small></dd></div>
        <div data-over={m.overshoot > 20 || undefined}><dt>超调</dt><dd>{fmt(m.overshoot, 1)} <small>%</small></dd></div>
        <div><dt>调节时间 ±2%</dt><dd>{time(m.settling)} <small>s</small></dd></div>
        <div><dt>扰动偏差</dt><dd>{m.disturbancePeak === null ? '—' : sig(m.disturbancePeak)} <small>{unit}</small></dd></div>
        <div><dt>回路</dt><dd><button type="button" className={cam.health} data-level={level} onClick={() => setTab('check')}>
          {level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}{verdict}</button></dd></div>
      </dl>
      <ResponseChart loop={loop} sim={sim} ref_={ref} />
      <RuleTable loop={loop} runs={ruleRuns} current={m} locked={!!locked} onApply={apply}
        onCompare={g => edit(s => ({ ...s, reference: g }))} />
    </div>
    <aside className={cam.inspector} aria-label="回路参数">
      <div className={cam.inspectorTabs}>
        <div className={plc.segmented} role="tablist" aria-label="参数">
          {([['process', '对象'], ['controller', '控制器'], ['scenario', '场景'], ['check', '检查']] as const)
            .map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
      </div>
      <div className={cam.inspectorBody}>
        {tab === 'process' && <ProcessPanel loop={loop} locked={!!locked} edit={edit} onIdentify={() => setIdentifying(true)} />}
        {tab === 'controller' && <ControllerPanel loop={loop} locked={!!locked} edit={edit} />}
        {tab === 'scenario' && <ScenarioPanel loop={loop} locked={!!locked} edit={edit} />}
        {tab === 'check' && <CheckPanel loop={loop} sim={sim} ref_={ref} edit={edit} locked={!!locked} />}
      </div>
    </aside>
    {identifying && <IdentifyDialog loop={loop} locked={!!locked} close={() => setIdentifying(false)}
      apply={(process, pv0) => { edit(s => ({ ...s, process, scenario: { ...s.scenario, pv0 } })); setIdentifying(false) }} />}
  </>
}

// ---------- Chart ----------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 640, height: 300 })
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const read = () => setSize({ width: Math.max(320, node.clientWidth), height: Math.max(220, node.clientHeight) })
    const observer = new ResizeObserver(read)
    observer.observe(node)
    read()
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

/** Round axis ticks: about `count` steps of 1, 2, 2.5 or 5 × 10^n covering [lo, hi]. */
function ticks(lo: number, hi: number, count = 4) {
  if (!(hi > lo)) { hi = lo + 1; lo -= 1 }
  const raw = (hi - lo) / count
  const base = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(f => f * base).find(s => s >= raw)!
  const from = Math.floor(lo / step) * step, to = Math.ceil(hi / step) * step
  const out: number[] = []
  for (let v = from; v <= to + step / 2; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

/** Polyline through at most two points per pixel column (min and max), so noise stays visible without thousands of nodes. */
function line(t: number[], v: number[], x: (t: number) => number, y: (v: number) => number, width: number) {
  const n = t.length
  if (!n) return ''
  if (n <= width * 2) return t.map((tt, i) => `${i ? 'L' : 'M'}${x(tt).toFixed(1)},${y(v[i]!).toFixed(1)}`).join('')
  let out = '', col = -1, lo = 0, hi = 0, loT = 0, hiT = 0
  const emit = () => {
    const [a, b] = loT <= hiT ? [[loT, lo], [hiT, hi]] : [[hiT, hi], [loT, lo]]
    out += `${out ? 'L' : 'M'}${x(a[0]!).toFixed(1)},${y(a[1]!).toFixed(1)}L${x(b[0]!).toFixed(1)},${y(b[1]!).toFixed(1)}`
  }
  for (let i = 0; i < n; i++) {
    const c = Math.floor(x(t[i]!))
    if (c !== col) { if (col >= 0) emit(); col = c; lo = hi = v[i]!; loT = hiT = t[i]! }
    else { if (v[i]! < lo) { lo = v[i]!; loT = t[i]! } if (v[i]! > hi) { hi = v[i]!; hiT = t[i]! } }
  }
  emit()
  return out
}

/** Setpoint and PV (top) above the controller output (bottom), sharing one time axis; the reference run is dashed. */
function ResponseChart({ loop, sim, ref_ }: { loop: PidLoop; sim: Simulation; ref_: Simulation | null }) {
  const [box, size] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const tr = sim.trace
  const width = size.width, H = Math.min(size.height, 520), L = 56, R = 16, T = 10, B = 22, GAP = 18
  const w = width - L - R
  const hTop = Math.round((H - T - B - GAP) * 0.66), hBot = H - T - B - GAP - hTop
  const top1 = T + hTop + GAP
  const duration = Math.max(loop.scenario.duration, 1e-9)
  const pvAll = [...tr.sp, ...tr.pv, ...(ref_?.trace.pvTrue ?? [])].filter(Number.isFinite)
  const pvTicks = pvAll.length ? ticks(Math.min(...pvAll), Math.max(...pvAll)) : [0, 1]
  const pLo = pvTicks[0]!, pHi = pvTicks.at(-1)!
  const c = loop.controller
  const uAll = [...tr.u, ...(ref_?.trace.u ?? []), c.outMin, c.outMax].filter(Number.isFinite)
  const uTicks = ticks(Math.min(...uAll), Math.max(...uAll), 2)
  const uLo = uTicks[0]!, uHi = uTicks.at(-1)!
  const x = (t: number) => L + t / duration * w
  const yp = (v: number) => T + hTop - (v - pLo) / (pHi - pLo || 1) * hTop
  const yu = (v: number) => top1 + hBot - (v - uLo) / (uHi - uLo || 1) * hBot
  const k = hover === null || !tr.t.length ? null : Math.min(tr.t.length - 1, Math.max(0, Math.round(hover / c.ts)))
  const xTicks = ticks(0, duration, 6).filter(v => v <= duration + 1e-9)
  const unit = loop.unit ? ' ' + loop.unit : ''
  if (!tr.t.length) return <div className={styles.chart}><p className={`${cam.hint} ${styles.noTrace}`}>参数有错误，无法仿真。请在“检查”中查看。</p></div>
  return <div className={styles.chart}>
    <div className={styles.legend} aria-hidden="true">
      <span data-series="sp">设定值</span><span data-series="pv">过程值{unit}</span><span data-series="u">输出 %</span>
      {ref_ && <span data-series="ref">对比：{gainsText(loop.reference!)}</span>}
      {k !== null && <b>{time(tr.t[k]!)} s · SP {sig(tr.sp[k]!)} · PV {sig(tr.pv[k]!)} · 输出 {fmt(tr.u[k]!, 1)}%</b>}
    </div>
    <div className={styles.plot} ref={box}><svg width={width} height={H} role="img"
      aria-label={`闭环响应曲线，超调 ${fmt(sim.metrics.overshoot, 1)}%，调节时间 ${time(sim.metrics.settling)} s`}
      onPointerMove={event => { const r = event.currentTarget.getBoundingClientRect(); const t = (event.clientX - r.left - L) / w * duration; setHover(t >= 0 && t <= duration ? t : null) }}
      onPointerLeave={() => setHover(null)}>
      <g className={styles.grid}>
        {pvTicks.map(v => <g key={'p' + v}><line x1={L} x2={L + w} y1={yp(v)} y2={yp(v)} /><text x={L - 6} y={yp(v) + 3.5} textAnchor="end">{sig(v)}</text></g>)}
        {uTicks.map(v => <g key={'u' + v}><line x1={L} x2={L + w} y1={yu(v)} y2={yu(v)} /><text x={L - 6} y={yu(v) + 3.5} textAnchor="end">{sig(v)}</text></g>)}
        {xTicks.map((v, i) => <text key={'x' + v} x={x(v)} y={H - 6} textAnchor={i === 0 ? 'start' : v >= duration - 1e-9 ? 'end' : 'middle'}>{sig(v)} s</text>)}
        <text className={styles.axisName} x={L + 4} y={top1 - 4}>输出 %</text>
      </g>
      <g className={styles.limits}>
        {[c.outMin, c.outMax].map(v => <line key={v} x1={L} x2={L + w} y1={yu(v)} y2={yu(v)} />)}
      </g>
      {loop.scenario.disturbance !== 0 && loop.scenario.disturbanceAt < duration && <g className={styles.event}>
        <line x1={x(loop.scenario.disturbanceAt)} x2={x(loop.scenario.disturbanceAt)} y1={T} y2={top1 + hBot} />
        <text x={x(loop.scenario.disturbanceAt) + 4} y={T + 10}>扰动</text>
      </g>}
      {ref_ && <>
        <path className={styles.ref} d={line(ref_.trace.t, ref_.trace.pvTrue, x, yp, w)} />
        <path className={styles.ref} d={line(ref_.trace.t, ref_.trace.u, x, yu, w)} />
      </>}
      <path className={styles.sp} d={line(tr.t, tr.sp, x, yp, w)} />
      <path className={styles.pv} d={line(tr.t, tr.pv, x, yp, w)} />
      <path className={styles.u} d={line(tr.t, tr.u, x, yu, w)} />
      {k !== null && <g className={styles.cursor}>
        <line x1={x(tr.t[k]!)} x2={x(tr.t[k]!)} y1={T} y2={top1 + hBot} />
        <circle cx={x(tr.t[k]!)} cy={yp(tr.pv[k]!)} r="3" />
        <circle cx={x(tr.t[k]!)} cy={yu(tr.u[k]!)} r="3" data-u />
      </g>}
    </svg></div>
  </div>
}

function RuleTable({ loop, runs, current, locked, onApply, onCompare }: {
  loop: PidLoop; runs: { rule: Rule; m: Metrics }[]; current: Metrics; locked: boolean; onApply(g: Gains): void; onCompare(g: Gains | null): void
}) {
  const c = loop.controller
  const same = (g: Gains) => { const r = roundGains(g); return r.kp === c.kp && r.ti === c.ti && r.td === c.td }
  const isRef = (g: Gains) => { if (!loop.reference) return false; const r = roundGains(g); return r.kp === loop.reference.kp && r.ti === loop.reference.ti && r.td === loop.reference.td }
  const row = (m: Metrics) => <>
    <td data-bad={m.unstable || m.overshoot > 20 || undefined}>{m.unstable ? '不稳定' : fmt(m.overshoot, 1) + '%'}</td>
    <td>{m.unstable ? '—' : time(m.settling)}</td>
    <td>{m.unstable ? '—' : sig(m.iae)}</td>
  </>
  return <div className={cam.tableScroll}>
    <table className={`${plc.table} ${styles.ruleTable}`} aria-label="整定建议">
      <thead><tr><th>参数组</th><th>Kp</th><th>Ti s</th><th>Td s</th><th>超调</th><th>调节 s</th><th>IAE</th><th /></tr></thead>
      <tbody>
        <tr aria-selected="true"><td><strong>当前</strong></td><td>{sig(c.kp)}</td><td>{c.ti ? sig(c.ti) : '—'}</td><td>{c.td ? sig(c.td) : '—'}</td>{row(current)}
          <td><KitButton className={styles.link} disabled={locked} onClick={() => onCompare(loop.reference && same(loop.reference) ? null : { kp: c.kp, ti: c.ti, td: c.td })}>
            {loop.reference && same(loop.reference) ? '取消对比' : '存为对比'}</KitButton></td></tr>
        {runs.map(({ rule, m }) => <tr key={rule.key}>
          <td title={rule.note}>{rule.label}<small>{rule.note}</small></td>
          <td>{sig(rule.gains.kp)}</td><td>{rule.gains.ti ? sig(rule.gains.ti) : '—'}</td><td>{rule.gains.td ? sig(rule.gains.td) : '—'}</td>{row(m)}
          <td className={styles.ruleActions}>
            <KitButton className={styles.link} disabled={locked} onClick={() => onCompare(isRef(rule.gains) ? null : roundGains(rule.gains))}>{isRef(rule.gains) ? '取消对比' : '对比'}</KitButton>
            <KitButton className={styles.link} aria-label={`套用 ${rule.label}`} disabled={locked || same(rule.gains)} onClick={() => onApply(rule.gains)}>{same(rule.gains) ? '当前' : '套用'}</KitButton>
          </td>
        </tr>)}
      </tbody>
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

/** Logarithmic slider between lo and hi; a zero value sits at the left end. */
function LogSlider({ label, value, lo, hi, disabled, onChange, allowZero }: {
  label: string; value: number; lo: number; hi: number; disabled: boolean; onChange(v: number): void; allowZero?: boolean
}) {
  const STEPS = 200
  const pos = value <= 0 ? 0 : Math.round(Math.log(Math.min(hi, Math.max(lo, value)) / lo) / Math.log(hi / lo) * STEPS)
  return <input className={styles.slider} type="range" aria-label={label} min={0} max={STEPS} step={1} value={pos} disabled={disabled}
    onChange={event => {
      const p = Number(event.target.value)
      onChange(allowZero && p === 0 ? 0 : Number((lo * (hi / lo) ** (p / STEPS)).toPrecision(3)))
    }} />
}

function ProcessPanel({ loop, locked, edit, onIdentify }: { loop: PidLoop; locked: boolean; edit: Edit; onIdentify(): void }) {
  const p = loop.process
  const setP = (patch: Partial<Process>) => edit(s => ({ ...s, process: { ...s.process, ...patch } }))
  const integrating = p.kind === 'integrating'
  return <>
    <div className={cam.fieldGrid}>
      <TextCommit label="名称" value={loop.name} maxLength={64} disabled={locked} onCommit={name => name.trim() && edit(s => ({ ...s, name: name.trim() }))} />
      <TextCommit label="PV 单位" value={loop.unit} maxLength={16} disabled={locked} onCommit={unit => edit(s => ({ ...s, unit: unit.trim() }))} />
    </div>
    <TextCommit label="说明" value={loop.description} maxLength={500} disabled={locked} onCommit={description => edit(s => ({ ...s, description }))} />
    <div className={cam.panelHead}><h3>对象模型</h3><span>{processKinds.find(k => k.key === p.kind)!.hint}</span></div>
    <label className={cam.field}><span>类型</span>
      <Select label="对象类型" value={p.kind} disabled={locked} options={processKinds.map(k => ({ value: k.key, label: k.label }))}
        onChange={kind => setP({ kind: kind as ProcessKind, ...(kind !== 'integrating' && p.t1 <= 0 ? { t1: 10 } : {}) })} /></label>
    <div className={cam.fieldGrid}>
      <NumberCommit label={integrating ? '积分增益 K' : '增益 K'} value={p.gain} unit={integrating ? `${loop.unit || 'PV'}/(%·s)` : `${loop.unit || 'PV'}/%`} min={-1e9} disabled={locked} onCommit={gain => setP({ gain })} />
      <NumberCommit label="纯滞后 L" value={p.deadTime} unit="s" max={86_400} disabled={locked} onCommit={deadTime => setP({ deadTime })} />
      <NumberCommit label={integrating ? '惯性 T（可为 0）' : p.kind === 'sopdt' ? '时间常数 T1' : '时间常数 T'} value={p.t1} unit="s" max={86_400} disabled={locked} onCommit={t1 => setP({ t1 })} />
      {p.kind === 'sopdt' && <NumberCommit label="时间常数 T2" value={p.t2} unit="s" max={86_400} disabled={locked} onCommit={t2 => setP({ t2 })} />}
    </div>
    <p className={cam.hint}>{integrating ? 'K = 输出每变化 1% 时 PV 每秒的变化速度。' : 'K = PV 稳态变化量 / 输出变化量（%），T 为惯性时间常数，L 为输出变化到 PV 开始响应的时间。'}</p>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked} onClick={onIdentify}>从阶跃试验数据辨识…</KitButton>
    </div>
    <div className={cam.panelHead}><h3>量程</h3><span>用于 CONT_C 的增益换算。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="PV 量程" value={loop.pvSpan} unit={loop.unit} min={1e-9} disabled={locked} onCommit={pvSpan => edit(s => ({ ...s, pvSpan }))} />
    </div>
  </>
}

function ControllerPanel({ loop, locked, edit }: { loop: PidLoop; locked: boolean; edit: Edit }) {
  const c = loop.controller, p = loop.process
  const setC = (patch: Partial<Controller>) => edit(s => ({ ...s, controller: { ...s.controller, ...patch } }))
  // Slider ranges from the model: ±20× around the SIMC gain, integral and derivative times around the loop's time scale.
  const simc = rules(loop).find(r => r.key === 'simc')?.gains
  const kRef = simc?.kp && Number.isFinite(simc.kp) ? Math.abs(simc.kp) : Math.max(Math.abs(c.kp), 1)
  const scale = Math.max(p.kind === 'integrating' ? p.t1 + p.deadTime : p.t1 + p.t2 + p.deadTime, c.ts * 2, 1e-3)
  return <>
    <div className={cam.panelHead}><h3>PID 参数</h3><span>理想形式 u = Kp·(e + ∫e/Ti + Td·de/dt)，拖动滑块即时仿真。</span></div>
    <div className={styles.tune}>
      <NumberCommit label="比例增益 Kp" value={c.kp} unit={`%/${loop.unit || 'PV'}`} min={-1e9} disabled={locked} onCommit={kp => setC({ kp })} />
      <LogSlider label="Kp 滑块" value={Math.abs(c.kp)} lo={kRef / 20} hi={kRef * 20} disabled={locked} onChange={v => setC({ kp: c.kp < 0 ? -v : v })} />
      <NumberCommit label="积分时间 Ti（0 = 无积分）" value={c.ti} unit="s" max={86_400} disabled={locked} onCommit={ti => setC({ ti })} />
      <LogSlider label="Ti 滑块" value={c.ti} lo={scale / 50} hi={scale * 20} allowZero disabled={locked} onChange={ti => setC({ ti })} />
      <NumberCommit label="微分时间 Td" value={c.td} unit="s" max={86_400} disabled={locked} onCommit={td => setC({ td })} />
      <LogSlider label="Td 滑块" value={c.td} lo={scale / 500} hi={scale * 2} allowZero disabled={locked} onChange={td => setC({ td })} />
    </div>
    <div className={cam.panelHead}><h3>实现</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="控制周期" value={c.ts} unit="s" min={1e-4} max={3600} disabled={locked} onCommit={ts => setC({ ts })} />
      <NumberCommit label="微分滤波 N" value={c.n} min={0.1} max={1000} disabled={locked} onCommit={n => setC({ n })} />
      <NumberCommit label="设定值权重 b" value={c.b} max={1} disabled={locked} onCommit={b => setC({ b })} />
      <label className={cam.field}><span>微分作用于</span>
        <Select label="微分作用于" value={c.dOnPv ? 'pv' : 'e'} disabled={locked} options={[{ value: 'pv', label: '过程值' }, { value: 'e', label: '偏差' }]}
          onChange={v => setC({ dOnPv: v === 'pv' })} /></label>
      <NumberCommit label="输出下限" value={c.outMin} unit="%" min={-1e9} disabled={locked} onCommit={outMin => setC({ outMin })} />
      <NumberCommit label="输出上限" value={c.outMax} unit="%" min={-1e9} disabled={locked} onCommit={outMax => setC({ outMax })} />
    </div>
    <p className={cam.hint}>b &lt; 1 减小设定值阶跃的超调而不影响抗扰；Kp 为负表示反作用（如冷却）。输出饱和时积分暂停，防止积分饱和。</p>
    <div className={cam.panelHead}><h3>整定</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="期望闭环时间 λ" value={loop.lambda} unit="s" max={86_400} disabled={locked} onCommit={lambda => edit(s => ({ ...s, lambda }))} />
      <TextCommit label="导出功能块名" value={loop.blockName} maxLength={64} disabled={locked} onCommit={blockName => edit(s => ({ ...s, blockName: blockName.trim() || 'FB_PID' }))} />
    </div>
    <p className={cam.hint}>λ 越大越稳、越慢，0 表示取对象滞后；SIMC 和 Lambda 公式按 λ 计算。微分作用于过程值时，设定值阶跃不会产生微分冲击。</p>
  </>
}

function ScenarioPanel({ loop, locked, edit }: { loop: PidLoop; locked: boolean; edit: Edit }) {
  const s = loop.scenario, unit = loop.unit
  const setS = (patch: Partial<Scenario>) => edit(l => ({ ...l, scenario: { ...l.scenario, ...patch } }))
  return <>
    <div className={cam.panelHead}><h3>工作点</h3><span>仿真从稳态开始：PV = 起始值，输出 = 工作点输出。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="起始 PV" value={s.pv0} unit={unit} min={-1e9} disabled={locked} onCommit={pv0 => setS({ pv0 })} />
      <NumberCommit label="工作点输出" value={s.u0} unit="%" min={-1e9} disabled={locked} onCommit={u0 => setS({ u0 })} />
    </div>
    <div className={cam.panelHead}><h3>设定值阶跃</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="设定值" value={s.setpoint} unit={unit} min={-1e9} disabled={locked} onCommit={setpoint => setS({ setpoint })} />
      <NumberCommit label="阶跃时刻" value={s.stepAt} unit="s" disabled={locked} onCommit={stepAt => setS({ stepAt })} />
    </div>
    <div className={cam.panelHead}><h3>负载扰动</h3><span>折算到输出端的阶跃，例如出料增加相当于 −10%。0 表示无扰动。</span></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="扰动" value={s.disturbance} unit="%" min={-1e9} disabled={locked} onCommit={disturbance => setS({ disturbance })} />
      <NumberCommit label="扰动时刻" value={s.disturbanceAt} unit="s" disabled={locked} onCommit={disturbanceAt => setS({ disturbanceAt })} />
    </div>
    <div className={cam.panelHead}><h3>仿真</h3></div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="测量噪声 ±" value={s.noise} unit={unit} disabled={locked} onCommit={noise => setS({ noise })} />
      <NumberCommit label="仿真时长" value={s.duration} unit="s" min={1e-3} max={30 * 86_400} disabled={locked} onCommit={duration => setS({ duration })} />
    </div>
    <p className={cam.hint}>噪声为均匀分布的固定序列，每次仿真相同，便于比较；指标按不含噪声的 PV 计算。</p>
  </>
}

function CheckPanel({ loop, sim, ref_, edit, locked }: { loop: PidLoop; sim: Simulation; ref_: Simulation | null; edit: Edit; locked: boolean }) {
  const m = sim.metrics, r = ref_?.metrics, unit = loop.unit ? ' ' + loop.unit : ''
  const errors = sim.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : sim.issues.length ? 'soft' : 'ok'
  const head = errors.some(i => i.kind === 'unstable') ? '闭环不稳定' : errors.length ? '参数有错误' : sim.issues.length ? '可以运行，有提醒' : '响应良好'
  const rows: [string, (x: Metrics) => string][] = [
    ['上升时间 10–90%', x => `${time(x.rise)} s`], ['超调', x => `${fmt(x.overshoot, 1)}%`], ['调节时间 ±2%', x => `${time(x.settling)} s`],
    ['静差', x => sig(x.steadyError) + unit], ['扰动最大偏差', x => x.disturbancePeak === null ? '—' : sig(x.disturbancePeak) + unit],
    ['扰动恢复（10%）', x => `${time(x.recovery)} s`], ['IAE', x => sig(x.iae)], ['输出范围', x => `${fmt(x.uMin, 1)} – ${fmt(x.uMax, 1)}%`],
    ['限幅时间', x => `${fmt(x.saturated * 100, 0)}%`],
  ]
  return <>
    <div className={cam.verdict} data-level={level}>
      {level === 'ok' ? <IconCheckCircleOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}
      <div><strong>{head}</strong><span>{gainsText(loop.controller)}，周期 {loop.controller.ts} s，对象按 {sim.substeps} 个子步/周期计算。</span></div>
    </div>
    {sim.issues.length > 0 && <ul className={cam.issues}>{sim.issues.map((i, k) => <li key={k} data-kind={i.level}>{i.text}</li>)}</ul>}
    <div className={cam.panelHead}><h3>指标{r ? '（当前 / 对比）' : ''}</h3></div>
    <dl className={cam.stats}>
      {rows.map(([label, f]) => <div key={label} style={{ display: 'contents' }}><dt>{label}</dt><dd>{f(m)}{r ? <small className={styles.refValue}> / {f(r)}</small> : null}</dd></div>)}
    </dl>
    {loop.reference && <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked} onClick={() => edit(s => ({ ...s, reference: null }))}>清除对比曲线</KitButton>
    </div>}
    <p className={cam.hint}>仿真基于线性对象模型，没有阀门死区、非线性和执行机构速率限制。现场投用先用较小增益，再按实际曲线微调。</p>
  </>
}

// ---------- Dialogs ----------

function IdentifyDialog({ loop, locked, close, apply }: { loop: PidLoop; locked: boolean; close(): void; apply(process: Process, pv0: number): void }) {
  const [text, setText] = useState('')
  const [stepAt, setStepAt] = useState('0')
  const [du, setDu] = useState('10')
  const rows = useMemo(() => parseSeries(text), [text])
  const result = rows.length ? identify(rows, Number(stepAt) || 0, Number(du) || 0) : null
  const ok = result && !('error' in result) ? result : null
  return <Dialog open title="从阶跃试验数据辨识" confirmLabel="套用为对象模型" onOpenChange={value => { if (!value) close() }}
    {...(ok && !locked ? { onConfirm: () => apply({ kind: 'fopdt', gain: Number(ok.gain.toPrecision(4)), t1: Number(ok.t1.toPrecision(4)), t2: 0, deadTime: Number(ok.deadTime.toPrecision(4)) }, Number(ok.pv0.toPrecision(6))) } : {})}>
    <div className={styles.identify}>
      <p className={cam.hint}>手动模式下让输出做一次阶跃，记录 PV 直到重新稳定。把“时间（s），PV”两列粘贴到下面（从 Excel 复制或 CSV 均可，表头会被跳过）。按两点法（28.3% 和 63.2%）拟合一阶惯性 + 滞后。</p>
      <PvImport onImport={setText} disabled={locked} unit={loop.unit} />
      <MultilineField label="试验数据" value={text} onChange={setText} rows={8} placeholder={'0, 25.0\n1, 25.0\n2, 25.1\n…'} />
      <div className={cam.fieldGrid}>
        <label className={cam.field}><span>阶跃时刻 s</span><TextField label="阶跃时刻" value={stepAt} onChange={setStepAt} /></label>
        <label className={cam.field}><span>输出变化量 %</span><TextField label="输出变化量" value={du} onChange={setDu} /></label>
      </div>
      {rows.length > 0 && <p className={cam.hint}>读到 {rows.length} 行，{fmt(rows[0]!.t)}–{fmt(rows.at(-1)!.t)} s。</p>}
      {result && 'error' in result && <p className={plc.error} role="alert">{result.error}</p>}
      {ok && <dl className={cam.stats} aria-label="辨识结果">
        <dt>增益 K</dt><dd>{sig(ok.gain)} {loop.unit || 'PV'}/%</dd>
        <dt>时间常数 T</dt><dd>{sig(ok.t1)} s</dd>
        <dt>纯滞后 L</dt><dd>{sig(ok.deadTime)} s</dd>
        <dt>PV 起始 / 终值</dt><dd>{sig(ok.pv0)} / {sig(ok.pvEnd)}</dd>
      </dl>}
      {ok?.warnings.map(w => <p key={w} className={styles.warn}>{w}</p>)}
    </div>
  </Dialog>
}

function NewLoopDialog({ close, create }: { close(): void; create(loop: PidLoop): Promise<void> }) {
  const [template, setTemplate] = useState('oven')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建 PID 回路" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.loop), name: name.trim() || chosen.loop.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={cam.newDialog}>
      <label className={cam.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.loop.name} onChange={setName} autoFocus /></label>
      <div className={cam.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <ResponsePreview loop={t.loop} />
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
      <p className={cam.hint}>模板的参数已按一种整定公式算好，可以在“整定建议”里比较其他公式。</p>
    </div>
  </Dialog>
}

function ResponsePreview({ loop }: { loop: PidLoop }) {
  const tr = simulate(loop).trace
  const lo = Math.min(...tr.pvTrue, ...tr.sp), hi = Math.max(...tr.pvTrue, ...tr.sp), d = loop.scenario.duration
  const path = line(tr.t, tr.pvTrue, t => 3 + t / d * 54, v => 28 - (v - lo) / (hi - lo || 1) * 24, 54)
  return <svg className={cam.templateCurve} width="60" height="32" viewBox="0 0 60 32" aria-hidden="true"><path d={path} /></svg>
}

function ExportDialog({ id, loop, locked, close }: { id: string; loop: PidLoop; locked: string; close(): void }) {
  const pidApi = useProjectApi(createPidApi)
  const [format, setFormat] = useState<ExportFormat>('params_md')
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(loop, format), [loop, format])
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  const preview = output.content.length > 20000 ? output.content.slice(0, 20000) + '\n…' : output.content
  return <Dialog open hideActions title="导出 PID" onOpenChange={value => { if (!value) close() }}>
    <div className={cam.exportDialog}>
      <div className={cam.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={cam.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        {output.help && <p className={cam.hint}>{output.help}</p>}
        <CodeView className={cam.preview} label="导出预览" source={preview} plain={!isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void pidApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked} onClick={() => {
            setError('')
            void pidApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
