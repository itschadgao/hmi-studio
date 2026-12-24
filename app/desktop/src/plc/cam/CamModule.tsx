import { useProjectApi } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconFolderOpenOutlineRegular,
  IconPauseOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconTrashOutlineRegular, IconUploadOutlineRegular, IconWarningTriangleOutlineRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { usePlcWorkfiles, type PlcWorkfileEntry } from '../usePlcWorkfiles.ts'
import { CodeView, isPlcSource } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import { createCamApi, type CamSummary } from './camApi.ts'
import { CamChart, fmt, NumberField, phaseHandlers, rangeOf, useSize, useTrace } from './CamChart.tsx'
import { check, tappetAt } from './coupling.ts'
import { CoupledChart, CouplingPanel, TappetTable } from './CouplingViews.tsx'
import { exportFormats, generate, type ExportFormat } from './exports.ts'
import {
  curveMeta, curveOrder, evaluate, metrics, movePoint, normalize, pick, presets,
  removeSegment, round, sample, scaling, segments, setLaw, splitAt, unitFor, unitText, viewMeta, withCycle,
  type CamProfile, type CamView, type CurveLaw, type Diagnosis, type SlaveUnit,
} from './engine.ts'
import styles from './Cam.module.css'
import { useOnReturn } from '../useOnReturn.ts'

/** A cam curve glyph for the sidebar: a rise, a dwell and a return. */
export function IconCamCurve({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M1.5 13.5h3c2 0 2.2-9 4.5-9h1.5c2 0 2.3 9 4 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M1.5 2v12h13" stroke="currentColor" strokeWidth="1" strokeOpacity=".5" strokeLinecap="round" />
  </svg>
}

type Mode = CamView | 'multi' | 'sim' | 'coupled'
type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
const modes: { key: Mode; label: string }[] = [
  { key: 'position', label: '位移' }, { key: 'velocity', label: '速度' }, { key: 'acceleration', label: '加速度' },
  { key: 'jerk', label: '跃度' }, { key: 'multi', label: '四图联动' }, { key: 'sim', label: '机构仿真' }, { key: 'coupled', label: '耦合运行' },
]
const blankTemplate: CamProfile = {
  name: '新凸轮', cycle: 360, unit: 'mm', rpm: 60, sampleCount: 361, vLimit: 0, aLimit: 0, mechType: 'screw', screwLead: 10, loadMass: 10,
  description: '', points: [{ x: 0, y: 0, curve: 'quintic' }, { x: 180, y: 100, curve: 'quintic' }, { x: 360, y: 0, curve: null }],
}
const templates = [{ key: 'blank', title: '空白', hint: '一升一回两段五次多项式', profile: blankTemplate }, ...presets]

/** Electronic cam editor, ported from PLC Studio: cam list, curve with S-V-A-J views and simulation, segment inspector. */
export function CamModule(entry: PlcWorkfileEntry = {}) {
  const camApi = useProjectApi(createCamApi)
  const listFiles = useCallback(() => camApi.list().then(result => result.cams), [camApi])
  const { items: cams, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged } =
    usePlcWorkfiles(listFiles, entry)
  const [profile, setProfile] = useState<CamProfile | null>(null)
  const loadedId = useRef('')
  const [segment, setSegment] = useState(0)
  const [mode, setMode] = useState<Mode>('position')
  const [save, setSave] = useState<SaveState>('saved')
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const pending = useRef<{ id: string; profile: CamProfile } | null>(null)

  // An agent may have saved cams meanwhile; reload the open one unless it has unsaved edits.
  useOnReturn(() => {
    void refresh()
    if (openId && loadedId.current === openId && !pending.current) void camApi.get(openId).then(data => {
      if (loadedId.current === openId && !pending.current) setProfile(normalize(data))
    }).catch(() => {})
  })

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await camApi.save(job.id, job.profile)
      setSave(pending.current ? 'dirty' : 'saved')
      updateSummary(saved.id, { name: saved.name, segments: saved.points.length - 1, rpm: saved.rpm, cycle: saved.cycle, unit: saved.unit, updated_at: saved.updated_at })
    } catch (reason) { setSave('failed'); setError(errorText(reason)) }
  }, [camApi, setError, updateSummary])

  // Load the chosen cam; leaving one saves its pending edits first.
  useEffect(() => {
    if (!openId) { setProfile(null); return }
    let current = true
    void flush().then(() => camApi.get(openId)).then(data => {
      if (!current) return
      loadedId.current = openId
      setProfile(normalize(data))
      setSegment(0)
      setSave('saved')
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false; loadedId.current = '' }
  }, [camApi, openId, flush, setError])

  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [profile, flush])
  useEffect(() => () => { void flush() }, [flush])

  const edit = (next: CamProfile | ((p: CamProfile) => CamProfile)) => {
    if (locked || !openId || loadedId.current !== openId) return
    setProfile(current => {
      if (!current) return current
      const value = typeof next === 'function' ? next(current) : next
      pending.current = { id: openId, profile: value }
      return value
    })
    setSave('dirty')
  }

  const create = async (source: CamProfile) => {
    if (locked) return
    setError('')
    try {
      const created = await camApi.create(source)
      setCreating(false)
      await refresh(created.id)
      inventoryChanged()
    } catch (reason) { setError(errorText(reason)) }
  }
  const importFile = async (file: File | undefined) => {
    if (!file) return
    try { await create(normalize(JSON.parse(await file.text()))) } catch (reason) { setError('导入失败：' + errorText(reason)) }
  }

  const opened = openId && loadedId.current === openId ? profile : null
  return <section className={`${plc.page} ${styles.page}`} aria-labelledby="cam-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="cam-title">凸轮曲线</h1>
        <span>按 VDI 2143 运动规律编辑电子凸轮，校核冲击与电机负载，导出博途、CODESYS、TwinCAT、三菱和欧姆龙凸轮表。</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.button} disabled={!!locked} onClick={() => fileInput.current?.click()}>
          <IconUploadOutlineRegular size={14} />导入 JSON
        </KitButton>
        <input ref={fileInput} type="file" hidden accept=".json" aria-label="导入凸轮 JSON"
          onChange={event => { void importFile(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}>
          <IconPlusOutlineRegular size={14} />新建凸轮
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。凸轮曲线可以查看和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {cams === null ? <p className={plc.muted} role="status">正在读取凸轮曲线…</p>
      : cams.length === 0 ? <div className={plc.empty}>
        <IconCamCurve size={32} />
        <strong>还没有凸轮曲线</strong>
        <span>从推料、旋切飞剪、追剪、高速取放、电子齿轮啮合等工况模板开始，或导入 PLC Studio 凸轮编辑器导出的 JSON。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建凸轮</KitButton>
      </div>
      : <div className={styles.shell}>
        <nav className={`${plc.libraryNav} ${styles.nav}`} aria-label="凸轮列表">
          <h2 id="cam-list">凸轮（{cams.length}）</h2>
          <ul aria-labelledby="cam-list">{cams.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => setOpenId(c.id)}>
              <IconCamCurve size={16} />
              <span className={styles.navText}><span>{c.name}</span><small>{c.segments} 段 · {round(c.rpm, 1)} rpm</small></span>
            </button>
          </li>)}</ul>
        </nav>
        {opened ? <CamWorkspace profile={opened} segment={segment} mode={mode} save={save} locked={locked}
          cams={cams} openId={openId} onOpen={setOpenId}
          setSegment={setSegment} setMode={setMode} edit={edit}
          onExport={() => setExporting(true)} onRemove={() => setRemoving(true)} />
          : !openId || error ? <div className={styles.loading}>
            <Select label="选择凸轮" value={openId} onChange={setOpenId} options={cams.map(file => ({ value: file.id, label: file.name }))} />
          </div> : <p className={`${plc.muted} ${styles.loading}`} role="status">正在读取…</p>}
      </div>}
    {creating && !locked && <NewCamDialog close={() => setCreating(false)} create={create} />}
    {exporting && opened && <ExportDialog id={openId} profile={opened} locked={locked} close={() => setExporting(false)} />}
    {removing && opened && <Dialog open title={`删除“${opened.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void camApi.remove(openId).then(async () => { await refresh(); inventoryChanged() }).catch(reason => setError(errorText(reason)))
      }}>
      <p>凸轮文件会移到数据目录 plc\cams 下的回收文件夹（.trash），已经导出的文件不受影响。</p>
    </Dialog>}
  </section>
}

function CamWorkspace({ profile, segment, mode, save, locked, cams, openId, onOpen, setSegment, setMode, edit, onExport, onRemove }: {
  profile: CamProfile; segment: number; mode: Mode; save: SaveState; locked: string
  cams: CamSummary[]; openId: string; onOpen(id: string): void
  setSegment(index: number): void; setMode(mode: Mode): void
  edit(next: CamProfile | ((p: CamProfile) => CamProfile)): void
  onExport(): void; onRemove(): void
}) {
  const m = useMemo(() => metrics(profile), [profile])
  const diagnosis = useMemo(() => check(profile), [profile])
  const segs = useMemo(() => segments(profile), [profile])
  const [tab, setTab] = useState<'segment' | 'params' | 'coupling' | 'diagnosis'>('segment')
  const [table, setTable] = useState<'segments' | 'tappets'>('segments')
  const [cursor, setCursor] = useState<number | null>(null)
  const seg = Math.min(segment, profile.points.length - 2)
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const vu = unitFor(profile, 'velocity'), au = unitFor(profile, 'acceleration')
  const health = { ok: '良好', notice: '有提示', soft: '柔性冲击', setup: '参数有误', rigid: '冲击或超限' }[diagnosis.level]
  const scale = scaling(profile), scaled = scale.master !== 1 || scale.slave !== 1

  return <>
    <div className={styles.main}>
      <div className={styles.mainHead}>
        <div className={styles.title}>
          <h2>{profile.name}</h2>
          <span>周期 {round(profile.cycle, 2)}° · {round(profile.rpm, 1)} rpm · {profile.points.length - 1} 段 · 从轴 {({ mm: '毫米', deg: '角度', pulse: '脉冲' } as const)[profile.unit]}
            <span className={styles.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={styles.narrowPicker}><Select label="选择凸轮" value={openId} onChange={onOpen}
          options={cams.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <KitButton className={plc.iconAction} aria-label="删除凸轮" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={styles.metrics}>
        <div><dt>行程</dt><dd>{fmt(m.travel, 2)} <small>{unitText[profile.unit]}</small></dd></div>
        <div data-over={m.vOver || undefined}><dt>峰值速度</dt><dd>{fmt(m.vMax)} <small>{vu}</small></dd></div>
        <div data-over={m.aOver || undefined}><dt>峰值加速度</dt><dd>{fmt(m.aMax)} <small>{au}</small></dd></div>
        <div><dt>峰值跃度</dt><dd>{fmt(m.jMax, 0)} <small>{unitFor(profile, 'jerk')}</small></dd></div>
        <div><dt>诊断</dt><dd><button type="button" className={styles.health} data-level={diagnosis.level}
          onClick={() => setTab('diagnosis')}>{diagnosis.level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}{health}</button></dd></div>
      </dl>
      <div className={styles.tools}>
        <div className={plc.segmented} role="group" aria-label="视图">
          {modes.map(item => <button key={item.key} type="button" aria-pressed={mode === item.key} onClick={() => setMode(item.key)}>{item.label}</button>)}
        </div>
        {(mode === 'position' || mode === 'velocity' || mode === 'acceleration' || mode === 'jerk') && <span className={styles.readout} aria-live="off">
          {cursor === null ? (mode === 'position' && !locked ? '拖动节点改形状，双击曲线拆分分段' : '移到曲线上查看读数')
            : `${scaled ? '未含缩放 · ' : ''}主轴 ${fmt(cursor, 2)}° · ${viewMeta[mode].label} ${fmt(pick(evaluate(profile, cursor), mode), 2)} ${unitFor(profile, mode)}`}
        </span>}
      </div>
      <div className={styles.chartArea}>
        {mode === 'multi' ? <MultiChart profile={profile} />
          : mode === 'sim' ? <Simulation profile={profile} />
          : mode === 'coupled' ? <CoupledChart profile={profile} />
          : <CamChart profile={profile} view={mode} segment={seg} locked={!!locked} onCursor={setCursor}
            onSelect={setSegment} edit={edit} />}
      </div>
      <div className={styles.tableHead}>
        <div className={plc.segmented} role="group" aria-label="表格">
          <button type="button" aria-pressed={table === 'segments'} onClick={() => setTable('segments')}>分段（{segs.length}）</button>
          <button type="button" aria-pressed={table === 'tappets'} onClick={() => setTable('tappets')}>挺杆（{profile.tappets?.length ?? 0}）</button>
        </div>
        {scaled && table === 'segments' && <span className={styles.hint}>时长和峰值已含主从缩放</span>}
      </div>
      <div className={styles.tableScroll}>
        {table === 'tappets' ? <TappetTable profile={profile} locked={!!locked} edit={edit} /> : <table className={`${plc.table} ${styles.segTable}`} aria-label="分段">
          <thead><tr><th>#</th><th>运动规律</th><th className={plc.num}>起始</th><th className={plc.num}>结束</th><th className={plc.num}>行程</th>
            <th className={plc.num}>时长 ms</th><th className={plc.num}>峰值速度</th><th className={plc.num}>峰值加速度</th><th>连续性</th></tr></thead>
          <tbody>{segs.map(s => <tr key={s.index} tabIndex={0} className={plc.clickable} aria-selected={s.index === seg}
            onClick={() => { setSegment(s.index); setTab('segment') }}
            onKeyDown={event => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const next = Math.max(0, Math.min(segs.length - 1, s.index + (event.key === 'ArrowDown' ? 1 : -1)))
                setSegment(next)
                ;(event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus()
              }
            }}>
            <td className={plc.muted}>{String(s.index + 1).padStart(2, '0')}</td>
            <td>{curveMeta[s.law].name}</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.start, 1)}°</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.end, 1)}°</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.stroke, 2)}</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.durationMs, 1)}</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.vMax, 1)}</td>
            <td className={`${plc.num} ${plc.mono}`}>{fmt(s.aMax, 1)}</td>
            <td><span className={styles.tag} data-continuity={curveMeta[s.law].continuity}>{curveMeta[s.law].tag}</span></td>
          </tr>)}</tbody>
        </table>}
      </div>
    </div>
    <aside className={styles.inspector} aria-label="凸轮属性">
      <div className={styles.inspectorTabs}>
        <div className={plc.segmented} role="tablist" aria-label="属性">
          {([['segment', '分段'], ['params', '参数'], ['coupling', '耦合'], ['diagnosis', `诊断${diagnosis.issues.length ? `（${diagnosis.issues.length}）` : ''}`]] as const)
            .map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
      </div>
      <div className={styles.inspectorBody}>
        {tab === 'segment' ? <SegmentPanel profile={profile} segment={seg} locked={!!locked} edit={edit} setSegment={setSegment} />
          : tab === 'params' ? <ParamsPanel profile={profile} locked={!!locked} edit={edit} />
          : tab === 'coupling' ? <CouplingPanel profile={profile} locked={!!locked} edit={edit} show={() => setMode('coupled')} />
          : <DiagnosisPanel diagnosis={diagnosis} select={node => { setSegment(Math.max(0, node - 1)); setTab('segment') }} />}
      </div>
    </aside>
  </>
}

function SegmentPanel({ profile, segment, locked, edit, setSegment }: {
  profile: CamProfile; segment: number; locked: boolean; edit(next: CamProfile | ((p: CamProfile) => CamProfile)): void; setSegment(i: number): void
}) {
  const start = profile.points[segment]!, end = profile.points[segment + 1]!
  const law = start.curve ?? 'quintic'
  const stats = segments(profile)[segment]!
  const last = profile.points.length - 2
  const u = unitText[profile.unit]
  const setNode = (index: number, x: number, y: number) => edit(p => movePoint(p, index, x, y))
  return <>
    <div className={styles.panelHead}>
      <h3>分段 {String(segment + 1).padStart(2, '0')}</h3>
      <span>{curveMeta[law].name} · {fmt(stats.start, 1)}° → {fmt(stats.end, 1)}°</span>
    </div>
    <div className={styles.laws} role="radiogroup" aria-label="运动规律">
      {curveOrder.map(key => <button key={key} type="button" role="radio" aria-checked={key === law} disabled={locked}
        onClick={() => edit(p => setLaw(p, segment, key as CurveLaw))} title={curveMeta[key].desc}>
        <span className={styles.lawDot} data-continuity={curveMeta[key].continuity} aria-hidden="true" />
        <span>{curveMeta[key].name}</span><small>{curveMeta[key].tag}</small>
      </button>)}
    </div>
    <div className={styles.fieldGrid}>
      <NumberField label="起始相位" suffix="°" value={start.x} disabled={locked || segment === 0} onCommit={x => setNode(segment, x, start.y)} />
      <NumberField label="结束相位" suffix="°" value={end.x} disabled={locked || segment === last} onCommit={x => setNode(segment + 1, x, end.y)} />
      <NumberField label="起始位置" suffix={u} value={start.y} disabled={locked} onCommit={y => setNode(segment, start.x, y)} />
      <NumberField label="结束位置" suffix={u} value={end.y} disabled={locked} onCommit={y => setNode(segment + 1, end.x, y)} />
    </div>
    <dl className={styles.stats}>
      <dt>跨度</dt><dd>{fmt(stats.span, 2)}°</dd>
      <dt>行程</dt><dd>{fmt(stats.stroke, 2)} {u}</dd>
      <dt>时长</dt><dd>{fmt(stats.durationMs, 1)} ms</dd>
      <dt>峰值速度</dt><dd>{fmt(stats.vMax, 2)} {unitFor(profile, 'velocity')}</dd>
      <dt>峰值加速度</dt><dd>{fmt(stats.aMax, 2)} {unitFor(profile, 'acceleration')}</dd>
    </dl>
    <div className={styles.segmentActions}>
      <KitButton className={plc.button} disabled={locked || profile.points.length >= 40} onClick={() => {
        const result = splitAt(profile, (start.x + end.x) / 2)
        if (result) { edit(result.profile); setSegment(result.segment) }
      }}><IconPlusOutlineRegular size={14} />从中间拆分</KitButton>
      <KitButton className={plc.button} disabled={locked || profile.points.length <= 2} onClick={() => {
        const result = removeSegment(profile, segment)
        if (result) { edit(result.profile); setSegment(result.segment) }
      }}><IconTrashOutlineRegular size={14} />删除分段</KitButton>
    </div>
  </>
}

function ParamsPanel({ profile, locked, edit }: { profile: CamProfile; locked: boolean; edit(next: CamProfile | ((p: CamProfile) => CamProfile)): void }) {
  const [name, setName] = useState(profile.name)
  const [description, setDescription] = useState(profile.description ?? '')
  useEffect(() => { setName(profile.name); setDescription(profile.description ?? '') }, [profile.name, profile.description])
  const m = metrics(profile)
  const set = (patch: Partial<CamProfile>) => edit(p => ({ ...p, ...patch }))
  return <>
    <div className={styles.panelHead}><h3>曲线</h3></div>
    <label className={styles.field}><span>名称</span>
      <TextField label="名称" value={name} maxLength={64} disabled={locked} onChange={setName}
        onBlur={() => { if (name.trim() && name.trim() !== profile.name) set({ name: name.trim() }); else setName(profile.name) }} /></label>
    <label className={styles.field}><span>说明</span>
      <TextField label="说明" value={description} maxLength={500} disabled={locked} onChange={setDescription}
        onBlur={() => { if (description !== (profile.description ?? '')) set({ description }) }} /></label>
    <div className={styles.fieldGrid}>
      <NumberField label="主轴周期" suffix="°" value={profile.cycle} disabled={locked} onCommit={v => edit(p => withCycle(p, v))} />
      <label className={styles.field}><span>从轴单位</span>
        <Select label="从轴单位" value={profile.unit} disabled={locked} onChange={v => set({ unit: v as SlaveUnit })}
          options={[{ value: 'mm', label: '毫米 mm' }, { value: 'deg', label: '角度 °' }, { value: 'pulse', label: '脉冲' }]} /></label>
      <NumberField label="主轴转速" suffix="rpm" value={profile.rpm} disabled={locked} onCommit={v => set({ rpm: Math.min(60000, Math.max(1, v)) })} />
      <NumberField label="导出点数" digits={0} value={profile.sampleCount} disabled={locked} onCommit={v => set({ sampleCount: Math.round(Math.min(10000, Math.max(16, v))) })} />
      <NumberField label="速度限值" suffix={unitFor(profile, 'velocity')} value={profile.vLimit} disabled={locked} onCommit={v => set({ vLimit: Math.max(0, v) })} />
      <NumberField label="加速度限值" suffix={unitFor(profile, 'acceleration')} value={profile.aLimit} disabled={locked} onCommit={v => set({ aLimit: Math.max(0, v) })} />
    </div>
    <p className={styles.hint}>限值填 0 表示不检查。改主轴周期会按比例拉伸所有节点。</p>
    <div className={styles.panelHead}><h3>机构校核</h3></div>
    <div className={styles.fieldGrid}>
      <label className={styles.field}><span>机构</span>
        <Select label="机构" value={profile.mechType} disabled={locked} onChange={v => set({ mechType: v === 'direct' ? 'direct' : 'screw' })}
          options={[{ value: 'screw', label: '滚珠丝杠' }, { value: 'direct', label: '直连 / 转台' }]} /></label>
      {profile.mechType === 'screw' && <NumberField label="丝杠导程" suffix="mm/rev" value={profile.screwLead} disabled={locked} onCommit={v => set({ screwLead: Math.max(0.1, v) })} />}
      {profile.unit === 'pulse' && <NumberField label="脉冲当量" suffix={profile.mechType === 'screw' ? 'pulse/mm' : 'pulse/°'}
        value={profile.pulsePerUnit ?? 0} disabled={locked} optional onCommit={v => set({ pulsePerUnit: v > 0 ? v : null })} />}
      <NumberField label={profile.mechType === 'screw' ? '负载质量' : '负载惯量'} suffix={profile.mechType === 'screw' ? 'kg' : 'kg·m²'}
        value={profile.loadMass} disabled={locked} onCommit={v => set({ loadMass: Math.max(0.01, v) })} />
    </div>
    <dl className={styles.stats}>
      {profile.mechType === 'screw' && <><dt>峰值惯性推力</dt><dd>{m.thrust === null ? '需要脉冲当量' : `${fmt(m.thrust, profile.unit === 'pulse' ? 6 : 1)} N`}</dd></>}
      <dt>电机峰值转矩</dt><dd>{m.torque === null ? '需要脉冲当量' : `${fmt(m.torque, profile.unit === 'pulse' ? 6 : 2)} N·m`}</dd>
    </dl>
    <p className={styles.hint}>{profile.mechType === 'screw' ? '推力 F = m·a；转矩 T = F·导程 / (2π·0.9)，只计惯性，不含摩擦和重力。' : '转矩 T = J·α，只计惯性。'}</p>
  </>
}

function DiagnosisPanel({ diagnosis, select }: { diagnosis: Diagnosis; select(node: number): void }) {
  const [title, hint] = {
    ok: ['曲线动力学良好', '各分段衔接处速度和加速度连续，首尾衔接正常，未超过限值。'],
    notice: ['曲线良好，有需要核对的设置', '下面的耦合或挺杆设置需要在设备上核对。'],
    soft: ['存在柔性冲击', '加速度突变会让机构振动。可以把相邻分段换成五次或七次多项式。'],
    setup: ['耦合或挺杆设置有误', '按现在的设置不能正常动作，请在“耦合”或“挺杆”中修改。'],
    rigid: ['存在刚性冲击或超限', '位置、速度突变或超速可能导致伺服报警。查看下面的问题，或在“参数”中调整限值。'],
  }[diagnosis.level]
  return <>
    <div className={styles.verdict} data-level={diagnosis.level} role="status">
      {diagnosis.level === 'ok' ? <IconCheckCircleOutlineRegular size={18} /> : <IconWarningTriangleOutlineRegular size={18} />}
      <div><strong>{title}</strong><span>{hint}</span></div>
    </div>
    {diagnosis.issues.length > 0 && <ul className={styles.issues}>{diagnosis.issues.map((issue, i) => <li key={i} data-kind={issue.kind}>
      {issue.node !== undefined ? <button type="button" onClick={() => select(issue.node!)}>{issue.message}</button> : <span>{issue.message}</span>}
    </li>)}</ul>}
    <p className={styles.hint}>刚性冲击：衔接处速度跳变（直线等速段两端常见）。柔性冲击：衔接处加速度跳变（简谐、三次、抛物线常见）。旋转轴从 0° 走到 360° 时首尾位置不同属正常。</p>
  </>
}

// ---------------------------------------------------------------- charts

function MultiChart({ profile, phase, onPhase }: { profile: CamProfile; phase?: number; onPhase?(x: number): void }) {
  const [box, size] = useSize<HTMLDivElement>()
  const [hover, setCursor] = useState<number | null>(null)
  const trace = useTrace()
  const cursor = phase ?? hover
  const views: CamView[] = ['position', 'velocity', 'acceleration', 'jerk']
  const margin = { left: 56, right: 16 }
  const rowH = Math.max(40, Math.floor((size.height - 8) / 4))
  const width = Math.max(10, size.width - margin.left - margin.right)
  const xPx = (x: number) => margin.left + (x / profile.cycle) * width
  const series = useMemo(() => views.map(v => {
    const data = sample(profile, v, 400)
    return { view: v, data, range: rangeOf(data.map(d => d.y)) }
  }), [profile])
  const state = cursor === null ? null : evaluate(profile, cursor)
  return <div ref={box} className={styles.chartBox} data-phase={phase !== undefined || undefined}>
    {size.width > 0 && <svg width={size.width} height={size.height} role="img" aria-label="位移、速度、加速度和跃度四图联动"
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        setCursor(Math.min(profile.cycle, Math.max(0, ((event.clientX - rect.left - margin.left) / width) * profile.cycle)))
      }} onPointerLeave={() => setCursor(null)}
      {...phaseHandlers(onPhase, (clientX, rect) => Math.min(profile.cycle, Math.max(0, ((clientX - rect.left - margin.left) / width) * profile.cycle)))}>
      {phase !== undefined && <clipPath id={trace}><rect x={0} y={0} width={xPx(phase)} height={size.height} /></clipPath>}
      {series.map((s, row) => {
        const top = row * rowH + 6, h = rowH - 14
        const yPx = (y: number) => top + ((s.range.max - y) / (s.range.max - s.range.min)) * h
        const path = s.data.map((d, i) => `${i ? 'L' : 'M'}${xPx(d.x).toFixed(1)},${yPx(d.y).toFixed(1)}`).join('')
        const value = state ? pick(state, s.view) : null
        return <g key={s.view} data-view={s.view} className={styles.multiRow}>
          <rect className={styles.multiFrame} x={margin.left} y={top} width={width} height={h} />
          {profile.points.map((pt, i) => <line key={i} className={styles.multiJoint} x1={xPx(pt.x)} x2={xPx(pt.x)} y1={top} y2={top + h} />)}
          {s.range.min < 0 && s.range.max > 0 && <line className={styles.zero} x1={margin.left} x2={margin.left + width} y1={yPx(0)} y2={yPx(0)} />}
          {phase !== undefined && <path className={styles.ghost} d={path} />}
          <path className={styles.curve} d={path} {...(phase !== undefined ? { clipPath: `url(#${trace})` } : {})} />
          <text className={styles.multiLabel} x={margin.left - 8} y={top + 12} textAnchor="end">{viewMeta[s.view].short}</text>
          <text className={styles.multiUnit} x={margin.left - 8} y={top + 26} textAnchor="end">{unitFor(profile, s.view)}</text>
          {value !== null && <text className={styles.multiValue} x={margin.left + width - 6} y={top + 14} textAnchor="end">{fmt(value, 2)}</text>}
          {cursor !== null && <line className={styles.multiCursor} x1={xPx(cursor)} x2={xPx(cursor)} y1={top} y2={top + h} />}
          {phase !== undefined && value !== null && <circle className={styles.multiDot} cx={xPx(phase)} cy={yPx(value)} r={4} />}
        </g>
      })}
    </svg>}
  </div>
}

function Simulation({ profile }: { profile: CamProfile }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [angle, setAngle] = useState(0)
  const [running, setRunning] = useState(false)
  const [speed, setSpeed] = useState('1')
  const [view, setView] = useState<CamView | 'multi'>('position')
  const scrub = (x: number) => { setRunning(false); setAngle(x) }
  const range = useMemo(() => {
    const ys = sample(profile, 'position', 240).map(d => d.y)
    return { min: Math.min(...ys), span: Math.max(Math.max(...ys) - Math.min(...ys), 1e-9) }
  }, [profile])
  const outline = useMemo(() => Array.from({ length: 241 }, (_, k) => (evaluate(profile, (k / 240) * profile.cycle).s - range.min) / range.span), [profile, range])
  const q = evaluate(profile, angle)
  const lift = Math.min(1, Math.max(0, (q.s - range.min) / range.span))

  useEffect(() => {
    if (!running) return
    let last = 0, frame = 0
    const step = (time: number) => {
      if (last) setAngle(a => (a + (profile.rpm * 360 / 60) * ((time - last) / 1000) * Number(speed) * (profile.cycle / 360)) % profile.cycle)
      last = time
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [running, speed, profile.rpm, profile.cycle])

  useEffect(() => {
    const node = canvas.current
    const ctx = node?.getContext('2d')
    if (!node || !ctx) return
    const css = getComputedStyle(node)
    const accent = css.getPropertyValue('--cam-s').trim() || '#0a84ff'
    const line = css.getPropertyValue('--cam-grid').trim() || '#c7c7cc'
    const follower = css.getPropertyValue('--cam-v').trim() || '#2f7de1'
    const ratio = window.devicePixelRatio || 1
    const w = 200, h = 200
    node.width = w * ratio; node.height = h * ratio
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const cx = w / 2, cy = h / 2 + 14, base = 42, rise = 22
    ctx.strokeStyle = line; ctx.lineWidth = 1
    ctx.beginPath(); ctx.arc(cx, cy, base + rise + 12, 0, Math.PI * 2); ctx.stroke()
    for (let d = 0; d < 360; d += 30) {
      const r = (d * Math.PI) / 180
      ctx.beginPath(); ctx.moveTo(cx + (base + rise + 8) * Math.cos(r), cy + (base + rise + 8) * Math.sin(r))
      ctx.lineTo(cx + (base + rise + 12) * Math.cos(r), cy + (base + rise + 12) * Math.sin(r)); ctx.stroke()
    }
    // The follower sits at the top (−90°); the cam turns so the current phase is under it.
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-Math.PI / 2 - (angle / profile.cycle) * Math.PI * 2)
    ctx.beginPath()
    outline.forEach((l, k) => {
      const t = (k / 240) * Math.PI * 2, r = base + l * rise
      if (k === 0) ctx.moveTo(r * Math.cos(t), r * Math.sin(t)); else ctx.lineTo(r * Math.cos(t), r * Math.sin(t))
    })
    ctx.closePath()
    ctx.globalAlpha = 0.14; ctx.fillStyle = accent; ctx.fill(); ctx.globalAlpha = 1
    ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.stroke()
    ctx.beginPath(); ctx.arc(0, 0, 8, 0, Math.PI * 2); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(base + outline[0]! * rise, 0); ctx.lineWidth = 1.5; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([])
    ctx.restore()
    const rollerY = cy - base - lift * rise - 7
    ctx.fillStyle = follower; ctx.strokeStyle = follower
    ctx.beginPath(); ctx.arc(cx, rollerY, 7, 0, Math.PI * 2); ctx.fill()
    ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(cx, rollerY - 7); ctx.lineTo(cx, 6); ctx.stroke()
  }, [angle, outline, lift, profile.cycle])

  const u = unitText[profile.unit]
  return <div className={styles.sim}>
    <canvas ref={canvas} className={styles.simCanvas} style={{ width: 200, height: 200 }} role="img"
      aria-label={`凸轮盘仿真：主轴 ${fmt(angle, 1)}°，从轴 ${fmt(q.s, 2)} ${u}`} />
    <div className={styles.simCurve}>
      <div className={plc.segmented} role="group" aria-label="仿真曲线">
        {modes.filter((item): item is { key: CamView | 'multi'; label: string } => item.key !== 'sim' && item.key !== 'coupled').map(item =>
          <button key={item.key} type="button" aria-pressed={view === item.key} onClick={() => setView(item.key)}>{item.label}</button>)}
      </div>
      {view === 'multi' ? <MultiChart profile={profile} phase={angle} onPhase={scrub} />
        : <CamChart profile={profile} view={view} phase={angle} onPhase={scrub} locked />}
    </div>
    <div className={styles.simControls}>
      <KitButton className={plc.primary} onClick={() => {
        // A run from the very end starts a new turn.
        if (!running) setAngle(a => a >= profile.cycle ? 0 : a)
        setRunning(r => !r)
      }}>
        {running ? <><IconPauseOutlineRegular size={14} />暂停</> : <><IconPlayOutlineRegular size={14} />运行</>}
      </KitButton>
      <KitButton className={plc.button} onClick={() => scrub((angle + 5) % profile.cycle)}>+5°</KitButton>
      <KitButton className={plc.iconAction} aria-label="回到 0°" onClick={() => scrub(0)}><IconRefreshOutlineRegular size={15} /></KitButton>
      <Select label="仿真速度" value={speed} onChange={setSpeed}
        options={['0.1', '0.25', '0.5', '1', '2'].map(v => ({ value: v, label: v + '×' }))} />
      <input type="range" aria-label="主轴相位" min={0} max={profile.cycle} step={profile.cycle / 720} value={angle}
        onChange={event => scrub(Number(event.currentTarget.value))} />
    </div>
    <dl className={styles.simValues}>
      <div><dt>主轴相位</dt><dd>{fmt(angle, 1)}°</dd></div>
      <div><dt>从轴位置</dt><dd>{fmt(q.s, 2)} {u}</dd></div>
      <div><dt>速度</dt><dd>{fmt(q.v, 1)} {unitFor(profile, 'velocity')}</dd></div>
      <div><dt>加速度</dt><dd>{fmt(q.a, 1)} {unitFor(profile, 'acceleration')}</dd></div>
    </dl>
    {!!profile.tappets?.length && <ul className={styles.lamps} aria-label="挺杆状态">{profile.tappets.map((t, i) => {
      const on = tappetAt(profile, t, angle)
      return <li key={i} data-on={on || undefined}>{t.name || '轨道 ' + t.track}<small>{on ? '接通' : '断开'}</small></li>
    })}</ul>}
  </div>
}

// ---------------------------------------------------------------- dialogs

function NewCamDialog({ close, create }: { close(): void; create(profile: CamProfile): Promise<void> }) {
  const [template, setTemplate] = useState('blank')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建凸轮" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.profile), name: name.trim() || chosen.profile.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={styles.newDialog}>
      <label className={styles.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.profile.name} onChange={setName} autoFocus /></label>
      <div className={styles.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <TemplatePreview profile={t.profile} />
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
    </div>
  </Dialog>
}

function TemplatePreview({ profile }: { profile: CamProfile }) {
  const data = sample(profile, 'position', 60)
  const { min, max } = rangeOf(data.map(d => d.y))
  const d = data.map((p, i) => `${i ? 'L' : 'M'}${((p.x / profile.cycle) * 56 + 2).toFixed(1)},${(30 - ((p.y - min) / (max - min)) * 28).toFixed(1)}`).join('')
  return <svg className={styles.templateCurve} width="60" height="32" viewBox="0 0 60 32" aria-hidden="true"><path d={d} /></svg>
}

function ExportDialog({ id, profile, locked, close }: { id: string; profile: CamProfile; locked: string; close(): void }) {
  const camApi = useProjectApi(createCamApi)
  const [format, setFormat] = useState<ExportFormat>('siemens_scl')
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(profile, format), [profile, format])
  const lines = output.content.split('\r\n')
  const preview = lines.length > 300 ? lines.slice(0, 300).join('\n') + `\n… 共 ${lines.length} 行，保存后查看完整内容` : lines.join('\n')
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  return <Dialog open hideActions title="导出凸轮" onOpenChange={value => { if (!value) close() }}>
    <div className={styles.exportDialog}>
      <div className={styles.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={styles.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        <p className={styles.hint}>{output.help}</p>
        <CodeView className={styles.preview} label="导出预览" source={preview} plain={!isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={styles.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={styles.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void camApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked} onClick={() => {
            setError('')
            void camApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
