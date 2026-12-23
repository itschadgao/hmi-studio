import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { KitButton, NumberField, Select } from '../../ui-kit/index.tsx'
import { IconChevronRightOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular } from '../../ui-primitives.ts'
import { StateMapView, StepExits } from '../sequence/SequenceOverview.tsx'
import { RuleTable } from '../sequence/SequenceRules.tsx'
import { check, continuous, logicOnly, programSize, rulesOf, stepLabel, type Sequence, type Value, type Variable } from '../sequence/engine.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './VSim.module.css'
import { isButton, ports } from './kernel/config.ts'
import { deviceNames, issueNames, keyOf, MAX_RUN_MS, stopNames, type Device, type RunStatus, type VSim } from './kernel/model.ts'
import type { IOPoint, Speed, WorkerRequest } from './workerMessages.ts'

export const seconds = (ms: number, digits = 2) => (ms / 1000).toFixed(digits)
export const valueLabel = (value: Value | undefined) => value === undefined ? '—' : typeof value === 'boolean' ? (value ? '1' : '0') : Number(value.toFixed(3)).toString()
const rateOptions = [{ value: '1', label: '1×' }, { value: '5', label: '5×' }, { value: '20', label: '20×' }, { value: 'fast', label: '最快' }]
const groups = [{ value: 'all', label: '输入与输出' }, { value: 'input', label: '仅输入' }, { value: 'output', label: '仅输出' }]
type Action = Exclude<WorkerRequest, { type: 'init' | 'batch' }>
export interface RunSettings { cycles: number; maxMs: number; faultId: string; speed: Speed }
export const canRunWithLimits = (config: VSim, settings: RunSettings) =>
  Number.isInteger(settings.cycles) && settings.cycles >= 1 && settings.cycles <= 200 &&
  settings.maxMs >= config.scanMs && settings.maxMs <= MAX_RUN_MS

export const runState = (status: RunStatus | null | undefined, playing: boolean) => status?.stop ? stopNames[status.stop] : playing ? '运行中'
  : status?.operator ? '等待手动信号' : status?.scans ? '已暂停' : '待运行'

export interface RunControlsProps {
  config: VSim; sequence: Sequence; status: RunStatus | null; playing: boolean
  settings: RunSettings; setSettings(settings: RunSettings): void; action(msg: Action): void; reset(): void; ready: boolean; busy: boolean
}

export type RunFrame = Pick<RunStatus, 't' | 'states' | 'parts' | 'values' | 'step' | 'cycles'>

function RunBar({ config, sequence, status, playing, settings, setSettings, action, reset, ready, busy, frame, replaying }: RunControlsProps & { frame: RunFrame | null; replaying: boolean }) {
  const [open, setOpen] = useState(false)
  const started = playing || !!status?.scans
  const stopped = !!status?.stop
  const step = sequence.steps.find(s => s.id === (frame?.step ?? sequence.initial))
  const validLimits = canRunWithLimits(config, settings)
  const locked = !ready || busy || playing || stopped || !validLimits
  const fault = config.faults.find(f => f.id === settings.faultId)
  const state = replaying ? '回放' : runState(status, playing)
  return <section className={styles.runBar} aria-label="运行控制">
    <div className={plc.toolbar}>
      {playing ? <KitButton className={plc.primary} onClick={() => action({ type: 'pause' })}><IconPauseOutlineRegular size={14} />暂停</KitButton>
        : <KitButton className={plc.primary} disabled={locked} onClick={() => action({ type: 'run', speed: settings.speed })}><IconPlayOutlineRegular size={14} />运行</KitButton>}
      <KitButton className={plc.button} disabled={!started || stopped} onClick={() => action({ type: 'stop' })}>停止</KitButton>
      <KitButton className={plc.button} disabled={!ready || playing || busy} onClick={reset}><IconRefreshOutlineRegular size={14} />复位</KitButton>
      <span className={styles.divider} aria-hidden="true" />
      <KitButton className={plc.button} disabled={locked || continuous(sequence)} title={continuous(sequence) ? '没有步的转移，请用单扫描' : undefined} onClick={() => action({ type: 'step' })}>单步</KitButton>
      <KitButton className={plc.button} disabled={locked} onClick={() => action({ type: 'scan' })}>单扫描</KitButton>
    </div>
    <dl className={styles.readout}>
      <div><dt>状态</dt><dd role="status" data-testid="vsim-run-state" data-state={status?.stop === 'fault' || status?.stop === 'deadlock' ? 'fault' : playing ? 'on' : undefined}>{state}</dd></div>
      {logicOnly(sequence) ? <div className={styles.readoutStep}><dt>程序</dt><dd>{programSize(sequence)}</dd></div>
        : <div className={styles.readoutStep}><dt>当前步</dt><dd title={stepLabel(step)}>{stepLabel(step)}</dd></div>}
      <div><dt>时间</dt><dd data-testid="vsim-clock">{seconds(frame?.t ?? 0)} s</dd></div>
      <div><dt>循环</dt><dd data-testid="vsim-cycles">{continuous(sequence) ? '—' : `${frame?.cycles ?? 0} / ${settings.cycles}`}</dd></div>
    </dl>
    <div className={plc.toolbar}>
      <div className={styles.speed}><Select label="运行速度" value={String(settings.speed)} options={rateOptions} onChange={v => {
        const speed = v === 'fast' ? 'fast' : Number(v) as Speed
        setSettings({ ...settings, speed })
        if (playing) action({ type: 'run', speed })
      }} disabled={busy} /></div>
      <KitButton className={plc.button} aria-expanded={open || !validLimits} data-fault={!!fault || undefined} onClick={() => setOpen(!open)}>运行设置{fault ? ' · 已设故障' : ''}</KitButton>
    </div>
    {(open || !validLimits) && <div className={styles.runSettings}>
      <div className={styles.numberField}><NumberField label="循环上限" value={settings.cycles} step={1} min={1} max={200}
        onChange={cycles => setSettings({ ...settings, cycles })} disabled={started || busy} /></div>
      <div className={styles.numberField}><NumberField label="时间上限 (s)" value={settings.maxMs / 1000} step={1} min={1} max={MAX_RUN_MS / 1000}
        onChange={v => setSettings({ ...settings, maxMs: Math.round(v * 1000) })} disabled={started || busy} /></div>
      <label className={cam.field}><span>故障注入</span><Select label="故障注入" value={settings.faultId}
        options={[{ value: '', label: '正常运行' }, ...config.faults.map(f => ({ value: f.id, label: f.name }))]}
        onChange={faultId => { reset(); setSettings({ ...settings, faultId }) }} disabled={started || busy} /></label>
      {started ? <small>复位后可修改</small> : !config.faults.length && <small>还没有故障，可在「搭建」的「故障」中添加</small>}
    </div>}
    {!validLimits && <p role="alert" className={plc.error}>循环上限须为 1–200，仿真时间上限须在一个扫描周期至 3600 秒之间。</p>}
  </section>
}

export interface RunViewProps {
  wave: IOPoint[]; manual: Readonly<Record<string, boolean>>; openStep?: ((id: string) => void) | undefined
}
export type RunPane = 'steps' | 'rules' | 'devices' | 'issues'

/** One screen for a run: the machine on the left, one panel at a time on the right, and the waveforms below. */
export function RunWorkspace({ controls, wave, manual, openStep, stage, frame, replaying = false, selected, onSelect, focusDevice, readings, issues, issueCount, pane, setPane }:
  RunViewProps & {
    controls: RunControlsProps
    /** The 3D view. Without one the device list takes its place. */
    stage?: ReactNode; frame: RunFrame | null; replaying?: boolean
    selected: string; onSelect(device: string): void; focusDevice?: ((device: string) => void) | undefined; readings?: ReactNode
    issues: ReactNode; issueCount: number; pane: RunPane; setPane(pane: RunPane): void
  }) {
  const { config, sequence, status, playing, action, ready, busy } = controls
  const [waves, setWaves] = useState(!stage)
  const chk = useMemo(() => check(sequence), [sequence])
  const failed = status?.stop === 'fault' || status?.stop === 'deadlock'
  useEffect(() => { if (failed) setPane('issues') }, [failed]) // eslint-disable-line react-hooks/exhaustive-deps
  const ruled = rulesOf(sequence).length > 0, bare = logicOnly(sequence)
  const program = !stage && pane === 'devices' ? 'steps' : pane
  const shown = program === 'rules' && !ruled ? 'steps' : program === 'steps' && bare ? 'rules' : program
  const current = frame?.step ?? sequence.initial
  const devices = <DeviceList config={config} frame={frame} manual={manual} selected={selected} onSelect={onSelect} focusDevice={focusDevice}
    toggle={!ready || busy || !!status?.stop ? undefined : (id, value) => action({ type: 'manual', id, value })} />
  const tab = (key: RunPane, label: ReactNode) => <button type="button" aria-pressed={shown === key} onClick={() => setPane(key)}>{label}</button>
  return <div className={styles.workspace}>
    <RunBar {...controls} frame={frame} replaying={replaying} />
    {status?.operator && !playing && <div className={styles.operator}>
      <span role="status"><IconWarningTriangleOutlineRegular size={16} />第 {status.stepNo} 步在等待手动信号，操作后自动继续</span>
      <div className={plc.toolbar}>{status.operator.map(signal => <KitButton key={signal.id} className={plc.button} disabled={!ready || busy}
        onClick={() => action({ type: 'manual', id: signal.id, value: true })}>{isButton(config, signal.id) ? '按下 ' + signal.name : signal.name + ' 置 1'}</KitButton>)}</div>
    </div>}
    <div className={styles.runBody}>
      <div className={styles.runStage}>{stage ?? <div className={styles.paneScroll}>{devices}</div>}</div>
      <aside className={styles.runPane} aria-label="运行信息">
        <div className={styles.paneHead}><div className={plc.segmented} role="group" aria-label="运行信息内容">
          {ruled && tab('rules', '常驻逻辑')}{!bare && tab('steps', '步序')}{stage && tab('devices', '设备')}{tab('issues', <>问题{issueCount > 0 && <b className={styles.count}>{issueCount}</b>}</>)}
        </div></div>
        {shown === 'steps' ? <>
          <StateMapView compact seq={sequence} chk={chk} selected={current} onSelect={id => openStep?.(id)} active={current} fault={failed && !replaying} />
          <section className={styles.waiting} aria-label="当前步的出口"><strong>{stepLabel(sequence.steps.find(step => step.id === current))} · 离开条件</strong>
            <StepExits seq={sequence} chk={chk} id={current} live={frame?.values} /></section>
        </>
          : shown === 'rules' ? <RuleTable seq={sequence} chk={chk} selected="" live={frame?.values ?? {}} />
          : <div className={styles.paneScroll}>{shown === 'devices' ? <>{devices}{readings}</> : issues}</div>}
      </aside>
    </div>
    <section className={styles.waves} data-open={waves || undefined}>
      <div className={styles.wavesHead}>
        <button type="button" aria-expanded={waves} onClick={() => setWaves(!waves)}><IconChevronRightOutlineRegular size={14} />IO 波形</button>
      </div>
      {waves && <Waveforms sequence={sequence} status={status} wave={wave} />}
    </section>
  </div>
}

/** The run view of a station without a 3D scene. */
export function VSimRun({ wave, manual, openStep, ...controls }: RunControlsProps & RunViewProps) {
  const { status, playing, action, reset } = controls
  const [selected, setSelected] = useState(''), [pane, setPane] = useState<RunPane>('steps')
  return <RunWorkspace controls={{ ...controls, reset: () => { setSelected(''); reset() } }} wave={wave} manual={manual} openStep={openStep} frame={status}
    selected={selected} onSelect={setSelected} pane={pane} setPane={setPane} issueCount={status?.issues.length ?? 0} issues={<>
      {!status?.issues.length ? <p className={cam.hint}>{status?.stop ? '本次运行未发现问题。' : '检查结果随扫描更新。'}</p>
        : <ul className={styles.checks} aria-label="运行问题">{[...status.issues].reverse().map((issue, i) =>
          <li key={i} data-error={issue.level === 'error' || undefined}>
            <div className={styles.issueRow}>
              <button className={styles.issueButton} type="button" onClick={() => { if (playing) action({ type: 'pause' }); if (issue.device) setSelected(issue.device) }}>
                <strong>{issueNames[issue.kind]}{issue.stepNo > 0 && ` · 第 ${issue.stepNo} 步`}</strong>
                <span>{seconds(issue.t, 3)} s · {issue.text}</span>
              </button>
              {openStep && issue.step && issue.stepNo > 0 && <KitButton className={plc.button} onClick={() => openStep(issue.step)}
                aria-label={`查看第 ${issue.stepNo} 步`}>查看此步</KitButton>}
            </div>
            {issue.waiting?.length ? <ul>{issue.waiting.map(w => <li key={w.transition}><code>{w.condition}</code>{w.variables.length > 0 && <span> 等待 {w.variables.join('、')}</span>}</li>)}</ul> : null}
          </li>)}</ul>}
      {!!status?.dropped && <p className={plc.warn}>时间轴已达到容量，最早的 {status.dropped.toLocaleString()} 条事件已丢弃。</p>}
    </>} />
}

function DeviceList({ config, frame, manual, selected, onSelect, focusDevice, toggle }: {
  config: VSim; frame: RunFrame | null; manual: Readonly<Record<string, boolean>>
  selected: string; onSelect(device: string): void; focusDevice?: ((device: string) => void) | undefined
  toggle?: ((id: string, value: boolean) => void) | undefined
}) {
  const current = useRef<HTMLLIElement>(null)
  useEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest' }) }, [selected])
  if (!config.devices.length) return <p className={cam.hint}>这个工站未配置设备。</p>
  const placed = frame?.parts.filter(p => 'free' in p.at).length ?? 0
  return <>
    <ul className={styles.machines} aria-label="设备与工件">{config.devices.map(d => {
      const open = keyOf(d.id) === keyOf(selected)
      return <li key={d.id} ref={open ? current : undefined} data-open={open || undefined}>
        <div className={styles.machineRow}>
          <button type="button" className={styles.disclose} aria-expanded={open} aria-label={d.name + ' 的信号'} onClick={() => onSelect(open ? '' : d.id)}><IconChevronRightOutlineRegular size={14} /></button>
          <DeviceReadout device={d} status={frame} />
          {d.kind === 'signal' && d.params.mode === 'manual' && <KitButton className={plc.button} aria-pressed={manual[d.id] ?? false}
            aria-label={'切换手动信号 ' + d.name} disabled={!toggle} onClick={() => toggle?.(d.id, !manual[d.id])}>{isButton(config, d.id) ? manual[d.id] ? '取消按下' : '按下' : manual[d.id] ? '置 0' : '置 1'}</KitButton>}
        </div>
        {open && <div className={styles.machineDetail}>
          <dl className={styles.io}>{ports(d).filter(port => port.name).map(port => <div key={port.path}>
            <dt title={port.name}><code>{port.name}</code><small>{port.dir === 'write' ? '输入' : '输出'}</small></dt>
            <dd data-on={frame?.values[keyOf(port.name!)] === true || undefined}>{valueLabel(frame?.values[keyOf(port.name!)])}</dd>
          </div>)}</dl>
          {focusDevice && <KitButton className={plc.button} onClick={() => focusDevice(d.id)}>在 3D 中聚焦</KitButton>}
        </div>}
      </li>
    })}</ul>
    {placed > 0 && <p className={cam.hint}>已放料 {placed} 件</p>}
  </>
}

export function DeviceReadout({ device, status }: { device: Device; status: Pick<RunStatus, 'states' | 'parts' | 'values'> | null }) {
  const state = status?.states[device.id]
  let value = '待运行', position: number | undefined
  if (state?.kind === 'cylinder') { value = state.moving ? (state.dir > 0 ? '伸出中' : '缩回中') : '静止'; position = state.pos }
  if (state?.kind === 'gripper') {
    position = state.pos
    value = state.holding ? '持有 ' + state.holding : state.moving ? '动作中' : state.pos === 1 ? '已闭合' : '已张开'
  }
  if (state?.kind === 'axis') value = state.x.toFixed(2) + ' mm · ' + (state.moving ? '定位中' : state.done ? '定位完成' : '静止')
  if (state?.kind === 'follower') value = valueLabel(state.x) + ' mm · ' + valueLabel(state.v) + ' mm/s · ' +
    (state.synced ? '已同步' : state.engaged ? '已耦合' : '未耦合')
  if (state?.kind === 'signal' || state?.kind === 'sensor') value = state.value ? '1 · 高电平' : '0 · 低电平'
  if (state?.kind === 'conveyor') value = (state.running ? '运转' : '已停止') + ' · ' +
    (state.stock === undefined ? state.parts + ' 件' : '走长 ' + valueLabel(state.travel) + ' mm')
  if (state?.kind === 'doser') value = (state.flowing ? '计量中' : '已关阀') + ' · ' + valueLabel(state.amount)
  if (state?.kind === 'labeler' && device.kind === 'labeler') {
    const empty = device.low && status?.values[keyOf(device.low)] === true && state.left === 0
    value = (state.dispensing ? '出标中 · ' + valueLabel(state.v) + ' mm/s' : '待出标') + ' · ' +
      (device.params.stock === 0 && !empty ? '卷料不限' : '剩余 ' + state.left + ' 张')
  }
  return <div className={styles.deviceReadout}>
    <div className={styles.deviceLine}><strong>{device.name}</strong><small>{deviceNames[device.kind]}</small><b>{value}</b></div>
    {position !== undefined && <div className={styles.position}><div role="meter" aria-label={device.name + '位置'}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(position * 100)}><span style={{ width: (position * 100) + '%' }} /></div>
      <small>{Math.round(position * 100)}%</small></div>}
    {device.kind === 'conveyor' && <div className={styles.belt} role="img" aria-label={device.name + '工件位置'}>
      {device.params.spawn?.mode === 'strip' && <span className={styles.strip}
        style={{ width: (100 * (state?.kind === 'conveyor' ? state.stock ?? 0 : device.params.length) / device.params.length) + '%' }} />}
      {device.params.sensors.map(s => <span className={styles.photoeye} key={s.id} title={s.id + ' · ' + valueLabel(status?.values[keyOf(s.input)])}
        data-on={Boolean(status?.values[keyOf(s.input)]) || undefined} style={{ left: (100 * s.at / device.params.length) + '%' }} />)}
      {status?.parts.map(p => {
        if (!('device' in p.at) || p.at.device !== device.id) return null
        const length = typeof p.attrs?.length === 'number' ? p.attrs.length : undefined
        return <span className={styles.part} key={p.id} title={p.id} data-segment={length !== undefined || undefined}
          style={{ left: (100 * p.at.s / device.params.length) + '%',
            width: Math.min(length === undefined ? 25 : 100, 100 * (length ?? device.params.partLength ?? 50) / device.params.length) + '%' }} />
      })}
    </div>}
  </div>
}

function Waveforms({ sequence, status, wave }: { sequence: Sequence; status: RunStatus | null; wave: IOPoint[] }) {
  const [filter, setFilter] = useState('all')
  const io = sequence.variables.filter(v => v.dir !== 'static' && (filter === 'all' || v.dir === filter))
  const now = status?.t ?? 0, start = Math.max(0, now - 4000), end = Math.max(1000, now)
  const byName = new Map<string, IOPoint[]>()
  for (const p of wave) {
    const list = byName.get(p.name)
    if (list) list.push(p)
    else byName.set(p.name, [p])
  }
  return <div className={styles.waveBody}>
    <div className={styles.waveFilter}><Select label="波形信号范围" value={filter} onChange={setFilter} options={groups} /></div>
    {!io.length ? <p className={cam.hint}>当前范围内没有 IO 变量。</p> : <div className={styles.waveWrap} role="region" tabIndex={0} aria-label="可滚动的 IO 波形">
      <div className={styles.axisTicks}>{[0, .25, .5, .75, 1].map(f => <span key={f}>{seconds(start + f * (end - start))} s</span>)}</div>
      {io.map(v => <WaveRow key={v.name} variable={v} present={status?.values[keyOf(v.name)]} points={byName.get(keyOf(v.name)) ?? []}
        start={start} end={end} />)}
    </div>}
  </div>
}

function WaveRow({ variable: v, present, points, start, end }: { variable: Variable; present: Value | undefined; points: IOPoint[]; start: number; end: number }) {
  const first = points[0]?.previous ?? present ?? 0, numeric = [Number(first), ...points.map(p => Number(p.value))]
  const min = v.type === 'Bool' ? 0 : Math.min(...numeric), max = v.type === 'Bool' ? 1 : Math.max(...numeric)
  const y = (value: Value) => 20 - (Number(value) - min) * 16 / (max - min || 1)
  const x = (time: number) => 1000 * (time - start) / Math.max(1, end - start)
  let path = 'M0 ' + y(first)
  for (const p of points) path += 'H' + x(Math.max(start, p.t)) + 'V' + y(p.value)
  path += 'H1000'
  return <div className={styles.waveRow}>
    <code title={v.name}>{v.name}</code><span>{valueLabel(present)}</span>
    <svg viewBox="0 0 1000 24" preserveAspectRatio="none" role="img" aria-label={v.name + '波形，当前值 ' + valueLabel(present)}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  </div>
}
