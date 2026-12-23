import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Management } from '../ProjectManagement.tsx'
import { AlertDialog, KitButton } from '../ui-kit/index.tsx'
import { IconEllipsisOutlineRegular, Menu } from '../ui-primitives.ts'
import { ApiError } from '../workbench/api/hmiApi.ts'
import { onAgentWrite } from '../workbenchNavigation.ts'
import { usePlcLicence } from '../plc/PlcModule.tsx'
import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { aspects } from './aspects.ts'
import { PlanMap } from './PlanMap.tsx'
import { PlanPrint } from './PlanPrint.tsx'
import { agentPrompt, createPlansApi, placeOf, statusText, type Answer, type Beat, type Decision, type PlanRow, type PlanView, type SignalMatch } from './plansApi.ts'
import styles from './Plans.module.css'

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const playMs = 2600

function Glyph({ path }: { path: string }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
}

/** Text that is written when the field is left. A refused save keeps what was typed. */
function DraftField({ label, value, placeholder, rows, disabled, save }: {
  label: string; value: string; placeholder: string; rows: number; disabled: boolean; save(text: string): void
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return <textarea aria-label={label} rows={rows} placeholder={placeholder} value={text} readOnly={disabled} maxLength={300}
    onChange={event => setText(event.target.value)} onBlur={() => { if (text.trim() !== value) save(text.trim()) }} />
}

function Signals({ names, matches, points, open }: {
  names: readonly string[]; matches: ReadonlyMap<string, SignalMatch>; points: number; open(match: SignalMatch): void
}) {
  return <div className={styles.signals}>{names.map(name => {
    const match = matches.get(name.toLowerCase())
    if (match?.found && match.kind !== 'variable') {
      return <button type="button" key={name} title={[match.scope, match.detail].filter(Boolean).join('\n')} aria-label={`打开 ${name} 所在工程`}
        onClick={() => open(match)}><code>{name}</code>{match.address && <small>{match.address}</small>}</button>
    }
    if (match?.found) return <span key={name} title={match.scope}><code>{name}</code></span>
    // Without any point table there is nothing to compare with yet.
    return <span key={name} data-missing={points > 0 || undefined} title="点表、逻辑、画面和变量中都没有这个名称"><code>{name}</code>
      {points > 0 && <small>未找到</small>}</span>
  })}</div>
}

function BeatDetail({ beat, index, view, matches, disabled, open, note }: {
  beat: Beat; index: number; view: PlanView; matches: ReadonlyMap<string, SignalMatch>; disabled: boolean
  open(match: SignalMatch): void; note(text: string): void
}) {
  return <section className={styles.card} aria-label="节拍说明">
    <header><b>{index + 1}</b><h4>{beat.name}</h4><span>{placeOf(beat, view.plan.layout)}</span></header>
    <div className={styles.aspects}>{aspects.map(({ key, label, icon }) => <div key={key} data-aspect={key}>
      <h5><Glyph path={icon} />{label}</h5><p>{beat[key].text}</p>
      <Signals names={beat[key].signals} matches={matches} points={view.signals.points} open={open} />
    </div>)}</div>
    {(!!beat.blocks.length || beat.note) && <p className={styles.extra}>
      {!!beat.blocks.length && <>功能块 {beat.blocks.map(name => <code key={name}>{name}</code>)}</>}{beat.note && <span>{beat.note}</span>}</p>}
    <div className={styles.note} data-open={!!view.notes[beat.id] || undefined}>
      <DraftField key={beat.id} label={`对「${beat.name}」的意见`} placeholder="对这一拍有意见？写在这里，Agent 会按它修改" rows={2} disabled={disabled}
        value={view.notes[beat.id]?.text ?? ''} save={note} />
      {view.notes[beat.id] && <KitButton className="desktop-button" disabled={disabled} onClick={() => note('')}>已解决</KitButton>}
    </div>
  </section>
}

function Question({ decision, answer, beats, disabled, choose, show }: {
  decision: Decision; answer: Answer | undefined; beats: readonly Beat[]; disabled: boolean
  choose(answer: Answer | null): void; show(beat: string): void
}) {
  return <fieldset className={styles.question} data-open={!answer || undefined}>
    <legend>{decision.question}</legend>
    {(decision.why || !!decision.beats.length) && <p>{decision.why}{decision.beats.map(id => {
      const index = beats.findIndex(beat => beat.id === id)
      return <button type="button" key={id} onClick={() => show(id)}>第 {index + 1} 拍</button>
    })}</p>}
    {decision.options.map(option => <label key={option.id}>
      <input type="radio" name={'plan-' + decision.id} checked={answer?.option === option.id} disabled={disabled}
        onChange={() => choose({ option: option.id, text: answer?.text ?? '' })} />
      <span><strong>{option.label}{option.recommended && <em>建议</em>}</strong>{option.detail && <small>{option.detail}</small>}</span>
    </label>)}
    <DraftField label={`「${decision.question}」的补充或其他做法`} placeholder="补充说明，或写其他做法" rows={1} disabled={disabled}
      value={answer?.text ?? ''} save={text => choose(text || answer?.option ? { option: answer?.option ?? '', text } : null)} />
  </fieldset>
}

export function PlanPage({ hub, workspaceId }: { hub: Management; workspaceId: string }) {
  const api = useMemo(() => createPlansApi(workspaceId), [workspaceId])
  const locked = usePlcLicence()
  const [rows, setRows] = useState<PlanRow[]>()
  const [chosen, setChosen] = useState('')
  const [view, setView] = useState<PlanView>()
  const [beatId, setBeatId] = useState('')
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const [removing, setRemoving] = useState(false)
  const latest = useRef<PlanView | undefined>(undefined)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const request = useRef<AbortController | undefined>(undefined)
  const show = useCallback((next: PlanView | undefined) => { latest.current = next; setView(next) }, [])

  const load = useCallback(async (wanted = '') => {
    request.current?.abort()
    const { signal } = request.current = new AbortController()
    try {
      const list = await api.list(signal)
      const id = list.find(row => row.id === (wanted || latest.current?.id))?.id ?? list.find(row => row.status !== 'error')?.id
      const next = id ? await api.read(id, signal) : undefined
      if (signal.aborted) return
      setRows(list)
      show(next)
      setChosen(id ?? '')
      setError('')
    } catch (reason) {
      if (!signal.aborted) setError(message(reason))
    }
  }, [api, show])
  // Edits still on their way finish first, so an older reply never replaces them.
  const reload = useCallback((wanted = '') => queue.current = queue.current.then(() => load(wanted)), [load])
  useEffect(() => { void reload() }, [reload, hub.refreshKey, hub.visit])
  useEffect(() => onAgentWrite(() => { void reload() }), [reload])
  useEffect(() => () => request.current?.abort(), [])

  /** Changes run one after another, each on the version the previous one returned. */
  function change(run: (current: PlanView) => Promise<PlanView>, done = '') {
    queue.current = queue.current.then(async () => {
      const current = latest.current
      if (!current) return
      setBusy(true)
      setNotice('')
      try {
        show(await run(current))
        setError('')
        setNotice(done)
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 409) {
          await load()
          setError('方案刚被 Agent 更新，已载入最新内容，请核对后再操作。')
        } else setError(message(reason))
      } finally { setBusy(false) }
    })
  }

  const beats = view?.plan.beats ?? []
  const index = Math.max(0, beats.findIndex(beat => beat.id === beatId))
  const beat = beats[index]
  useEffect(() => {
    if (!playing || !beats.length) return
    const timer = window.setTimeout(() => {
      if (index + 1 < beats.length) setBeatId(beats[index + 1]!.id)
      else setPlaying(false)
    }, playMs)
    return () => window.clearTimeout(timer)
  }, [playing, index, beats])
  const matches = useMemo(() => new Map(view?.signals.items.map(item => [item.name.toLowerCase(), item]) ?? []), [view])
  const changed = new Set(view?.changes.map(item => item.kind + item.id))

  function play() {
    if (!playing && index === beats.length - 1) setBeatId(beats[0]!.id)
    setPlaying(!playing)
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setError(''); setNotice('已复制，粘贴给 Agent 即可。') }
    catch { setError('无法写入剪贴板') }
  }
  async function exportPdf() {
    if (!view || printing) return
    setNotice('')
    setError('')
    flushSync(() => setPrinting(true))
    try {
      await document.fonts?.ready
      if (window.hmiDesktop?.savePdf) {
        const path = await window.hmiDesktop.savePdf(view.plan.name + ' 实施方案')
        if (path) setNotice('PDF 已保存到 ' + path)
      } else window.print()
    } catch (reason) { setError('PDF 导出失败。' + message(reason)) }
    finally { setPrinting(false) }
  }
  async function remove() {
    setRemoving(false)
    if (!view) return
    try { await api.remove(view.id); show(undefined); await reload() } catch (reason) { setError(message(reason)) }
  }

  const alerts = <>
    {locked && <p className={styles.message} role="status">{locked}。可以查看和导出方案，回答和确认需要 IO 点表授权。</p>}
    {error && <p className={styles.message} data-error role="alert">{error}</p>}
    <p className={styles.message} role="status" hidden={!notice}>{notice}</p>
  </>
  if (!rows) return <div className={styles.page}>{alerts}{!error && <p className={styles.message}>正在读取实施方案…</p>}</div>
  if (!view || !beat) return <div className={styles.page}>{alerts}
    {rows.length ? <p className={styles.message}>方案文件无法读取，请检查项目目录。</p> : <div className={styles.empty}>
      <strong>还没有实施方案</strong>
      <p>让 Agent 先把设备怎么动、哪些地方拿不准列出来，你在这里逐拍查看、回答问题，确认后再开始编程。</p>
      <KitButton className="desktop-button desktop-primary" onClick={() => void copy(agentPrompt(workspaceId))}>复制给 Agent 的提示词</KitButton>
    </div>}
  </div>

  const pending = view.open.length, noted = Object.keys(view.notes).length
  const reason = [pending ? `${pending} 个问题未回答` : '', noted ? `${noted} 条意见未解决` : ''].filter(Boolean).join('，')
  const disabled = !!locked
  return <div className={styles.page}>
    <header className={styles.title}>
      <div>
        {rows.length > 1 ? <NativeSelect aria-label="选择实施方案" value={chosen} onChange={event => {
          setPlaying(false); setBeatId(''); setNotice(''); setChosen(event.target.value); void reload(event.target.value)
        }}>{rows.map(row => <option key={row.id} value={row.id} disabled={row.status === 'error'}>{row.name} · {statusText[row.status]}</option>)}</NativeSelect>
          : <h4>{view.plan.name}</h4>}
        {view.plan.summary && <p>{view.plan.summary}</p>}
        {!!view.plan.facts.length && <ul>{view.plan.facts.map((fact, i) => <li key={i}><span>{fact.label}</span> {fact.value}</li>)}</ul>}
      </div>
      <div className={styles.actions}>
        <span className={styles.status} data-status={view.status}>{statusText[view.status]}{reason && ' · ' + reason}</span>
        <KitButton className="desktop-button" onClick={() => void copy(agentPrompt(workspaceId, view))}>复制给 Agent</KitButton>
        <KitButton className="desktop-button" disabled={printing} onClick={() => void exportPdf()}>导出 PDF</KitButton>
        {view.status !== 'confirmed' && <KitButton className="desktop-button desktop-primary" disabled={disabled || busy || view.status === 'waiting'}
          onClick={() => change(current => api.approve(current.id, current.updated_at), '方案已确认，可以让 Agent 开始编程。')}>确认方案</KitButton>}
        <KitButton className="desktop-button" aria-label="更多操作" onPress={event => {
          const point = event.target.getBoundingClientRect()
          setMenu({ x: point.right, y: point.bottom })
        }}><IconEllipsisOutlineRegular size={16} /></KitButton>
      </div>
    </header>
    {alerts}
    {!!view.changes.length && <p className={styles.changes}>确认后有改动：{view.changes.map(item => `${item.name}（${
      { added: '新增', changed: '修改', removed: '删除' }[item.change]}）`).join('、')}</p>}
    <section className={styles.card} aria-label="动作节拍">
      <PlanMap layout={view.plan.layout} beat={beat} />
      <div className={styles.strip}>
        <button type="button" className={styles.play} aria-label={playing ? '停止播放' : '逐拍播放'} title={playing ? '停止播放' : '逐拍播放'} onClick={play}>
          <Glyph path={playing ? 'M5 3v10 M11 3v10' : 'M4.5 2.8 12.5 8l-8 5.2z'} /></button>
        <ol>{beats.map((item, i) => <li key={item.id}><button type="button" aria-current={item === beat ? 'step' : undefined}
          onClick={() => { setPlaying(false); setBeatId(item.id) }}>
          <strong><b>{i + 1}</b>{item.name}</strong><small>{placeOf(item, view.plan.layout)}</small>
          {(changed.has('beat' + item.id) || view.notes[item.id]) && <em>{view.notes[item.id] ? '有意见' : '有改动'}</em>}
        </button></li>)}</ol>
      </div>
    </section>
    <div className={styles.columns}>
      <BeatDetail beat={beat} index={index} view={view} matches={matches} disabled={disabled}
        open={match => hub.openLinked(workspaceId, match.kind, match.owner)}
        note={text => change(current => api.note(current.id, current.updated_at, beat.id, text))} />
      <section className={styles.card} aria-label="需要你定">
        <header><h4>需要你定</h4><span>{pending ? `还有 ${pending} 项` : view.plan.decisions.length ? '都已回答' : '没有待定问题'}</span></header>
        {view.plan.decisions.map(decision => <Question key={view.id + decision.id} decision={decision} answer={view.answers[decision.id]} beats={beats}
          disabled={disabled} show={id => { setPlaying(false); setBeatId(id) }}
          choose={answer => change(current => api.answer(current.id, current.updated_at, decision.id, answer))} />)}
      </section>
    </div>
    {menu && <Menu open portal contextual autoFocus anchor={null} anchorPoint={menu} onClose={() => setMenu(undefined)}
      items={[{ id: 'delete', label: '删除方案', danger: true }]} onSelect={() => { setMenu(undefined); setRemoving(true) }} />}
    {removing && <AlertDialog open title="删除实施方案？" confirmLabel="删除方案" onConfirm={() => void remove()}
      onOpenChange={open => { if (!open) setRemoving(false) }}>「{view.plan.name}」和其中的答案、意见将从项目中删除。</AlertDialog>}
    {printing && <PlanPrint view={view} projectName={hub.row?.name ?? ''} />}
  </div>
}
