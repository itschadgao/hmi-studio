import { createPortal } from 'react-dom'
import { useProjectApi, useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import { onAgentWrite } from '../../workbenchNavigation.ts'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dialog, KitButton, Select, Tabs, TextField } from '../../ui-kit/index.tsx'
import { IconChevronDownOutlineRegular, IconEyeOutlineRegular, IconPlusOutlineRegular, Menu, IconSaveOutlineRegular, IconTrashOutlineRegular, IconWarningTriangleOutlineRegular } from '../../ui-primitives.ts'
import { ApiError } from '../../workbench/api/hmiApi.ts'
import { errorText } from '../api.ts'
import { usePlcLicence } from '../PlcModule.tsx'
import { usePlcLeave, type PlcNavigation, type VSimLink, type VSimTab } from '../navigation.tsx'
import { useOnReturn } from '../useOnReturn.ts'
import { DebugPackages } from './DebugPackages.tsx'
import { pendingSignals } from './deviceSignals.ts'
import { MergeStation } from './MergeStation.tsx'
import { check as checkSequence, templates, type Sequence } from '../sequence/engine.ts'
import { SequenceEditor } from '../sequence/SequenceModule.tsx'
import { useSequenceDocument, type SequenceDocument } from '../sequence/useSequenceDocument.ts'
import { createSequenceApi, type SequenceSummary, type StoredSequence } from '../sequence/sequenceApi.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './VSim.module.css'
import { checkVSim, emptyVSim } from './kernel/config.ts'
import { mergeCoverage, type DebugReport } from './kernel/analysis.ts'
import { beltsWithoutTrack } from './scene/bindings.ts'
import { DEFAULT_CYCLES, DEFAULT_RUN_MS, keyOf, type VSim, type RunOptions } from './kernel/model.ts'
import { examples } from './examples.ts'
import { useLine } from '../../line/controller.ts'
import { VSimConfig, type ConfigPlace } from './VSimConfig.tsx'
import { canRunWithLimits, VSimRun, type RunControlsProps, type RunSettings } from './VSimRun.tsx'
import { VSimTiming, VSimReport } from './VSimResults.tsx'
import { useVSimRun } from './useVSimRun.ts'
import { createVSimApi, type StoredVSim, type VSimSummary } from './vsimApi.ts'

const SourceScene = lazy(() => import('../../linkscope/SourceScene.tsx'))
const VSim3D = lazy(() => import('./scene/VSim3D.tsx'))
const LineStudio = lazy(() => import('../../line/LineStudio.tsx'))
const AssemblyEditor = lazy(() => import('./assembly/AssemblyEditor.tsx'))
const initialSettings: RunSettings = { cycles: DEFAULT_CYCLES, maxMs: DEFAULT_RUN_MS, faultId: '', speed: 1 }
type ExampleSequence = { source: string; id: string; design?: import('./assembly/engine.ts').Layout }
type SequenceRevision = Pick<DebugReport, 'sequenceId' | 'sequenceUpdatedAt'>
const lastRunRevisions = new Map<string, SequenceRevision>()

const missingSequence = (reason: unknown) => reason instanceof ApiError && reason.status === 404

export default function VSimModule({ workspaceId, projectName, onProjectHome, onSources, onLine, designId, partId, initial, registerLeave, onCreated, onVariables, onActive, onDesign }: Pick<PlcNavigation, 'registerLeave'> & {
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
  const [menu, setMenu] = useState(false)
  // The open station puts its own actions in the page header.
  const [actions, setActions] = useState<HTMLElement | null>(null)
  const [merging, setMerging] = useState(false)
  // Signal names made up while editing devices. The save adds the ones still in use to the step sequence.
  const [generated, setGenerated] = useState<ReadonlySet<string>>(new Set())
  const [sceneNote, setSceneNote] = useState('')
  const [mergeNote, setMergeNote] = useState('')
  // A design opened from the project returns to the simulation it was used for.
  const usedFor = useRef('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!building && items !== null) onActive?.(id)
  }, [building, items, id, onActive])
  const [creating, setCreating] = useState<string | null>(initial && 'newSimulation' in initial ? 'blank' : source), [removing, setRemoving] = useState(false)
  const [external, setExternal] = useState(!!target?.external)
  const dirty = draft !== config
  const lineDirty = useRef(false)
  const operation = useRef<Promise<void> | null>(null)
  const savedEdit = useRef<VSim | null>(null)
  // The sequence open in the station saves itself. Leaving, saving and discarding have to include it.
  const sequenceDoc = useRef<Pick<SequenceDocument, 'hasDraft' | 'saving' | 'saveChanges' | 'discard'> | null>(null)
  const [prompting, setPrompting] = useState(false)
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
      if (target && !rows.some(row => row.id === target.vsimId)) setError('工站已删除。')
      else if (!initial || !('newSimulation' in initial) || usedFor.current) setId(target?.vsimId ?? (usedFor.current || rows[0]?.id || ''))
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
  // An agent may add the first station, or merge the open one into another.
  useEffect(() => onAgentWrite(() => {
    if (design || projectDesign) return
    void refresh().then(rows => {
      if (!dirty && !lineDirty.current && !operation.current && rows[0] && !rows.some(row => row.id === id)) open(rows[0].id)
    }, () => {})
  }))

  function open(next: string) {
    if (next === id) return
    setInitialTab('config'); setExternal(false); setSceneNote(''); setMergeNote('')
    setConfig(null); setDraft(null); setId(next); setError(''); setGenerated(new Set())
  }

  function update(action: () => Promise<void>) {
    if (operation.current) return operation.current
    if (locked) return Promise.reject(new Error(locked))
    setBusy(true); setError('')
    const task = Promise.resolve().then(action).finally(() => { operation.current = null; setBusy(false) })
    operation.current = task
    return task
  }
  const create = (source: string, reuse: { current: ExampleSequence | null }, name: string) => update(async () => {
    const example = examples.find(item => item.key === source)
    let data = emptyVSim(source)
    let sensorModel = ''
    if (source === 'blank') {
      // A station always has a step sequence. An empty one is enough to begin with.
      const label = name.trim() || '新工站'
      if (reuse.current?.source !== source) {
        const blank = templates.find(item => item.key === 'blank')!.seq
        reuse.current = { source, id: (await sequenceApi.create({ ...blank, name: label, variables: [] })).id }
      }
      data = emptyVSim(reuse.current.id, label)
    } else if (source==='weigh-demo') {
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
    const value = await vsimApi.save(id, data, [...generated])
    setGenerated(new Set())
    if (config?.name !== value.name) onCreated?.()
    savedEdit.current = data
    setConfig(value); setDraft(value)
    await refresh().catch(showError)
  })
  const adoptScene = (value: StoredVSim) => {
    if (value.id === id) { setConfig(value); setDraft(value) }
    setItems(previous => previous?.map(row => row.id === value.id ? { ...row, hasScene: true, updatedAt: value.updatedAt,
      assemblyId: value.sceneInfo?.assemblyId ?? '' } : row) ?? null)
    onCreated?.()
  }
  const importScene = (path: string) => update(async () => {
    adoptScene(await vsimApi.importScene(id, path))
    setSceneNote('')
  })
  const usedBy = (designId: string) => items?.filter(row => row.id !== id && row.assemblyId === designId).map(row => row.name).join('、') ?? ''
  const applyScene = (designId: string) => update(async () => {
    if (!config) return
    const { applyDesign, appliedText, copyDesign } = await import('./assembly/apply.ts')
    const design = usedBy(designId) && config.sceneInfo?.assemblyId !== designId ? (await copyDesign(workspaceId, designId, config.name)).id : designId
    const result = await applyDesign(workspaceId, design, config)
    adoptScene(result.config)
    setSceneNote(appliedText(result))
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
    hasDraft: () => lineDirty.current || dirty && savedEdit.current !== draft || !!sequenceDoc.current?.hasDraft(),
    saving: () => operation.current ?? sequenceDoc.current?.saving() ?? null,
    save: async () => {
      if (lineDirty.current) throw new Error('请先在「设备绑定」中点「保存绑定」，或放弃修改。')
      await sequenceDoc.current?.saveChanges()
      if (draft && dirty) await save(draft)
    },
    discard: () => { lineDirty.current = false; sequenceDoc.current?.discard(); setDraft(config); setError('') },
    pauseAutosave: setPrompting,
  })
  const others = config && draft ? items?.filter(row => row.id !== config.id && row.sequenceId === draft.sequenceId).map(row => row.name) ?? [] : []
  /** Gives this station a sequence of its own, so that edits no longer reach the other stations. */
  const copySequence = () => update(async () => {
    if (!config) return
    const { id: _id, created_at: _created, updated_at: _updated, ...source } = await sequenceApi.get(config.sequenceId)
    const copy = await sequenceApi.create({ ...source, name: (config.name + ' 步序').slice(0, 64) })
    try {
      const value = await vsimApi.save(id, { ...config, sequenceId: copy.id })
      setConfig(value); setDraft(value)
    } catch (reason) {
      await sequenceApi.remove(copy.id).catch(() => {})
      throw reason
    }
    onCreated?.()
    await refresh().catch(showError)
  }).catch(showError)
  const missingSource = creating === source && !!source && items !== null && !sequences.some(row => row.id === source)
  const createOpen = !!creating && items !== null && !locked && !missingSource

  if (building) return <Suspense fallback={<p className={styles.blank} role="status">正在加载 3D 场景编辑器…</p>}>
    <AssemblyEditor onInventoryChange={onCreated} onDesign={onDesign} designId={design} partId={design ? partId : undefined} config={design || projectDesign ? null : config} newDesign={!!projectDesign}
      projectName={projectName} backToProject={design || projectDesign ? onProjectHome : undefined} registerLeave={registerLeave} locked={!!locked} applied={configs => configs.forEach(adoptScene)}
      close={(applied, vsimId = '', note = '') => {
        setInitialTab('3d')
        if (applied) { usedFor.current = vsimId; setSceneNote(note) }
        setDesign(undefined); setProjectDesign(false); setBuilding(false)
      }} />
  </Suspense>

  const shown = config?.id === id ? draft : null
  return <section className={plc.page + ' ' + styles.page} aria-labelledby="vsim-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="vsim-title" title={shown?.name}>{shown ? shown.name || '未命名工站' : '工站'}</h1>
        {shown && <span>{sequences.find(row => row.id === shown.sequenceId)?.name ?? '关联步序'} · {shown.scanMs} ms / 扫描 · {''}
          <span className={cam.saveState} data-state={dirty ? 'dirty' : 'saved'}>{dirty ? '配置未保存' : '配置已保存'}</span></span>}
      </div>
      <div className={plc.toolbar}>
        <div className={plc.toolbar} ref={setActions} />
        <Menu open={menu} onClose={() => setMenu(false)} align="end" portal
          anchor={<KitButton className={plc.button} aria-label="更多工站操作" aria-haspopup="menu" aria-expanded={menu} disabled={busy || items === null}
            onClick={() => setMenu(value => !value)}>更多<IconChevronDownOutlineRegular size={14} /></KitButton>}
          items={[
            ...(onLine && config && (items?.length ?? 0) > 1 ? [{ id: 'line', label: '产线仿真' }] : []),
            ...(onVariables ? [{ id: 'variables', label: '变量中心' }] : []),
            ...((items?.length ?? 0) > 1 && config && !locked ? [{ id: 'merge', label: '合并工站…' }] : []),
            { id: 'packages', label: '调试包…' },
          ]}
          onSelect={key => {
            setMenu(false)
            if (key === 'line' && config) onLine?.(config.id)
            else if (key === 'variables') onVariables?.()
            else if (key === 'merge') requestLeave(() => { setError(''); setMerging(true) })
            else if (key === 'packages') requestLeave(() => { setError(''); setPackages(true) })
          }} />
      </div>
    </header>
    {mergeNote && <p className={plc.notice} role="status">{mergeNote}</p>}
    {locked && <p className={plc.licence} role="status">{locked}。可查看和运行已有配置。保存配置和报告、导出 Excel 需要 IO 点表授权。</p>}
    {(missingSource || (error && !createOpen)) && <p className={plc.error} role="alert">{error || '步序已删除。'}</p>}
    {items === null ? <p role="status" className={plc.muted}>正在读取工站…</p>
      : !items.length ? <div className={plc.empty}>
        <IconEyeOutlineRegular size={32} /><strong>还没有工站</strong>
        <span>新建空白工站，或选择「取放工站（示例）」直接运行完整流程。</span>
        <KitButton className={plc.primary} disabled={!!locked || busy}
          onClick={() => requestLeave(() => { setError(''); setCreating('blank') })}><IconPlusOutlineRegular size={14} />新建工站</KitButton>
      </div> : <div className={styles.shell}>
        {config && draft && config.id === id ? <VSimDetail key={id} actions={actions} replace={value => { setConfig(value); setDraft(value); setGenerated(new Set()) }} config={config} draft={draft} sequences={sequences} workspaceId={workspaceId}
            dirty={dirty} licence={locked} busy={busy} prompting={prompting} sequenceDoc={sequenceDoc} others={others} copySequence={copySequence}
            initialStep={initialTab === 'sequence' && target?.vsimId === config.id ? target.stepId : undefined} change={setDraft} generated={generated} generate={names => setGenerated(old => new Set([...old, ...names.map(name => name.toLowerCase())]))} save={data => save(data).catch(showError)}
            importScene={importScene} applyScene={applyScene} sceneNote={sceneNote} onLine={onLine && (() => requestLeave(() => onLine(config.id)))} usedBy={usedBy} onVariables={onVariables} initialExternal={external}
            lineDirty={lineDirty} leaveLine={next => { if (lineDirty.current) requestLeave(next); else next() }}
            build={() => requestLeave(() => { setError(''); setBuilding(true) })} remove={() => setRemoving(true)} initialTab={initialTab} onSources={onSources} />
            : <p role="status" className={styles.blank}>{error ? '读取工站失败，请在左侧项目树中重新选择。' : '正在读取工站…'}</p>}
      </div>}
    {merging && items && config && <MergeStation api={vsimApi} station={config} items={items} close={() => setMerging(false)}
      merged={async name => {
        const value = await vsimApi.get(config.id)
        setConfig(value); setDraft(value)
        setMerging(false); setSceneNote(''); setMergeNote(`已并入「${name}」。`)
        onCreated?.()
        await refresh().catch(showError)
      }} />}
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
      <p>设备配置和最近的报告会移到数据目录的回收文件夹。步序、3D 场景和已导出的 Excel 报告会保留。</p>
      {error && <p role="alert" className={plc.error}>{error}</p>}
    </Dialog>}
  </section>
}

function CreateDialog({ sequences, busy, error, close, create, initialSource }: {
  sequences: SequenceSummary[]; busy: boolean; error: string; close(): void; initialSource: string
  create(source: string, retry: { current: ExampleSequence | null }, name: string): Promise<void>
}) {
  const [source, setSource] = useState(initialSource)
  const [name, setName] = useState('新工站')
  const retry = useRef<ExampleSequence | null>(null)
  return <Dialog open title="新建工站" confirmLabel="创建" onOpenChange={v => { if (!v && !busy) close() }}
    {...(!busy ? { onConfirm: () => void create(source, retry, name) } : {})}>
    <div className={styles.stack}>
      <label className={cam.field}><span>创建来源</span><Select label="创建来源" value={source} onChange={setSource} disabled={busy}
        options={[{ value: 'blank', label: '空白工站' }, ...examples.map(example => ({ value: example.key, label: example.label })),
          { value: 'weigh-demo', label: '称重与视觉检测（无杆气缸）' },
          { value: 'spatial-demo', label: '光电定位工站（空间传感器）' },
          { value: 'rigid-demo', label: '夹取落料工站（刚体物理）' },
          ...sequences.map(s => ({ value: s.id, label: s.name }))]} /></label>
      {source === 'blank' && <label className={cam.field}><span>工站名称</span>
        <TextField label="工站名称" value={name} maxLength={64} disabled={busy} onChange={setName} /></label>}
      <p className={cam.hint}>{source === 'blank' ? '创建后依次添加设备、选择 3D 场景，再由内部步序或外部程序运行。设备信号自动生成。' : source==='rigid-demo'?'夹爪提升工件后松开，工件在重力下落回承台。光电确认落料后，模组下降。':
        source==='weigh-demo'?'新建 3D 场景、步序与设备。滑台把 2.5 kg 样箱送至秤台，重量和相机定位合格后退回，可注入相机漏检故障。':
        source==='spatial-demo'?'新建配套步序和三维滑台。光电触发返回，同时读取激光距离和编码器。':
        examples.find(example => example.key === source)?.hint ?? '关联已有步序并建立空配置。'}</p>
      {busy && <p role="status" className={plc.muted}>正在创建…</p>}
      {error && <p role="alert" className={plc.error}>{error}</p>}
    </div>
  </Dialog>
}

function VSimDetail({ actions, replace, config, draft, generated, generate, sequences, workspaceId, busy, dirty, licence, prompting, sequenceDoc, others, copySequence, initialStep, change, save: saveConfig, importScene, applyScene, sceneNote, build, onLine, usedBy, onVariables, initialExternal, lineDirty, leaveLine, remove, initialTab, onSources }: {
  actions: HTMLElement | null; replace(config: StoredVSim): void; config: StoredVSim; draft: VSim; generated: ReadonlySet<string>; generate(names: string[]): void; sequences: SequenceSummary[]; workspaceId: string
  busy: boolean; dirty: boolean; licence: string; change(config: VSim): void; save(config: VSim): Promise<void>
  importScene(path: string): Promise<void>; applyScene(designId: string): Promise<void>; sceneNote: string
  usedBy(designId: string): string; onVariables: (() => void) | undefined; initialExternal: boolean
  /** Device bindings are saved on their own, so leaving them open is confirmed. */
  lineDirty: { current: boolean }; leaveLine(next: () => void): void
  build(): void; onLine: (() => void) | undefined; remove(): void
  onSources: (() => void) | undefined
  initialTab: VSimTab; initialStep: string | undefined
  /** A leave prompt is open, so nothing may be saved behind it. */
  prompting: boolean; sequenceDoc: { current: Pick<SequenceDocument, 'hasDraft' | 'saving' | 'saveChanges' | 'discard'> | null }
  /** Names of the other stations that run the same sequence. */
  others: string[]; copySequence(): Promise<void>
}) {
  const locked = !!licence
  const [place, setPlace] = useState<ConfigPlace>({ section: 'devices', index: 0 })
  const vsimApi = useProjectApi(createVSimApi)
  const sequenceApi = useProjectApi(createSequenceApi)
  const [loaded, setLoaded] = useState<StoredSequence | null>(null)
  const seq = useMemo(() => {
    if (loaded?.id !== draft.sequenceId) return null
    const added = pendingSignals(draft, loaded, generated)
    return added.length ? { ...loaded, variables: [...loaded.variables, ...added] } : loaded
  }, [draft, loaded, generated])
  const [sequenceError, setSequenceError] = useState('')
  const [error, setError] = useState(''), [tab, setTab] = useState<VSimTab>(initialTab)
  const line = useLine(workspaceId).state
  const lineHere = (line.active || line.busy) && line.models.some(model => model.config.id === config.id)
  const [external, setExternal] = useState(initialExternal || lineHere)
  // The run step reopens with the control source used last.
  const lastExternal = useRef<boolean | null>(null)
  useEffect(() => { if (tab === 'run') lastExternal.current = external }, [tab, external])
  const trackLine = useCallback((value: boolean) => { lineDirty.current = value }, [lineDirty])
  const [report, setReport] = useState<DebugReport | null>(null), [saved, setSaved] = useState('')
  const [exporting, setExporting] = useState(false), [exported, setExported] = useState('')
  const [settings, setSettings] = useState(initialSettings)
  const reportRef = useRef<DebugReport | null>(null)
  const saveQueue = useRef(Promise.resolve())
  const sequenceRequest = useRef<AbortController | null>(null)
  const run = useVSimRun()
  // The sequence was read after this save of the station. Until then an edit could drop the signals it added.
  const revision = config.updatedAt
  const [synced, setSynced] = useState('')
  const refreshSequence = useCallback(() => {
    sequenceRequest.current?.abort()
    const request = new AbortController()
    sequenceRequest.current = request
    setSequenceError('')
    if (!draft.sequenceId) return
    void sequenceApi.get(draft.sequenceId, request.signal).then(value => {
      if (!request.signal.aborted) { setLoaded(value); setSynced(revision) }
    }, reason => {
      if (request.signal.aborted) return
      setSynced(revision)
      setLoaded(null)
      setSequenceError(missingSequence(reason) ? '关联步序已删除。' : '关联步序不可用。' + errorText(reason))
    })
  }, [draft.sequenceId, revision])
  // A save can add signals to the sequence.
  useEffect(() => { refreshSequence(); return () => sequenceRequest.current?.abort() }, [refreshSequence])
  useOnReturn(refreshSequence)
  // What an agent saved replaces the open copy, unless that would drop edits or disturb a run.
  const [newer, setNewer] = useState<StoredVSim | null>(null)
  useEffect(() => {
    const request = new AbortController()
    const stop = onAgentWrite(() => {
      refreshSequence()
      void vsimApi.get(config.id, request.signal).then(value => { if (!request.signal.aborted) setNewer(value) }, () => {})
    })
    return () => { stop(); request.abort() }
  }, [config.id, refreshSequence])
  const agentChanged = !!newer && newer.updatedAt > config.updatedAt
  const idle = !busy && !run.playing && !run.batch && !lineHere
  useEffect(() => { if (newer && agentChanged && !dirty && idle) { run.reset(); replace(newer) } }, [newer, agentChanged, dirty, idle])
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
  const inRun = run.playing || !!run.batch
  const frozen = inRun || lineHere
  const doc = useSequenceDocument({ locked: locked || busy || frozen || synced !== revision, paused: prompting, onError: setError,
    onSaved: value => {
      // A read that started earlier would bring the old version back.
      sequenceRequest.current?.abort()
      setSynced(revision)
      setLoaded(current => current?.id === value.id ? value : current)
    } })
  useEffect(() => { if (loaded?.id === draft.sequenceId) doc.load(loaded) }, [loaded, draft.sequenceId, doc.load])
  useLayoutEffect(() => {
    sequenceDoc.current = { hasDraft: doc.hasDraft, saving: doc.saving, saveChanges: doc.saveChanges, discard: doc.discard }
    return () => { sequenceDoc.current = null }
  }, [sequenceDoc, doc.hasDraft, doc.saving, doc.saveChanges, doc.discard])
  const [focusStep, setFocusStep] = useState(initialStep)
  const opened = doc.seq && doc.openId === draft.sequenceId ? doc.seq : null
  // The link's step is chosen once, as soon as the sequence is there.
  const linked = useRef(initialStep)
  useEffect(() => {
    if (!opened || !linked.current) return
    const step = linked.current
    linked.current = undefined
    showStep(step)
  }, [opened])
  const showStep = (stepId: string) => {
    if (!opened?.steps.some(step => step.id === stepId)) { setError('此步已从步序中删除。'); return false }
    doc.setSelected(stepId); setFocusStep(stepId); setError('')
    return true
  }
  /** Leaves the current stage. Text still being typed into the chart is taken over first. */
  const goTo = (next: () => void) => leaveLine(() => {
    if (!doc.finishInline()) return
    void doc.flush().catch(reason => setError(errorText(reason)))
    setFocusStep(undefined)
    next()
  })
  const openStep = (stepId: string) => goTo(() => { if (showStep(stepId)) { setExternal(false); setTab('sequence') } })
  const save = async (data: VSim) => {
    try { await doc.saveChanges() }
    catch (reason) { setError(errorText(reason)); return }
    await saveConfig(data)
  }
  const sequenceSaved = doc.save === 'saved'
  const ready = !dirty && sequenceSaved && !!checked && !checked.errors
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
  useWorkbenchFocus({ tab, vsimId: config.id, sequenceId: draft.sequenceId, dirty: dirty || !sequenceSaved, running: inRun,
    busy: busy || exporting || saved === '正在保存报告…',
    stepId: tab === 'sequence' ? doc.selected || undefined : run.status?.step, reportStale: report ? stale : undefined })
  const runRevision = run.sequence && { sequenceId: run.sequence.id, sequenceUpdatedAt: run.sequence.updated_at }
  const staleRun = sequenceChanged(runRevision ?? report ?? lastRunRevisions.get(config.id))
  const canSave = !locked && !busy && !inRun && !lineHere && dirty && !!checked && !checked.errors
  const saveStation = () => { run.reset(); setSettings(initialSettings); void save(draft) }
  const panelReady = !busy && ready
  const act = (msg: Parameters<RunControlsProps['action']>[0], restart = false) => {
    if (seq) run.act(msg, config, seq, context, data => commitReport(data, 'run', seq), restart)
  }
  const isRunTab = tab === 'run' && !external
  // Data from the project and the timing table are views of the run and result steps.
  const stage = tab === 'source' ? 'run' : tab === 'timing' ? 'report' : tab
  const portsOnly = !!seq && seq.steps.length > 0 && !seq.transitions.length
  const outcomes = report ? [...(report.baseline ? [report.baseline] : []), ...report.scenarios] : []
  const failed = outcomes.filter(row => !row.passed).length
  // Signals of devices that are not saved yet are missing from the sequence.
  const unsavedSignals = seq && loaded ? seq.variables.length - loaded.variables.length : 0
  const drivenOutside = lineHere || (tab === 'run' ? external : !!lastExternal.current)
  const sequenceErrors = useMemo(() => opened ? checkSequence(opened).issues.filter(issue => issue.level === 'error').length : 0, [opened])
  const captions = {
    sequence: doc.save === 'failed' ? '保存失败' : drivenOutside ? '当前未使用' : !draft.sequenceId ? '未选择' : portsOnly ? '未编写（可选）'
      : sequenceErrors ? sequenceErrors + ' 个错误' : opened ? opened.steps.length + ' 步' : '—',
    config: checked?.errors ? checked.errors + ' 个错误' : dirty ? '未保存' : !config.devices.length ? '未添加设备' : config.devices.length + ' 台设备',
    '3d': config.scene.file ? '已选择' : '未选择',
    run: inRun || lineHere ? '运行中' : run.status?.scans ? '已运行' : portsOnly ? '由外部程序控制' : '待运行',
    report: !outcomes.length ? '暂无结果' : stale ? '需重新运行' : failed ? failed + ' 项未通过' : '通过',
  }
  const trackless = config.scene.file ? beltsWithoutTrack(config.devices, d => config.scene.bindings.filter(b => b.role === 'path' && keyOf(b.device) === keyOf(d.id)).length > 1) : []
  const openRunStep = !run.sequence || run.sequence.id === draft.sequenceId ? openStep : undefined
  const controls: RunControlsProps | null = seq ? {
    config, sequence: run.sequence ?? seq, status: run.status, playing: run.playing, settings, setSettings,
    action: msg => act(msg, staleRun && !run.playing && (msg.type === 'run' || msg.type === 'step' || msg.type === 'scan')),
    reset: run.reset, ready: panelReady, busy: !!run.batch,
  } : null
  const canEditScene = !locked && !busy && !inRun && !lineHere
  const scene = (view: 'scene' | 'run') => <Suspense fallback={<p className={styles.blank} role="status">正在加载 3D 场景…</p>}>
    <VSim3D view={view} wave={run.io} manual={run.manual} config={config} draft={draft} controls={controls} replay={run.replay} placements={run.placements} allowEdit={canEditScene}
      allowImport={canEditScene && !dirty} change={change} openRun={() => setTab('run')} openStep={openRunStep} build={build} usedBy={usedBy}
      useDesign={async id => { await applyScene(id); run.reset() }}
      importScene={async path => { await importScene(path); run.reset() }}
      saveCamera={camera => {
        const data = { ...draft, scene: { ...draft.scene, camera } }
        if (dirty) change(data)
        else void save(data)
      }} />
  </Suspense>
  return <>
    {actions && createPortal(<>
        <KitButton className={plc.button} disabled={!canSave} onClick={saveStation}><IconSaveOutlineRegular size={14} />保存配置</KitButton>
        <KitButton className={plc.iconAction} disabled={locked || busy || inRun || lineHere} aria-label="删除当前工站" onClick={remove}><IconTrashOutlineRegular size={15} /></KitButton>
    </>, actions)}
    {(error || run.error || sequenceError) && <p className={plc.error + ' ' + styles.notice} role="alert">{error || run.error || sequenceError}</p>}
    {agentChanged && dirty && <div className={styles.stale}>
      <span role="status"><IconWarningTriangleOutlineRegular size={16} />Agent 已更新此工站，现在保存会覆盖它的修改</span>
      <KitButton className={plc.button} disabled={!idle} onClick={() => { run.reset(); replace(newer!) }}>放弃我的修改并载入</KitButton>
    </div>}
    {sceneNote && tab === '3d' && <p className={plc.notice + ' ' + styles.notice} role="status">{sceneNote}</p>}
    {(isRunTab || tab === 'report') && (dirty || doc.save === 'failed') && <p className={plc.muted + ' ' + styles.notice}>{dirty ? '保存当前修改后可运行仿真。' : '步序尚未保存，保存成功后可运行仿真。'}</p>}
    {isRunTab && staleRun && <div className={styles.stale}>
      <span role="status"><IconWarningTriangleOutlineRegular size={16} />关联步序已修改，当前结果基于旧版本</span>
      <KitButton className={plc.button} disabled={!panelReady || inRun || !canRunWithLimits(config, settings)}
        onClick={() => act({ type: 'run', speed: settings.speed }, true)}>重新运行</KitButton>
    </div>}
    <div className={styles.tabs}><Tabs label="工站步骤" selectedKey={stage} onSelectionChange={key => goTo(() => { setTab(key as VSimTab); setExternal(key === 'run' && (lineHere || (lastExternal.current ?? portsOnly))) })} items={[
      { key: 'config', label: <StageLabel number={1} title="设备" caption={captions.config} alert={!!checked?.errors} />, content: <VSimConfig config={draft} sequence={seq} sequences={sequences} workspaceId={workspaceId}
        checked={checked} change={change} generate={generate} disabled={busy || locked || frozen} place={place} setPlace={setPlace} /> },
      { key: 'sequence', label: <StageLabel number={2} title="步序" caption={captions.sequence} alert={doc.save === 'failed' || !!sequenceErrors && !drivenOutside} />, content: tab === 'sequence' && (
        !opened ? <p className={styles.blank} role={sequenceError ? undefined : 'status'}>{!draft.sequenceId ? '请先在「设备」中选择关联步序。' : sequenceError ? '请在「设备」中重新选择关联步序。' : '正在读取步序…'}</p>
          : <SequenceEditor doc={doc} seq={opened} workspaceId={workspaceId} licence={licence} focusStep={focusStep}
            locked={locked || busy || frozen || synced !== revision} activeStep={inRun ? run.status?.step ?? '' : ''}
            activeFault={run.status?.stop === 'fault' || run.status?.stop === 'deadlock'}
            notice={<>
              {frozen && <p className={styles.sequenceNotice} role="status">{lineHere ? '外部程序正在控制工站，停止后可修改步序。' : '仿真正在运行，暂停后可修改步序。'}</p>}
              {!frozen && drivenOutside && <p className={styles.sequenceNotice}>工站由外部程序控制，当前未使用步序。步序中的变量仍用作设备信号。</p>}
              {unsavedSignals > 0 && <div className={styles.sequenceNotice}><span>设备新增了 {unsavedSignals} 个信号，保存配置后可在步序中使用。</span>
                <KitButton className={plc.button} disabled={!canSave} onClick={saveStation}>保存配置</KitButton></div>}
              {others.length > 0 && <div className={styles.sequenceNotice}><span>另有 {others.length} 个工站在用这份步序（{others.join('、')}），修改会同时影响它们。</span>
                {!locked && <KitButton className={plc.button} disabled={dirty || busy || frozen || !sequenceSaved} title={dirty ? '请先保存配置' : undefined}
                  onClick={() => { if (doc.finishInline()) void doc.saveChanges().then(copySequence).then(run.reset, reason => setError(errorText(reason))) }}>复制一份单独使用</KitButton>}</div>}
            </>} />) },
      { key: '3d', label: <StageLabel number={3} title="3D 场景" caption={captions['3d']} />, content: tab === '3d' && scene('scene') },
      { key: 'run', label: <StageLabel number={4} title="运行" caption={captions.run} />, content: stage === 'run' && <div className={styles.stack + (isRunTab && controls ? ' ' + styles.runTab : '')}>
        <div className={styles.driver}>
          <span id="vsim-driver">控制来源</span>
          <div className={plc.segmented} role="group" aria-labelledby="vsim-driver">
            <button type="button" aria-pressed={tab === 'run' && !external} onClick={() => leaveLine(() => { setExternal(false); setTab('run') })}>内部步序</button>
            <button type="button" aria-pressed={tab === 'run' && external} onClick={() => { setExternal(true); setTab('run') }}>外部程序</button>
            <button type="button" aria-pressed={tab === 'source'} onClick={() => leaveLine(() => { setExternal(false); setTab('source') })}>项目数据</button>
          </div>
          <small>{tab === 'source' ? '按已连接的数据源或录制片段显示设备位置，不运行步序。'
            : external ? 'PLC、LinkScope 或 Python 通过项目变量控制设备，步序不逐步执行。' : '由关联步序逐步控制设备，不需要其他软件。'}</small>
        </div>
        {tab === 'source' ? dirty || inRun
          ? <p className={styles.blank}>{dirty ? '请保存配置后再使用项目数据驱动 3D。' : '请先暂停离线仿真，或等批量运行结束。'}</p>
          : <Suspense fallback={<p className={styles.blank} role="status">正在读取项目数据源…</p>}>
            <SourceScene key={config.id} config={config} workspaceId={workspaceId} locked={locked || busy} onSources={onSources} openScene={() => setTab('3d')} />
          </Suspense>
          : external ? dirty || inRun
            ? <p className={styles.blank}>{dirty ? '请先保存配置，再由外部程序控制。' : '请先暂停内部步序，再切换到外部程序。'}</p>
            : <Suspense fallback={<p className={styles.blank} role="status">正在读取外部运行配置…</p>}>
              <LineStudio workspaceId={workspaceId} preferredId={config.id} refresh={0} station={config} openVariables={() => onVariables?.()}
                openScene={() => leaveLine(() => { setExternal(false); setTab('3d') })} openLine={onLine} onDirty={trackLine} />
            </Suspense>
          : !controls ? <p className={styles.blank}>选择可用的步序后即可运行。</p>
          : <>
            {portsOnly && <p className={plc.muted} role="status">步序「{seq.name}」没有转移条件，运行后会停在初始步。<button type="button" className={styles.link} onClick={() => goTo(() => setTab('sequence'))}>编写步序</button>，或改用外部程序控制。</p>}
            {!config.scene.file && <p className={plc.muted}>还没有 3D 场景，以下为二维显示。<button type="button" className={styles.link} onClick={() => setTab('3d')}>选择 3D 场景</button></p>}
            {trackless.length > 0 && <p className={plc.muted} role="status">3D 场景中输送带「{trackless.join('、')}」没有对应的输送机模型，看不到带上的工件。<button type="button" className={styles.link} onClick={() => setTab('3d')}>检查 3D 场景</button></p>}
            {config.scene.file ? scene('run') : <VSimRun {...controls} wave={run.io} manual={run.manual} openStep={openRunStep} />}
          </>}
      </div> },
      { key: 'report', label: <StageLabel number={5} title="结果" caption={captions.report} alert={!!failed} />, content: stage === 'report' && <div className={styles.stack}>
        <div className={plc.segmented + ' ' + styles.resultViews} role="group" aria-label="结果内容">
          <button type="button" aria-pressed={tab === 'report'} onClick={() => setTab('report')}>检查报告</button>
          <button type="button" aria-pressed={tab === 'timing'} onClick={() => setTab('timing')}>每步耗时</button>
        </div>
        {tab === 'timing' ? <VSimTiming report={report}
          openStep={report?.sequenceId === draft.sequenceId ? openStep : undefined} />
          : <VSimReport report={report} ready={panelReady && !inRun && !!seq}
            active={run.batch} cancel={run.cancelBatch} exporting={exporting} exportedPath={exported} saveState={stale ? '配置或步序已更新，请重新运行生成报告。' : saved}
            runBatch={() => { if (seq && panelReady) run.scanBatch(config, seq, { cycles: settings.cycles, maxMs: settings.maxMs },
              data => commitReport(data, 'batch', seq)) }}
            canExport={!locked && !dirty && !stale && !run.playing} exportFile={() => void exportFile()} />}
      </div> },
    ]} /></div>
  </>
}

function StageLabel({ number, title, caption, alert = false }: { number: number; title: string; caption: ReactNode; alert?: boolean }) {
  return <span className={styles.stage}><i aria-hidden="true">{number}</i><span><strong>{title}</strong> <small data-alert={alert || undefined}>{caption}</small></span></span>
}
