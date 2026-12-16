import { useProjectApi, useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useVariableLinks } from '../../projectVariables/useVariables.ts'
import { AlertDialog, Dialog, KitButton, Select, Tabs, TextField } from '../../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconFolderOpenOutlineRegular, IconPauseOutlineRegular,
  IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconTrashOutlineRegular,
  IconWarningTriangleOutlineRegular,
} from '../../ui-primitives.ts'
import { ApiError } from '../../workbench/api/hmiApi.ts'
import { CanvasIcon } from '../../workbench/components/icons.tsx'
import { createPlcApi, createPlcProjectsApi, errorText, type PlcProject, type Point, type WorkfileSummary } from '../api.ts'
import { usePlcWorkfiles, type PlcWorkfileEntry } from '../usePlcWorkfiles.ts'
import { qualityText, valueText } from '../projectValues.ts'
import { useOnReturn } from '../useOnReturn.ts'
import { usePlcLeave, type PlcNavigation, type SequenceLink, type VSimLink } from '../navigation.tsx'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './Sequence.module.css'
import { createSequenceApi, type SequenceSummary } from './sequenceApi.ts'
import { DeleteSequenceDialog, SequenceVSimLinks } from './SequenceVSimLinks.tsx'
import { SequenceChartEditor } from './SequenceChartEditor.tsx'
import { InspectorResize, useSequenceLayout, type SequenceView } from './SequenceLayout.tsx'
import { SequenceCode } from './SequenceCode.tsx'
import { CodeView, isPlcSource } from '../CodeView.tsx'
import { sequenceBindings, type ProjectInput } from './projectInputs.ts'
import { changeStep, changeTransition, insertStepAfter, orderedSteps, reorderTransition, type EditSequence } from './sequenceEdits.ts'
import type { InlineDraft, RegisterInline } from './SequenceInlineEditors.tsx'
import {
  check, exportFormats, generate, IDENT, initSim, MAX_STEPS, MAX_TRANSITIONS, MAX_VARIABLES, nextId, normalize, qualifiers,
  removeStep, renameVariable, SCAN_MS, scan, stepLabel, templates, variableFromPoint, varDirs, varTypes,
  type Check, type ExportFormat, type Issue, type Qualifier, type Sequence, type SimState, type Step, type StepAction, type Value, type VarDir, type VarType,
} from './engine.ts'

/** A step sequence glyph: two steps joined by a transition bar, the first one doubled as the initial step. */
export function IconStepSequence({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="4" y="1" width="8" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
    <rect x="5.4" y="2.4" width="5.2" height="2.2" rx=".4" stroke="currentColor" strokeWidth=".8" opacity=".7" />
    <path d="M8 6v4M5.5 8h5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <rect x="4" y="10" width="8" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
  </svg>
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
type Edit = EditSequence
type Tab = 'step' | 'variables' | 'check' | 'sim' | 'vsims'
const historyLimit = 120
const viewChoices: [SequenceView, string, string][] = [['chart', '流程图', '编辑步和转移'],
  ['siemens_scl', 'SCL', '西门子博途代码，随流程图更新'], ['codesys_st', 'ST', 'CODESYS 等 IEC 平台代码，随流程图更新']]

/** Step sequence editor with a chart and a context-sensitive inspector. */
export function SequenceModule({ workspaceId, initial, onNavigate, registerLeave, ...entry }: PlcNavigation & PlcWorkfileEntry & {
  workspaceId: string; initial?: SequenceLink | undefined
}) {
  const sequenceApi = useProjectApi(createSequenceApi)
  const listFiles = useCallback(() => sequenceApi.list().then(result => result.sequences), [sequenceApi])
  const { items, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged } =
    usePlcWorkfiles(listFiles, { ...entry, initialId: initial?.sequenceId ?? entry.initialId })
  const [seq, setSeq] = useState<Sequence | null>(null)
  const [selected, setSelected] = useState('')
  const [save, setSave] = useState<SaveState>('saved')
  const [exportSource, setExportSource] = useState<Sequence | null>(null)
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; seq: Sequence } | null>(null)
  const written = useRef<{ id: string; seq: Sequence; updatedAt: string } | null>(null)
  const writing = useRef<Promise<void> | null>(null)
  const inline = useRef<InlineDraft | null>(null)
  const history = useRef<{ past: Sequence[]; future: Sequence[] }>({ past: [], future: [] })
  const surface = useRef<HTMLElement>(null)
  const historyFocus = useRef<{ stepId: string } | null>(null)
  const layout = useSequenceLayout()
  const registerInline: RegisterInline = useCallback(draft => {
    inline.current = draft
    return () => { if (inline.current === draft) inline.current = null }
  }, [])
  const finishInline = () => {
    if (!inline.current) return true
    if (!inline.current.save()) return false
    inline.current = null
    return true
  }

  // An agent may have saved sequences meanwhile; reload the open one unless it has unsaved edits.
  useOnReturn(() => {
    void refresh(pending.current || writing.current ? openId : undefined)
    if (written.current?.id !== openId || pending.current || writing.current || inline.current) return
    const snapshot = written.current
    void sequenceApi.get(openId).then(data => {
      if (written.current !== snapshot || pending.current || writing.current || inline.current || data.updated_at === snapshot.updatedAt) return
      const value = normalize(data)
      history.current = { past: [], future: [] }
      written.current = { id: openId, seq: value, updatedAt: data.updated_at }
      setSeq(value)
      setSelected(id => value.steps.some(step => step.id === id) ? id : value.initial)
    }).catch(() => {})
  })

  const flush = useCallback(() => {
    if (writing.current) return writing.current
    const job = pending.current
    if (!job) return Promise.resolve()
    pending.current = null
    setSave('saving')
    const request = sequenceApi.save(job.id, job.seq).then(saved => {
      setSave(pending.current ? 'dirty' : 'saved')
      const value = normalize(saved)
      written.current = { id: job.id, seq: JSON.stringify(value) === JSON.stringify(job.seq) ? job.seq : value, updatedAt: saved.updated_at }
      const errors = check(value).issues.filter(i => i.level === 'error').length
      updateSummary(saved.id, { name: saved.name, steps: saved.steps.length, transitions: saved.transitions.length,
        variables: saved.variables.length, errors, updated_at: saved.updated_at })
    }).catch(reason => {
      pending.current ??= job
      setSave('failed')
      throw reason
    }).finally(() => { writing.current = null })
    writing.current = request
    return request
  }, [sequenceApi, updateSummary])
  const saveChanges = async () => {
    if (locked) throw new Error(locked)
    if (!finishInline()) throw new Error('请先修正步序图上的编辑，或取消本次编辑。')
    while (pending.current || writing.current) await flush()
    setError('')
  }
  const { requestLeave, prompt } = usePlcLeave(registerLeave, {
    hasDraft: () => !!pending.current || !!inline.current,
    saving: () => writing.current,
    save: saveChanges,
    discard: () => {
      inline.current?.cancel()
      inline.current = null
      pending.current = null
      history.current = { past: [], future: [] }
      const previous = written.current?.seq
      if (previous) {
        setSeq(previous)
        setSelected(id => previous.steps.some(step => step.id === id) ? id : previous.initial)
      }
      setSave('saved'); setError('')
    },
  })

  useEffect(() => {
    written.current = null
    history.current = { past: [], future: [] }
    setSeq(null)
    if (!openId) return
    let current = true
    void sequenceApi.get(openId).then(data => {
      if (!current) return
      const next = normalize(data)
      const target = initial?.sequenceId === openId ? initial.stepId : undefined
      const targetStep = next.steps.find(step => step.id === target)
      written.current = { id: openId, seq: next, updatedAt: data.updated_at }
      setSeq(next)
      setSelected(targetStep?.id ?? next.initial)
      setSave('saved')
      if (target && !targetStep) setError('此步已从步序中删除。')
    }).catch(reason => {
      if (current) setError(reason instanceof ApiError && reason.status === 404 ? '步序已删除。' : errorText(reason))
    })
    return () => { current = false }
  }, [openId, initial?.sequenceId, initial?.stepId, sequenceApi, setError])

  const prompting = !!prompt
  useEffect(() => {
    if (save !== 'dirty' || prompting || removing) return
    const timer = window.setTimeout(() => void flush().catch(reason => setError(errorText(reason))), 600)
    return () => window.clearTimeout(timer)
  }, [seq, save, prompting, removing, flush])
  useEffect(() => () => { void flush().catch(() => {}) }, [flush])
  useLayoutEffect(() => {
    const restore = historyFocus.current
    historyFocus.current = null
    const root = surface.current
    if (!restore || !root || root.contains(document.activeElement)) return
    const steps = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-row-key^="step:"]'))
    const target = steps.find(step => step.dataset.rowKey === `step:${restore.stepId}`) ?? steps.find(step => step.hasAttribute('aria-current')) ?? steps[0]
    if (target) target.focus()
    else root.focus()
  }, [seq])

  const currentDraft = () => pending.current?.seq ?? seq
  const queue = (value: Sequence) => {
    pending.current = { id: openId, seq: value }
    setSeq(value)
    setSelected(id => value.steps.some(step => step.id === id) ? id : value.initial)
    setSave('dirty')
    setError('')
  }
  const edit: Edit = next => {
    const current = currentDraft()
    if (locked || !current || written.current?.id !== openId) return
    const value = typeof next === 'function' ? next(current) : next
    if (value === current) return
    history.current.past = [...history.current.past.slice(1 - historyLimit), current]
    history.current.future = []
    queue(value)
  }

  const travelHistory = (direction: 'undo' | 'redo') => {
    if (locked || written.current?.id !== openId || !finishInline()) return
    const current = currentDraft()
    if (!current) return
    const { past, future } = history.current
    const value = direction === 'undo' ? past.pop() : future.pop()
    if (!value) return
    const active = document.activeElement
    if (active instanceof HTMLElement && surface.current?.contains(active)) {
      const key = active.dataset.rowKey ?? ''
      const source = key.startsWith('transition:') ? current.transitions.find(transition => transition.id === key.slice('transition:'.length))?.from : undefined
      historyFocus.current = { stepId: source ?? selected }
    }
    if (direction === 'undo') future.push(current)
    else past.push(current)
    queue(value)
  }
  const historyShortcut = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || (!event.ctrlKey && !event.metaKey)) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]')) return
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return
    event.preventDefault()
    travelHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')
  }

  const open = (id: string) => {
    if (id !== openId) requestLeave(() => { setError(''); setOpenId(id) })
  }
  const navigate = onNavigate && ((link: VSimLink) => requestLeave(() => onNavigate(link)))
  const create = async (source: Sequence) => {
    if (locked) return
    setError('')
    try {
      const created = await sequenceApi.create(source)
      setCreating(false)
      await refresh(created.id)
      inventoryChanged()
    } catch (reason) { setError(errorText(reason)) }
  }
  const remove = async () => {
    await writing.current?.catch(() => {})
    await sequenceApi.remove(openId)
    pending.current = null
    setRemoving(false); setSeq(null); setError('')
    await refresh()
    inventoryChanged()
  }

  return <section className={`${plc.page} ${cam.page} ${styles.page}`} ref={surface} tabIndex={-1} aria-labelledby="sequence-title" onKeyDown={historyShortcut}>
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="sequence-title">步序</h1>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => requestLeave(() => setCreating(true))}>
          <IconPlusOutlineRegular size={14} />新建步序
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。步序可以查看、试运行和复制导出内容，新建、修改和保存导出文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {items === null ? <p className={plc.muted} role="status">正在读取步序…</p>
      : items.length === 0 ? <div className={plc.empty}>
        <IconStepSequence size={32} />
        <strong>还没有步序</strong>
        <span>从灌装工位模板开始，或建一个空白步序，逐步添加步、动作和转移条件。</span>
        <KitButton className={plc.primary} disabled={!!locked} onClick={() => setCreating(true)}><IconPlusOutlineRegular size={14} />新建步序</KitButton>
      </div>
      : <div className={`${cam.shell} ${styles.editorShell}`} data-list-shown={layout.listShown || undefined}
        style={{ '--sq-inspector-width': `${layout.inspectorWidth}px` } as CSSProperties}>
        {layout.listShown && <nav className={`${plc.libraryNav} ${cam.nav} ${styles.listPane}`} id="sequence-list-pane" aria-label="步序列表">
          <h2 id="sequence-list">步序（{items.length}）</h2>
          <ul aria-labelledby="sequence-list">{items.map(c => <li key={c.id}>
            <button type="button" aria-current={c.id === openId || undefined} onClick={() => open(c.id)}>
              <IconStepSequence size={16} />
              <span className={cam.navText}><span>{c.name}</span><small>{c.steps} 步 · {c.variables} 个变量{c.errors ? ` · ${c.errors} 个错误` : ''}</small></span>
            </button>
          </li>)}</ul>
        </nav>}
        {seq && written.current?.id === openId ? <SequenceWorkspace key={openId} seq={seq} selected={selected} setSelected={setSelected} save={save} locked={locked}
          items={items} openId={openId} onOpen={open} edit={edit} workspaceId={workspaceId}
          focusStep={initial?.sequenceId === openId ? initial.stepId : undefined} from={initial?.from} navigate={navigate}
          layout={layout} canUndo={history.current.past.length > 0} canRedo={history.current.future.length > 0} onHistory={travelHistory}
          finishInline={finishInline} registerInline={registerInline}
          onExport={() => { if (finishInline()) setExportSource(currentDraft()) }}
          onRemove={() => setRemoving(true)} />
          : !openId || error ? <div className={cam.loading}>
            <Select label="选择步序" value={openId} onChange={open} options={items.map(file => ({ value: file.id, label: file.name }))} />
          </div> : <p className={`${plc.muted} ${cam.loading}`} role="status">正在读取…</p>}
      </div>}
    {creating && !locked && <NewSequenceDialog close={() => setCreating(false)} create={create} />}
    {exportSource && <ExportDialog id={openId} seq={exportSource} initial={layout.view === 'chart' ? 'siemens_scl' : layout.view} locked={locked} close={() => setExportSource(null)} />}
    {removing && seq && <DeleteSequenceDialog sequenceId={openId} name={seq.name} locked={!!locked} remove={remove} close={() => setRemoving(false)} />}
    {prompt}
  </section>
}

function SequenceWorkspace({ seq, selected, setSelected, save, locked, items, openId, onOpen, edit, workspaceId, onExport, onRemove,
  focusStep, from, navigate, layout, canUndo, canRedo, onHistory, finishInline, registerInline }: {
  seq: Sequence; selected: string; setSelected(id: string): void; save: SaveState; locked: string; workspaceId: string
  items: SequenceSummary[]; openId: string; onOpen(id: string): void; edit: Edit; onExport(): void; onRemove(): void
  focusStep: string | undefined; from: SequenceLink['from']; navigate: ((link: VSimLink) => void) | undefined
  layout: ReturnType<typeof useSequenceLayout>; canUndo: boolean; canRedo: boolean; onHistory(direction: 'undo' | 'redo'): void
  finishInline(): boolean; registerInline: RegisterInline
}) {
  const chk = useMemo(() => check(seq), [seq])
  const [tab, setTab] = useState<Tab>('step')
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const errors = chk.issues.filter(i => i.level === 'error').length
  const level = errors ? 'rigid' : chk.issues.length ? 'soft' : 'ok'
  const choose = (id: string) => { setSelected(id); if (tab !== 'sim') setTab('step') }
  const inputs = seq.variables.filter(v => v.dir === 'input').length, outputs = seq.variables.filter(v => v.dir === 'output').length
  const [revealStep, setRevealStep] = useState<{ id: string; rename?: boolean } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'delete'; id: string } | { kind: 'insert'; id: string; along?: string } | null>(null)
  const inherited = useRef(new WeakSet<StepAction>())

  // Simulation lives here so the chart can light the active step while the inspector shows the controls.
  const [sim, setSim] = useState<SimState>(() => initSim(seq))
  const simRef = useRef(sim)
  const [running, setRunning] = useState(false)
  useWorkbenchFocus({ tab, sequenceId: openId, stepId: tab === 'sim' ? sim.step : selected,
    vsimId: from?.vsimId, running, dirty: save !== 'saved' })
  const [hold, setHold] = useState(false)
  const [useProjectInputs, setUseProjectInputs] = useState(true)
  const { links, ready, error: variableError, publish } = useVariableLinks()
  const bindings = useMemo(() => sequenceBindings(seq, openId, links), [seq, openId, links])
  const showProjectInputs = bindings.inputs.size > 0 || bindings.unmatchedInputs.length > 0 || !ready || !!variableError
  let projectInputError = ''
  if (useProjectInputs) {
    if (variableError) projectInputError = `项目变量读取失败：${variableError}`
    else if (!ready) projectInputError = '正在读取项目变量，试运行暂不可用。'
    else if (bindings.unmatchedInputs.length) {
      const names = bindings.unmatchedInputs.map(({ target }) => target.name).join('、')
      projectInputError = `绑定的输入声明已变更：${names}。请核对绑定或切换到手动输入。`
    } else if (Array.from(bindings.inputs.values()).some(input => input.problem)) {
      projectInputError = '项目变量输入不可用，请核对来源或切换到手动输入。'
    }
  }
  const applySimulation = (next: SimState, publishResult = false) => {
    simRef.current = next
    setSim(next)
    if (publishResult && ready && !variableError && bindings.outputs.size) {
      const values = Object.fromEntries([...bindings.outputs]
        .filter(name => Object.hasOwn(next.values, name)).map(name => [name, next.values[name]!]))
      if (Object.keys(values).length) publish(openId, values)
    }
  }
  const advance = () => {
    if (tab !== 'sim' || projectInputError) { setRunning(false); return }
    const previous = simRef.current
    if (!useProjectInputs || !bindings.inputs.size) {
      applySimulation(scan(seq, chk, previous, SCAN_MS, hold), true)
      return
    }
    const values = { ...previous.values }
    for (const [name, input] of bindings.inputs) if (input.value !== null) values[name] = input.value
    const next = scan(seq, chk, { ...previous, values }, SCAN_MS, hold)
    // The project values are scan inputs. Keep the operator's manual settings for offline use.
    for (const name of bindings.inputs.keys()) {
      if (Object.hasOwn(previous.values, name)) next.values[name] = previous.values[name]!
      else delete next.values[name]
    }
    applySimulation(next, true)
  }
  const tick = useEffectEvent(() => { if (running) advance() })
  useEffect(() => {
    if (!running || tab !== 'sim') return
    const timer = window.setInterval(() => tick(), SCAN_MS)
    return () => window.clearInterval(timer)
  }, [running, tab])
  useEffect(() => { if (tab !== 'sim') setRunning(false) }, [tab])
  const simulating = tab === 'sim'

  const insert = (id: string, along?: string, renumbered?: Map<string, number>) => {
    if (locked) return
    edit(current => {
      const proposed = insertStepAfter(current, id, layout.inheritActions, along)
      if (!proposed) return current
      if (proposed.shifted.size && (!renumbered || proposed.shifted.size !== renumbered.size ||
        [...proposed.shifted].some(([key, no]) => renumbered.get(key) !== no))) {
        setConfirm({ kind: 'insert', id, ...(along ? { along } : {}) })
        return current
      }
      setConfirm(null)
      for (const action of proposed.added.actions) inherited.current.add(action)
      choose(proposed.added.id)
      setRevealStep({ id: proposed.added.id, rename: true })
      return proposed.result
    })
  }
  const addFirst = () => {
    if (locked || seq.steps.length) return
    const step = { id: nextId('s', seq.steps), no: 10, name: '新步', comment: '', timeout: 0, actions: [] }
    edit(current => current.steps.length ? current : { ...current, steps: [step], initial: step.id })
    choose(step.id)
    setRevealStep({ id: step.id, rename: true })
  }
  const deleteFromChart = (id: string, confirmed = false) => {
    if (locked || seq.steps.length <= 1) return
    if (!confirmed && seq.transitions.some(transition => transition.to === id)) { setConfirm({ kind: 'delete', id }); return }
    const ordered = orderedSteps(seq)
    const position = ordered.findIndex(step => step.id === id)
    if (position < 0) return
    const nearest = ordered[position - 1] ?? ordered[position + 1]!
    edit(current => removeStep(current, id))
    choose(nearest.id)
    setRevealStep({ id: nearest.id })
    setConfirm(null)
  }
  const confirmingStep = confirm && seq.steps.find(step => step.id === confirm.id)
  const renumber = confirm?.kind === 'insert' ? insertStepAfter(seq, confirm.id, layout.inheritActions, confirm.along) : null
  const listText = layout.listShown ? '收起步序列表' : '展开步序列表'

  return <>
    <div className={cam.main}>
      <div className={`${cam.mainHead} ${styles.mainHead}`}>
        <KitButton className={`${plc.iconAction} ${styles.listToggle}`} aria-label={listText} aria-expanded={layout.listShown}
          title={listText} onClick={layout.toggleList}><CanvasIcon name={layout.listShown ? 'project-pane-collapse' : 'project-pane-expand'} /></KitButton>
        <div className={cam.title}>
          <h2>{seq.name}</h2>
          <span>{seq.steps.length} 步 · {seq.transitions.length} 个转移 · 功能块 {seq.blockName}
            <span className={cam.saveState} data-state={save}>{save === 'saved' && <IconCheckCircleOutlineRegular size={12} />}{saveText}</span></span>
        </div>
        <div className={`${cam.narrowPicker} ${styles.sequencePicker}`}><Select label="选择步序" value={openId} onChange={onOpen}
          options={items.map(c => ({ value: c.id, label: c.name }))} /></div>
        <div className={plc.toolbar}>
          <div className={plc.segmented} role="group" aria-label="步序视图">
            {viewChoices.map(([key, label, title]) => <button key={key} type="button" aria-pressed={layout.view === key} title={title}
              onClick={() => { if (finishInline()) layout.setView(key) }}>{label}</button>)}
          </div>
          {!locked && <div className={styles.historyTools} role="group" aria-label="步序编辑历史">
            <KitButton className={plc.iconAction} aria-label="撤销" title="撤销（Ctrl+Z）" disabled={!canUndo} onClick={() => onHistory('undo')}><CanvasIcon name="undo" /></KitButton>
            <KitButton className={plc.iconAction} aria-label="重做" title="重做（Ctrl+Y 或 Ctrl+Shift+Z）" disabled={!canRedo} onClick={() => onHistory('redo')}><CanvasIcon name="redo" /></KitButton>
          </div>}
          {from && navigate && <KitButton className={plc.button + ' ' + styles.returnButton} title={`返回「${from.name}」`}
            onClick={() => navigate({ to: 'vsim', vsimId: from.vsimId, tab: 'run' })}>返回「{from.name}」</KitButton>}
          <KitButton className={plc.iconAction} aria-label="删除步序" disabled={!!locked} onClick={onRemove}><IconTrashOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} onClick={onExport}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
        </div>
      </div>
      <dl className={`${cam.metrics} ${styles.metrics}`}>
        <div><dt>步</dt><dd>{seq.steps.length} <small>· 初始 {stepLabel(seq.steps.find(s => s.id === seq.initial))}</small></dd></div>
        <div><dt>转移</dt><dd>{seq.transitions.length}</dd></div>
        <div><dt>变量</dt><dd>{seq.variables.length} <small>· 入 {inputs} 出 {outputs}</small></dd></div>
        <div><dt>检查</dt><dd><button type="button" className={cam.health} data-level={level} onClick={() => setTab('check')}>
          {level === 'ok' ? <IconCheckCircleOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}
          {level === 'ok' ? '无问题' : errors ? `${errors} 个错误` : `${chk.issues.length} 个提醒`}</button></dd></div>
      </dl>
      {layout.view !== 'chart' ? <SequenceCode seq={seq} format={layout.view} step={simulating ? sim.step : selected}
        onCheck={() => setTab('check')} onExport={onExport} /> : <SequenceChartEditor seq={seq} chk={chk} selected={selected} onSelect={choose} active={simulating ? sim.step : ''} fault={simulating && sim.fault}
        focusStep={focusStep} revealStep={revealStep} locked={!!locked} inherited={inherited.current} edit={edit}
        onInsert={insert} onFirst={addFirst} onRemove={deleteFromChart} finishInline={finishInline} register={registerInline} />}
    </div>
    <InspectorResize width={layout.inspectorWidth} resize={layout.resize} />
    <aside className={cam.inspector + ' ' + styles.inspector} aria-label="步序属性">
      <Tabs selectedKey={tab} onSelectionChange={key => setTab(key as Tab)} items={[
        { key: 'step', label: '步', content: <StepPanel seq={seq} chk={chk} id={selected} locked={!!locked} edit={edit}
          onRemove={() => { if (finishInline()) deleteFromChart(selected) }} /> },
        { key: 'variables', label: '变量', content: <VariablesPanel seq={seq} locked={!!locked} edit={edit} workspaceId={workspaceId} /> },
        { key: 'check', label: `检查${chk.issues.length ? `（${chk.issues.length}）` : ''}`,
          content: <CheckPanel seq={seq} chk={chk} onSelect={id => { setSelected(id); setTab('step') }} /> },
        { key: 'sim', label: '试运行', content: <SimPanel seq={seq} chk={chk} sim={sim} running={running} setRunning={setRunning}
          hold={hold} setHold={setHold} onShowVSims={navigate ? () => setTab('vsims') : undefined}
          projectInputs={useProjectInputs ? bindings.inputs : undefined} projectInputError={projectInputError}
          projectInputsReady={ready && !variableError}
          projectInputMode={showProjectInputs ? useProjectInputs : undefined}
          onProjectInputMode={use => { setRunning(false); setUseProjectInputs(use) }}
          onManualInput={(name, value) => {
            const previous = simRef.current
            applySimulation({ ...previous, values: { ...previous.values, [name]: value } })
          }} onScan={advance} onReset={() => { setRunning(false); applySimulation(initSim(seq, simRef.current.values), true) }} /> },
        ...(navigate ? [{ key: 'vsims', label: '虚拟调试', content: <SequenceVSimLinks sequenceId={openId} locked={!!locked}
          open={vsimId => navigate({ to: 'vsim', vsimId, tab: 'run' })} create={() => navigate({ to: 'vsim', createForSequence: openId })} /> }] : []),
      ]} />
      <SequenceInspectorFooter layout={layout} locked={!!locked} />
    </aside>
    {confirm?.kind === 'delete' && confirmingStep && <AlertDialog open title={`删除第 ${confirmingStep.no} 步？`} confirmLabel="删除步"
      onOpenChange={open => { if (!open) setConfirm(null) }} onConfirm={() => deleteFromChart(confirmingStep.id, true)}>
      <p>“{confirmingStep.name || '未命名'}”有 {seq.transitions.filter(transition => transition.to === confirmingStep.id).length} 条转移指向它。删除这一步会一并删除所有连入和连出的转移。</p>
    </AlertDialog>}
    {confirm?.kind === 'insert' && confirmingStep && renumber && <AlertDialog open title="调整相邻步号并插入？" confirmLabel="调整并插入"
      onOpenChange={open => { if (!open) setConfirm(null) }} onConfirm={() => insert(confirm.id, confirm.along, renumber.shifted)}>
      <p>相邻两步之间没有可用步号。插入步 {renumber.added.no} 需要调整以下步号。</p>
      <ul className={styles.deleteReferences}>{orderedSteps(seq).filter(step => renumber.shifted.has(step.id)).map(step =>
        <li key={step.id}>{stepLabel(step)} → {renumber.shifted.get(step.id)}</li>)}</ul>
    </AlertDialog>}
  </>
}

function SequenceInspectorFooter({ layout, locked }: { layout: ReturnType<typeof useSequenceLayout>; locked: boolean }) {
  return <footer className={styles.inspectorFooter}>
    {!locked && <label className={styles.check}>
      <input type="checkbox" checked={layout.inheritActions} onChange={event => layout.setInheritance(event.target.checked)} />新步沿用上一步的 N 动作
    </label>}
    <details>
      <summary>快捷键</summary>
      <dl className={styles.shortcuts}>
        <dt>↑ / ↓</dt><dd>在步和转移之间移动</dd>
        <dt>Tab / Shift+Tab</dt><dd>在操作之间移动</dd>
        {!locked && <>
          <dt>Enter</dt><dd>编辑选中步名或条件，确认编辑</dd>
          <dt>Ctrl+Enter</dt><dd>在选中步后插入步</dd>
          <dt>Delete</dt><dd>删除选中步或转移</dd>
          <dt>Alt+↑ / ↓</dt><dd>调整同一步的转移优先级</dd>
          <dt>Ctrl+Z</dt><dd>撤销</dd>
          <dt>Ctrl+Y / Ctrl+Shift+Z</dt><dd>重做</dd>
          <dt>补全 ↑ / ↓</dt><dd>选择候选项</dd>
          <dt>补全 Enter / Tab</dt><dd>采用候选项</dd>
          <dt>Esc</dt><dd>关闭补全，再按一次取消编辑</dd>
        </>}
        <dt>分隔线 ← / →</dt><dd>加宽或缩窄属性栏</dd>
        <dt>分隔线 Home / End</dt><dd>最窄或最宽属性栏</dd>
      </dl>
    </details>
  </footer>
}

// ---------- Step chart ----------

const qualifierText: Record<Qualifier, string> = { N: 'N', S: 'S', R: 'R', P: 'P' }

export function StepChart({ seq, chk, selected, onSelect, active, fault, locked = true, onAdd, focusStep }: {
  seq: Sequence; chk: Check; selected: string; onSelect(id: string): void; active: string; fault: boolean
  locked?: boolean; onAdd?(): void; focusStep?: string | undefined
}) {
  const ordered = useMemo(() => [...seq.steps].sort((a, b) => a.no - b.no), [seq.steps])
  const flagged = useMemo(() => {
    const ids = new Set<string>()
    for (const i of chk.issues) if (i.level === 'error') ids.add(i.where.kind === 'transition' ? seq.transitions.find(t => t.id === i.where.id)?.from ?? '' : i.where.id)
    return ids
  }, [chk, seq.transitions])
  const activeRef = useRef<HTMLLIElement>(null)
  const focusRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    focusRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    focusRef.current?.focus({ preventScroll: true })
  }, [focusStep])
  useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [active])
  return <div className={styles.chart}>
    <ol className={styles.steps} aria-label="步序图">
      {ordered.map((s, index) => {
        const outs = seq.transitions.filter(t => t.from === s.id)
        const next = ordered[index + 1]
        return <li key={s.id} ref={s.id === active ? activeRef : undefined} className={styles.stepItem}>
          <button type="button" ref={s.id === focusStep ? focusRef : undefined} className={styles.step}
            aria-current={s.id === selected || undefined} data-initial={s.id === seq.initial || undefined}
            data-active={s.id === active || undefined} data-fault={(s.id === active && fault) || undefined} data-flagged={flagged.has(s.id) || undefined}
            data-unreachable={!chk.reachable.has(s.id) || undefined} onClick={() => onSelect(s.id)}
            aria-label={`${stepLabel(s)}${s.id === seq.initial ? '，初始步' : ''}${s.id === active ? (fault ? '，超时' : '，活动') : ''}`}>
            <span className={styles.stepNo}>{s.no}</span>
            <span className={styles.stepBody}>
              <strong>{s.name || '（未命名）'}{s.timeout > 0 && <small> · 超时 {s.timeout / 1000} s</small>}</strong>
              {s.actions.length > 0 ? <span className={styles.actions}>{s.actions.map((a, i) => <span key={i} className={styles.action} data-q={a.qualifier}>
                <b>{qualifierText[a.qualifier]}</b>{a.target || '?'}{a.qualifier === 'P' && <> := {a.value}</>}</span>)}</span>
                : <span className={styles.noAction}>无动作</span>}
            </span>
          </button>
          {outs.length > 0 && <ul className={styles.transitions}>
            {outs.map((t, i) => {
              const to = seq.steps.find(x => x.id === t.to)
              const bad = chk.issues.some(x => x.level === 'error' && x.where.kind === 'transition' && x.where.id === t.id)
              const jump = !to || to.id !== next?.id
              return <li key={t.id} data-bad={bad || undefined}>
                <span className={styles.bar} aria-hidden="true" />
                {outs.length > 1 && <span className={styles.priority} title="优先级">{i + 1}</span>}
                <code>{t.condition.trim() || 'TRUE'}</code>
                <button type="button" className={styles.target} data-jump={jump || undefined} disabled={!to} onClick={() => to && onSelect(to.id)}>
                  {jump ? '↪' : '↓'} {to ? stepLabel(to) : '不存在的步'}</button>
              </li>
            })}
          </ul>}
        </li>
      })}
    </ol>
    {onAdd && <div className={styles.chartFoot}>
      <KitButton className={plc.button} disabled={locked || seq.steps.length >= MAX_STEPS} onClick={onAdd}>
        <IconPlusOutlineRegular size={14} />添加步</KitButton>
      <span className={cam.hint}>新步接在选中步之后；选中步还没有出口时，会自动连上一条待填条件的转移。</span>
    </div>}
  </div>
}

// ---------- Inspector: step ----------

function TextCommit({ label, value, onCommit, disabled, maxLength, placeholder, mono, hidden }: {
  label: string; value: string; onCommit(value: string): void; disabled?: boolean; maxLength: number; placeholder?: string; mono?: boolean; hidden?: boolean
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => { if (text !== value) onCommit(text) }
  return <label className={`${cam.field} ${mono ? styles.mono : ''}`}>{!hidden && <span>{label}</span>}
    <TextField label={label} value={text} maxLength={maxLength} disabled={!!disabled} onChange={setText} onBlur={commit}
      {...(placeholder ? { placeholder } : {})}
      onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(value) }} /></label>
}

function NumberCommit({ label, value, onCommit, disabled, unit, min, max }: {
  label: string; value: number; onCommit(value: number): void; disabled?: boolean; unit?: string; min: number; max: number
}) {
  const shown = String(value)
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const parsed = Number(text.trim())
    if (text.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) { if (parsed !== value) onCommit(parsed) } else setText(shown)
  }
  return <label className={cam.field}><span>{label}</span>
    <span className={cam.fieldInput}>
      <TextField label={label} value={text} onChange={setText} disabled={!!disabled} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(shown) }} />
      {unit && <small>{unit}</small>}
    </span></label>
}

function StepPanel({ seq, chk, id, locked, edit, onRemove }: {
  seq: Sequence; chk: Check; id: string; locked: boolean; edit: Edit; onRemove(): void
}) {
  const step = seq.steps.find(s => s.id === id)
  if (!step) return <p className={cam.hint}>在步序图上点一个步查看和修改，或用“添加步”新建。</p>
  const set = (patch: Partial<Step>) => edit(s => changeStep(s, step.id, patch))
  const outs = seq.transitions.filter(t => t.from === step.id)
  const ins = seq.transitions.filter(t => t.to === step.id && t.from !== step.id)
  const writable = seq.variables.filter(v => v.dir !== 'input')
  const stepIssues = chk.issues.filter(i => i.where.kind === 'step' && i.where.id === step.id)
  const setTransition = (tid: string, patch: { to?: string; condition?: string; comment?: string }) =>
    edit(s => changeTransition(s, tid, patch))
  const moveTransition = (tid: string, delta: number) => {
    const neighbour = outs[outs.findIndex(transition => transition.id === tid) + delta]
    if (neighbour) edit(s => reorderTransition(s, tid, neighbour.id))
  }
  const setAction = (i: number, patch: Partial<Step['actions'][number]>) => set({ actions: step.actions.map((a, j) => j === i ? { ...a, ...patch } : a) })
  const stepOptions = [...seq.steps].sort((a, b) => a.no - b.no).map(s => ({ value: s.id, label: stepLabel(s) }))
  return <>
    <div className={cam.panelHead}>
      <h3>步 {stepLabel(step)}</h3>
      <span>{step.id === seq.initial ? '初始步：Reset 后从这里开始。' : ins.length ? `从 ${ins.map(t => stepLabel(seq.steps.find(s => s.id === t.from))).join('、')} 进入` : '没有转移进入这一步'}</span>
    </div>
    <div className={cam.fieldGrid}>
      <NumberCommit label="步号" value={step.no} min={1} max={9999} disabled={locked} onCommit={no => set({ no: Math.round(no) })} />
      <NumberCommit label="超时（0 为不监视）" value={step.timeout} unit="ms" min={0} max={86_400_000} disabled={locked} onCommit={timeout => set({ timeout })} />
      <label className={cam.field}><span>初始步</span>
        <KitButton className={plc.button} disabled={locked || step.id === seq.initial} onClick={() => edit(s => ({ ...s, initial: step.id }))}>
          {step.id === seq.initial ? '已是初始步' : '设为初始步'}</KitButton></label>
    </div>
    <TextCommit label="说明（导出到步序文本表）" value={step.comment} maxLength={200} disabled={locked} onCommit={comment => set({ comment })} />
    {stepIssues.length > 0 && <ul className={cam.issues}>{stepIssues.map((i, k) => <li key={k} data-kind={i.level}>{i.text}</li>)}</ul>}

    <div className={cam.panelHead}><h3>动作（{step.actions.length}）</h3><span>N 本步活动时为 TRUE；S / R 进入时置位 / 复位并保持；P 进入时赋值一次。</span></div>
    <ul className={styles.rows}>
      {step.actions.map((a, i) => <li key={i} data-wide={a.qualifier === 'P' || undefined}>
        <Select label={`动作 ${i + 1} 类型`} value={a.qualifier} disabled={locked} options={qualifiers.map(q => ({ value: q.key, label: q.label }))}
          onChange={q => setAction(i, { qualifier: q as Qualifier })} />
        <Select label={`动作 ${i + 1} 变量`} value={a.target} disabled={locked}
          options={[...(writable.some(v => v.name === a.target) ? [] : [{ value: a.target, label: a.target || '选择变量' }]),
            ...writable.filter(v => a.qualifier === 'P' || v.type === 'Bool').map(v => ({ value: v.name, label: v.name }))]}
          onChange={target => setAction(i, { target })} />
        <KitButton className={plc.iconAction} aria-label={`删除动作 ${i + 1}`} disabled={locked}
          onClick={() => set({ actions: step.actions.filter((_, j) => j !== i) })}><IconTrashOutlineRegular size={14} /></KitButton>
        {a.qualifier === 'P' && <TextCommit label={`动作 ${i + 1} 赋值`} hidden mono value={a.value} maxLength={500} disabled={locked} placeholder="表达式，如 Count + 1"
          onCommit={value => setAction(i, { value })} />}
      </li>)}
    </ul>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || step.actions.length >= 40 || !writable.length}
        onClick={() => set({ actions: [...step.actions, { qualifier: 'N', target: writable.find(v => v.type === 'Bool')?.name ?? writable[0]!.name, value: '' }] })}>
        <IconPlusOutlineRegular size={14} />添加动作</KitButton>
      {!writable.length && <span className={cam.hint}>先在“变量”中添加输出或内部变量。</span>}
    </div>

    <div className={cam.panelHead}><h3>转移（{outs.length}）</h3><span>条件为 TRUE 时转到目标步；多个转移按顺序优先。可用 AND OR NOT、比较、StepTime（本步时间）和 T#2S。</span></div>
    <ul className={styles.transitionRows}>
      {outs.map((t, i) => {
        const issues = chk.issues.filter(x => x.where.kind === 'transition' && x.where.id === t.id)
        return <li key={t.id}>
          <div className={styles.transitionHead}>
            <span className={styles.priority}>{i + 1}</span>
            <Select label={`转移 ${i + 1} 目标步`} value={t.to} disabled={locked} options={stepOptions} onChange={to => setTransition(t.id, { to })} />
            <KitButton className={plc.iconAction} aria-label={`提高转移 ${i + 1} 优先级`} disabled={locked || i === 0} onClick={() => moveTransition(t.id, -1)}>↑</KitButton>
            <KitButton className={plc.iconAction} aria-label={`降低转移 ${i + 1} 优先级`} disabled={locked || i === outs.length - 1} onClick={() => moveTransition(t.id, 1)}>↓</KitButton>
            <KitButton className={plc.iconAction} aria-label={`删除转移 ${i + 1}`} disabled={locked}
              onClick={() => edit(s => ({ ...s, transitions: s.transitions.filter(x => x.id !== t.id) }))}><IconTrashOutlineRegular size={14} /></KitButton>
          </div>
          <TextCommit label={`转移 ${i + 1} 条件`} hidden mono value={t.condition} maxLength={1000} disabled={locked} placeholder="条件，如 Start AND NOT Fault"
            onCommit={condition => setTransition(t.id, { condition })} />
          {issues.map((x, k) => <p key={k} className={styles.inlineIssue} data-kind={x.level}>{x.text}</p>)}
        </li>
      })}
    </ul>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || seq.transitions.length >= MAX_TRANSITIONS}
        onClick={() => {
          const ordered = [...seq.steps].sort((a, b) => a.no - b.no)
          const to = ordered[ordered.findIndex(s => s.id === step.id) + 1] ?? ordered[0]!
          edit(s => ({ ...s, transitions: [...s.transitions, { id: nextId('t', s.transitions), from: step.id, to: to.id, condition: '', comment: '' }] }))
        }}><IconPlusOutlineRegular size={14} />添加转移</KitButton>
    </div>

    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || seq.steps.length <= 1} onClick={onRemove}><IconTrashOutlineRegular size={14} />删除步</KitButton>
    </div>
  </>
}

// ---------- Inspector: variables ----------

function VariablesPanel({ seq, locked, edit, workspaceId }: { seq: Sequence; locked: boolean; edit: Edit; workspaceId: string }) {
  const [importing, setImporting] = useState(false)
  const setVar = (name: string, patch: { type?: VarType; dir?: VarDir; comment?: string }) =>
    edit(s => ({ ...s, variables: s.variables.map(v => v.name === name ? { ...v, ...patch } : v) }))
  const used = (name: string) => {
    const re = new RegExp(`(?<![A-Za-z0-9_#])${name}(?![A-Za-z0-9_])`, 'i')
    return seq.transitions.some(t => re.test(t.condition)) || seq.steps.some(s => s.actions.some(a => a.target.toLowerCase() === name.toLowerCase() || re.test(a.value)))
  }
  const add = () => {
    let n = seq.variables.length + 1
    while (seq.variables.some(v => v.name.toLowerCase() === `var${n}`)) n++
    edit(s => ({ ...s, variables: [...s.variables, { name: `Var${n}`, type: 'Bool', dir: 'input', comment: '', address: '' }] }))
  }
  return <>
    <div className={cam.panelHead}><h3>变量（{seq.variables.length}）</h3>
      <span>输入成为功能块的 VAR_INPUT，输出为 VAR_OUTPUT，内部为 VAR。改名会同步改条件和动作。</span></div>
    <ul className={styles.vars}>
      {seq.variables.map((v, i) => <li key={i}>
        <TextCommit label={`变量 ${i + 1} 名称`} hidden mono value={v.name} maxLength={64} disabled={locked}
          onCommit={name => { const clean = name.trim(); if (IDENT.test(clean)) edit(s => renameVariable(s, v.name, clean)) }} />
        <Select label={`变量 ${i + 1} 类型`} value={v.type} disabled={locked} options={varTypes.map(t => ({ value: t, label: t }))} onChange={type => setVar(v.name, { type: type as VarType })} />
        <Select label={`变量 ${i + 1} 方向`} value={v.dir} disabled={locked} options={varDirs.map(d => ({ value: d.key, label: d.label }))} onChange={dir => setVar(v.name, { dir: dir as VarDir })} />
        <KitButton className={plc.iconAction} aria-label={`删除变量 ${v.name}`} disabled={locked}
          onClick={() => edit(s => ({ ...s, variables: s.variables.filter(x => x !== v) }))}><IconTrashOutlineRegular size={14} /></KitButton>
        <TextCommit label={`变量 ${i + 1} 注释`} hidden value={v.comment} maxLength={120} disabled={locked} placeholder={v.address ? `注释 · ${v.address}` : '注释'}
          onCommit={comment => setVar(v.name, { comment })} />
        {!used(v.name) && <small className={styles.unused}>未使用</small>}
      </li>)}
    </ul>
    <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={locked || seq.variables.length >= MAX_VARIABLES} onClick={add}><IconPlusOutlineRegular size={14} />添加变量</KitButton>
      <KitButton className={plc.button} disabled={locked || seq.variables.length >= MAX_VARIABLES} onClick={() => setImporting(true)}>
        <IconSearchOutlineRegular size={14} />从点表添加…</KitButton>
    </div>
    {importing && <PointImportDialog workspaceId={workspaceId} existing={seq.variables.map(v => v.name.toLowerCase())} close={() => setImporting(false)}
      add={vars => { edit(s => ({ ...s, variables: [...s.variables, ...vars].slice(0, MAX_VARIABLES) })); setImporting(false) }} />}
  </>
}

function PointImportDialog({ workspaceId, existing, close, add }: {
  workspaceId: string; existing: string[]; close(): void; add(vars: Sequence['variables']): void
}) {
  const [projects, setProjects] = useState<PlcProject[] | null>(null)
  const [project, setProject] = useState('')
  const [files, setFiles] = useState<WorkfileSummary[]>([])
  const [file, setFile] = useState('')
  const [points, setPoints] = useState<Point[] | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  useEffect(() => {
    void createPlcProjectsApi(workspaceId).list().then(r => { setProjects(r.projects); setProject(r.projects[0]?.id ?? '') }, e => { setError(errorText(e)); setProjects([]) })
  }, [workspaceId])
  useEffect(() => {
    setFiles([]); setFile('')
    if (project) void createPlcApi(workspaceId, project).list().then(r => { setFiles(r.workfiles); setFile(r.workfiles[0]?.filename ?? '') }, e => setError(errorText(e)))
  }, [workspaceId, project])
  useEffect(() => {
    setPoints(null); setPicked(new Set())
    if (project && file) void createPlcApi(workspaceId, project).get(file).then(w => setPoints(w.points), e => setError(errorText(e)))
  }, [workspaceId, project, file])
  const usable = useMemo(() => (points ?? []).filter(p => !p.spare && p.signal && variableFromPoint(p)), [points])
  const shown = usable.filter(p => !query.trim() || `${p.name} ${p.description} ${p.address?.raw ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))
  const toggle = (id: string) => setPicked(set => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next })
  return <Dialog open title="从点表添加变量" confirmLabel={picked.size ? `添加 ${picked.size} 个` : '添加'} onOpenChange={value => { if (!value) close() }}
    {...(picked.size ? { onConfirm: () => add(usable.filter(p => picked.has(p.id)).map(p => variableFromPoint(p)!)) } : {})}>
    <div className={styles.importDialog}>
      {error && <p className={plc.error} role="alert">{error}</p>}
      {projects === null ? <p className={plc.muted}>正在读取 PLC 工程…</p>
        : projects.length === 0 ? <p className={plc.muted}>当前工作区还没有 PLC 工程。先在“工作区”中新建 PLC 工程并导入点表。</p>
        : <>
          <div className={cam.fieldGrid}>
            <label className={cam.field}><span>PLC 工程</span><Select label="PLC 工程" value={project} onChange={setProject} options={projects.map(p => ({ value: p.id, label: p.name }))} /></label>
            <label className={cam.field}><span>点表</span><Select label="点表" value={file} onChange={setFile}
              options={files.length ? files.map(f => ({ value: f.filename, label: f.filename.replace(/\.points\.json$/, '') })) : [{ value: '', label: '没有点表' }]} /></label>
          </div>
          <TextField label="筛选点" value={query} onChange={setQuery} placeholder="按名称、描述或地址筛选" />
          <p className={cam.hint}>DI → 输入 Bool，DO → 输出 Bool，AI → 输入 Real，AO → 输出 Real；地址和描述带入注释。只列出已命名的点。</p>
          <ul className={styles.pointList} aria-label="点">
            {points === null ? <li className={plc.muted}>正在读取点表…</li> : shown.length === 0 ? <li className={plc.muted}>没有可添加的点</li>
              : shown.slice(0, 400).map(p => {
                const have = existing.includes(p.name!.toLowerCase())
                return <li key={p.id}><label data-disabled={have || undefined}>
                  <input type="checkbox" checked={have || picked.has(p.id)} disabled={have} onChange={() => toggle(p.id)} />
                  <code>{p.name}</code><small>{p.signal} · {p.address?.raw ?? ''}</small><span>{p.description}</span>
                </label></li>
              })}
          </ul>
        </>}
    </div>
  </Dialog>
}

// ---------- Inspector: check ----------

function CheckPanel({ seq, chk, onSelect }: { seq: Sequence; chk: Check; onSelect(stepId: string): void }) {
  const errors = chk.issues.filter(i => i.level === 'error')
  const level = errors.length ? 'rigid' : chk.issues.length ? 'soft' : 'ok'
  const stepOf = (i: Issue) => i.where.kind === 'step' ? i.where.id : i.where.kind === 'transition' ? seq.transitions.find(t => t.id === i.where.id)?.from ?? '' : ''
  return <>
    <div className={cam.verdict} data-level={level}>
      {level === 'ok' ? <IconCheckCircleOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}
      <div><strong>{level === 'ok' ? '没有问题' : errors.length ? `${errors.length} 个错误需要修正` : '有需要留意的地方'}</strong>
        <span>{level === 'ok' ? '条件和动作都能生成程序，每一步都到达得了、也离开得了。' : errors.length ? '有错误时不能导出功能块。' : '提醒不影响导出，但通常意味着流程会停住或某个分支走不到。'}</span></div>
    </div>
    {chk.issues.length > 0 && <ul className={cam.issues}>
      {chk.issues.map((issue, i) => <li key={i} data-kind={issue.level}>
        <button type="button" onClick={() => { const id = stepOf(issue); if (id) onSelect(id) }}>{issue.text}</button>
      </li>)}
    </ul>}
  </>
}

// ---------- Inspector: simulation ----------

function SimPanel({ seq, chk, sim, running, setRunning, hold, setHold, onShowVSims,
  projectInputs, projectInputError, projectInputsReady, projectInputMode, onProjectInputMode, onManualInput, onScan, onReset }: {
  seq: Sequence; chk: Check; sim: SimState
  running: boolean; setRunning(value: boolean): void; hold: boolean; setHold(value: boolean): void
  onShowVSims?: (() => void) | undefined
  projectInputs: ReadonlyMap<string, ProjectInput> | undefined; projectInputError: string; projectInputsReady: boolean; projectInputMode: boolean | undefined
  onProjectInputMode(value: boolean): void; onManualInput(name: string, value: Value): void; onScan(): void; onReset(): void
}) {
  const errors = chk.issues.filter(i => i.level === 'error').length
  const step = seq.steps.find(s => s.id === sim.step)
  const inputs = seq.variables.filter(v => v.dir === 'input'), others = seq.variables.filter(v => v.dir !== 'input')
  return <>
    <p className={cam.hint}>逐周期查看转移。带设备模型、故障和节拍的离线调试请用{onShowVSims
      ? <button type="button" className={styles.inlineLink} onClick={onShowVSims}>虚拟调试</button> : '虚拟调试'}。</p>
    <div className={cam.panelHead}>
      <h3>{step ? stepLabel(step) : '未开始'}</h3>
      <span>本步 {(sim.time / 1000).toFixed(1)} s{step?.timeout ? ` / 超时 ${step.timeout / 1000} s` : ''} · 第 {sim.scans} 周期（{SCAN_MS} ms）</span>
    </div>
    {sim.fault && <p className={styles.fault} role="alert">步 {sim.faultStep} 超时，转移已停止。复位后重新开始。</p>}
    {errors > 0 && <p className={cam.hint}>有 {errors} 个错误，出错的条件按 FALSE 处理。</p>}
    {projectInputError && <p className={styles.fault} role="alert">{projectInputError}</p>}
    <div className={styles.simTools}>
      <KitButton className={plc.primary} disabled={!running && !!projectInputError} onClick={() => setRunning(!running)}>
        {running ? <><IconPauseOutlineRegular size={14} />暂停</> : <><IconPlayOutlineRegular size={14} />运行</>}</KitButton>
      <KitButton className={plc.button} disabled={running || !!projectInputError} onClick={onScan}>单周期</KitButton>
      <KitButton className={plc.button} onClick={onReset}><IconRefreshOutlineRegular size={14} />复位</KitButton>
      <label className={styles.check}><input type="checkbox" checked={hold} onChange={e => setHold(e.target.checked)} />Hold 暂停转移</label>
    </div>
    <div className={cam.panelHead}><h3>输入</h3><span>点按钮切换 Bool 输入，数值输入回车生效。</span></div>
    {projectInputMode !== undefined && <label className={styles.check}>
      <input type="checkbox" checked={projectInputMode} onChange={event => onProjectInputMode(event.target.checked)} />使用项目变量输入
    </label>}
    <div className={styles.ioGrid}>
      {inputs.length === 0 && <span className={cam.hint}>没有输入变量。</span>}
      {inputs.map(v => {
        const name = v.name.toLowerCase()
        const project = projectInputs?.get(name)
        const value = sim.values[name]
        return project
          ? <span key={v.name} className={styles.io} style={{ gridColumn: '1 / -1', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            {v.name} · {projectInputsReady && project.value !== null ? valueText(project.value, project.link.variable.unit) : '—'} · {project.link.label} · {projectInputsReady ? project.problem || qualityText.good : '来源待核对'}
          </span>
          : v.type === 'Bool'
            ? <button key={v.name} type="button" className={styles.io} aria-pressed={!!value} title={v.comment}
              onClick={() => onManualInput(name, !value)}><i />{v.name}</button>
            : <NumberCommit key={v.name} label={v.name} value={Number(value ?? 0)} min={-1e12} max={1e12}
              onCommit={n => onManualInput(name, v.type === 'Real' ? n : Math.trunc(n))} />
      })}
    </div>
    <div className={cam.panelHead}><h3>输出和内部变量</h3></div>
    <div className={styles.ioGrid}>
      {others.map(v => <span key={v.name} className={styles.io} data-out aria-pressed={v.type === 'Bool' ? !!sim.values[v.name.toLowerCase()] : undefined} title={v.comment}>
        {v.type === 'Bool' ? <><i />{v.name}</> : <>{v.name} = <b>{String(sim.values[v.name.toLowerCase()] ?? 0)}</b></>}</span>)}
    </div>
    <div className={cam.panelHead}><h3>记录</h3></div>
    <ol className={styles.log}>
      {[...sim.log].reverse().slice(0, 12).map((l, i) => <li key={i}><small>#{l.scan}</small>{l.text}</li>)}
      {sim.log.length === 0 && <li className={cam.hint}>点“运行”或“单周期”开始。</li>}
    </ol>
  </>
}

// ---------- Dialogs ----------

function NewSequenceDialog({ close, create }: { close(): void; create(seq: Sequence): Promise<void> }) {
  const [template, setTemplate] = useState('fill')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = templates.find(t => t.key === template)!
  return <Dialog open title="新建步序" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(!busy ? { onConfirm: () => {
      setBusy(true)
      void create({ ...structuredClone(chosen.seq), name: name.trim() || chosen.seq.name }).finally(() => setBusy(false))
    } } : {})}>
    <div className={cam.newDialog}>
      <label className={cam.field}><span>名称</span>
        <TextField label="名称" value={name} maxLength={64} placeholder={chosen.seq.name} onChange={setName} autoFocus /></label>
      <div className={cam.templates} role="radiogroup" aria-label="模板">
        {templates.map(t => <button key={t.key} type="button" role="radio" aria-checked={t.key === template} onClick={() => setTemplate(t.key)}>
          <span className={styles.templateIcon}><IconStepSequence size={22} /></span>
          <span><strong>{t.title}</strong><small>{t.hint}</small></span>
        </button>)}
      </div>
    </div>
  </Dialog>
}

function ExportDialog({ id, seq, initial, locked, close }: { id: string; seq: Sequence; initial: ExportFormat; locked: string; close(): void }) {
  const sequenceApi = useProjectApi(createSequenceApi)
  const [format, setFormat] = useState<ExportFormat>(initial)
  const [result, setResult] = useState<{ file: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const output = useMemo(() => generate(seq, format), [seq, format])
  const choose = (next: ExportFormat) => { setFormat(next); setResult(null); setNotice(''); setError('') }
  return <Dialog open hideActions title="导出步序" onOpenChange={value => { if (!value) close() }}>
    <div className={cam.exportDialog}>
      <div className={cam.formats} role="radiogroup" aria-label="导出格式">
        {exportFormats.map(f => <button key={f.key} type="button" role="radio" aria-checked={f.key === format} onClick={() => choose(f.key)}>
          <strong>{f.label}</strong><small>{f.vendor}</small>
        </button>)}
      </div>
      <div className={cam.exportBody}>
        <p className={plc.mono}>{output.filename}</p>
        {output.help && <p className={cam.hint}>{output.help}</p>}
        <CodeView className={cam.preview} label="导出预览" source={output.content} plain={!output.help || !isPlcSource(output.filename)} />
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />已保存到 {result.file}</p>}
        {notice && <p className={cam.savedTo} role="status"><IconCheckCircleOutlineRegular size={14} />{notice}</p>}
        <div className={plc.toolbar}>
          <KitButton className={plc.button} onClick={() => {
            void navigator.clipboard.writeText(output.content).then(() => setNotice('已复制到剪贴板'), () => setError('无法写入剪贴板'))
          }}><IconCopyOutlineRegular size={14} />复制</KitButton>
          {result ? <KitButton className={plc.button} onClick={() => void sequenceApi.reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton> : null}
          <KitButton className={plc.primary} disabled={!!locked || !output.help} onClick={() => {
            setError('')
            void sequenceApi.export(id, output.filename, output.content).then(setResult, reason => setError(errorText(reason)))
          }}><IconDownloadOutlineRegular size={14} />保存文件</KitButton>
          <KitButton className={plc.button} onClick={close}>关闭</KitButton>
        </div>
      </div>
    </div>
  </Dialog>
}
