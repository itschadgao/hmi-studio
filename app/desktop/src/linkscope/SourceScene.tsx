import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useSignalFeed, Playback } from '../projectVariables/SignalFeed.tsx'
import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { useProjectApi } from '../WorkbenchContext.tsx'
import { KitButton } from '../ui-kit/index.tsx'
import { keyOf, type CameraPose } from '../plc/vsim/kernel/model.ts'
import { createVSimApi, type StoredVSim } from '../plc/vsim/vsimApi.ts'
import type { Selection, CameraCommand } from '../plc/vsim/scene/SceneViewport.tsx'
import { inspectWebGL2 } from '../plc/vsim/scene/webgl.ts'
import scene from '../plc/vsim/scene/Scene.module.css'
import { type useDataSource, type Frame, type Profile } from './source.ts'
import { demoAssignments, drivePlan, driveSample, type Assignment, type Plan } from './sceneSignals.ts'
import DriveTimeline from './DriveTimeline.tsx'
import styles from './SourceScene.module.css'

const Viewport = lazy(() => import('../plc/vsim/scene/SceneViewport.tsx'))
type Props = {config:StoredVSim; workspaceId:string; locked:boolean; openScene():void; onSources?:(()=>void)|undefined}
const format = (v:number|boolean|null|undefined) => v == null ? '—' : typeof v==='boolean' ? v ? '开' : '关' : String(Number(v.toPrecision(6)))
const stamp = new Intl.DateTimeFormat('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3})
const kinds = { position:'位置反馈', command:'命令推演', switch:'开关反馈' }

export default function SourceScene({ config, workspaceId, locked, openScene, onSources }:Props) {
  const feed=useSignalFeed(workspaceId)
  const {source}=feed
  const {active, replay, error} = source.state
  const plan = useMemo(() => active && config.scene.file && drivePlan(config,active),[active,config])
  if (!config.scene.file || !config.scene.bindings.length) return <div className={styles.blank}>
    <strong>先为仿真绑定运动部件</strong>
    <p>在「3D」导入已搭建的场景，选择设备和节点并保存配置。</p>
    <KitButton className="desktop-button" onClick={openScene}>打开 3D</KitButton>
  </div>
  if (!active || !plan) return <div className={styles.blank}>
    <strong>使用项目数据驱动当前场景</strong>
    <p>先在「变量中心」配置共用变量，或在项目的「数据源」连接 LinkScope 或打开已存片段，再回到此处选点。按来源时间显示，不向设备写入。</p>
    {onSources && <KitButton className="desktop-button desktop-primary" onClick={onSources}>管理数据源</KitButton>}
    {error && <p role="alert">{error}</p>}
  </div>
  if (!plan.targets.length) return <div className={styles.blank}>
    <strong>当前场景没有可驱动的节点</strong>
    <p>为气缸杆、夹爪、轴滑台、输送带或开关传感器配置有效绑定。</p>
    <KitButton className="desktop-button" onClick={openScene}>检查场景绑定</KitButton>
  </div>
  return <Drive key={JSON.stringify([workspaceId,plan.prefix,plan.version,active.info.sourceId,active.info.revision,
    active.info.mode,active.signals.map(s => [s.key,s.unit]),replay?.id])}
    feed={feed} source={source} config={config} onSources={onSources} plan={plan} profile={active} locked={locked}/>
}

function Drive({feed, source, config, plan, profile, locked, onSources}:{
  feed: ReturnType<typeof useSignalFeed>
  onSources: Props['onSources']
  source:ReturnType<typeof useDataSource>; config:StoredVSim; plan:Plan; profile:Profile; locked:boolean
}) {
  const {state,actions}=source
  const {busy,replay,status,error}=state
  const [map,setMap]=useState<Assignment>(plan.mapping)
  const [message,setMessage]=useState('')
  const [selection,select]=useState<Selection|null>(null)
  const [command,setCommand]=useState<CameraCommand|null>(null)
  const [ready,setReady]=useState(false)
  const cameraReader=useRef<(()=>CameraPose)|null>(null)
  const api=useProjectApi(createVSimApi)
  const url=api.sceneUrl(config.id,config.sceneInfo?.revision)
  const webgl=useMemo(()=>inspectWebGL2(),[])
  const [frozen,freeze]=useState<Frame[]|null>(null)
  const [cursor,seek]=useState<number|null>(null)
  const live=status==='live'
  const follow=live && !frozen
  const frames=frozen ?? state.frames
  const index=feed.playback?.state.cursor ?? (follow ? frames.length-1 : Math.min(cursor ?? (replay?0:frames.length-1),frames.length-1))
  const view=useMemo(() => {
    if(follow && state.currentFrame && state.currentFrame !== frames.at(-1)) return [...frames.slice(0,-1),state.currentFrame]
    return frames
  },[frames,follow,state.currentFrame])
  const sample=view[index]
  const {frame,drives,comparison}=useMemo(() => driveSample(config,profile,plan,map,view,index),[config,profile,plan,map,view,index])
  const {info}=profile
  const demo=info.mode==='demo'
  const examples=useMemo(()=>demo && info.sourceId==='demo-weigh' ? demoAssignments(plan) : {},[demo,info.sourceId,plan])
  const fresh=Array.from(drives.values()).filter(d=>d.state && !d.held && !d.warning).length
  const changed=Object.keys({...map,...plan.mapping}).some(k=>(map[k]||'')!==(plan.mapping[k]||''))
  const assign=(id:string,key:string)=>{setMap({...map,[id]:key});setMessage('')}
  const focus=(item?:Selection)=>{select(item??null);setCommand(c=>({number:(c?.number??0)+1,...(item?{selection:item}:{})}))}
  async function save() {
    const ok=await (replay ? actions.useReplayBindings : actions.saveBindings)(plan.prefix,map)
    if(ok) setMessage(replay?'仅本次回放生效，原片段未变。':'已保存到此工站。')
  }
  return <section className={styles.page} aria-label="3D 数据驱动">
    <div className={styles.top}>
      {feed.picker}
      <div className={styles.identity}>
        <strong data-live={follow}>{feed.project?'项目变量':demo?'演示源':'采集源'} · {replay?'片段回放':!live?(frames.length?'已断开 · 历史采样':'未接收'):frozen?'已冻结显示':'实时跟随'}</strong>
        <span title={info.sourceId}>{replay?.name ?? info.name} · {info.periodMs} ms · 只读</span>
      </div>
      {sample && <span className={styles.time}>第 {sample.seq} 帧 · {stamp.format(sample.timeMs)}</span>}
      {onSources && <KitButton className="desktop-button" onClick={onSources}>管理数据源</KitButton>}
      {live && <KitButton className="desktop-button" disabled={!frames.length} onClick={()=>{
        if (frozen) {freeze(null);seek(null)} else {freeze(frames);seek(frames.length-1)}
      }}>{frozen?'继续跟随':'冻结显示'}</KitButton>}
    </div>
    {error && <p className={styles.alert} role="alert">{error}</p>}
    {plan.stale && <p className={styles.alert}>装配、设备或可用点位已变化，请重新核对后保存映射。</p>}
    {!frames.length && <p className={styles.alert}>暂无采样。请检查变量来源、重新配对或打开已存片段。</p>}
    <div className={styles.workbench}>
      <div className={styles.left}>
        <div className={scene.viewer}>
          <div className={scene.viewToolbar}>
            <strong>{!drives.size?'待选择驱动信号':fresh+' / '+plan.targets.length+' 台有效'}</strong>
            {!!drives.size && fresh < drives.size && <span className={styles.caution}>部分数据无效 · 请检查映射</span>}
            <KitButton className="desktop-button" disabled={!ready} onClick={()=>focus()}>适合全部</KitButton>
          </div>
          <div className={scene.viewport}>
            {!webgl.available ? <p role="alert" className={scene.viewportMessage}>此窗口无法使用 WebGL 2，仍可检查采样和对照值。</p>
              : <Suspense fallback={<p className={scene.viewportMessage}>正在读取场景…</p>}>
                <Viewport key={url} url={url} info={config.sceneInfo} frame={frame} placements={[]} bindings={config.scene.bindings}
                  devices={config.devices} ground={!!config.scene.spatial?.physics?.floor} camera={config.scene.camera}
                  command={command} selection={selection} problem={null} select={select} focus={focus} cameraReader={cameraReader}
                  ready={setReady} collisions={[]} quality="standard" playing={false}/>
              </Suspense>}
          </div>
        </div>
        {feed.playback ? <Playback {...feed.playback}/> : !follow && frames.length>0 && <DriveTimeline frames={frames} index={index} onIndex={seek}/>}
        <small>按帧查看已绑定的部件。未映射的设备保持初始姿态。离线步序、刚体和故障注入均不参与。</small>
      </div>
      <aside className={styles.right} aria-label="信号映射与对照">
        <div className={styles.actions}>
          <strong>信号映射{changed?' · 未保存':''}</strong>
          <KitButton className="desktop-button" disabled={busy || (!replay && locked) || !(changed || plan.stale)} onClick={()=>void save()}>
            {replay?'用于本次回放':'保存映射'}</KitButton>
        </div>
        {message && <small role="status">{message}</small>}
        {Object.keys(examples).length>0 && <KitButton className="desktop-button" disabled={busy} onClick={()=>{setMap({...map,...examples});setMessage('')}}>填入演示映射</KitButton>}
        {plan.targets.map(({id,device,options})=>{
          const drive=drives.get(device.id)
          return <div className={styles.target} key={id} data-selected={selection && keyOf(selection.device)===keyOf(device.id)}>
            <button type="button" className={styles.device} title="定位到设备" onClick={()=>focus({device:device.id})}>
              <strong>{device.name}</strong><small>{device.id} ↗</small></button>
            <NativeSelect aria-label={device.name+'驱动信号'} disabled={busy} value={map[id]??''} onChange={e=>assign(id,e.target.value)}>
              <option value="">选择驱动信号</option>
              {options.map(o=><option key={o.key} value={o.key}>{feed.project?o.label.replace(o.key+' · ','').replace('实测',''):o.label}</option>)}
            </NativeSelect>
            {!options.length && <small>未找到匹配的点。请在「数据源」核对类型和工程单位。</small>}
            {drive && <div className={styles.result}><span>{kinds[drive.kind]}{drive.held?' · 保持':''}</span>
              <strong>{format(drive.value)} {drive.unit}</strong></div>}
            {drive?.warning && <small className={styles.caution}>{drive.warning}</small>}
          </div>
        })}
        {!!comparison.length && <>
          <strong>反馈对照</strong>
          <small>来源与模型分列。空间传感器按当前几何位置计算，不含延时。仅同一采样时刻作比较。</small>
        </>}
        {comparison.map(({row,model,measured,aligned,delta,missed,quality}) => {
          const status = !map[row.id]?'未选择':quality==='bad'?'坏值':quality==='stale'?'过期':measured===null?'暂无样本'
            :missed?'模型未命中':model===undefined?'待驱动':!aligned?'时刻不同':delta===null?measured===model?'一致':'不一致':'差值 '+format(delta)+' '+row.unit
          return <div key={row.id} className={styles.reference}>
            <label>{row.name} · {row.tag}
              <NativeSelect aria-label={row.tag+'反馈对照'} value={map[row.id]??''} disabled={busy} onChange={e=>assign(row.id,e.target.value)}>
                <option value="">选择{row.unit || '布尔'}反馈</option>
                {row.options.map(s=><option key={s.key} value={s.key}>{s.name}{feed.project?'':' · '+s.key}</option>)}
              </NativeSelect>
            </label>
            <div className={styles.result}><span>来源 {format(measured)} {row.unit}</span><span>模型 {format(model)} {row.unit}</span>
              <b data-warn={status==='不一致'||quality==='bad'||quality==='stale'}>{status}</b></div>
          </div>
        })}
      </aside>
    </div>
  </section>
}
