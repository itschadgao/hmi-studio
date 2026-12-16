import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useSignalFeed } from '../projectVariables/SignalFeed.tsx'
import { useMemo, useState } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import { usePlcLicence } from '../plc/PlcModule.tsx'
import { type Profile, type Frame, type useDataSource } from './source.ts'
import SignalPlot from './SignalPlot.tsx'
import { analyzeSignals } from './analysis.ts'
import styles from './SignalAnalysis.module.css'

const modes = { scope: '示波器', pid: 'PID 分析', motion: '运动分析' }
type Mode = keyof typeof modes
const fields: Record<Mode, [string,string,string][]> = {
  scope: [['a','通道 A','FeedBox'],['b','通道 B','PositionMm'],['c','通道 C','WeightKg'],['d','通道 D','Seen']],
  pid: [['sp','设定值','Setpoint'],['pv','过程值','ProcessValue'],['out','输出','Output']],
  motion: [['target','目标位置','TargetMm'],['position','实际位置','PositionMm'],['speed','速度','Speed']],
}
function initialKeys(profile: Profile, mode: Mode) {
  const prefix = mode + ':'
  const suggest = profile.info.mode === 'demo' && !Object.keys(profile.bindings).some(key => key.startsWith(prefix))
  return Object.fromEntries(fields[mode].map(([slot,,example]) => [slot, profile.bindings[prefix + slot]
    ?? (suggest && profile.signals.some(s => s.key === example) ? example : '')]))
}

export default function SignalAnalysis({ workspaceId, initial = 'scope' }: { workspaceId:string; initial?: Mode }) {
  const feed=useSignalFeed(workspaceId)
  const {source}=feed
  const { active, replay, error } = source.state
  if (!active) return <div className={styles.blank}>
    <strong>从项目数据源选择信号</strong>
    <p>在「变量中心」配置项目变量，或在「数据源」中连接 LinkScope、打开已存片段，再查看示波图、PID 偏差和运动跟随误差。</p>
    {error && <p role="alert">{error}</p>}
  </div>
  return <Analysis key={JSON.stringify([workspaceId,active.info.sourceId,active.info.revision,active.info.mode,replay?.id,
    active.signals.map(s => s.key)])} feed={feed} source={source} profile={active} initial={initial}/>
}

function Analysis({ feed, source, profile, initial }: { feed:ReturnType<typeof useSignalFeed>; source: ReturnType<typeof useDataSource>; profile: Profile; initial: Mode }) {
  const { state, actions } = source
  const { status, replay, busy, error } = state
  const locked = usePlcLicence()
  const [mode,setMode] = useState(initial)
  const [drafts,setDrafts] = useState<Partial<Record<Mode, Record<string,string>>>>({})
  const [saved,setSaved] = useState('')
  const [frozen,setFrozen] = useState<readonly Frame[] | null>(null)
  const defaults = useMemo(() => initialKeys(profile, mode), [profile, mode])
  const map = drafts[mode] ?? defaults
  const frames = frozen ?? state.frames
  const { signals, info } = profile
  const selected = useMemo(() => Array.from(new Set(Object.values(map))).flatMap(key => signals.filter(s => s.key === key)), [signals,map])
  const { metrics,warnings } = useMemo(() => analyzeSignals(frames,signals,info.periodMs,mode,map),[frames,info.periodMs,map,mode,signals])
  const options = useMemo(() => signals.filter(s => mode === 'scope' || s.type !== 'bool'),[signals,mode])
  const live = status === 'live'
  const identity = replay ? '回放 · ' + replay.name : live ? (feed.project?'跟随中':'接收中') : frames.length ? '已断开 · 保留历史采样' : '等待采样'
  async function save() {
    const ok = await (replay ? actions.useReplayBindings : actions.saveBindings)(mode + ':',map)
    if (ok) setSaved(replay ? '映射仅用于本次回放' : '已保存至本项目')
  }
  return <div className={styles.page}>
    <div className={styles.line}>
      <div className={styles.modes} role="group" aria-label="分析方式">
        {(Object.keys(modes) as Mode[]).map(key => <button key={key} type="button" aria-pressed={mode === key}
          onClick={() => {setMode(key);setSaved('')}}>{modes[key]}</button>)}
      </div>
      {feed.picker}
      <div className={styles.identity}>
        <span data-live={live && !frozen}>{feed.project ? '项目变量' : info.mode === 'demo' ? '演示源' : '采集源'} · {frozen ? '显示已冻结 · ' : ''}{identity}</span>
        <small title={info.sourceId}>{info.name} · {info.periodMs} ms · {frames.length} 帧</small>
      </div>
      {(live || frozen) && <KitButton className="desktop-button" disabled={!frames.length}
        onClick={() => setFrozen(frozen ? null : state.frames)}>{frozen ? '继续跟随' : '冻结显示'}</KitButton>}
    </div>
    <div className={styles.fields}>
      {fields[mode].map(([slot,label]) => <label key={slot}>{label}
        <NativeSelect aria-label={label} value={map[slot] ?? ''} disabled={busy} onChange={e => {
          setSaved('');setDrafts({...drafts,[mode]:{...map,[slot]:e.target.value}})
        }}>
          <option value="">未选择</option>
          {options.map(s => <option key={s.key} value={s.key}>{s.name}{s.unit ? ' (' + s.unit + ')' : ''}{feed.project?'':' · '+s.key}</option>)}
        </NativeSelect></label>)}
      <KitButton className="desktop-button" disabled={busy || (!replay && !!locked)} onClick={() => void save()}>
        {replay ? '用于本次回放' : '保存映射'}</KitButton>
    </div>
    {saved && <small role="status">{saved}</small>}
    {error && <p role="alert" className={styles.note}>{error}</p>}
    {!frames.length && <p className={styles.note}>请核对变量来源或在「数据源」重新配对、打开已存片段。</p>}
    {frames.length > 0 && selected.length > 0 && <SignalPlot frames={frames} signals={selected} periodMs={info.periodMs}/>}
    {warnings.length > 0 && !!frames.length && <ul className={styles.note}>{warnings.map((line,i) => <li key={i}>{line}</li>)}</ul>}
    {metrics.length > 0 && !!frames.length && <>
      <div className={styles.line}><strong>窗口统计</strong><small>按全部 {frames.length} 帧计算 · 缩放仅改变曲线视野</small></div>
      <dl className={styles.metrics}>{metrics.map(({ label, value, unit, hint },i) =>
        <div key={i} title={hint}><dt>{label}</dt><dd title={value === null ? undefined : String(value)}>
          {value === null ? '—' : String(Number(value.toPrecision(6)))} <small>{unit}</small></dd></div>)}</dl>
    </>}
  </div>
}
