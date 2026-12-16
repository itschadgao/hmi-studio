import { useVariables } from '../projectVariables/useVariables.ts'
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { sameSource, useDataSource, type CaptureSummary, type Frame, type Profile, type Signal, type SourceInfo } from './source.ts'
import { usePlcLicence } from '../plc/PlcModule.tsx'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import {
  IconArchiveOutlineRegular, IconChevronRightOutlineRegular, IconLinkOutlineRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular,
} from '../ui/icons/index.tsx'
import styles from './DataSources.module.css'

type Source = ReturnType<typeof useDataSource>
type Sample = Frame['values'][string]
type Quality = Sample['q'] | 'missing'
type Popup = { kind: 'pair' } | { kind: 'disconnect'; change: boolean } | { kind: 'forget' }
  | { kind: 'save' } | { kind: 'load'; capture: CaptureSummary }

function UnitEditor({ source, signal, locked }: { source:Source; signal:Signal; locked:boolean }) {
  const {state,actions}=source
  const [unit,setUnit]=useState(signal.unit)
  const changed=unit.trim()!==signal.unit
  const affected=Object.values(state.active?.bindings??{}).includes(signal.key)
  const disabled=state.busy || (locked && !state.replay)
  return <div className={styles.units}>
    <input className="hmi-field" type="text" aria-label="补录工程单位" maxLength={24} disabled={disabled}
      placeholder="补录单位，如 mm" value={unit} onChange={e=>setUnit(e.target.value)}/>
    <KitButton className="desktop-button" disabled={disabled||!changed} onClick={()=>void actions.setUnit(signal.key,unit)}>
      {state.replay?'本次应用':unit.trim()?'保存单位':'清除单位'}</KitButton>
    {changed && <small>仅补充标注，不换算数值。{affected?'变更后需重新映射此点。':''}</small>}
    {!changed && signal.unit && <small>{state.replay?'回放补录':'项目补录'} · 来源未提供单位</small>}
  </div>
}

const pointLimit = 64
const trendLimit = 160
const qualities: Record<Quality, string> = { good: '有效', bad: '坏值', stale: '过期', missing: '无样本' }
const types: Record<Signal['type'], string> = { bool: '布尔', real: '实数', int: '整数' }
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
})
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const stamp = (value: number) => date.format(value)
const redact = (error: string) => error.replace(/LS2-[a-f0-9]{32}/gi, '连接码')
const numberLabel = (value: number) => String(Number(value.toPrecision(7)))
const shortRevision = (revision: string) => revision.length > 10 ? revision.slice(0, 10) + '…' : revision
const rawValue = (sample: Sample | undefined, unit: string) => sample?.q === 'good' && typeof sample.value === 'number'
  ? '原值 ' + sample.value + (unit ? ' ' + unit : '') : undefined
const sampleValue = (sample: Sample | undefined) => sample?.q !== 'good' || sample.value === null ? '—'
  : typeof sample.value === 'boolean' ? (sample.value ? '开' : '关') : numberLabel(sample.value)
const modeLabel = (mode: SourceInfo['mode']) => mode === 'demo' ? '演示源' : '现场来源'
const searchKey = (signal: Signal) => [signal.name, signal.key, signal.unit, types[signal.type]].join(' ').toLowerCase()

function Search({ label, value, update, autoFocus }: { label: string; value: string; update(value: string): void; autoFocus?: boolean }) {
  return <div className={styles.search}>
    <IconSearchOutlineRegular size={16} aria-hidden="true" />
    <input type="search" aria-label={label} placeholder={label} value={value} autoFocus={autoFocus}
      onChange={event => update(event.target.value)} />
  </div>
}

function SourceFacts({ info, workspaceId }: { info: SourceInfo; workspaceId?: string }) {
  return <dl className={styles.facts}>
    {workspaceId && <><dt>HMI Studio 项目</dt><dd>{workspaceId === 'local' ? '本机项目' : workspaceId}</dd></>}
    <dt>来源名称</dt><dd>{info.name} · {modeLabel(info.mode)}</dd>
    <dt>来源标识</dt><dd>{info.sourceId}</dd>
    <dt>目录版本</dt><dd>{info.revision}</dd>
    <dt>声明周期</dt><dd>{info.periodMs} ms</dd>
  </dl>
}

function PairingDialog({ source, locked, close }: { source: Source; locked: boolean; close(): void }) {
  const { state, actions } = source
  const { candidate, profile, busy } = state
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [reviewing, setReviewing] = useState(false)
  const [validation, setValidation] = useState('')
  const fieldId = useId()
  const same = !!candidate && !!profile && sameSource(profile.info, candidate.info)

  useEffect(() => {
    if (!candidate) return
    const available = new Set(candidate.signals.map(signal => signal.key))
    setSelected(new Set(same ? profile?.signals.map(signal => signal.key).filter(key => available.has(key)) : []))
    setQuery('')
    setValidation('')
    setReviewing(false)
  }, [candidate, profile, same])

  const keys = candidate?.signals.filter(signal => selected.has(signal.key)).map(signal => signal.key) ?? []
  const visible = candidate?.signals.filter(signal => searchKey(signal).includes(query.trim().toLowerCase())) ?? []
  const changes = Object.values(profile?.bindings ?? {}).filter(key => {
    if (!same || !selected.has(key)) return true
    const previous = profile?.signals.find(signal => signal.key === key)
    const next = candidate?.signals.find(signal => signal.key === key)
    return !previous || !next || previous.type !== next.type || previous.unit !== next.unit
  }).length
  const title = !candidate ? '连接 LinkScope' : reviewing ? '核对项目配对' : '选择采样信号'

  async function readCatalog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || locked) return
    const field = event.currentTarget.elements.namedItem('linkscope-code')
    if (!(field instanceof HTMLInputElement)) return
    const code = field.value.trim()
    if (!/^LS2-[a-f0-9]{32}$/.test(code)) {
      setValidation('请粘贴 LinkScope 提供的完整连接码。')
      field.focus()
      return
    }
    setValidation('')
    field.value = ''
    await actions.connect(code)
  }

  function toggle(key: string) {
    setValidation('')
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else if (next.size < pointLimit) next.add(key)
      return next
    })
  }

  function selectAll() {
    const next = new Set([...selected, ...visible.map(signal => signal.key)])
    if (next.size > pointLimit) {
      setValidation(`当前结果与已选信号合计 ${next.size} 个。最多可选 ${pointLimit} 个，请缩小搜索范围或取消部分选择。`)
      return
    }
    setValidation('')
    setSelected(next)
  }

  async function cancel() {
    if (busy) return
    if (state.status === 'selecting' && !await actions.disconnect()) return
    close()
  }

  return <Dialog bare open title={title} onOpenChange={open => { if (!open) void cancel() }}>
    {!candidate ? <form className={styles.dialog} onSubmit={event => void readCatalog(event)} noValidate aria-busy={busy}>
      <header><h2>{title}</h2></header>
      <div className={styles.dialogBody}>
        <p>在 LinkScope 打开需要共享的采集任务，选择「共享到 HMI Studio」，复制连接码。</p>
        <label htmlFor={fieldId}>LinkScope 连接码</label>
        <input id={fieldId} type="password" name="linkscope-code" autoComplete="off" spellCheck={false} maxLength={96} required autoFocus
          disabled={busy || locked} onChange={() => setValidation('')} />
        {(validation || state.error) && <p className={styles.error} role="alert">{validation || redact(state.error)}</p>}
      </div>
      <footer><KitButton disabled={busy} onClick={() => void cancel()}>取消</KitButton>
        <KitButton type="submit" disabled={busy || locked}>{busy ? '正在读取…' : '读取信号目录'}</KitButton></footer>
    </form> : <div className={styles.dialog}>
      <header><h2>{title}</h2><p>{candidate.info.name} · {modeLabel(candidate.info.mode)}</p></header>
      <div className={styles.dialogBody}>
        {reviewing ? <>
          <SourceFacts info={candidate.info} workspaceId={state.workspaceId} />
          <h3>即将开始接收的信号（{keys.length}）</h3>
          <ul className={styles.selectedNames}>{candidate.signals.filter(signal => selected.has(signal.key)).map(signal =>
            <li key={signal.key}>{signal.name} <small>{signal.key === signal.name ? signal.unit : signal.key}</small></li>)}</ul>
          {profile && <p className={styles.warning}>{!same
            ? `更换来源或目录版本将替换原配对，并清除 ${changes} 条原信号映射。已留存片段保留。`
            : `将更新配对点位，移除未选或定义变化的信号对应的 ${changes} 条映射。`}</p>}
          <p>确认后保存到当前项目并开始只读接收。</p>
        </> : <>
          <Search label="搜索信号目录" value={query} update={value => { setQuery(value); setValidation('') }} autoFocus />
          <div className={styles.pickCount}><span>{visible.length} 个信号</span>
            <span role="status">已选 {keys.length} / {pointLimit}，至少选择 1 个</span></div>
          <div className={styles.pickActions}>
            <KitButton className="desktop-button" disabled={busy || locked || !visible.length} onClick={selectAll}>全选当前结果</KitButton>
            <KitButton className="desktop-button" disabled={busy || locked || !keys.length}
              onClick={() => { setSelected(new Set()); setValidation('') }}>取消全选</KitButton>
          </div>
          <div className={styles.options} role="group" aria-label="信号目录">
            {visible.map(signal => {
              const checked = selected.has(signal.key)
              return <label key={signal.key} className={styles.option} data-selected={checked}>
                <input type="checkbox" aria-label={signal.name} checked={checked}
                  disabled={busy || locked || (!checked && selected.size >= pointLimit)} onChange={() => toggle(signal.key)} />
                <span><strong>{signal.name}</strong><small>{signal.key}</small></span>
                <small>{types[signal.type]}{signal.unit && ' · ' + signal.unit}</small>
              </label>
            })}
            {!visible.length && <p className={styles.empty}>没有符合条件的信号。</p>}
          </div>
        </>}
        {(validation || state.error) && <p role="alert" className={styles.error}>{validation || redact(state.error)}</p>}
      </div>
      <footer>
        <KitButton disabled={busy} onClick={() => void cancel()}>取消</KitButton>
        {reviewing && <KitButton disabled={busy} onClick={() => setReviewing(false)}>返回选点</KitButton>}
        {reviewing ? <KitButton disabled={busy || locked || !keys.length} onClick={() => {
          void actions.start(keys).then(ok => { if (ok) close() })
        }}>{busy ? '正在保存…' : '确认保存并接收'}</KitButton>
          : <KitButton disabled={busy || !keys.length} onClick={() => setReviewing(true)}>核对配对</KitButton>}
      </footer>
    </div>}
  </Dialog>
}

function Trend({ signal, frames }: { signal: Signal; frames: Frame[] }) {
  const series = frames.slice(-trendLimit).map(frame => ({ seq: frame.seq, sample: frame.values[signal.key] }))
  const counts: Record<Quality, number> = { good: 0, bad: 0, stale: 0, missing: 0 }
  const valid: { seq: number; timeMs: number; value: number }[] = []
  for (const { seq, sample } of series) {
    counts[sample?.q ?? 'missing']++
    if (sample?.q === 'good' && sample.value !== null) valid.push({ seq, timeMs: sample.timeMs, value: Number(sample.value) })
  }
  if (!series.length) return <p className={styles.empty}>暂无采样。</p>
  const caption = `最近 ${series.length} 帧 · 有效 ${counts.good} · 坏值 ${counts.bad} · 过期 ${counts.stale}`
    + (counts.missing ? ` · 缺失 ${counts.missing}` : '')
  if (!valid.length) return <p className={styles.empty}>当前窗口没有可绘制的有效样本。<small>{caption}</small></p>
  const allTime = series.flatMap(({ sample }) => sample ? [sample.timeMs] : [])
  const loTime = Math.min(...allTime), hiTime = Math.max(...allTime)
  const boolean = signal.type === 'bool'
  const min = boolean ? 0 : Math.min(...valid.map(sample => sample.value))
  const max = boolean ? 1 : Math.max(...valid.map(sample => sample.value))
  const scale = Math.max(1, Math.abs(min), Math.abs(max))
  const x = (ms: number) => hiTime === loTime ? 220 : 10 + (ms - loTime) / (hiTime - loTime) * 420
  const y = (value: number) => max === min ? 57 : 100 - ((value / scale - min / scale) / (max / scale - min / scale)) * 86
  const paths: { line: string; start: { x: number; y: number }; length: number }[] = []
  let previous: typeof valid[number] | undefined
  for (const row of valid) {
    const px = x(row.timeMs), py = y(row.value)
    if (!previous || previous.seq + 1 !== row.seq || previous.timeMs > row.timeMs) {
      paths.push({ line: `M${px},${py}`, start: { x: px, y: py }, length: 1 })
    } else {
      const path = paths.at(-1)!
      path.line += boolean ? `H${px}V${py}` : `L${px},${py}`
      path.length++
    }
    previous = row
  }
  return <figure className={styles.trend}>
    <figcaption>{caption}</figcaption>
    <svg viewBox="0 0 440 116" role="img" aria-label={signal.name + '趋势'} preserveAspectRatio="none">
      {[14, 57, 100].map(row => <line key={row} className={styles.guide} x1="10" x2="430" y1={row} y2={row} />)}
      {paths.map((path, index) => path.length === 1
        ? <circle key={index} className={styles.dot} cx={path.start.x} cy={path.start.y} r="3" />
        : <path key={index} className={styles.line} d={path.line} />)}
    </svg>
    <div className={styles.axes}><span>{clock.format(loTime)}</span>
      <span title={boolean ? undefined : `${min} ～ ${max} ${signal.unit}`}>{boolean ? '关 / 开'
        : `${numberLabel(min)} ～ ${numberLabel(max)} ${signal.unit}`}</span><span>{clock.format(hiTime)}</span></div>
  </figure>
}

function SaveCapture({ source, locked, close }: { source: Source; locked: boolean; close(): void }) {
  const [name, setName] = useState('')
  const { state, actions } = source
  const fieldId = useId()
  return <Dialog bare open title="留存片段" onOpenChange={open => { if (!open && !state.busy) close() }}>
    <form className={styles.dialog} onSubmit={event => {
      event.preventDefault()
      if (!state.busy && !locked && name.trim() && state.frames.length) void actions.record(name.trim()).then(ok => { if (ok) close() })
    }}>
      <header><h2>留存片段</h2></header>
      <div className={styles.dialogBody}>
        <p>保存确认时的当前采样窗口（{state.frames.length} 帧）。</p>
        <label htmlFor={fieldId}>片段名称</label>
        <input id={fieldId} value={name} maxLength={80} required autoFocus disabled={state.busy}
          onChange={event => setName(event.target.value)} />
        {state.error && <p className={styles.error} role="alert">{redact(state.error)}</p>}
      </div>
      <footer><KitButton disabled={state.busy} onClick={close}>取消</KitButton>
        <KitButton type="submit" disabled={state.busy || locked || !name.trim() || !state.frames.length}>保存片段</KitButton></footer>
    </form>
  </Dialog>
}

function ProjectSource({ workspaceId }: { workspaceId: string }) {
  const source = useDataSource(workspaceId)
  const variables=useVariables(workspaceId)
  const { state, actions } = source
  const locked = usePlcLicence()
  const [popup, setPopup] = useState<Popup>()
  const [selected, select] = useState('')
  const profile: Profile | null = state.active ?? state.profile
  const latest = state.currentFrame ?? state.frames.at(-1)
  const selectedSignal = profile?.signals.find(signal => signal.key === selected) ?? profile?.signals[0]
  const latestSample = selectedSignal ? latest?.values[selectedSignal.key] : undefined
  const inReplay = state.status === 'replay'
  const live = state.status === 'live'
  const canPair = state.status === 'idle' || state.status === 'offline' || state.status === 'selecting'
  const canRecord = (live || state.status === 'offline') && state.frames.length > 0
  const canLoad = state.status !== 'connecting' && state.status !== 'selecting'
  const status = inReplay ? '片段回放' : live ? profile?.info.mode === 'demo' ? '演示接收中' : '接收中'
    : state.status === 'offline' ? '已停止接收' : state.status === 'connecting' ? '正在读取目录'
      : state.status === 'selecting' ? '等待确认配对' : state.profile ? '已配对 · 未接收' : '未配对'
  const qualityCounts = useMemo(() => {
    const counts: Record<Quality, number> = { good: 0, bad: 0, stale: 0, missing: 0 }
    for (const signal of profile?.signals ?? []) counts[latest?.values[signal.key]?.q ?? 'missing']++
    return counts
  }, [profile, latest])
  const close = () => setPopup(undefined)

  if (state.workspaceId !== workspaceId) return <p className={styles.empty} role="status">正在读取当前项目的数据源…</p>
  if(variables.state?.line)return <div className={styles.page}><p>产线仿真正在运行。双向共享请在变量中心操作。接收旧版只读来源或回放前，请先停止仿真。</p></div>
  if(variables.state?.share||variables.state?.sharing) return <div className={styles.page}>
    <div className={styles.window}>
      <strong>本项目正在使用变量中心的双向共享</strong>
      <KitButton className="desktop-button" disabled={variables.state.sharing}
        onClick={()=>void variables.actions?.stopShare()}>停止共享</KitButton>
    </div>
    <p>停止共享后可在此接收旧版 LS2 只读数据或打开原始片段。重新连接双向变量请前往「变量中心」。</p>
  </div>
  if(variables.state?.loop) return <div className={styles.page}><p>项目当前使用隔离闭环。请在「闭环联调」结束会话，再接收只读数据或打开片段。</p></div>
  if(variables.state?.clip) return <div className={styles.page}>
    <div className={styles.window}>
      <strong>项目变量正在回放「{variables.state.history?.name}」</strong>
      <KitButton className="desktop-button" onClick={()=>void variables.actions?.leave()}>退出变量回放</KitButton>
    </div>
    <p>回放位置由项目共用。退出后可以连接 LinkScope 或打开原始采样。</p>
  </div>
  function loadCapture(capture: CaptureSummary) {
    if (live) setPopup({ kind: 'load', capture })
    else void actions.openCapture(capture.id)
  }

  let confirmation: { title: string; body: string; action: string; run(): Promise<boolean>; after?(): void } | undefined
  if (popup?.kind === 'disconnect') confirmation = {
    title: popup.change ? '停止接收并改配？' : '断开 LinkScope 接收？',
    body: popup.change ? '开始改配前先停止当前接收。原配对和映射将在新配对确认后更新。'
      : '断开后将保留已配对信息与当前冻结窗口。历史读数会标明已停止接收。',
    action: popup.change ? '停止接收并继续' : '确认断开', run: actions.disconnect,
    ...(popup.change ? { after: () => setPopup({ kind: 'pair' }) } : {}),
  }
  if (popup?.kind === 'forget') confirmation = {
    title: '清除项目配对？',
    body: '清除当前项目的配对和信号映射。已留存片段仍可回放。',
    action: '确认清除配对', run: actions.forget,
  }
  if (popup?.kind === 'load') confirmation = {
    title: '停止接收并加载片段？',
    body: `加载「${popup.capture.name}」会停止当前接收，并将采样窗口切换为历史片段。`,
    action: '确认加载片段', run: () => actions.openCapture(popup.capture.id),
  }

  return <div className={styles.page}>
    <header className={styles.header}>
      <span className={styles.sourceIcon}><IconLinkOutlineRegular size={20} aria-hidden="true" /></span>
      <div className={styles.identity}>
        <div><strong>{inReplay && state.replay ? state.replay.name : profile?.info.name || 'LinkScope'}</strong>
          <span className={styles.status} data-state={state.status} role="status">{status}</span>
          {profile && <span className={styles.mode}>{modeLabel(profile.info.mode)}</span>}</div>
        {profile ? <small>{profile.info.sourceId} · <span title={profile.info.revision}>{shortRevision(profile.info.revision)}</span> · {profile.info.periodMs} ms</small>
          : <small>接收 LinkScope 共享的本机只读数据。</small>}
      </div>
      <div className={styles.actions}>
        {inReplay ? <KitButton className="desktop-button desktop-primary" disabled={state.busy} onClick={() => void actions.exitReplay()}>退出回放</KitButton>
          : <>
            {live && <KitButton className="desktop-button" disabled={state.busy} onClick={() => setPopup({ kind: 'disconnect', change: false })}>断开</KitButton>}
            {(canPair || live) && <KitButton className="desktop-button desktop-primary" disabled={state.busy || !!locked}
              onClick={() => setPopup(live ? { kind: 'disconnect', change: true } : { kind: 'pair' })}>
              <IconPlusOutlineRegular size={15} aria-hidden="true" />
              {state.status === 'selecting' ? '继续配对' : state.profile ? '重新配对' : '连接 LinkScope'}
            </KitButton>}
            {!live && !!state.profile && state.status !== 'selecting' && <KitButton className="desktop-button" disabled={state.busy || !!locked}
              onClick={() => setPopup({ kind: 'forget' })}>清除配对</KitButton>}
          </>}
      </div>
    </header>
    {locked && <p className={styles.warning}>{locked}。可以查看配对、样本与已留存片段。</p>}
    {!popup && state.error && <p role="alert" className={styles.error}>{redact(state.error)}</p>}
    <div className={styles.window}>
      <div>
        <strong>{inReplay ? '历史采样窗口' : live ? '接收窗口' : latest ? '冻结采样窗口' : '采样窗口'}</strong>
        <span>{state.frames.length} 帧{!inReplay && state.capacity > 0 && ` / ${state.capacity}`}</span>
        {inReplay ? <span>历史片段</span> : !live && latest && <span>历史读数 · 已停止接收</span>}
        {latest && <span>最新采样 {stamp(latest.timeMs)}</span>}
        {live && state.receivedAt !== null && <span>最近接收 {stamp(state.receivedAt)}</span>}
      </div>
      {canRecord && <KitButton className="desktop-button" disabled={state.busy || !!locked} onClick={() => setPopup({ kind: 'save' })}>
        <IconArchiveOutlineRegular size={15} aria-hidden="true" />留存片段
      </KitButton>}
    </div>
    <div className={styles.panes}>
      <section className={styles.signals} aria-label="采样信号">
        <header className={styles.listHead}><h3>采样信号</h3><span>{profile?.signals.length ?? 0} 个</span></header>
        {!!profile?.signals.length ? <>
          <div className={styles.qualityTotals}>
            {(['good', 'bad', 'stale', 'missing'] as const).map(q => <span key={q} data-quality={q}>{qualities[q]} {qualityCounts[q]}</span>)}
          </div>
          <ul className={styles.signalList}>{profile.signals.map(signal => {
            const sample = latest?.values[signal.key]
            const q = sample?.q ?? 'missing'
            return <li key={signal.key}><button className={styles.signal} type="button" aria-label={signal.name}
              aria-pressed={selectedSignal?.key === signal.key} onClick={() => select(signal.key)}>
              <span><strong>{signal.name}</strong><small>{signal.key}</small></span>
              <span><strong title={rawValue(sample, signal.unit)}>{sampleValue(sample)}{sample?.q === 'good' && signal.unit && ' ' + signal.unit}</strong>
                <small data-quality={q}>{qualities[q]}</small></span>
            </button></li>
          })}</ul>
        </> : <p className={styles.empty}>配对并选点后，这里会显示信号值与采样质量。</p>}
      </section>
      <div className={styles.details}>
        {selectedSignal && <section className={styles.point} aria-label="选定信号">
          <div className={styles.detailTitle}><h3>{selectedSignal.name}</h3>
            <span>{types[selectedSignal.type]}{selectedSignal.unit && ' · ' + selectedSignal.unit}</span></div>
          <div className={styles.reading}><strong title={rawValue(latestSample, selectedSignal.unit)}>{sampleValue(latestSample)}{latestSample?.q === 'good' && selectedSignal.unit && ' ' + selectedSignal.unit}</strong>
            <span data-quality={latestSample?.q ?? 'missing'}>{qualities[latestSample?.q ?? 'missing']}</span>
            {latestSample && <small>来源时刻 {stamp(latestSample.timeMs)}</small>}</div>
          {selectedSignal.type!=='bool' && (!selectedSignal.unit.trim() || Object.hasOwn(profile?.units??{},selectedSignal.key))
            && <UnitEditor key={JSON.stringify([profile?.info.sourceId,profile?.info.revision,state.replay?.id,selectedSignal.key,selectedSignal.unit])}
              signal={selectedSignal} source={source} locked={!!locked}/>}
          <Trend signal={selectedSignal} frames={state.frames} />
        </section>}
        <section className={styles.captures} aria-label="已存片段">
          <header className={styles.detailTitle}><h3>已存片段</h3><span>{state.captures.length} 个</span></header>
          {state.captures.length ? <ul>{state.captures.map(capture => <li key={capture.id}>
            <button type="button" className={styles.capture} aria-label={'加载片段 ' + capture.name}
              disabled={state.busy || !canLoad || state.replay?.id === capture.id} onClick={() => loadCapture(capture)}>
              <span><strong>{capture.name}</strong><small>{modeLabel(capture.mode)} · {capture.count} 帧 · {stamp(capture.startMs)}</small>
                <small>{capture.sourceId} · <span title={capture.revision}>{shortRevision(capture.revision)}</span></small></span>
              {state.replay?.id === capture.id ? <small>回放中</small> : <IconChevronRightOutlineRegular size={16} aria-hidden="true" />}
            </button>
          </li>)}</ul> : <p className={styles.empty}>暂无已留存片段。</p>}
          {state.warnings?.map((warning, index) => <p key={index} className={styles.warning} role="status">{redact(warning)}</p>)}
        </section>
      </div>
    </div>
    {popup?.kind === 'pair' && <PairingDialog source={source} locked={!!locked} close={close} />}
    {popup?.kind === 'save' && <SaveCapture source={source} locked={!!locked} close={close} />}
    {confirmation && <Dialog bare open title={confirmation.title} onOpenChange={open => { if (!open && !state.busy) close() }}>
      <div className={styles.dialog}>
        <header><h2>{confirmation.title}</h2></header>
        <div className={styles.dialogBody}><p>{confirmation.body}</p>
          {state.error && <p className={styles.error} role="alert">{redact(state.error)}</p>}
        </div>
        <footer><KitButton disabled={state.busy} onClick={close}>取消</KitButton>
          <KitButton disabled={state.busy || (popup?.kind === 'forget' && !!locked)} onClick={() => {
            void confirmation.run().then(ok => { if (ok) (confirmation.after ?? close)() })
          }}>{confirmation.action}</KitButton></footer>
      </div>
    </Dialog>}
  </div>
}

export default function DataSources({ workspaceId }: { workspaceId: string }) {
  return <ProjectSource key={workspaceId} workspaceId={workspaceId} />
}
