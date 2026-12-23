import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { faultNames, type Fault } from '../plc/vsim/kernel/model.ts'
import { formatValue, goodValue, qualityNames, typeNames } from '../projectVariables/model.ts'
import type { LineControl, LiveView, Model, Plan, Probe, Slot, Values } from './types.ts'
import styles from './DebugPanel.module.css'

type DebugProps = {
  live: LiveView; plan: Plan; models: Model[]; stopped: boolean; busy: boolean
  control: (command: LineControl) => Promise<boolean>
}
type Controls = { disabled: boolean; send: (command: LineControl) => void }
type Inputs = Controls & { live: LiveView; points: ReadonlyMap<string, Slot> }
type Station = { id: string; name: string; faults: Fault[] }

const conditions: Record<Probe['test'], string> = {
  change: '值变化', rise: '上升沿（关 → 开）', fall: '下降沿（开 → 关）',
  gte: '大于或等于（≥）', lte: '小于或等于（≤）',
}
const binaryTests: Probe['test'][] = ['change', 'rise', 'fall']
const numericTests: Probe['test'][] = ['change', 'gte', 'lte']
const readNumber = (draft: string) => draft.trim() ? Number(draft) : NaN
const display = (value: boolean | number | null, slot: Slot | undefined) =>
  (slot?.type === 'int' && typeof value === 'number' ? String(value) : formatValue(value)) +
  (value !== null && slot?.unit ? ' ' + slot.unit : '')

function PointField({ label, points, selected, choose, disabled }: {
  label: string; points: ReadonlyMap<string, Slot>; selected: string; choose: (id: string) => void; disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const options = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...points.values()].filter(point => point.id === selected || point.name.toLowerCase().includes(needle))
      .map(point => <option key={point.id} value={point.id}>{point.name}</option>)
  }, [points, query, selected])
  return <>
    {points.size > 24 && <input type="search" aria-label={'搜索' + label} placeholder="按变量名称筛选" value={query} disabled={disabled}
      onChange={event => setQuery(event.currentTarget.value)}/>}
    <label>{label}<NativeSelect value={selected} disabled={disabled || !points.size}
      onChange={event => choose(event.currentTarget.value)}>
      <option value="">{points.size ? '选择项目变量' : '没有已绑定变量'}</option>
      {options}
    </NativeSelect></label>
  </>
}

function CurrentPoint({ point, reading }: { point: Slot; reading: Values[string] | undefined }) {
  const quality = reading?.q === 'good' && !goodValue(point.type, reading.value) ? 'bad' : reading?.q ?? 'missing'
  return <div className={styles.point} data-quality={quality}>
    <span>当前值</span><strong>{display(quality === 'good' ? reading?.value ?? null : null, point)}</strong>
    <small>{typeNames[point.type]} · {qualityNames[quality]}</small>
  </div>
}

function FaultControls({ stations, live, disabled, send }: Controls & { stations: Station[]; live: LiveView }) {
  const [stationId, setStationId] = useState(stations[0]?.id ?? '')
  const [faultId, setFaultId] = useState('')
  const station = stations.find(item => item.id === stationId) ?? stations[0]
  const fault = station?.faults.find(item => item.id === faultId)
  const active = station ? live.faults[station.id] : undefined
  const activeFaults = stations.flatMap(item => {
    const id = live.faults[item.id]
    return id ? [{ station: item, name: item.faults.find(fault => fault.id === id)?.name ?? id }] : []
  })

  return <section className={styles.card} aria-label="故障注入">
    <h3>故障注入</h3>
    <form className={styles.fields} onSubmit={event => {
      event.preventDefault()
      if (station && fault && fault.id !== active && !disabled) send({ op: 'fault', station: station.id, faultId: fault.id })
    }}>
      <label>工站<NativeSelect value={station?.id ?? ''} disabled={disabled || !stations.length}
        onChange={event => { setStationId(event.currentTarget.value); setFaultId('') }}>
        {!stations.length && <option value="">没有已绑定工站</option>}
        {stations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </NativeSelect></label>
      <label>已配置故障<NativeSelect value={fault?.id ?? ''} disabled={disabled || !station?.faults.length}
        onChange={event => setFaultId(event.currentTarget.value)}>
        <option value="">{station?.faults.length ? '选择预设故障' : '该工站未配置故障'}</option>
        {station?.faults.map(item =>
          <option key={item.id} value={item.id}>{item.name} · {faultNames[item.kind]}</option>)}
      </NativeSelect></label>
      <div className={styles.actions}>
        <button className={styles.primary} type="submit" disabled={disabled || !fault || fault.id === active}>注入故障</button>
        <button type="button" disabled={disabled || !active} onClick={() => {
          if (station && active) send({ op: 'fault', station: station.id, faultId: '' })
        }}>解除故障</button>
      </div>
    </form>
    <div className={styles.active}>
      <h4>已注入故障</h4>
      {activeFaults.length ? <ul>{activeFaults.map(({ station: item, name }) =>
        <li key={item.id}><span>{item.name}</span><strong>{name}</strong></li>)}</ul> : <p>无</p>}
    </div>
  </section>
}

function ForceControls({ live, points, disabled, send }: Inputs) {
  const [pointId, setPointId] = useState('')
  const [draft, setDraft] = useState('')
  const point = points.get(pointId)
  const binary = point?.type === 'bool'
  const next = binary ? (draft ? draft === 'on' : null) : readNumber(draft)
  const active = point && Object.hasOwn(live.forces, point.id)
  const valid = !!point && goodValue(point.type, next)
  const forced = Object.entries(live.forces)

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled && point && goodValue(point.type, next)) send({ op: 'force', id: point.id, value: next })
  }

  return <section className={styles.card} aria-label="变量强制">
    <h3>变量强制</h3>
    <form className={styles.fields} onSubmit={apply}>
      <PointField label="强制变量" points={points} selected={pointId} disabled={disabled}
        choose={id => { setPointId(id); setDraft('') }}/>
      {point && <CurrentPoint point={point} reading={live.values[point.id]}/>}
      <label>强制值{binary ? <NativeSelect value={draft} disabled={disabled}
        onChange={event => setDraft(event.currentTarget.value)}>
        <option value="">选择开或关</option><option value="on">开</option><option value="off">关</option>
      </NativeSelect> : <input value={draft} type="text" inputMode={point?.type === 'int' ? 'numeric' : 'decimal'}
        disabled={disabled || !point} maxLength={32} autoComplete="off"
        placeholder={point?.type === 'int' ? '输入整数' : '输入数值'}
        aria-invalid={!!point && !!draft.trim() && !valid} onChange={event => setDraft(event.currentTarget.value)}/>}</label>
      <div className={styles.actions}>
        <button className={styles.primary} type="submit" disabled={disabled || !valid}>应用强制</button>
        <button type="button" disabled={disabled || !active} onClick={() => {
          if (point && active) send({ op: 'force', id: point.id, value: null })
        }}>解除强制</button>
      </div>
    </form>
    <div className={styles.active}>
      <h4>已强制变量</h4>
      {forced.length ? <ul>{forced.map(([id, value]) => {
        const slot = points.get(id)
        return <li key={id}><span>{slot?.name ?? id}</span><strong>{display(value, slot)}</strong></li>
      })}</ul> : <p>无</p>}
    </div>
  </section>
}

function BreakpointControls({ live, points, disabled, send }: Inputs) {
  const [pointId, setPointId] = useState(live.breakpoint?.id ?? '')
  const [condition, setCondition] = useState<Probe['test']>(live.breakpoint?.test ?? 'change')
  const [draft, setDraft] = useState(live.breakpoint?.value?.toString() ?? '')
  const point = points.get(pointId)
  const current = live.breakpoint
  const allowed = point?.type === 'bool' ? binaryTests : numericTests
  const comparison = condition === 'gte' || condition === 'lte'
  const threshold = readNumber(draft)
  const valid = !!point && allowed.includes(condition) && (!comparison || Number.isFinite(threshold))

  return <section className={styles.card} aria-label="断点">
    <h3>断点</h3>
    <form className={styles.fields} onSubmit={event => {
      event.preventDefault()
      if (point && valid && !disabled) send({ op: 'breakpoint',
        point: { id: point.id, test: condition, ...(comparison && { value: threshold }) } })
    }}>
      <PointField label="断点变量" points={points} selected={pointId} disabled={disabled}
        choose={id => { setPointId(id); setCondition('change'); setDraft('') }}/>
      {point && <CurrentPoint point={point} reading={live.values[point.id]}/>}
      <label>触发条件<NativeSelect value={condition} disabled={disabled || !point}
        onChange={event => setCondition(event.currentTarget.value as Probe['test'])}>
        {allowed.map(test => <option value={test} key={test}>{conditions[test]}</option>)}
      </NativeSelect></label>
      {comparison && <label>比较值<input value={draft} type="text" inputMode="decimal" placeholder="输入阈值"
        disabled={disabled || !point} maxLength={32} autoComplete="off"
        aria-invalid={!!draft.trim() && !Number.isFinite(threshold)}
        onChange={event => setDraft(event.currentTarget.value)}/></label>}
      <div className={styles.actions}>
        <button className={styles.primary} type="submit" disabled={disabled || !valid}>设置断点</button>
        <button type="button" disabled={disabled || !current} onClick={() => send({ op: 'breakpoint', point: null })}>清除断点</button>
      </div>
    </form>
    <div className={styles.active}>
      <h4>当前断点</h4>
      {current ? <ul><li><span>{points.get(current.id)?.name ?? current.id}</span>
        <strong>{conditions[current.test]}{current.value === undefined ? '' : ' ' + current.value}</strong></li></ul> : <p>无</p>}
    </div>
  </section>
}

function Diagnostics({ live, stations }: { live: LiveView; stations: Station[] }) {
  const alarms = new Set(live.issues)
  for (const item of live.stations) {
    const station = stations.find(row => row.id === item.id)
    for (const issue of item.issues) {
      if (!alarms.has(issue)) alarms.add(station ? station.name + ' · ' + issue : issue)
    }
  }
  const events = live.events.slice(-24).reverse()
  return <div className={styles.diagnostics}>
    <section className={styles.card} aria-label="诊断报警">
      <h3>诊断报警</h3>
      {alarms.size ? <ul className={styles.alarms}>{[...alarms].map(alarm => <li key={alarm}>{alarm}</li>)}</ul>
        : <p className={styles.empty}>暂无报警</p>}
    </section>
    <section className={styles.card} aria-label="近期事件">
      <h3>近期事件</h3>
      {events.length ? <ol className={styles.events}>{events.map(({ at, text }, index) =>
        <li key={at + ':' + index}><span>{(at / 1000).toFixed(3)} s</span>{text}</li>)}</ol>
        : <p className={styles.empty}>暂无事件</p>}
    </section>
  </div>
}

export default function DebugPanel({ live, plan, models, stopped, busy, control }: DebugProps) {
  const points = useMemo(() => new Map(plan.stations.flatMap(station =>
    station.signals.map(slot => [slot.id, slot] as const))), [plan.stations])
  const stations = useMemo(() => plan.stations.map((station, index) => {
    const config = models.find(model => model.config.id === station.vsimId)?.config
    return { id: station.vsimId, name: config?.name ?? '工站 ' + (index + 1), faults: config?.faults ?? [] }
  }), [plan.stations, models])
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const disabled = stopped || busy || pending

  async function run(command: LineControl) {
    if (disabled || inFlight.current) return
    inFlight.current = true
    setPending(true)
    setError('')
    try {
      if (!await control(command)) setError('调试操作未完成，请核对当前运行状态。')
    } catch {
      setError('调试操作未完成，请核对当前运行状态。')
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  const send = (command: LineControl) => { void run(command) }
  return <section className={styles.panel} aria-label="本地模型调试">
    <div className={styles.status}>
      <strong>本地模型调试</strong>
      <span>{stopped ? '已停止 · 历史记录' : live.paused ? '已暂停' : '运行中'}</span>
      {live.reason && <small>{live.reason}</small>}
    </div>
    {!!error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.tools}>
      <FaultControls stations={stations} live={live} disabled={disabled} send={send}/>
      <ForceControls points={points} live={live} disabled={disabled} send={send}/>
      <BreakpointControls points={points} live={live} disabled={disabled} send={send}/>
    </div>
    <Diagnostics live={live} stations={stations}/>
  </section>
}
