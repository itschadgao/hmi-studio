import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { hmiFetch } from '../workbench/api/hmiApi.ts'

export type Signal = { key:string; type:'bool'|'int'|'real'; unit:string; name:string }
export type SourceInfo = { sourceId:string; revision:string; periodMs:number; name:string; mode:'demo'|'live' }
export type Profile = { units?:Record<string,string>; info:SourceInfo; signals:Signal[]; bindings:Record<string,string> }
export type Reading = { timeMs:number; q:'good'|'bad'|'stale'; value:number|boolean|null }
export type Frame = { seq:number; timeMs:number; values:Record<string,Reading> }
export type CaptureSummary = { id:string; name:string; count:number; startMs:number; endMs:number; sourceId:string; revision:string; mode:'demo'|'live' }
type Directory = Pick<Profile,'info'|'signals'>
type Opened = Directory & { workspaceId:string; handle:string }
type Inventory = { warnings?:string[]; workspaceId:string; profile:Profile|null; revision:string; captures:CaptureSummary[] }
type Capture = { workspaceId:string; summary:CaptureSummary; profile:Profile; frames:Frame[] }
type Batch = { workspaceId:string; handle:string; frames:Frame[] }
export type SourceState = {
  workspaceId:string; status:'idle'|'connecting'|'selecting'|'live'|'offline'|'replay'
  warnings?:string[]; busy:boolean; error:string; profile:Profile|null; candidate:Directory|null; captures:CaptureSummary[]
  replay:CaptureSummary|null; active:Profile|null; frames:Frame[]; currentFrame?:Frame|undefined; receivedAt:number|null; capacity:number
}
const capacityFor=(size:number)=>Math.min(4096,Math.floor(10_000_000/(96+size*190)))
const message=(e:unknown)=>(e instanceof Error?e.message:String(e)).replace(/LS2-[a-f0-9]{32}/gi,'连接码')
class RequestTimeout extends Error {}
export function sameSource(a:SourceInfo,b:SourceInfo) {
  return a.sourceId===b.sourceId && a.revision===b.revision && a.mode===b.mode
}
const init=(workspaceId:string):SourceState=>({
  workspaceId,status:'idle',busy:false,error:'',profile:null,candidate:null,captures:[],
  replay:null,active:null,frames:[],receivedAt:null,capacity:4096,
})
export const expiryMs=(periodMs:number)=>Math.max(2500,periodMs*4)
export function freshFrame(frame:Frame, period:number, at=frame.timeMs):Frame {
  let values=frame.values
  for(const [key,point] of Object.entries(frame.values)) {
    if(point.q==='good' && at-point.timeMs>expiryMs(period)) {
      if(values===frame.values)values={...values}
      values[key]={timeMs:point.timeMs,q:'stale',value:null}
    }
  }
  return values===frame.values?frame:{...frame,values}
}

// A store lives for one selected project, not for one tab. Only this owner advances the pipe cursor.
export function createSource(workspaceId:string, request:typeof hmiFetch=hmiFetch) {
  const listeners=new Set<()=>void>()
  const valid=/^(local|[0-9a-f]{32})$/.test(workspaceId)
  let state=init(workspaceId)
  let revision='', generation=0, handle='', polling=0
  let timer:ReturnType<typeof setTimeout>|undefined
  const originals=new WeakMap<Frame,Frame>()
  let lastResponse=0
  let scoped=new AbortController()
  const url=(action:string)=>'/plc/linkscope/'+action+'?workspaceId='+encodeURIComponent(workspaceId)
  function update(change:Partial<SourceState>) {
    state={...state,...change}
    if(change.frames && !change.currentFrame) state.currentFrame=undefined
    if(!state.replay)state.active=state.profile
    listeners.forEach(notify=>notify())
  }
  // Bound the entire HTTP operation, including when a fetch implementation ignores abort.
  // Pairing remains un-aborted so a late successful reply can release its new handle.
  function bounded<T>(action:string, method:string, body:unknown, timeout:number,
    options:{ independent?:boolean; late?:(reply:T)=>void } = {}):Promise<T> {
    const lifetime=options.independent ? undefined : scoped.signal
    const controller=new AbortController()
    let finished=false, watchdog:ReturnType<typeof setTimeout>
    return new Promise<T>((resolve,reject)=>{
      const fail=(error:Error)=>{
        if(finished)return
        finished=true
        clearTimeout(watchdog)
        lifetime?.removeEventListener('abort',onAbort)
        controller.abort()
        reject(error)
      }
      const onAbort=()=>fail(new Error('项目已切换，请重新操作。'))
      if(lifetime?.aborted){onAbort();return}
      lifetime?.addEventListener('abort',onAbort,{once:true})
      watchdog=setTimeout(()=>fail(new RequestTimeout(action==='captures' || action==='profile' && method==='POST'
        ? '请求超时，保存结果未确认，请刷新后核对。' : 'LinkScope 请求超时，请重试。')),timeout)
      const signal=options.late ? undefined : controller.signal
      let operation:Promise<T>
      try { operation=request<T>(url(action),method,body,signal) }
      catch(error){ fail(error instanceof Error ? error : new Error(String(error))); return }
      operation.then(reply=>{
        if(finished){ options.late?.(reply); return }
        finished=true
        clearTimeout(watchdog)
        lifetime?.removeEventListener('abort',onAbort)
        resolve(reply)
      },error=>{
        if(finished)return
        finished=true
        clearTimeout(watchdog)
        lifetime?.removeEventListener('abort',onAbort)
        reject(error)
      })
    })
  }
  const readPipe=(keys:string[])=>bounded<Batch>('pipe/read','POST',{handle,keys,limit:32},5000)
  function owned(reply:{workspaceId:string}) {
    if(reply.workspaceId!==workspaceId)throw new Error('数据源与项目不匹配，已停止。')
  }
  function release(id:string) {
    if(!id)return Promise.resolve()
    return bounded('pipe/close','POST',{handle:id},5000,{independent:true}).then(()=>{},()=>{})
  }
  function stop() {
    ++polling
    clearTimeout(timer)
    const id=handle
    handle=''
    return release(id)
  }
  async function run(task:(current:()=>boolean)=>Promise<void>) {
    if(!valid||state.busy)return false
    const stamp=generation
    const current=()=>stamp===generation
    update({busy:true,error:''})
    try {await task(current);return current()}
    catch(e) {
      if(current()) update({error:message(e),...(state.status==='connecting'?{status:state.frames.length?'offline':'idle'}:{})})
      return false
    } finally { if(current()) update({busy:false}) }
  }
  function applyInventory(data:Inventory) {
    owned(data)
    if(revision!==data.revision&&revision&&state.status==='live') {
      void stop()
      update({status:'offline',frames:[],receivedAt:null,error:'项目数据源已在其他窗口修改，请重新配对。'})
    }
    revision=data.revision
    update({profile:data.profile,captures:data.captures,warnings:data.warnings??[]})
  }
  function refresh() {
    return run(async current=>{
      const data=await bounded<Inventory>('profile','GET',undefined,10000)
      if(!current())return
      if(revision&&revision!==data.revision&&state.status==='offline')update({frames:[],receivedAt:null})
      applyInventory(data)
    })
  }
  async function save(profile:Profile|null,current:()=>boolean) {
    let data:Inventory
    try { data=await bounded<Inventory>('profile','POST',{revision,profile},10000) }
    catch(error) {
      if(current() && error instanceof RequestTimeout) {
        revision=''
        if(state.status==='live') { void stop(); update({status:'offline',frames:[],receivedAt:null}) }
      }
      throw error
    }
    if(current()) {
      owned(data)
      revision=data.revision
      applyInventory(data)
    }
  }
  function failLive(error:string) {
    void stop()
    update({status:'offline',error})
  }
  function begin(profile:Profile, first:Batch) {
    const {periodMs}=profile.info
    const keys=profile.signals.map(s=>s.key)
    const cycle=++polling
    const delay=Math.max(100,Math.min(500,periodMs))
    lastResponse=Date.now()
    async function poll(initial?:Batch) {
      if(!handle||cycle!==polling)return
      try {
        const data=initial??await readPipe(keys)
        if(cycle!==polling)return
        owned(data)
        if(data.handle!==handle)throw new Error('共享会话已改变，请重新配对。')
        const now=Date.now()
        const last=data.frames.at(-1)
        if(last){
          if(last.timeMs>now+expiryMs(periodMs)) throw new Error('数据源时钟超前，请检查时间设置。')
          lastResponse=now
          const chunks=data.frames.map(f=>{
            const view=freshFrame(f,periodMs)
            if(view!==f) originals.set(view,f)
            return view
          })
          const frames=state.frames.concat(chunks).slice(-state.capacity)
          const latest=frames.at(-1)!
          // Expiry at display time must never rewrite the historical sample.
          update({frames,currentFrame:freshFrame(latest,periodMs,now),receivedAt:now})
        } else {
          const latest=state.currentFrame
          if(latest){
            const fresh=freshFrame(latest,periodMs,now)
            if(fresh!==latest) update({currentFrame:fresh})
          }
          if(now-lastResponse>Math.max(10000,periodMs*5))throw new Error('长时间未收到新帧，已冻结数据。请检查 LinkScope 共享后重新配对。')
        }
        if(cycle===polling)timer=setTimeout(poll,data.frames.length===32?0:delay)
      }catch(e){if(cycle===polling)failLive(message(e))}
    }
    void poll(first)
  }
  const actions={
    refresh,
    connect(code:string) {
      if(!['idle','offline'].includes(state.status))return Promise.resolve(false)
      return run(async current=>{
        code=code.trim()
        if(!/^LS2-[a-f0-9]{32}$/.test(code))throw new Error('请粘贴 LinkScope 生成的 LS2 配对码。')
        if(!revision)throw new Error('项目资料尚未就绪，请先刷新。')
        update({status:'connecting'})
        // A late handshake still needs to release its own handle after a project switch.
        const reply=await bounded<Opened>('pipe/connect','POST',{code},10000,
          {late:reply=>{void release(reply.handle)}})
        if(!current()||reply.workspaceId!==workspaceId) {
          await release(reply.handle)
          if(current())owned(reply)
          return
        }
        handle=reply.handle
        const {info,signals}=reply
        update({candidate:{info,signals},status:'selecting'})
      })
    },
    start(keys:string[]) {
      return run(async current=>{
        const {candidate,profile}=state
        if(!candidate||!handle||state.status!=='selecting')throw new Error('请先连接 LinkScope。')
        const signals=candidate.signals.filter(s=>keys.includes(s.key))
        if(!keys.length||keys.length>64||signals.length!==keys.length)throw new Error('请选择目录中 1 至 64 个不同的信号。')
        const bindings=profile&&sameSource(profile.info,candidate.info)
          ? Object.fromEntries(Object.entries(profile.bindings).filter(([,key])=>signals.some(s=>s.key===key
            &&profile.signals.some(p=>p.key===key&&p.type===s.type&&p.unit===s.unit)))) : {}
        const units=profile&&sameSource(profile.info,candidate.info)
          ? Object.fromEntries(Object.entries(profile.units??{}).filter(([key])=>signals.some(s=>s.key===key
            && !s.unit.trim() && s.type!=='bool' && profile.signals.some(p=>p.key===key && p.type===s.type && !p.unit.trim())))) : {}
        const next={info:candidate.info,signals,bindings,...(Object.keys(units).length ? {units}:{})}
        // Check that a shared task is still available after selecting its catalog.
        let first:Batch
        try{
          first=await readPipe(keys)
          if(!current())return
          owned(first)
          if(first.handle!==handle)throw new Error('配对会话已失效，请重新连接。')
          await save(next,current)
        }catch(e){
          if(current()){
            void stop()
            update({candidate:null,status:state.frames.length?'offline':'idle'})
          }
          throw e
        }
        if(!current())return
        update({candidate:null,status:'live',frames:[],receivedAt:null,capacity:capacityFor(keys.length)})
        begin(next,first)
      })
    },
    async disconnect() {
      if(state.replay||state.busy)return false
      void stop()
      update({candidate:null,status:state.frames.length?'offline':'idle',error:''})
      return true
    },
    forget() {
      return run(async current=>{
        if(handle||state.replay)throw new Error('请先断开连接或退出回放。')
        await save(null,current)
        if(current())update({frames:[],receivedAt:null,status:'idle'})
      })
    },
    record(name:string) {
      return run(async current=>{
        const {frames,profile,replay}=state
        if(!profile||!frames.length||replay)throw new Error('没有可留存的采样。')
        const summary=await bounded<CaptureSummary>('captures','POST',{revision,name:name.trim(),frames:frames.map(f=>originals.get(f)??f)},30000)
        if(current())update({captures:[summary,...state.captures]})
      })
    },
    openCapture(id:string) {
      return run(async current=>{
        if(!/^[0-9a-f]{12}$/.test(id))throw new Error('采样编号无效。')
        const data=await bounded<Capture>('captures/'+id,'GET',undefined,30000)
        if(!current())return
        owned(data)
        if(data.summary.id!==id)throw new Error('采样与所选记录不符。')
        void stop()
        update({status:'replay',candidate:null,replay:data.summary,active:data.profile,frames:data.frames.map(f=>freshFrame(f,data.profile.info.periodMs)),receivedAt:null})
      })
    },
    exitReplay(){
      return run(async()=>{if(state.replay)update({status:'idle',replay:null,frames:[],receivedAt:null})})
    },
    setUnit(key:string,unit:string){
      return run(async current=>{
        const p=state.active
        const signal=p?.signals.find(s=>s.key===key)
        unit=unit.trim()
        if(!p||!signal||signal.type==='bool'||signal.unit.trim()||unit.length>24||/[\u0000-\u001f\u007f]/.test(unit))
          throw new Error('仅能为未注明单位的数值点补录工程单位。')
        const units:Record<string,string>=Object.assign(Object.create(null),p.units)
        if(unit)units[key]=unit
        else delete units[key]
        const bindings=Object.fromEntries(Object.entries(p.bindings).filter(([,target])=>target!==key))
        const next={...p,units,bindings}
        if(state.replay)update({active:next})
        else await save(next,current)
      })
    },
    useReplayBindings(prefix:string,mappings:Record<string,string>){
      return run(async()=>{
        const profile=state.active
        if(!profile||!state.replay||!prefix.endsWith(':'))throw new Error('当前没有可用的回放。')
        const bindings=Object.fromEntries(Object.entries(profile.bindings).filter(([key])=>!key.startsWith(prefix)))
        for(const [channel,key] of Object.entries(mappings)){
          if(key&&!profile.signals.some(signal=>signal.key===key))throw new Error('回放中没有所选信号。')
          if(key)bindings[prefix+channel]=key
        }
        update({active:{...profile,bindings}})
      })
    },
    saveBindings(prefix:string,mappings:Record<string,string>){
      return run(async current=>{
        const profile=state.profile
        if(!profile||state.replay)throw new Error('只能修改本项目当前数据源的映射。')
        if(!prefix.endsWith(':'))throw new Error('缺少映射范围。')
        const bindings=Object.fromEntries(Object.entries(profile.bindings).filter(([key])=>!key.startsWith(prefix)))
        for(const [channel,key] of Object.entries(mappings)){
          if(key)bindings[prefix+channel]=key
        }
        await save({...profile,bindings},current)
      })
    },
  }
  return {
    workspaceId,actions,
    snapshot:()=>state,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},
    ensure:()=>{if(valid&&!revision&&!state.busy)void refresh()},
    dispose:()=>{
      generation++
      scoped.abort()
      scoped=new AbortController()
      void stop()
      revision=''
      state=init(workspaceId)
    },
  }
}

export type SourceStore=ReturnType<typeof createSource>
export const SourceContext=createContext<SourceStore|null>(null)
export function useDataSource(workspaceId:string) {
  const current=useContext(SourceContext)
  const store=useMemo(()=>current?.workspaceId===workspaceId ? current : createSource('unassigned'),[workspaceId,current])
  useEffect(()=>{store.ensure()},[store])
  const state=useSyncExternalStore(store.subscribe,store.snapshot)
  const active=useMemo(()=> {
    const p=state.active
    if(!p || !p.units || !Object.keys(p.units).length)return p
    return {...p,signals:p.signals.map(s=>!s.unit.trim() && Object.hasOwn(p.units!,s.key)
      ? {...s,unit:p.units![s.key]!} : s)}
  },[state.active])
  return {state:active===state.active ? state : {...state,active},actions:store.actions}
}
