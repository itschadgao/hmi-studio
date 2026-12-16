import { useProjectApi, useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select, Tabs } from '../../ui-kit/index.tsx'
import { IconEyeOutlineRegular, IconPlusOutlineRegular, IconSaveOutlineRegular, IconTrashOutlineRegular, IconWarningTriangleOutlineRegular } from '../../ui-primitives.ts'
import { ApiError } from '../../workbench/api/hmiApi.ts'
import { errorText } from '../api.ts'
import { usePlcLicence } from '../PlcModule.tsx'
import { usePlcLeave, type PlcNavigation, type VSimLink, type VSimTab } from '../navigation.tsx'
import { useOnReturn } from '../useOnReturn.ts'
import { DebugPackages } from './DebugPackages.tsx'
import type { Sequence } from '../sequence/engine.ts'
import { createSequenceApi, type SequenceSummary, type StoredSequence } from '../sequence/sequenceApi.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './VSim.module.css'
import { checkVSim, emptyVSim } from './kernel/config.ts'
import { mergeCoverage, type DebugReport } from './kernel/analysis.ts'
import { DEFAULT_CYCLES, DEFAULT_RUN_MS, type VSim, type RunOptions } from './kernel/model.ts'
import { examples } from './examples.ts'
import { VSimConfig } from './VSimConfig.tsx'
import { canRunWithLimits, VSimRun, type RunControlsProps, type RunSettings } from './VSimRun.tsx'
import { VSimTiming, VSimReport } from './VSimResults.tsx'
import { useVSimRun } from './useVSimRun.ts'
import { createVSimApi, type StoredVSim, type VSimSummary } from './vsimApi.ts'

const SourceScene = lazy(() => import('../../linkscope/SourceScene.tsx'))
const VSim3D = lazy(() => import('./scene/VSim3D.tsx'))
const AssemblyEditor = lazy(() => import('./assembly/AssemblyEditor.tsx'))
const initialSettings: RunSettings = { cycles: DEFAULT_CYCLES, maxMs: DEFAULT_RUN_MS, faultId: '', speed: 1 }
type ExampleSequence = { source: string; id: string; design?: import('./assembly/engine.ts').Layout }
type SequenceRevision = Pick<DebugReport, 'sequenceId' | 'sequenceUpdatedAt'>
const lastRunRevisions = new Map<string, SequenceRevision>()

const missingSequence = (reason: unknown) => reason instanceof ApiError && reason.status === 404

export default function VSimModule({ workspaceId, projectName, onProjectHome, onSources, onLine, designId, partId, initial, onNavigate, registerLeave, onCreated, onVariables, onActive, onDesign }: PlcNavigation & {
  onLine?(id:string):void
  onVariables?(): void; onActive?(id: string): void; onDesign?: ((id: string) => void) | undefined
  projectName?: string | undefined; onProjectHome?(): void; onSources?(): void
  workspaceId: string; designId?: string | undefined; partId?: string | undefined; initial?: VSimLink | undefined; onCreated?(): void
}) {
  const vsimApi = useProjectApi(createVSimApi)
  const sequenceApi = useProjectApi(createSequenceApi)
  const locked = usePlcLicence()
  const target = initial && 'vsimId' in initial ? initial : undefined
  const source = initial && 'createForSequence' in initial ? initial.createForSequence : null
  const [items, setItems] = useState<VSimSummary[] | null>(null)
  const [sequences, setSequences] = useState<SequenceSummary[]>([])
  const [id, setId] = useState('')
  const [initialTab, setInitialTab] = useState<VSimTab>(target?.tab ?? 'config')
  const [config, setConfig] = useState<StoredVSim | null>(null), [draft, setDraft] = useState<VSim | null>(null)
  const [busy, setBusy] = useState(false)
  const [design, setDesign] = useState(designId)
  const [projectDesign, setProjectDesign] = useState(initial && 'startTab' in initial && initial.startTab === 'design')
  const [building, setBuilding] = useState(!!designId || !!projectDesign)
  const [packages, setPackages] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!building && items !== null) onActive?.(id)
  }, [building, items, id, onActive])
  const [creating, setCreating] = useState<string | null>(initial && 'newSimulation' in initial ? 'sample' : source), [removing, setRemoving] = useState(false)
  const dirty = draft !== config
  const operation = useRef<Promise<void> | null>(null)
  const savedEdit = useRef<VSim | null>(null)
  const sequenceLookup = useRef<AbortController | null>(null)
  const showError = (reason: unknown) => setError(errorText(reason))

  const refresh = useCallback(async () => {
    const [runs, seqs] = await Promise.all([vsimApi.list(), sequenceApi.list()])
    setItems(runs.vsims)
    setSequences(seqs.sequences)
    return runs.vsims
  }, [])
  useEffect(() => {
    if (design || projectDesign) return
    let live = true
    void refresh().then(rows => {
      if (!live) return
      if (target && !rows.some(row => row.id === target.vsimId)) setError('仿真已删除。')
      else if (!initial || !('newSimulation' in initial)) setId(target?.vsimId ?? rows[0]?.id ?? '')
    }, reason => {
      if (live) { setError(errorText(reason)); setItems([]) }
    })
    return () => { live = false }
  }, [refresh, target, design, projectDesign])
  useEffect(() => {
    if (!id) return
    const request = new AbortController()
    void vsimApi.get(id, request.signal).then(value => {
      if (!request.signal.aborted) { setConfig(value); setDraft(value) }
    }, reason => {
      if (!request.signal.aborted) setError(errorText(reason))
    })
    return () => request.abort()
  }, [id])
  useEffect(() => () => { sequenceLookup.current?.abort() }, [])

  function open(next: string) {
    if (next === id) return
    sequenceLookup.current?.abort()
    setInitialTab('config')
    setConfig(null); setDraft(null); setId(next); setError('')
  }

  function update(action: () => Promise<void>) {
    if (operation.current) return operation.current
    if (locked) return Promise.reject(new Error(locked))
    setBusy(true); setError('')
    const task = Promise.resolve().then(action).finally(() => { operation.current = null; setBusy(false) })
    operation.current = task
    return task
  }
  const create = (source: string, reuse: { current: ExampleSequence | null }) => update(async () => {
    const example = examples.find(item => item.key === source)
    let data = emptyVSim(source)
    let sensorModel = ''
    if (source==='weigh-demo') {
      const demo=await import('./assembly/checkingExample.ts')
      if(reuse.current?.source!==source) reuse.current={source,id:(await sequenceApi.create(demo.checkingSequence())).id}
      sensorModel=await demo.buildCheckingCell(workspaceId,reuse.current)
      data=demo.checkingConfig(reuse.current.id)
    } else if (source==='rigid-demo') {
      const demo=await import('./assembly/physicsExample.ts')
      sensorModel=await demo.buildPhysicsDemo(workspaceId)
      if(reuse.current?.source!==source)reuse.current={source,id:(await sequenceApi.create(demo.physicsSequence())).id}
      data=demo.physicsConfig(reuse.current.id)
    } else if (source==='spatial-demo') {
      const demo=await import('./assembly/sensorExample.ts')
      sensorModel=await demo.buildDemo(workspaceId)
      if(reuse.current?.source!==source) reuse.current={source,id:(await sequenceApi.create(demo.sampleSequence())).id}
      data=demo.demoConfig(reuse.current.id)
    } else if (example) {
      if (reuse.current?.source !== source) reuse.current = { source, id: (await sequenceApi.create(example.sequence)).id }
      data = { ...example.config, sequenceId: reuse.current.id }
    }
    const value = await vsimApi.create(data, example?.scene)
    onCreated?.()
    if(sensorModel) {
      try { await vsimApi.importScene(value.id,sensorModel) }
      catch(e) { await refresh(); setCreating(null); open(value.id); throw e }
    }
    setCreating(null); open(value.id)
    if(sensorModel)setInitialTab('3d')
    await refresh()
  }).catch(showError)
  const save = (data: VSim) => update(async () => {
    const value = await vsimApi.save(id, data)
    if (config?.name !== value.name) onCreated?.()
    savedEdit.current = data
    setConfig(value); setDraft(value)
    await refresh().catch(showError)
  })
  const importScene = (path: string, assemblyId?: string) => update(async () => {
    const value = await vsimApi.importScene(id, path, assemblyId)
    setConfig(value); setDraft(value)
    setItems(previous => previous?.map(row => row.id === id ? { ...row, hasScene: true, updatedAt: value.updatedAt } : row) ?? [])
  })
  const remove = () => update(async () => {
    await vsimApi.remove(id)
    onCreated?.()
    setRemoving(false); open('')
    const next = await refresh()
    setId(next[0]?.id ?? '')
    lastRunRevisions.delete(id)
  }).catch(showError)

  const { requestLeave, prompt } = usePlcLeave(building ? undefined : registerLeave, {
    hasDraft: () => dirty && savedEdit.current !== draft,
    saving: () => operation.current,
    save: () => draft ? save(draft) : Promise.resolve(),
    discard: () => { setDraft(config); setError('') },
  })
  const choose = (next: string) => { if (next !== id) requestLeave(() => open(next)) }
  const openSequence = onNavigate && config && draft ? (sequenceId: string, stepId?: string) => {
    sequenceLookup.current?.abort()
    const request = new AbortController()
    sequenceLookup.current = request
    setError('')
    const failed = (reason: unknown) => {
      if (!request.signal.aborted) showError(missingSequence(reason) ? '步序已删除。' : reason)
    }
    void sequenceApi.get(sequenceId, request.signal).then(() => {
      if (request.signal.aborted) return
      requestLeave(keepEdits => {
        const go = () => {
          if (!request.signal.aborted) onNavigate({
            to: 'sequence', sequenceId, ...(stepId ? { stepId } : {}),
            from: { vsimId: config.id, name: keepEdits ? draft.name.trim() || config.name : config.name },
          })
        }
        if (dirty) void sequenceApi.get(sequenceId, request.signal).then(go, failed)
        else go()
      })
    }, failed)
  } : undefined
  const missingSource = creating === source && !!source && items !== null && !sequences.some(row => row.id === source)
  const createOpen = !!creating && items !== null && !locked && !missingSource

  if (building) return <Suspense fallback={<p className={styles.blank} role="status">正在加载 3D 搭建…</p>}>
    <AssemblyEditor onInventoryChange={onCreated} onDesign={onDesign} designId={design} partId={design ? partId : undefined} config={design || projectDesign ? null : config} newDesign={!!projectDesign}
      projectName={projectName} backToProject={design || projectDesign ? onProjectHome : undefined} registerLeave={registerLeave} locked={!!locked} apply={importScene}
      close={applied => { if (applied) setInitialTab('3d'); setDesign(undefined); setProjectDesign(false); setBuilding(false) }} />
  </Suspense>

  return <section className={plc.page + ' ' + styles.page} aria-labelledby="vsim-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        {onProjectHome && <KitButton className={plc.button + ' ' + styles.projectHome} title={'返回项目 · '+projectName}
          onClick={onProjectHome} disabled={busy}>‹ {projectName || '项目主页'}</KitButton>}
        <h1 id="vsim-title">虚拟调试</h1>
        {!projectName && <span>离线运行步序与设备，检查互锁、故障和节拍。</span>}
      </div>
      <div className={plc.toolbar}>
        {onVariables && <KitButton className={plc.button} disabled={busy} onClick={onVariables}>变量中心</KitButton>}
        {onLine && config && <KitButton className={plc.button} disabled={busy} title="使用项目变量运行设备模型" onClick={()=>onLine(config.id)}>产线仿真</KitButton>}
        <KitButton className={plc.button} disabled={busy || items === null}
          onClick={() => requestLeave(() => { setError(''); setPackages(true) })}>调试包</KitButton>
        <KitButton className={plc.button} disabled={busy || items === null || (!!id && !config)}
          onClick={() => requestLeave(() => { setError(''); setBuilding(true) })}>3D 搭建</KitButton>
        <KitButton className={plc.primary} disabled={!!locked || busy || items === null}
          onClick={() => requestLeave(() => { setError(''); setCreating('sample') })}><IconPlusOutlineRegular size={14} />新建仿真</KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。可查看和运行已有配置。保存配置和报告、导出 Excel 需要 IO 点表授权。</p>}
    {(missingSource || (error && !createOpen)) && <p className={plc.error} role="alert">{error || '步序已删除。'}</p>}
    {items === null ? <p role="status" className={plc.muted}>正在读取仿真…</p>
      : !items.length ? <div className={plc.empty}>
        <IconEyeOutlineRegular size={32} /><strong>还没有仿真</strong>
        <span>新建时选择「取放工站（示例）」可直接运行完整流程。</span>
      </div> : <div className={styles.shell}>
        <nav className={plc.libraryNav + ' ' + styles.sources} aria-label="仿真列表">
          <h2>仿真（{items.length}）</h2>
          <ul>{items.map(row => <li key={row.id}><button type="button" aria-current={id === row.id || undefined}
            title={row.name} disabled={busy} onClick={() => choose(row.id)}>
            <IconEyeOutlineRegular size={16} /><span className={cam.navText}><span>{row.name}</span><small>{row.sequenceName || '步序不可用'}</small></span>
          </button></li>)}</ul>
        </nav>
        <div className={styles.detail}>
          <div className={styles.narrow}><Select label="选择已有仿真" value={id} onChange={choose} disabled={busy} options={items.map(r => ({ value: r.id, label: r.name }))} /></div>
          {config && draft && config.id === id ? <VSimDetail key={id} config={config} draft={draft} sequences={sequences} workspaceId={workspaceId}
            dirty={dirty} locked={!!locked} busy={busy} change={setDraft} save={data => save(data).catch(showError)}
            importScene={importScene} remove={() => setRemoving(true)} initialTab={initialTab} openSequence={openSequence} onSources={onSources} />
            : <p role="status" className={styles.blank}>{error ? '读取仿真失败，请重新选择。' : '正在读取仿真…'}</p>}
        </div>
      </div>}
    {packages && items && <DebugPackages workspaceId={workspaceId} items={items} locked={!!locked}
      close={() => setPackages(false)} restored={first => {
        setPackages(false)
        onCreated?.()
        void refresh().then(() => open(first)).catch(showError)
      }} />}
    {creating && createOpen && <CreateDialog key={creating} initialSource={creating}
      sequences={sequences} busy={busy} error={error} close={() => { setCreating(null); setError('') }} create={create} />}
    {prompt}
    {removing && config && <Dialog open title={'删除“' + config.name + '”？'} confirmLabel="删除" onOpenChange={v => { if (!v && !busy) setRemoving(false) }}
      {...(!busy ? { onConfirm: () => void remove() } : {})}>
      <p>此仿真配置、3D 场景和最近的报告会移到数据目录的回收文件夹。步序和已导出的 Excel 报告会保留。</p>
      {error && <p role="alert" className={plc.error}>{error}</p>}
    </Dialog>}
  </section>
}

function CreateDialog({ sequences, busy, error, close, create, initialSource }: {
  sequences: SequenceSummary[]; busy: boolean; error: string; close(): void; initialSource: string
  create(source: string, retry: { current: ExampleSequence | null }): Promise<void>
}) {
  const [source, setSource] = useState(initialSource)
  const retry = useRef<ExampleSequence | null>(null)
  return <Dialog open title="新建仿真" confirmLabel="创建" onOpenChange={v => { if (!v && !busy) close() }}
    {...(!busy ? { onConfirm: () => void create(source, retry) } : {})}>
    <div className={styles.stack}>
      <label className={cam.field}><span>创建来源</span><Select label="创建来源" value={source} onChange={setSource} disabled={busy}
        options={[...examples.map(example => ({ value: example.key, label: example.label })),
          { value: 'weigh-demo', label: '称重与视觉检测（无杆气缸）' },
          { value: 'spatial-demo', label: '光电定位工站（空间传感器）' },
          { value: 'rigid-demo', label: '夹取落料工站（刚体物理）' },
          ...sequences.map(s => ({ value: s.id, label: s.name }))]} /></label>
      <p className={cam.hint}>{source==='rigid-demo'?'夹爪提升工件后松开，工件在重力下落回承台。光电确认落料后，模组下降。':
        source==='weigh-demo'?'新建装配、步序与仿真。滑台把 2.5 kg 样箱送至秤台，重量和相机定位合格后退回，可注入相机漏检故障。':
        source==='spatial-demo'?'新建配套步序和三维滑台。光电触发返回，同时读取激光距离和编码器。':
        examples.find(example => example.key === source)?.hint ?? '关联已有步序并建立空配置。'}</p>
      {busy && <p role="status" className={plc.muted}>正在创建…</p>}
      {error && <p role="alert" className={plc.error}>{error}</p>}
    </div>
  </Dialog>
}

function VSimDetail({ config, draft, sequences, workspaceId, busy, dirty, locked, change, save, importScene, remove, initialTab, openSequence, onSources }: {
  config: StoredVSim; draft: VSim; sequences: SequenceSummary[]; workspaceId: string
  busy: boolean; dirty: boolean; locked: boolean; change(config: VSim): void; save(config: VSim): Promise<void>
  importScene(path: string): Promise<void>; remove(): void
  onSources: (() => void) | undefined
  initialTab: VSimTab; openSequence: ((sequenceId: string, stepId?: string) => void) | undefined
}) {
  const vsimApi = useProjectApi(createVSimApi)
  const sequenceApi = useProjectApi(createSequenceApi)
  const [loaded, setLoaded] = useState<StoredSequence | null>(null)
  const seq = loaded?.id === draft.sequenceId ? loaded : null
  const [sequenceError, setSequenceError] = useState('')
  const [error, setError] = useState(''), [tab, setTab] = useState<VSimTab>(initialTab)
  const [report, setReport] = useState<DebugReport | null>(null), [saved, setSaved] = useState('')
  const [exporting, setExporting] = useState(false), [exported, setExported] = useState('')
  const [settings, setSettings] = useState(initialSettings)
  const reportRef = useRef<DebugReport | null>(null)
  const saveQueue = useRef(Promise.resolve())
  const sequenceRequest = useRef<AbortController | null>(null)
  const run = useVSimRun()
  const refreshSequence = useCallback(() => {
    sequenceRequest.current?.abort()
    const request = new AbortController()
    sequenceRequest.current = request
    setSequenceError('')
    if (!draft.sequenceId) return
    void sequenceApi.get(draft.sequenceId, request.signal).then(value => {
      if (!request.signal.aborted) setLoaded(value)
    }, reason => {
      if (request.signal.aborted) return
      setLoaded(null)
      setSequenceError(missingSequence(reason) ? '关联步序已删除。' : '关联步序不可用。' + errorText(reason))
    })
  }, [draft.sequenceId])
  useEffect(() => { refreshSequence(); return () => sequenceRequest.current?.abort() }, [refreshSequence])
  useOnReturn(refreshSequence)
  useEffect(() => {
    const request = new AbortController()
    void vsimApi.report(config.id, request.signal).then(data => {
      if (request.signal.aborted || reportRef.current) return
      reportRef.current = data
      setReport(data)
      if (data) setSaved('已读取最近一次报告')
    }, reason => { if (!request.signal.aborted) setError(errorText(reason)) })
    return () => request.abort()
  }, [config.id])
  const hasScanned = !!run.status?.scans
  useEffect(() => {
    if (hasScanned && run.sequence) lastRunRevisions.set(config.id, { sequenceId: run.sequence.id, sequenceUpdatedAt: run.sequence.updated_at })
  }, [config.id, hasScanned, run.sequence])

  const checked = useMemo(() => seq ? checkVSim(draft, seq) : null, [draft, seq])
  const ready = !dirty && !!checked && !checked.errors
  const inRun = run.playing || !!run.batch
  const chosenFault = config.faults.find(f => f.id === settings.faultId)
  const context = { ...(chosenFault ? { fault: chosenFault } : {}), cycles: settings.cycles, maxMs: settings.maxMs } satisfies RunOptions

  const commitReport = (data: DebugReport, source: 'run' | 'batch', sequence: Sequence) => {
    const previous = reportRef.current
    if (source === 'run' && !data.baseline && previous && previous.sequenceId === data.sequenceId &&
      previous.configUpdatedAt === data.configUpdatedAt && previous.sequenceUpdatedAt === data.sequenceUpdatedAt) {
      const ids = new Set(data.scenarios.map(s => s.id))
      data = { ...data, baseline: previous.baseline, timing: previous.timing,
        scenarios: [...previous.scenarios.filter(s => !ids.has(s.id)), ...data.scenarios], coverage: mergeCoverage(sequence, previous.coverage, data.coverage),
        traceDropped: previous.traceDropped + data.traceDropped }
    }
    reportRef.current = data
    setReport(data); setExported(''); setError('')
    if (locked) { setSaved('本次结果仅在当前页面显示'); return }
    setSaved('正在保存报告…')
    saveQueue.current = saveQueue.current.then(async () => {
      try { await vsimApi.saveReport(config.id, data); if (reportRef.current === data) setSaved('报告已保存') }
      catch (reason) { if (reportRef.current === data) { setSaved('报告尚未保存'); setError(errorText(reason)) } }
    })
  }

  const exportFile = async () => {
    if (!report || exporting) return
    setExporting(true); setError('')
    try {
      await saveQueue.current
      const result = await vsimApi.exportReport(config.id, report)
      setExported(result.file); setSaved('报告已保存')
    }
    catch (reason) { setError(errorText(reason)) }
    finally { setExporting(false) }
  }
  const sequenceChanged = (revision: SequenceRevision | null | undefined) => !!revision && !!seq &&
    (revision.sequenceId !== seq.id || revision.sequenceUpdatedAt !== seq.updated_at)
  const stale = !!report && (report.configUpdatedAt !== config.updatedAt || sequenceChanged(report))
  useWorkbenchFocus({ tab, vsimId: config.id, sequenceId: draft.sequenceId, dirty, running: inRun,
    busy: busy || exporting || saved === '正在保存报告…',
    stepId: run.status?.step, reportStale: report ? stale : undefined })
  const runRevision = run.sequence && { sequenceId: run.sequence.id, sequenceUpdatedAt: run.sequence.updated_at }
  const staleRun = sequenceChanged(runRevision ?? report ?? lastRunRevisions.get(config.id))
  const canSave = !locked && !busy && !inRun && dirty && !!checked && !checked.errors
  const panelReady = !busy && ready
  const act = (msg: Parameters<RunControlsProps['action']>[0], restart = false) => {
    if (seq) run.act(msg, config, seq, context, data => commitReport(data, 'run', seq), restart)
  }
  const isRunTab = tab === 'run' || tab === '3d'
  const openRunStep = openSequence && ((stepId: string) => openSequence(run.sequence?.id ?? config.sequenceId, stepId))
  const controls: RunControlsProps | null = seq ? {
    config, sequence: run.sequence ?? seq, status: run.status, playing: run.playing, settings, setSettings,
    action: msg => act(msg, staleRun && !run.playing && (msg.type === 'run' || msg.type === 'step' || msg.type === 'scan')),
    reset: run.reset, ready: panelReady, busy: !!run.batch,
  } : null
  const canEditScene = !locked && !busy && !inRun
  return <>
    <header className={styles.detailHeader}>
      <div className={cam.title}><h2 title={draft.name}>{draft.name || '未命名仿真'}</h2>
        <span>{seq?.name ?? '关联步序'} · {draft.scanMs} ms / 扫描
          <span className={cam.saveState} data-state={dirty ? 'dirty' : 'saved'}>{dirty ? '未保存' : '已保存'}</span></span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.button} disabled={!canSave} onClick={() => {
          run.reset(); setSettings(initialSettings); void save(draft)
        }}><IconSaveOutlineRegular size={14} />保存配置</KitButton>
        <KitButton className={plc.iconAction} disabled={locked || busy || inRun} aria-label="删除当前仿真" onClick={remove}><IconTrashOutlineRegular size={15} /></KitButton>
      </div>
    </header>
    {(error || run.error || sequenceError) && <p className={plc.error + ' ' + styles.notice} role="alert">{error || run.error || sequenceError}</p>}
    {(isRunTab || tab === 'report') && dirty && <p className={plc.muted + ' ' + styles.notice}>保存当前修改后可运行仿真。</p>}
    {isRunTab && staleRun && <div className={styles.stale}>
      <span role="status"><IconWarningTriangleOutlineRegular size={16} />关联步序已修改，当前结果基于旧版本</span>
      <KitButton className={plc.button} disabled={!panelReady || inRun || !canRunWithLimits(config, settings)}
        onClick={() => act({ type: 'run', speed: settings.speed }, true)}>重新运行</KitButton>
    </div>}
    <div className={styles.tabs}><Tabs label="虚拟调试视图" selectedKey={tab} onSelectionChange={key => setTab(key as VSimTab)} items={[
      { key: 'config', label: '配置', content: <VSimConfig config={draft} sequence={seq} sequences={sequences} workspaceId={workspaceId}
        checked={checked} change={change} disabled={busy || locked || inRun} openSequence={openSequence && (() => openSequence(draft.sequenceId))} /> },
      { key: 'run', label: '运行', content: controls ? <VSimRun {...controls} wave={run.io} manual={run.manual} openStep={openRunStep} />
        : <p className={styles.blank}>选择可用的步序后即可运行。</p> },
      { key: '3d', label: '3D', content: tab === '3d' && <Suspense fallback={<p className={styles.blank} role="status">正在加载 3D 页…</p>}>
        <VSim3D config={config} draft={draft} controls={controls} replay={run.replay} placements={run.placements} allowEdit={canEditScene}
          allowImport={canEditScene && !dirty} change={change} openRun={() => setTab('run')} openStep={openRunStep}
          importScene={async path => { await importScene(path); run.reset() }}
          saveCamera={camera => {
            const data = { ...draft, scene: { ...draft.scene, camera } }
            if (dirty) change(data)
            else void save(data)
          }} />
      </Suspense> },
      { key: 'source', label: '数据驱动', content: tab === 'source' && (dirty || inRun
        ? <p className={styles.blank}>{dirty ? '请保存配置后再使用项目数据驱动 3D。' : '请先在「运行」页暂停离线仿真或等批量运行结束。'}</p>
        : <Suspense fallback={<p className={styles.blank} role="status">正在读取项目数据源…</p>}>
          <SourceScene key={config.id} config={config} workspaceId={workspaceId} locked={locked || busy} onSources={onSources} openScene={() => setTab('3d')} />
        </Suspense>) },
      { key: 'timing', label: '节拍', content: <VSimTiming report={report}
        openStep={openSequence && report ? stepId => openSequence(report.sequenceId, stepId) : undefined} /> },
      { key: 'report', label: '报告', content: <VSimReport report={report} ready={panelReady && !inRun && !!seq}
        active={run.batch} cancel={run.cancelBatch} exporting={exporting} exportedPath={exported} saveState={stale ? '配置或步序已更新，请重新运行生成报告。' : saved}
        runBatch={() => { if (seq && panelReady) run.scanBatch(config, seq, { cycles: settings.cycles, maxMs: settings.maxMs },
          data => commitReport(data, 'batch', seq)) }}
        canExport={!locked && !dirty && !stale && !run.playing} exportFile={() => void exportFile()} /> },
    ]} /></div>
  </>
}
