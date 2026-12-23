import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { useProjectApi } from '../WorkbenchContext.tsx'
import { createVSimApi, type StoredVSim } from '../plc/vsim/vsimApi.ts'
import type { CameraPose } from '../plc/vsim/kernel/model.ts'
import type { CameraCommand, Selection } from '../plc/vsim/scene/SceneViewport.tsx'
import { inspectWebGL2 } from '../plc/vsim/scene/webgl.ts'
import type { Meter, Row, Setup } from './types.ts'
import styles from './Monitor.module.css'

const Viewport = lazy(() => import('../plc/vsim/scene/SceneViewport.tsx'))
const PAGE = 100
const display = (value: number | boolean | undefined) => value === undefined ? '—' : typeof value === 'boolean' ? (value ? '开' : '关') : Number.isFinite(value) ? String(Number(value.toPrecision(7))) : '—'
const ms = (value:number) => Number.isFinite(value) ? value.toFixed(1) : '—'
const clock = (value:number) => Number.isFinite(value) && value > 0 ? new Date(value).toLocaleTimeString('zh-CN', {hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3}) : '—'

export default function Monitor({setup, config, meter, latest, stopped}:{setup:Setup;config:StoredVSim|null;meter:Meter;latest:Row|null;stopped:boolean}) {
  const api = useProjectApi(createVSimApi)
  const webgl = useMemo(() => inspectWebGL2(), [])
  const cameraReader = useRef<(() => CameraPose) | null>(null)
  const [ready, setReady] = useState(false)
  const [selection, select] = useState<Selection | null>(null)
  const [command, setCommand] = useState<CameraCommand | null>(null)
  const [query, setQuery] = useState('')
  const [direction, setDirection] = useState<'all'|'command'|'feedback'>('all')
  const [offset, setOffset] = useState(0)
  const focus = (item?:Selection) => { select(item ?? null); setCommand(c => ({number:(c?.number ?? 0)+1, ...(item ? {selection:item} : {})})) }
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return setup.signals.map((signal,index)=>({signal,index})).filter(({signal}) =>
      (direction === 'all' || signal.direction === direction) && (!needle || [signal.name,signal.port,signal.unit].some(v=>v.toLowerCase().includes(needle))))
  }, [setup.signals, query, direction])
  const visible = filtered.slice(offset, offset + PAGE)
  const scene = config?.scene.file && config.sceneInfo && meter.frame
  const url = config ? api.sceneUrl(config.id, config.sceneInfo?.revision) : ''
  return <section className={styles.monitor} aria-label="现场监视">
    <header className={styles.header}><div><h3>现场监视</h3><span>{stopped ? (latest ? '已停止 · 历史读数冻结' : '已停止 · 暂无读数') : (latest ? '运行中 · 实时读数' : '等待首帧')}</span></div>
      <span>第 {latest?.seq ?? '—'} 帧 · {clock(latest?.timeMs ?? 0)}</span></header>
    <div className={styles.metrics} aria-label="运行指标">
      <div><small>最近延迟</small><strong>{ms(meter.lastMs)} ms</strong></div><div><small>延迟 P95</small><strong>{ms(meter.p95)} ms</strong></div>
      <div><small>最大延迟</small><strong>{ms(meter.maxMs)} ms</strong></div><div><small>最大抖动</small><strong>{ms(meter.jitter)} ms</strong></div>
      <div><small>超周期</small><strong>{meter.overruns}</strong></div><div><small>跳过调度</small><strong>{meter.skipped}</strong></div>
      <div><small>收发总量</small><strong>{meter.bytes.toLocaleString()} B</strong></div><div><small>模型 / 实际用时</small><strong>{(meter.elapsedMs/1000).toFixed(2)} / {(meter.wallMs/1000).toFixed(2)} s</strong></div>
      <div><small>交换拍数 / 往返</small><strong>{meter.ticks} / {meter.cycles}</strong></div>
    </div>
    <div className={styles.workspace} data-scene={!!config}>
      {config && <section className={styles.scene} aria-label="实时模型"><div className={styles.title}><strong>实时模型</strong><button type="button" disabled={!ready || !scene || !webgl.available} onClick={()=>focus()}>适合全部</button></div>
        <div className={styles.viewport}>{!meter.frame ? <p>等待模型帧。</p> : !config.scene.file ? <p>此工站没有 3D 场景，仍可查看端口和测量值。</p> : !config.sceneInfo ? <p>场景信息不可用，仍可查看端口和测量值。</p> : !webgl.available ? <p role="status">此窗口无法使用 WebGL 2，仍可查看端口和测量值。</p> :
          <Suspense fallback={<p>正在读取场景…</p>}><Viewport key={url} url={url} info={config.sceneInfo} frame={meter.frame} placements={[]}
            bindings={config.scene.bindings} devices={config.devices} ground={!!config.scene.spatial?.physics?.floor} camera={config.scene.camera}
            command={command} selection={selection} problem={null} select={select} focus={focus} cameraReader={cameraReader} ready={setReady}
            collisions={meter.frame.collisions??[]} quality="standard" playing={!stopped}/></Suspense>}</div>
        <small>单击选中部件，双击聚焦。停机后保持最后姿态。</small>
        {!!meter.frame?.readings?.length && <div className={styles.readings}><strong>空间测量</strong>{meter.frame.readings.map(r=><div key={r.id}><span>{r.name} · {r.hit || '未命中'}</span><b>{r.hit || r.kind === 'encoder' ? display(r.value) + (r.unit ? ' '+r.unit : '') : '—'}</b></div>)}</div>}
      </section>}
      <section className={styles.ports} aria-label="端口读数"><div className={styles.title}><strong>端口读数</strong><small>{filtered.length} / {setup.signals.length} 点</small></div>
        <div className={styles.filters}><input aria-label="搜索端口" placeholder="搜索名称、端口或单位" value={query} onChange={e=>{setQuery(e.target.value);setOffset(0)}}/>
          <NativeSelect aria-label="筛选方向" value={direction} onChange={e=>{setDirection(e.target.value as typeof direction);setOffset(0)}}><option value="all">全部方向</option><option value="command">命令</option><option value="feedback">反馈</option></NativeSelect></div>
        {(['command','feedback'] as const).map(kind => {const rows=visible.filter(row=>row.signal.direction===kind); return rows.length ? <div key={kind} className={styles.group}><h4>{kind==='command'?'命令 · LinkScope → HMI':'反馈 · HMI → LinkScope'}</h4>{rows.map(({signal,index})=><div className={styles.port} key={signal.id}><span><b>{signal.name}</b>{signal.port!==signal.name&&<small>{signal.port}</small>}</span><strong>{display(latest?.values[index])}{signal.unit && ' '+signal.unit}</strong></div>)}</div> : null})}
        {!filtered.length && <p>没有匹配的端口。</p>}{filtered.length>PAGE && <div className={styles.pagination}><button type="button" disabled={offset===0} onClick={()=>setOffset(n=>Math.max(0,n-PAGE))}>上一页</button><span>{offset+1}–{Math.min(offset+PAGE,filtered.length)} / {filtered.length}</span><button type="button" disabled={offset+PAGE>=filtered.length} onClick={()=>setOffset(n=>n+PAGE)}>下一页</button></div>}
      </section>
    </div>
    <div className={styles.logs}><section><h4>警告</h4>{meter.issues.length ? <ul>{meter.issues.map((item,i)=><li key={i}>{item}</li>)}</ul> : <p>暂无警告</p>}</section><section><h4>事件轨迹</h4>{meter.events.length ? <ol>{meter.events.map((item,i)=><li key={i}>{item}</li>)}</ol> : <p>暂无事件</p>}</section></div>
  </section>
}
