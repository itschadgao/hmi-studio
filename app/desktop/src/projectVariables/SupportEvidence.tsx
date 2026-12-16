import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hmiFetch } from '../workbench/api/hmiApi.ts'
import type { Clip, Inventory, Recording } from './model.ts'
import { evidenceText, forces, safeLabel, sampleTime, scenes, signalLabel, sourceLabel, unitLabel } from './supportEvidenceText.ts'
import styles from './SupportEvidence.module.css'

type Props = { workspaceId: string; onChange(summary: string): void }
const identifier = /^[0-9a-f]{12}$/
const maximumSignals = 6

function matchesClip(data: Recording, selected: Clip) {
  return data.summary.id === selected.id && data.summary.name === selected.name &&
    data.summary.count === selected.count && data.frames.length === selected.count &&
    data.summary.startMs === selected.startMs && data.summary.endMs === selected.endMs &&
    data.frames[0]?.timeMs === selected.startMs && data.frames.at(-1)?.timeMs === selected.endMs &&
    data.variables.length > 0 && data.variables.every(v => identifier.test(v.id)) &&
    data.frames.every((frame, i) => Number.isSafeInteger(frame.timeMs) && (i === 0 || frame.timeMs > data.frames[i - 1]!.timeMs))
}

export function SupportEvidence(props: Props) {
  return <Picker key={props.workspaceId} {...props} />
}

function Picker({ workspaceId, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const [clips, setClips] = useState<Clip[]>()
  const [selected, setSelected] = useState<Clip>()
  const [clip, setClip] = useState<Recording>()
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  const [ids, setIds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [scene, setScene] = useState<typeof scenes[number]>(scenes[0])
  const [force, setForce] = useState<typeof forces[number]>(forces[0])
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const release = useRef<Props['onChange'] | null>(null)

  function invalidate(resetLabels = true) {
    if (release.current) {
      release.current('')
      release.current = null
      setConfirmed(false)
    }
    if (resetLabels) { setScene(scenes[0]); setForce(forces[0]) }
  }
  useLayoutEffect(() => () => { release.current?.(''); release.current = null }, [])

  // Request a copy directly. Activating replay in the variable store would stop
  // live reception and change the inputs of other engineering pages.
  useEffect(() => {
    if (!open || clips && (!selected || clip)) return
    if (!/^(local|[0-9a-f]{32})$/.test(workspaceId)) { setError('请先打开具体项目。'); return }
    const abort = new AbortController()
    const timer = window.setTimeout(() => {
      abort.abort()
      setError('读取超时，请刷新片段后重试。')
    }, 30000)
    const path = '/plc/project-variables' + (selected ? '/captures/' + selected.id : '') + '?workspaceId=' + workspaceId
    void hmiFetch<Recording | Inventory>(path, 'GET', undefined, abort.signal).then(data => {
      if (abort.signal.aborted) return
      if (data.workspaceId !== workspaceId) throw new Error()
      if (!selected && 'captures' in data) {
        setClips(data.captures.filter(c => identifier.test(c.id)))
      } else if (selected && 'frames' in data && matchesClip(data, selected)) {
        setStart(0); setEnd(data.frames.length - 1); setClip(data)
      } else throw new Error()
    }).catch(() => {
      if (!abort.signal.aborted) setError('片段不可用或项目已变化，请刷新后重新选择。')
    }).finally(() => window.clearTimeout(timer))
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [open, selected, workspaceId, refresh, clips, clip])

  function choose(next?: Clip) {
    invalidate()
    setError(''); setClip(undefined); setSelected(next); setIds([]); setQuery('')
  }
  const variables = useMemo(() => clip?.variables.filter(v => ids.includes(v.id)) ?? [], [clip, ids])
  const preview = useMemo(() => clip && variables.length ? evidenceText(clip, variables, start, end, scene, force) : '',
    [clip, variables, start, end, scene, force])
  const hasFieldSource = !clip?.loop && variables.length > 0 && variables.every(v => v.source === 'linkscope' && v.signal?.mode === 'live')
  const matches = clip?.variables.filter(v => ids.includes(v.id) ||
    signalLabel(v).toLowerCase().includes(query.trim().toLowerCase())) ?? []
  const lengthIssue = preview.length > 4000
  const boundary = (first: boolean) => {
    if (!clip) return null
    const index = first ? start : end
    const title = first ? '起始时间' : '结束时间'
    return <label>{title} · 第 {index + 1} 帧
      <span>{sampleTime(clip.frames[index]!.timeMs)}</span>
      <input type="range" aria-label={title} min={0} max={clip.frames.length - 1} step={1} value={index}
        aria-valuetext={sampleTime(clip.frames[index]!.timeMs)} disabled={clip.frames.length === 1}
        onChange={event => {
          const n = Number(event.target.value)
          invalidate()
          setStart(first ? n : Math.min(start, n)); setEnd(first ? Math.max(n, end) : n)
        }} />
    </label>
  }

  return <div className={styles.root}>
    <div className={styles.tools}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起变量片段' : '附加变量片段'}{confirmed ? ' · 已确认' : ''}
      </button>
      {open && <button type="button" onClick={() => {
        choose(); setClips(undefined); setRefresh(n => n + 1)
      }}>刷新片段</button>}
      {confirmed && <button type="button" onClick={() => invalidate(false)}>撤下证据</button>}
    </div>
    {open && <div className={styles.body}>
      {clips && (clips.length ? <label>已存片段
        <NativeSelect aria-label="已存片段" value={selected?.id ?? ''} onChange={e => choose(clips.find(c => c.id === e.target.value))}>
          <option value="">选择变量中心的片段</option>
          {clips.map(c => <option key={c.id} value={c.id}>
            {safeLabel(c.name, '片段 #' + c.id)} · {sampleTime(c.startMs)} · {c.count} 帧
          </option>)}
        </NativeSelect>
      </label> : <small>当前项目没有可用片段。请先在变量中心留存片段。</small>)}
      {error ? <small role="alert">{error}</small> : (!clips || selected && !clip) && <small role="status">正在读取片段…</small>}
      {clip && <>
        <div className={styles.pair}>{boundary(true)}{boundary(false)}</div>
        <small>选择本设备相关信号，最多 {maximumSignals} 个。片段保留配置来源，实际写入者和强制状态需另行核对。</small>
        {clip.variables.length > 8 && <input aria-label="筛选片段信号" type="search" placeholder="筛选信号，保留已选项" value={query}
          onChange={e => setQuery(e.target.value)} />}
        <div className={styles.signals} role="group" aria-label="片段信号">
          {matches.map(v => <label key={v.id}>
            <input type="checkbox" checked={ids.includes(v.id)} disabled={ids.length === maximumSignals && !ids.includes(v.id)}
              aria-label={signalLabel(v)} onChange={e => {
                invalidate()
                setIds(e.target.checked ? [...ids, v.id] : ids.filter(id => id !== v.id))
              }} />
            <span>{signalLabel(v)}</span><small>{[sourceLabel(clip, v), unitLabel(v)].filter(Boolean).join(' · ')}</small>
          </label>)}
          {!matches.length && <small>没有匹配的信号。</small>}
        </div>
        {preview && <>
          <div className={styles.pair}>
            <label>采样场景（人工标注）
              <NativeSelect aria-label="采样场景" value={scene} onChange={e => { invalidate(false); setScene(e.target.value as typeof scene) }}>
                {scenes.map(s => <option key={s} disabled={s === '现场采集' && !hasFieldSource}>{s}</option>)}
              </NativeSelect>
            </label>
            <label>强制状态（人工标注）
              <NativeSelect aria-label="强制状态" value={force} onChange={e => { invalidate(false); setForce(e.target.value as typeof force) }}>
                {forces.map(s => <option key={s}>{s}</option>)}
              </NativeSelect>
            </label>
          </div>
          <pre className={styles.preview} aria-label="内部证据预览" tabIndex={0}>{preview}</pre>
          {lengthIssue ? <small role="alert">证据超过 4000 字，请减少信号或缩短时段。</small>
            : <small>仅附加上方摘要。请核对信号、时间、单位和来源，确认没有客户隐私。</small>}
          <div className={styles.tools}>
            <button type="button" className="desktop-button" disabled={confirmed || lengthIssue} onClick={() => {
              release.current = onChange; onChange(preview); setConfirmed(true)
            }}>{confirmed ? '已确认附加' : '确认附加证据'}</button>
          </div>
        </>}
      </>}
    </div>}
  </div>
}
