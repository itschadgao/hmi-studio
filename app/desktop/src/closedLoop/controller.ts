import {createContext, useContext, useSyncExternalStore} from 'react'
import {hmiFetch} from '../workbench/api/hmiApi.ts'
import type {VariableStore} from '../projectVariables/store.ts'
import type {SourceStore} from '../linkscope/source.ts'
import {apiPath, type Batch, type Meter, type Model, type Row, type Setup, type Ticket} from './types.ts'

export type Phase='idle'|'pairing'|'published'|'starting'|'running'|'stopping'|'halted'
export type Session={
  phase:Phase;setup:Setup|null;model:Model|null;faultId:string;name:string;ready:boolean;mapping:string
  meter:Meter|null;latest:Row|null;error:string;gaps:number;busy:boolean
}
const blank=():Session=>({phase:'idle',setup:null,model:null,faultId:'',name:'',ready:false,mapping:'',
  meter:null,latest:null,error:'',gaps:0,busy:false})
const explain=(e:unknown)=>(e instanceof Error?e.message:String(e)).replace(/LS[23]-[\da-f]{32}/gi,'[已隐藏]').slice(0,400)
type Options={setup:Setup;revision:string;model:Model|null;faultId:string;name:string}

export function createLoop(workspaceId:string,variables:VariableStore,source:SourceStore,request:typeof hmiFetch=hmiFetch) {
  let state=blank(), generation=0,handle='',after=0
  let timer:ReturnType<typeof setTimeout>|undefined
  let inflight:Promise<unknown>|null=null
  const listeners=new Set<()=>void>()
  function update(next:Partial<Session>) {state={...state,...next};listeners.forEach(listener=>listener())}
  async function post<T>(op:string,data:unknown):Promise<T> {
    const ac=new AbortController()
    let timeout:ReturnType<typeof setTimeout>|undefined,expired=false
    try{
      const operation=request<T & {workspaceId:string;handle?:string}>(apiPath(workspaceId,'/runtime/'+op),'POST',data,ac.signal)
      const result=await Promise.race([operation.then(reply=>{
        // Release only through the original workspace. A foreign workspace is never addressed.
        if(op==='publish' && (expired||reply.workspaceId!==workspaceId) && reply.handle)void detach(reply.handle,0)
        return reply
      }),new Promise<never>((_,reject)=>{
        timeout=setTimeout(()=>{expired=true;reject(new Error('闭环请求超时，请重新配对。'));ac.abort()},op==='read'?5000:30000)
      })])
      if(result.workspaceId!==workspaceId)throw new Error('联调响应属于其他项目。')
      return result
    }finally{clearTimeout(timeout)}
  }
  async function detach(id:string,cursor:number){
    if(!id)return
    try{await post('stop',{handle:id,after:cursor})}catch{ /* The server closes an abandoned session on timeout. */ }
  }
  function halt(message:string) {
    clearTimeout(timer)
    generation++
    void detach(handle,after);handle=''
    variables.actions.haltLoop()
    update({phase:'halted',ready:false,error:message,busy:false})
  }
  function receive(batch:Batch) {
    const latest=batch.rows.at(-1)??state.latest
    variables.actions.acceptLoop(batch.rows,batch.lost)
    after=latest?.seq??after
    update({meter:batch.meter,latest,gaps:state.gaps+Number(batch.lost)})
    if(batch.fault)halt(batch.fault)
  }
  async function observe(stamp:number) {
    if(generation!==stamp || state.phase!=='running')return
    try {
      const raw=source.snapshot()
      if(!['idle','offline'].includes(raw.status)||raw.replay)throw new Error('只读信号来源发生变化，联调已停止。')
      const batch=await post<Batch>('read',{handle,after})
      if(generation!==stamp)return
      receive(batch)
      if(generation===stamp && (state.phase as Phase)==='running')timer=setTimeout(()=>{inflight=observe(stamp)},65)
    }catch(e){if(generation===stamp)halt(explain(e))}
  }
  async function status() {
    if(state.phase!=='published'||state.busy)return
    const stamp=generation
    update({busy:true})
    try{
      const {mapping,ready}=await post<{mapping:string;ready:boolean}>('status',{handle})
      if(stamp===generation)update({mapping,ready,busy:false})
    }catch(e){if(stamp===generation)halt(explain(e))}
  }
  async function publish(options:Options,code:string){
    if(state.phase!=='idle')return false
    const vars=variables.snapshot(),raw=source.snapshot()
    if(workspaceId!==source.workspaceId || workspaceId!==variables.workspaceId || !vars.ready || vars.busy
      || raw.busy || vars.history || raw.replay || !['idle','offline'].includes(raw.status)) {
      update({error:'请先退出回放、结束只读接收，并等待变量表就绪。'});return false
    }
    const stamp=++generation
    after=0
    update({...blank(),phase:'pairing',busy:true,setup:options.setup,model:options.model,faultId:options.faultId})
    try {
      variables.actions.beginLoop(options.setup,options.revision)
      const ticket=await post<Ticket>('publish',{revision:options.revision,variablesRevision:vars.revision,
        faultId:options.faultId,name:options.name,code:code.trim()})
      if(stamp!==generation){void detach(ticket.handle,0);return false}
      handle=ticket.handle
      update({phase:'published',busy:false,name:ticket.name})
      await status()
      return stamp===generation
    }catch(e){
      if(stamp===generation){variables.actions.endLoop();update({...blank(),error:explain(e)})}
      return false
    }
  }
  async function start(){
    if(!state.ready || state.phase!=='published'||state.busy)return
    const stamp=generation
    update({phase:'starting',busy:true})
    try {
      await post('start',{handle})
      if(stamp!==generation)return
      update({phase:'running',busy:false})
      inflight=observe(stamp)
    }catch(e){if(stamp===generation)halt(explain(e))}
  }
  async function stop(){
    if(!['running','published'].includes(state.phase)||state.busy)return
    clearTimeout(timer)
    const stamp=generation
    update({phase:'stopping',busy:true})
    try{
      await inflight
      if(generation!==stamp)return
      const result=await post<Batch>('stop',{handle,after})
      if(generation!==stamp)return
      handle=''
      receive(result)
      if(generation===stamp)halt('')
    }catch(e){if(stamp===generation)halt(explain(e))}
  }
  function leave() {
    if(state.phase!=='halted')return
    variables.actions.endLoop()
    update(blank())
  }
  return {workspaceId,actions:{publish,status,start,stop,leave},snapshot:()=>state,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},
    dispose:()=>{
      generation++;clearTimeout(timer)
      const old=handle,cursor=after,pending=inflight
      handle='';inflight=null
      if(old)void Promise.resolve(pending).finally(()=>detach(old,cursor))
      variables.actions.endLoop()
      state=blank()
    },
  }
}
export type LoopStore=ReturnType<typeof createLoop>
export const LoopContext=createContext<LoopStore|null>(null)
const empty=blank(),noop=()=>()=>{},getEmpty=()=>empty
export function useLoop(workspaceId:string) {
  const active=useContext(LoopContext)
  const store=active?.workspaceId===workspaceId?active:null
  const state=useSyncExternalStore(store?.subscribe??noop,store?.snapshot??getEmpty)
  return {state,actions:store?.actions}
}
