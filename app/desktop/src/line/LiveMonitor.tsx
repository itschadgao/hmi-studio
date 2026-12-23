import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { lazy, Suspense, useCallback, useMemo, useRef, useState, type FormEvent } from 'react'
import { useProjectApi } from '../WorkbenchContext.tsx'
import type { CameraPose, ScenePlacement } from '../plc/vsim/kernel/model.ts'
import type { CameraCommand, Selection } from '../plc/vsim/scene/SceneViewport.tsx'
import { inspectWebGL2 } from '../plc/vsim/scene/webgl.ts'
import { createVSimApi, type StoredVSim } from '../plc/vsim/vsimApi.ts'
import { formatValue, goodValue, qualityNames, typeNames, type Quality } from '../projectVariables/model.ts'
import { DeviceReadout } from '../plc/vsim/VSimRun.tsx'
import type { LiveView, Model, Plan, Slot, StationView, Values } from './types.ts'
import styles from './LiveMonitor.module.css'

const Viewport = lazy(() => import('../plc/vsim/scene/SceneViewport.tsx'))
const PAGE_SIZE = 40
const SCENES_PER_PAGE = 2
const emptyPlacements: ScenePlacement[] = []

type Assign = (id: string, value: boolean | number) => Promise<boolean>
type Props = { live: LiveView; plan: Plan; models: Model[]; stopped: boolean; assign: Assign
  /** Who writes the commands. */
  source?: string; openScene?: ((vsimId: string) => void) | undefined }

const seconds = (ms: number) => (ms / 1000).toFixed(3) + ' s'
const duration = (ms: number) => ms.toFixed(1) + ' ms'
const displayValue = (value: boolean | number | null, type: Slot['type'] | undefined) =>
  type === 'int' && typeof value === 'number' ? String(value) : formatValue(value)

function readSignal(reading: Values[string] | undefined, type?: Slot['type']): { quality: Quality; value: boolean | number | null } {
  const quality = reading?.q === 'good' && (reading.value === null || type && !goodValue(type, reading.value))
    ? 'bad' : reading?.q ?? 'missing'
  return { quality, value: quality === 'good' ? reading?.value ?? null : null }
}

function RuntimeMetrics({ live, periodMs }: { live: LiveView; periodMs: number }) {
  const { meter } = live
  const metrics = [
    ['模型时间', seconds(live.timeMs)],
    ['扫描周期', periodMs + ' ms'],
    ['扫描拍数', live.ticks],
    ['本拍耗时', duration(meter.lastMs)],
    ['耗时 P95 / 峰值', meter.p95.toFixed(1) + ' / ' + duration(meter.maxMs)],
    ['最大抖动', duration(meter.jitter)],
    ['超周期', meter.overruns],
    ['跳拍', meter.skipped],
  ]
  return <dl className={styles.metrics} aria-label="运行指标">
    {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

function CycleStats({ count, last, average }: { count?: number | undefined; last?: number | undefined; average?: number | undefined }) {
  return <dl className={styles.cycles}>
    <div><dt>完成次数</dt><dd>{count ?? '—'}</dd></div>
    <div><dt>最近节拍</dt><dd>{last ? seconds(last) : '—'}</dd></div>
    <div><dt>平均节拍</dt><dd>{average ? seconds(average) : '—'}</dd></div>
  </dl>
}

function StationMonitor({ config, name, view, playing, webgl, multi, onFocus, openScene }: {
  config: StoredVSim | undefined; name: string; view: StationView | undefined; playing: boolean; webgl: boolean
  multi: boolean; onFocus?: () => void; openScene?: ((vsimId: string) => void) | undefined
}) {
  const api = useProjectApi(createVSimApi)
  const cameraReader = useRef<(() => CameraPose) | null>(null)
  const [ready, setReady] = useState(false)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [command, setCommand] = useState<CameraCommand | null>(null)
  const focus = useCallback((chosen?: Selection) => {
    setSelection(chosen ?? null)
    setCommand(previous => ({ number: (previous?.number ?? 0) + 1, ...(chosen && { selection: chosen }) }))
  }, [])
  const select = useCallback((chosen: Selection | null) => {
    if (chosen) focus(chosen)
    else setSelection(null)
  }, [focus])

  const frame = view?.frame
  const sceneInfo = config?.sceneInfo
  const hasScene = !!config?.scene.file && !!sceneInfo
  const url = config && sceneInfo ? api.sceneUrl(config.id, sceneInfo.revision) : ''

  return <section className={styles.card} aria-label={multi ? name + ' · 实时 3D' : '实时 3D'}>
    <div className={styles.heading}>
      <div>{multi ? <h3>{name}</h3> : <><h3>实时 3D</h3>{config && <small>{name}</small>}</>}</div>
      <div className={styles.sceneActions}>
        {onFocus && <button type="button" aria-label={'聚焦工站 ' + name} onClick={onFocus}>单站查看</button>}
        <button type="button" disabled={!hasScene || !frame || !webgl || !ready} onClick={() => focus()}>适合全部</button>
      </div>
    </div>
    <div className={styles.viewport}>
      {!config ? <p>没有可用的工站模型。</p>
        : !hasScene ? <div className={styles.noScene}><p>该工站没有可用的 3D 场景。</p>
          <small>设备仍在运行，动作见下方。{playing ? '停止仿真后可选择场景。' : ''}</small>
          {openScene && !playing && <button type="button" onClick={() => openScene(config.id)}>选择 3D 场景</button>}</div>
        : !frame ? <p role="status">等待模型帧…</p>
        : !webgl ? <p role="status">此窗口无法使用 WebGL 2，仍可查看变量和空间测量。</p>
        : <Suspense fallback={<p role="status">正在加载 3D 查看器…</p>}>
          <Viewport key={url} url={url} info={sceneInfo} frame={frame} placements={emptyPlacements}
            bindings={config.scene.bindings} devices={config.devices} camera={config.scene.camera}
            ground={!!config.scene.spatial?.physics?.floor} quality="standard" playing={playing}
            command={command} selection={selection} problem={null} select={select} focus={focus}
            cameraReader={cameraReader} ready={setReady} collisions={frame.collisions ?? []}/>
        </Suspense>}
    </div>
    {hasScene && webgl && !multi && <small className={styles.sceneHint}>单击部件聚焦，拖动旋转，滚轮缩放。</small>}
    {!!config && !!frame && <section className={styles.devices} aria-label="设备动作">
      <h4>设备动作</h4>
      <ul>{config.devices.filter(device => device.kind !== 'signal').map(device =>
        <li key={device.id}><DeviceReadout device={device} status={frame}/></li>)}</ul>
    </section>}
    {(multi || view?.countable !== undefined) && <section className={styles.stationCycles} aria-label="工站节拍">
      {view?.countable === false ? <small>该工站无往返计数信号</small>
        : <CycleStats count={view?.cycles} last={view?.lastCycleMs} average={view?.avgCycleMs}/>}
    </section>}
    {!!frame?.readings?.length && <section className={styles.measurements} aria-label="空间测量">
      <h4>空间测量</h4>
      <dl>
        {frame.readings.map(reading => {
          const encoder = reading.kind === 'encoder'
          const target = encoder ? (reading.raw ? '运动' : '静止') : reading.hit || '未命中'
          return <div key={reading.id}>
            <dt>{reading.name}<small>{target}</small></dt>
            <dd>{encoder || reading.hit ? [formatValue(reading.value), reading.unit].filter(Boolean).join(' ') : '—'}</dd>
          </div>
        })}
      </dl>
    </section>}
  </section>
}

function VariableRow({ slot, reading, stopped, assign }: {
  slot: Slot; reading: Values[string] | undefined; stopped: boolean; assign: Assign
}) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { quality, value } = readSignal(reading, slot.type)
  const label = displayValue(value, slot.type)
  const number = Number(draft)
  const valid = !!draft.trim() && goodValue(slot.type, number)
  const disabled = stopped || busy

  async function write(next: boolean | number) {
    setBusy(true)
    setError('')
    try {
      if (await assign(slot.id, next)) setDraft('')
      else setError('运行值未更新，请重试。')
    } catch {
      setError('运行值未更新，请重试。')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled && valid) void write(number)
  }

  return <li className={styles.variable}>
    <div className={styles.variableName}><strong>{slot.name}</strong><small>{typeNames[slot.type]}</small></div>
    <div className={styles.reading} data-quality={quality}>
      <strong className={styles.changedValue} key={quality + ':' + label} data-on={value === true}
        title={value === null ? undefined : String(value)}>
        {label}{value !== null && slot.unit && ' ' + slot.unit}
      </strong>
      <small>{qualityNames[quality]}</small>
    </div>
    {slot.type === 'bool' ? <div className={styles.actions}>
      <button type="button" aria-label={slot.name + '设为开'} disabled={disabled} onClick={() => void write(true)}>设为开</button>
      <button type="button" aria-label={slot.name + '设为关'} disabled={disabled} onClick={() => void write(false)}>设为关</button>
    </div> : <form className={styles.actions} onSubmit={submit}>
      <input aria-label={slot.name + '运行值'} value={draft} type="text" inputMode={slot.type === 'int' ? 'numeric' : 'decimal'}
        autoComplete="off" maxLength={32} disabled={disabled} placeholder={value === null ? '输入数值' : String(value)}
        aria-invalid={!!draft.trim() && !valid} onChange={event => { setDraft(event.currentTarget.value); setError('') }}/>
      <button type="submit" aria-label={'设置' + slot.name + '运行值'} disabled={disabled || !valid}>设置</button>
    </form>}
    {!!error && <small className={styles.error} role="alert">{error}</small>}
  </li>
}

function Pagination({ total, page, onPage }: { total: number; page: number; onPage: (page: number) => void }) {
  const offset = page * PAGE_SIZE
  return <div className={styles.pagination}>
    <button type="button" disabled={page === 0} onClick={() => onPage(page - 1)}>上一页</button>
    <small>{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} / {total}</small>
    <button type="button" disabled={offset + PAGE_SIZE >= total} onClick={() => onPage(page + 1)}>下一页</button>
  </div>
}

function Variables({ directory, values, stopped, assign }: {
  directory: ReadonlyMap<string, Slot>; values: Values; stopped: boolean; assign: Assign
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const slots = [...directory.values()]
    return needle ? slots.filter(slot => [slot.name, slot.unit].some(label => label.toLowerCase().includes(needle))) : slots
  }, [directory, query])
  const last = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1)
  const current = Math.min(page, last)
  const offset = current * PAGE_SIZE

  return <section className={styles.card} aria-label="项目变量">
    <div className={styles.heading}><h3>项目变量</h3><small>{filtered.length} / {directory.size} 点</small></div>
    <div className={styles.search}>
      <input aria-label="搜索项目变量" type="search" placeholder="搜索变量名称或单位" value={query}
        onChange={event => { setQuery(event.currentTarget.value); setPage(0) }}/>
    </div>
    {filtered.length ? <ul className={styles.variables}>
      {filtered.slice(offset, offset + PAGE_SIZE).map(slot =>
        <VariableRow key={slot.id} slot={slot} reading={values[slot.id]} stopped={stopped} assign={assign}/>)}
    </ul> : <p className={styles.empty}>{directory.size ? '没有匹配的变量。' : '当前仿真未绑定项目变量。'}</p>}
    {last > 0 && <Pagination total={filtered.length} page={current} onPage={setPage}/>}
  </section>
}

function LineFlow({ live, directory, names }: {
  live: LiveView; directory: ReadonlyMap<string, Slot>; names: ReadonlyMap<string, string>
}) {
  const [page, setPage] = useState(0)
  const { line } = live
  const links = line?.links ?? []
  const current = Math.min(page, Math.max(0, Math.ceil(links.length / PAGE_SIZE) - 1))
  const offset = current * PAGE_SIZE
  return <section className={styles.card} aria-label="联合运行节拍与工站握手">
    <div className={styles.heading}><h3>联合运行节拍</h3></div>
    <div className={styles.lineCycles}>
      <CycleStats count={line?.cycles} last={line?.lastCycleMs} average={line?.avgCycleMs}/>
    </div>
    <div className={styles.heading}><h3>工站握手</h3>{!!links.length && <small>{links.length} 条</small>}</div>
    {links.length ? <div className={styles.links}>
      <table aria-label="工站握手">
        <thead><tr><th scope="col">变量与工站</th><th scope="col">当前值</th><th scope="col">变化次数</th><th scope="col">最近变化</th></tr></thead>
        <tbody>{links.slice(offset, offset + PAGE_SIZE).map(({ id, from, to, changes, at }) => {
          const variable = directory.get(id)
          const { quality, value } = readSignal(live.values[id], variable?.type)
          return <tr key={id + ':' + from + ':' + to}>
            <th scope="row"><strong>{variable?.name ?? id}</strong><small>{names.get(from) ?? from} → {names.get(to) ?? to}</small></th>
            <td data-quality={quality}><strong>{displayValue(value, variable?.type)}{value !== null && variable?.unit && ' ' + variable.unit}</strong>
              <small>{qualityNames[quality]}</small></td>
            <td>{changes}</td><td>{changes ? seconds(at) : '—'}</td>
          </tr>
        })}</tbody>
      </table>
    </div> : <p className={styles.empty}>{line ? '当前仿真未绑定工站握手变量。' : '等待握手数据…'}</p>}
    {links.length > PAGE_SIZE && <Pagination total={links.length} page={current} onPage={setPage}/>}
  </section>
}

function Activity({ live, models }: { live: LiveView; models: Model[] }) {
  const alarms = new Set(live.issues)
  for (const station of live.stations) {
    const name = models.find(model => model.config.id === station.id)?.config.name
    for (const issue of station.issues) {
      if (!alarms.has(issue)) alarms.add(name ? name + ' · ' + issue : issue)
    }
  }
  return <div className={styles.activity}>
    <section className={styles.card} aria-label="运行报警">
      <div className={styles.heading}><h3>运行报警</h3>{!!alarms.size && <small>{alarms.size} 条</small>}</div>
      {alarms.size ? <ul className={styles.alarms}>{[...alarms].map(alarm => <li key={alarm}>{alarm}</li>)}</ul>
        : <p className={styles.empty}>暂无报警</p>}
    </section>
    <section className={styles.card} aria-label="运行事件">
      <div className={styles.heading}><h3>运行事件</h3></div>
      {live.events.length ? <ol className={styles.events}>{live.events.map(({ at, text }, index) =>
        <li key={at + ':' + index}><span>{seconds(at)}</span>{text}</li>).reverse()}</ol>
        : <p className={styles.empty}>暂无事件</p>}
    </section>
  </div>
}

export default function LiveMonitor({ live, plan, models, stopped, assign, source, openScene }: Props) {
  const webgl = useMemo(() => inspectWebGL2().available, [])
  const [stationId, setStationId] = useState('')
  const [page, setPage] = useState(0)
  const configs = useMemo(() => new Map(models.map(item => [item.config.id, item.config])), [models])
  const names = useMemo(() => new Map(plan.stations.map((station, index) =>
    [station.vsimId, configs.get(station.vsimId)?.name ?? '工站 ' + (index + 1)])), [plan.stations, configs])
  const directory = useMemo(() => new Map(plan.stations.flatMap(station =>
    station.signals.map(slot => [slot.id, slot] as const))), [plan.stations])
  const multi = plan.stations.length > 1
  const focused = multi && names.has(stationId) ? stationId : ''
  const lastPage = Math.max(0, Math.ceil(plan.stations.length / SCENES_PER_PAGE) - 1)
  const currentPage = Math.min(page, lastPage)
  const start = currentPage * SCENES_PER_PAGE
  const visible = focused ? [focused] : plan.stations.slice(start, start + SCENES_PER_PAGE).map(station => station.vsimId)
  const state = stopped ? '已停止' : live.paused ? '已暂停' : '运行中'
  return <section className={styles.monitor} aria-label="运行监视">
    <div className={styles.state}>
      <span data-state={state}>{state}</span>
      {live.reason ? <small>{live.reason}</small> : stopped && !!live.ticks && <small>保留最后一拍读数和姿态</small>}
      {!!source && !stopped && <small className={styles.source}>控制来源：{source}。关联逻辑只提供端口，不执行。</small>}
    </div>
    <RuntimeMetrics live={live} periodMs={plan.periodMs}/>
    <div className={styles.workspace} data-multi={multi}>
      <div className={styles.sceneGroup}>
        {multi && <div className={styles.sceneToolbar}>
          <label>工站视图 <NativeSelect value={focused} onChange={event => setStationId(event.currentTarget.value)}>
            <option value="">多工站同屏</option>
            {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </NativeSelect></label>
          {!focused && lastPage > 0 && <div>
            <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一组工站</button>
            <small>{start + 1}–{Math.min(start + SCENES_PER_PAGE, plan.stations.length)} / {plan.stations.length}</small>
            <button type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>下一组工站</button>
          </div>}
        </div>}
        <div className={styles.scenes} data-split={visible.length > 1}>
          {visible.map(id => {
            const config = configs.get(id)
            return <StationMonitor key={id + ':' + config?.sceneInfo?.revision} config={config} name={names.get(id) ?? id}
              view={live.stations.find(station => station.id === id)} multi={multi} webgl={webgl}
              playing={!stopped && !live.paused} openScene={stopped ? openScene : undefined}
              {...(multi && !focused && { onFocus: () => setStationId(id) })}/>
          })}
        </div>
      </div>
      <Variables directory={directory} values={live.values} stopped={stopped} assign={assign}/>
      {multi && <LineFlow live={live} directory={directory} names={names}/>}
    </div>
    <Activity live={live} models={models}/>
  </section>
}
