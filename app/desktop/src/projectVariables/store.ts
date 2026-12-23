import type { Row, Setup } from '../closedLoop/types.ts'
import type { Plan, Values } from '../line/types.ts'
import { canShareSource, createShareClient, type Share } from './share.ts'
import { hmiFetch } from '../workbench/api/hmiApi.ts'
import type { Frame, Reading, SourceStore, Profile } from '../linkscope/source.ts'
import {
  capacity, compatible, effectiveSignals, external, feeds, goodValue, includesShareCode, labelFor, matches, publisher, simulate,
  type Clip, type Inventory, type Recording, type Target, type Variable, type VariableLink,
} from './model.ts'

export type View = Inventory & {
  line:Plan|null; lineForced:Record<string,number|boolean>
  share:Share|null; sharing:boolean
  loop:Setup|null
  currentFrame?:Frame|undefined; ready:boolean; busy:boolean; error:string; frames:Frame[]; cursor:number; playing:boolean; rate:number
  clip:Recording|null; history:Clip|null; links:VariableLink[]; issues:Record<string,string>
  feed:Profile|null; online:boolean
  /** The step sequence of the station that is running in this window. */
  station:string
}
const initial=(workspaceId:string):View=>({
  workspaceId,revision:'',loop:null,line:null,lineForced:{},share:null,sharing:false,variables:[],targets:[],routes:{},warnings:[],captures:[],ready:false,busy:false,error:'',
  frames:[],cursor:0,playing:false,rate:1,history:null,clip:null,links:[],issues:{},feed:null,online:false,station:'',
})
const missing=(timeMs:number):Reading=>({timeMs,q:'bad',value:null})
const keyFor=(v:Variable)=>JSON.stringify([v.id,v.source,v.signal,v.unit,v.type,v.min,v.max,v.periodMs,v.targets])
const externalSource=(v:Variable)=>external(v.source)
const byTarget=(targets:Target[])=>new Map(targets.map(t=>[t.id,t]))

// One project owns its bindings, sampling clock, playback cursor and sequence publications.
export function createVariables(workspaceId:string, source:SourceStore, request:typeof hmiFetch=hmiFetch,projectName='') {
  let state=initial(workspaceId)
  const valid=workspaceId===source.workspaceId && /^(local|[a-f0-9]{32})$/.test(workspaceId)
  const listeners=new Set<()=>void>()
  let generation=0, began=Date.now(), seq=0, definition=0, wasLive=false
  let cancel:AbortController|undefined, sampling:ReturnType<typeof setInterval>|undefined
  let unsubscribe:(()=>void)|undefined
  let rawFrames:Frame[]|undefined, lastRaw:Frame|undefined, lastSource='', lastReplay=''
  let catalog=new Map<string,Target>()
  let loopRevision=""
  const outputs=new Map<string,Reading>()
  const manual=new Map<string,Reading>()
  let shared=new Map<string,Reading>()
  let liveValues:Values={}
  let writeLine:((values:Values)=>Promise<boolean>)|null=null
  let playAt=0, playTime=0
  const notify=(next:Partial<View>)=>{state={...state,...next};listeners.forEach(fn=>fn())}
  const rowAt=()=>state.frames[state.cursor]
  const routeFor=(v:Variable,ref:Variable['targets'][number])=>{
    const t=catalog.get(ref.id)
    return t && t.stamp===ref.stamp && compatible(v,t) ? t : undefined
  }
  function expose(next:Partial<View>) {
    state={...state,...next}
    let frame=rowAt()
    const raw=source.snapshot()
    if(frame && !state.share && !state.loop && !state.history && raw.status==='live' && raw.currentFrame){
      const values={...frame.values}
      let dirty=false
      for(const v of state.variables){
        const current=v.source==='linkscope' && v.signal && raw.currentFrame.values[v.signal.key]
        if(current && current.q!=='good' && values[v.id]?.q==='good'){
          values[v.id]=current;dirty=true
        }
      }
      if(dirty)frame={...frame,values}
    }
    const loopLabels=new Map(state.loop?.signals.map(s=>[s.id,(s.direction==='command'?'软 PLC 命令':'仿真反馈')+' · '+s.port]))
    const links:VariableLink[]=[]
    const archived=state.clip && new Map(state.clip.variables.map(v=>[v.id,v]))
    for (const v of state.variables) {
      const point=frame?.values[v.id]
      const old=archived?.get(v.id)
      const unusable=archived && (!old || old.type!==v.type || old.unit!==v.unit)
      for (const ref of v.targets) {
        const target=catalog.get(ref.id)??ref.last
        if(!target)continue
        const invalid=!routeFor(v,ref)
        const quality=invalid || unusable || !point || (state.issues[v.id]&&!shared.has(v.id)) ? 'missing' : point.q
        const label=invalid?'绑定已变化':unusable?'历史定义不符':state.issues[v.id] ||
          (state.history?'回放 · '+state.history.name:shared.has(v.id)?'LinkScope · 双向共享':liveValues[v.id]?'仿真':loopLabels.get(v.id)??labelFor(v))
        links.push({target,variable:v,quality,value:quality==='good'?point!.value:null,label})
      }
    }
    const previous=state.links
    const equal=links.length===previous.length && links.every(({target,variable,value,quality,label},i)=>{
      const old=previous[i]!
      return old.target===target && old.variable===variable && old.value===value && old.quality===quality && old.label===label
    })
    notify({links:equal?previous:links,currentFrame:frame})
  }
  function updateFeed(routes:Record<string,string>) {
    const vars=state.clip?.variables??state.variables
    const raw=source.snapshot()
    const remote=vars.some(v=>externalSource(v))
    const demo=!state.share && !state.clip?.loop && vars.some(v=>externalSource(v) && v.signal?.mode==='demo')
    const feed:Profile|null=vars.length ? {
      info:{sourceId:'project-variables',mode:demo?'demo':'live',revision:String(definition),
        name:state.share?'项目变量 · 双向共享':state.clip?.loop?'隔离闭环片段':demo?'项目变量 · 含演示点':'项目变量',
        periodMs:state.share?100:state.clip?.loop?.periodMs??(remote&&raw.active&&!state.clip?raw.active.info.periodMs:100)},
      signals:vars.map(({id,name,unit,type})=>({key:id,name,unit,type})),bindings:routes,
    }:null
    state={...state,feed}
  }
  function reset() {
    definition++;wasLive=false;seq=0; began=Date.now(); lastRaw=undefined; rawFrames=undefined; lastSource=''; lastReplay=''
    state={...state,history:null,clip:null,frames:[],cursor:0,playing:false,rate:1,issues:{},online:false}
    updateFeed(state.routes)
  }
  function refreshIssues() {
    const raw=source.snapshot()
    const signals=effectiveSignals(raw.active)
    const issues:Record<string,string>={}
    for(const v of state.variables) {
      if(shared.has(v.id)){
        if(state.share?.status==='disconnected'&&shared.get(v.id)?.q==='stale')issues[v.id]='LinkScope 已断开，远端值已过期'
        continue
      }
      if(liveValues[v.id])continue
      if (externalSource(v)) {
        if (!raw.active) issues[v.id]='未选择数据源'
        else if(!matches(v,raw.active,signals)) issues[v.id]='来源或单位已变，需重新选点'
        else if(v.source==='replay' && !raw.replay) issues[v.id]='请打开对应的 LinkScope 片段'
        else if(!raw.replay && raw.status!=='live')issues[v.id]='LinkScope 未接收'
      } else if(v.source==='sequence') {
        if(!v.targets.some(r=>{const t=routeFor(v,r);return !!t&&publisher(t)}))issues[v.id]='逻辑来源需核对'
        else if(!outputs.has(v.id))issues[v.id]='等待逻辑运行'
      } else if(v.source==='station') {
        if(!v.targets.some(r=>{const t=routeFor(v,r);return !!t&&feeds(v.source,t)}))issues[v.id]='工站来源需核对'
        else if(!outputs.has(v.id))issues[v.id]='等待工站运行'
      }
    }
    return issues
  }
  function valueAt(v:Variable,time:number,raw:Frame|undefined,issues:View['issues'],replaying:boolean):Reading {
    const point=shared.get(v.id)??liveValues[v.id]
    if(point&&!replaying)return point
    if(issues[v.id])return missing(time)
    if(external(v.source)) {
      const point=v.signal && raw?.values[v.signal.key]
      if(!point || point.timeMs>time || (point.q==='good'&&!goodValue(v.type,point.value)))return missing(time)
      return point
    }
    if(replaying)return missing(time)
    if(v.source==='sequence'||v.source==='station'){
      const result=outputs.get(v.id)
      return result && result.timeMs<=time ? result : missing(time)
    }
    if(v.source==='manual'&&manual.has(v.id))return manual.get(v.id)!
    const value=v.source==='manual'?v.manual:simulate(v,time-began)
    return goodValue(v.type,value)?{timeMs:time,q:'good',value}:missing(time)
  }
  function sample(timeMs:number,raw:Frame|undefined,issues:View['issues'],replaying=false):Frame {
    const values:Record<string,Reading>={}
    for(const v of state.variables)values[v.id]=valueAt(v,timeMs,raw,issues,replaying)
    return {seq:++seq,timeMs,values}
  }
  function tick(force=false) {
    if(!state.ready || state.clip || state.loop)return
    if(state.share){
      if(force)sampleShared()
      return
    }
    if(!state.variables.length){if(force)expose({});return}
    const raw=source.snapshot()
    const remote=state.variables.some(externalSource)
    const info=remote?raw.active?.info:null
    const signature=JSON.stringify([info?.sourceId,info?.revision,info?.mode,remote&&raw.replay?.id,
      remote && raw.active?.units])
    const linked=remote && raw.status==='live'
    const stopped=wasLive && !linked
    if(lastSource!==signature || (linked&&!wasLive)) {
      reset()
      lastSource=signature
    }
    wasLive=linked
    if(remote && raw.replay) {
      if(lastReplay===raw.replay.id && !force)return
      if(lastReplay===raw.replay.id && rawFrames===raw.frames)return
      lastReplay=raw.replay.id;rawFrames=raw.frames
      const issues=refreshIssues()
      for(const v of state.variables)if(!externalSource(v))issues[v.id]='未包含在 LinkScope 片段'
      seq=0
      // A raw recording contains no historical samples from local oscillators or step logic.
      const frames=raw.frames.map(f=>sample(f.timeMs,f,issues,true))
      updateFeed(state.routes)
      expose({frames,history:raw.replay,issues,cursor:0,playing:false,online:false})
      return
    }
    const local=!!state.line||state.variables.some(v=>!externalSource(v))
    const latest=linked ? raw.currentFrame : undefined
    const now=Date.now()
    const end=state.frames.at(-1)
    if(!force && !local && !linked && end && !stopped)return
    if(!force && linked && raw.frames===rawFrames && latest===lastRaw &&
      (!local || now-(end?.timeMs??began)<Math.max(350,(info?.periodMs??100)*3)))return
    const issues=refreshIssues()
    const batch:Frame[]=[]
    if(linked && raw.frames!==rawFrames) {
      // Local values did not exist before this definition was activated.
      const prev=rawFrames?.at(-1)?.seq??(local ? (raw.frames.at(-1)?.seq??1)-1 : 0)
      if(!rawFrames?.length && raw.frames.length && local && state.frames.length) {
        // If collection took longer than the local warm-up, start a clean mixed window.
        seq=0
        state={...state,frames:[],cursor:0}
      }
      for(let i=raw.frames.length-1;i>=0;i--) {
        const frame=raw.frames[i]!
        if(frame.seq<=prev)break
        batch.push(frame)
      }
      batch.reverse()
      rawFrames=raw.frames
    }
    // LinkScope announces a session before delivering its first snapshot. The
    // connection event is not a sample, even when the project also has local inputs.
    if(linked && !latest && !batch.length && (!local || now-began<350)){
      if(force || !state.online)expose({issues,online:true})
      return
    }
    const changed=lastRaw!==latest
    lastRaw=latest
    const frames=state.frames.slice()
    if(!batch.length) {
      if(!force && linked && !local){if(changed)expose({issues});return}
      if(!local && !linked) {
        expose({online:false,issues});return
      }
      const stamp=Math.max(now,latest?.timeMs??0,(end?.timeMs??0)+1)
      frames.push(sample(stamp,latest,issues))
    } else {
      for(const f of batch) {
        const stamp=Math.max(f.timeMs,(frames.at(-1)?.timeMs??0)+1)
        frames.push(sample(stamp,f,issues))
      }
    }
    if(frames.length>capacity(state.variables.length))frames.splice(0,frames.length-capacity(state.variables.length))
    expose({frames,issues,cursor:frames.length-1,online:local||linked})
  }
  function onSource() {
    if((state.share||state.sharing)&&!canShareSource(source.snapshot().status)){
      void stopShare()
      return
    }
    if(!state.ready || state.clip || !state.variables.some(externalSource))return
    tick()
  }
  function advance() {
    if(state.share){void client.read();return}
    if(!state.history){tick();return}
    if(!state.playing)return
    const now=playAt+(performance.now()-playTime)*state.rate
    let i=state.cursor
    while(i+1<state.frames.length && state.frames[i+1]!.timeMs<=now)i++
    if(i!==state.cursor || i===state.frames.length-1)expose({cursor:i,playing:i<state.frames.length-1})
  }
  function attach() {
    if(!unsubscribe)unsubscribe=source.subscribe(onSource)
    if(!sampling)sampling=setInterval(advance,100)
  }
  function install(data:Inventory) {
    if(data.workspaceId!==workspaceId)throw new Error('变量表属于另一个项目。')
    const changed=JSON.stringify(data.variables.map(keyFor))!==JSON.stringify(state.variables.map(keyFor))
    const revised=state.revision!==data.revision
    const assigned=data.variables.some((v,i)=>v.manual!==state.variables[i]?.manual)
    const newItems=new Map(data.variables.map(v=>[v.id,v]))
    for(const v of state.variables) {
      const item=newItems.get(v.id)
      if(!item||item.source!==v.source||item.type!==v.type||item.unit!==v.unit||item.manual!==v.manual)manual.delete(v.id)
      if(v.source!=='sequence'&&v.source!=='station')continue
      if(!item || keyFor(v)!==keyFor(item))outputs.delete(v.id)
    }
    const refresh=(state.ready && !revised && state.history)
    catalog=byTarget(data.targets)
    state={...state,...data,ready:true}
    if(changed || (revised && state.history)) reset()
    if(!refresh)updateFeed(data.routes)
    if(data.variables.length) {
      attach()
      if(data.variables.some(externalSource))source.ensure()
    }
    if(state.history)expose({})
    else if(changed || assigned || !state.frames.length)tick(true)
    else expose({issues:refreshIssues()})
  }
  async function exchange<T>(suffix:string,body?:unknown):Promise<T> {
    const ac=new AbortController()
    cancel=ac
    let timer:ReturnType<typeof setTimeout>|undefined
    try{
      return await Promise.race([
        request<T>('/plc/project-variables'+suffix+'?workspaceId='+encodeURIComponent(workspaceId),body===undefined?'GET':'POST',body,ac.signal),
        new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>{reject(new Error('请求超时，请刷新核对项目变量。'));ac.abort()},30000)
        }),
      ])
    } finally {clearTimeout(timer);if(cancel===ac)cancel=undefined}
  }
  async function run(task:(current:()=>boolean)=>Promise<void>) {
    if(!valid||state.busy)return false
    const stamp=generation, current=()=>generation===stamp
    notify({busy:true,error:''})
    try{await task(current);return current()}
    catch(e){if(current())notify({error:e instanceof Error?e.message:String(e)});return false}
    finally{if(current())notify({busy:false})}
  }
  const refresh=()=>state.loop||state.line||state.share||state.sharing?Promise.resolve(false):run(async current=>{
    const data=await exchange<Inventory>('')
    if(current())install(data)
  })
  const save=(variables:Variable[],routes:Record<string,string>,revision:string)=>run(async current=>{
    if(state.share||state.sharing)throw new Error('请先停止变量共享，再修改定义或映射。')
    if(state.line)throw new Error('请先停止仿真，再修改变量定义或映射。')
    if(state.loop)throw new Error('请先结束隔离联调，再修改项目变量或映射。')
    if(state.history)throw new Error('请先退出回放再修改项目变量。')
    if(!state.ready || revision!==state.revision)throw new Error('变量表已更新，请重新打开编辑器。')
    const data=await exchange<Inventory>('',{revision,variables,routes})
    if(current())install(data)
  })
  function editRoutes(prefix:string,map:Record<string,string>) {
    const base=Object.entries(state.feed?.bindings??{}).filter(([k])=>!k.startsWith(prefix))
    const next=Object.fromEntries(base)
    for(const [slot,id] of Object.entries(map))if(id)next[prefix+slot]=id
    return next
  }
  function seek(index:number) {
    if(!state.history || !Number.isInteger(index))return
    expose({cursor:Math.max(0,Math.min(state.frames.length-1,index)),playing:false})
  }
  function play(rate=state.rate) {
    if(!state.history || ![.5,1,2].includes(rate) || state.frames.length<2)return
    if(state.cursor===state.frames.length-1)seek(0)
    playAt=rowAt()!.timeMs;playTime=performance.now()
    notify({playing:true,rate})
  }
  function publish(sequenceId:string,values:Readonly<Record<string,number|boolean>>,origin:'sequence'|'station'='sequence') {
    if(!state.ready || state.history || state.loop)return
    let changed=false
    if(origin==='station'&&state.station!==sequenceId)notify({station:sequenceId})
    const writes=new Map<string,Reading>()
    const unshared:Values={}
    for(const v of state.variables) {
      if(v.source!==origin)continue
      for(const ref of v.targets) {
        const t=routeFor(v,ref)
        if(!t || !feeds(origin,t) || t.owner!==sequenceId)continue
        const value=values[t.ref]
        const known=outputs.get(v.id)
        // A running station reports many times a second. The shared copy only needs the changes.
        const same=origin==='station'&&known?.q==='good'&&known.value===value
        const item:Reading=goodValue(v.type,value)?{timeMs:Date.now(),q:'good',value}:missing(Date.now())
        outputs.set(v.id,item)
        if(!same&&shared.has(v.id))writes.set(v.id,item)
        else if(!same&&liveValues[v.id])unshared[v.id]=item
        changed=true
      }
    }
    if(writes.size)void client.write(writes)
    // The sampling clock reads station values. A frame for every report would only crowd the window.
    else if(changed&&(origin==='sequence'||!sampling))tick(true)
    if(Object.keys(unshared).length)void writeLine?.(unshared)
  }
  /** The last values stay readable after a run, marked as such. */
  function endStation() {if(state.station)notify({station:''})}
  function sampleShared(unchanged=false){
    const share=state.share
    if(!share)return
    const frames=state.frames.slice(1-capacity(state.variables.length))
    // The receiving clock orders the plot. A device timestamp must not advance the local timeline.
    const time=Math.max(Date.now(),(frames.at(-1)?.timeMs??0)+1)
    const previous=frames.at(-1)
    if(unchanged&&previous&&shared.size===state.variables.length){
      // Keep the capture clock moving without rebuilding an identical table and its bindings.
      const frame={seq:++seq,timeMs:time,values:previous.values}
      frames.push(frame)
      notify({frames,cursor:frames.length-1,currentFrame:frame})
      return
    }
    const issues=refreshIssues()
    const frame=sample(time,undefined,issues)
    frames.push(frame)
    const online=share.status!=='disconnected'||state.variables.some(v=>frame.values[v.id]?.q==='good')
    expose({frames,issues,cursor:frames.length-1,online})
  }
  function finishShare(error=''){
    if(!state.share){notify({sharing:false,error});return}
    shared.clear()
    state={...state,share:null,sharing:false,error}
    reset()
    tick(true)
  }
  const client=createShareClient(workspaceId,request,(share,points)=>{
    const started=!state.share
    const unchanged=shared===points&&state.share?.status===share.status
    shared=points
    state={...state,share,sharing:false}
    if(started)reset()
    if(!unchanged)for(const v of state.variables){
      const p=points.get(v.id)
      if(v.source==='manual'&&p)manual.set(v.id,p)
    }
    sampleShared(unchanged)
  },finishShare)
  async function startShare(ids:string[]) {
    if(!valid||state.share||state.sharing||state.busy||state.loop||state.history||!state.ready)return false
    const raw=source.snapshot()
    if(!canShareSource(raw.status)||raw.replay||raw.busy||raw.candidate){
      notify({error:'请先退出回放或结束原始数据源的只读接收。'});return false
    }
    const selected=new Set(ids)
    const items=state.variables.filter(v=>selected.has(v.id))
    if(!items.length||items.length!==ids.length){
      notify({error:'请至少选中一个有效的项目变量。'});return false
    }
    notify({sharing:true,error:''})
    const name=(projectName.trim()||'本机项目').slice(0,120)
    return client.start(name,state.revision,items,state.currentFrame?.values??{})
  }
  async function stopShare() {
    if(state.sharing&&state.share)return false
    if(!state.share&&!state.sharing)return true
    const stamp=generation
    notify({sharing:true})
    const stopped=await client.stop()
    if(stamp!==generation)return false
    finishShare(stopped?'':'未收到停止确认，请在 LinkScope 核对连接。')
    return stopped
  }
  async function assign(id:string,value:number|boolean) {
    if(!valid||!state.ready||state.sharing||state.history||state.busy||state.loop)return false
    const item=state.variables.find(v=>v.id===id)
    if(!item||!goodValue(item.type,value))return false
    const point:Reading={q:'good',value,timeMs:Date.now()}
    if(shared.has(id))return client.write(new Map([[id,point]]))
    if(liveValues[id]&&writeLine)return writeLine({[id]:point})
    if(item.source!=='manual')return false
    manual.set(id,point)
    tick(true)
    return true
  }
  function beginLine(line:Plan,write:(values:Values)=>Promise<boolean>){
    if(state.line||state.loop||state.history||!state.ready||state.busy||state.sharing)throw Error('项目变量尚未就绪。')
    writeLine=write
    notify({line,error:''})
  }
  function acceptLine(values:Values,immediate=false,forces:View['lineForced']={}){
    if(!state.line)return
    const first=!Object.keys(liveValues).length
    state={...state,lineForced:forces}
    liveValues=values
    if(first||immediate)tick(true)
  }
  function endLine(){
    if(!state.line)return
    // Retire the model overlay without mutating the client's last validated snapshot.
    if(state.share)shared=new Map(shared)
    const lost=new Set(state.line.stations.flatMap(s=>s.signals.filter(p=>p.direction==='feedback').map(p=>p.id)))
    for(const v of state.variables){
      const p=liveValues[v.id]
      if(!p)continue
      const value:Reading=lost.has(v.id)?{q:'stale',timeMs:Date.now(),value:null}:p
      if(shared.has(v.id))shared.set(v.id,value)
      if(v.source==='manual')manual.set(v.id,value)
    }
    liveValues={};writeLine=null;state={...state,line:null,lineForced:{}}
    tick(true)
  }
  // A session replaces the runtime values only. No project definition or source is overwritten.
  function beginLoop(setup:Setup,revision="") {
    if(state.history||state.line||state.busy||state.share||state.sharing||state.loop||!state.ready)throw new Error('项目变量尚未就绪。')
    reset()
    loopRevision=revision
    const feed=state.feed!
    const issues=Object.fromEntries(setup.signals.map(s=>[s.id,'等待隔离联调']))
    expose({loop:setup,issues,error:'',feed:{...feed,info:{...feed.info,name:'LinkScope · 隔离闭环',mode:'live',periodMs:setup.periodMs}}})
  }
  function acceptLoop(rows:Row[],gap:boolean) {
    if(!state.loop||!rows.length)return
    const {signals}=state.loop
    const localIssues=refreshIssues()
    const frames=gap?[]:state.frames.slice()
    const members=new Set(signals.map(s=>s.id))
    for(const s of signals)delete localIssues[s.id]
    const limit=capacity(state.variables.length)
    let prev:Pick<Row,'seq'|'timeMs'>|undefined=frames.at(-1)
    for(const [index,row] of rows.entries()) {
      if(prev && (row.seq!==prev.seq+1||row.timeMs<=prev.timeMs))throw new Error('闭环监视帧顺序异常。')
      if(row.values.length!==signals.length)throw new Error('联调变量个数不匹配。')
      prev=row
      // Validate the entire backlog, but only expand the visible window into readings.
      if(index<rows.length-limit) {
        if(signals.some((s,i)=>!goodValue(s.type,row.values[i])))throw new Error('联调点类型不一致。')
        continue
      }
      const values:Record<string,Reading>={}
      for(const v of state.variables)if(!members.has(v.id))values[v.id]=valueAt(v,row.timeMs,undefined,localIssues,false)
      signals.forEach((s,i)=>{
        const value=row.values[i]
        if(!goodValue(s.type,value))throw new Error('联调点类型不一致。')
        values[s.id]={timeMs:row.timeMs,value,q:'good'}
      })
      frames.push({seq:row.seq,timeMs:row.timeMs,values})
    }
    const kept=frames.slice(-limit)
    expose({frames:kept,cursor:kept.length-1,online:true,issues:localIssues})
  }
  function haltLoop() {
    if(!state.loop)return
    const issues={...state.issues}
    for(const s of state.loop.signals)issues[s.id]='闭环已停止'
    expose({issues,online:false})
  }
  function endLoop() {
    if(!state.loop)return
    state={...state,loop:null}
    reset();tick(true)
  }
  const actions={
    beginLine,acceptLine,endLine,
    startShare,stopShare,assign,pairLinkScope:()=>client.pair(),
    beginLoop,acceptLoop,haltLoop,endLoop,
    refresh,save,publish,endStation,seek,play,pause:()=>notify({playing:false}),
    speed(rate:number){if([.5,1,2].includes(rate))state.playing?play(rate):notify({rate})},
    saveBindings(prefix:string,map:Record<string,string>) {
      return save(state.variables,editRoutes(prefix,map),state.revision)
    },
    useReplayBindings(prefix:string,map:Record<string,string>){
      if(!state.history || !state.feed)return Promise.resolve(false)
      notify({feed:{...state.feed,bindings:editRoutes(prefix,map)}})
      return Promise.resolve(true)
    },
    record(name:string) {
      return run(async current=>{
        if(includesShareCode(name))throw new Error('片段名称不能包含临时连接码。')
        if(!state.ready || !state.frames.length || state.history)throw new Error('没有可留存的当前采样。')
        const summary=await exchange<Clip>('/captures',{revision:state.revision,name:name.trim(),frames:state.frames,...(state.loop && loopRevision ? {loopRevision}:{})})
        if(current())notify({captures:[summary,...state.captures]})
      })
    },
    open(id:string) {
      return run(async current=>{
        if(!/^[a-f0-9]{12}$/.test(id))throw new Error('片段编号无效。')
        if(state.line)throw new Error('请先停止仿真，再打开历史片段。')
        if(state.sharing)throw new Error('请等待共享操作完成。')
        if(state.share&&!(await stopShare()))throw new Error('共享尚未正常结束，请确认后重试。')
        if(!current())return
        const clip=await exchange<Recording>('/captures/'+id)
        if(!current())return
        if(clip.workspaceId!==workspaceId || clip.summary.id!==id)throw new Error('片段与项目不符。')
        if(source.snapshot().status==='live' || source.snapshot().replay)throw new Error('请先断开 LinkScope 或退出原始片段回放。')
        reset()
        state={...state,clip,history:clip.summary,frames:clip.frames}
        attach();updateFeed(clip.routes);expose({})
      })
    },
    async leave() {
      if(state.busy||state.share||state.sharing)return false
      if(!state.clip && source.snapshot().replay) return source.actions.exitReplay()
      reset(); tick(true);return true
    },
  }
  return {workspaceId,actions,snapshot:()=>state,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},
    ensure:()=>{if(valid && !state.ready && !state.busy)void refresh()},
    dispose:()=>{
      liveValues={};writeLine=null
      void client.stop();manual.clear();shared.clear()
      generation++;cancel?.abort();clearInterval(sampling);sampling=undefined;unsubscribe?.();unsubscribe=undefined
      outputs.clear();catalog.clear();state=initial(workspaceId);reset()
    },
  }
}
export type VariableStore=ReturnType<typeof createVariables>
