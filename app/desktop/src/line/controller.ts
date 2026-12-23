import {createContext,useContext,useSyncExternalStore} from 'react'
import type {SourceStore} from '../linkscope/source.ts'
import type {VariableStore} from '../projectVariables/store.ts'
import {canShareSource} from '../projectVariables/share.ts'
import {createVSimApi} from '../plc/vsim/vsimApi.ts'
import {createSequenceApi} from '../plc/sequence/sequenceApi.ts'
import {hmiFetch} from '../workbench/api/hmiApi.ts'
import {validateLine} from './validate.ts'
import {pathFor,runningPlan,warningsFor,type LineDoc,type LineControl,type LiveView,type Model,type Values,type Plan} from './types.ts'

type Result={workspaceId:string;live:LiveView;handle?:string}
type State={plan:Plan|null;models:Model[];live:LiveView|null;active:boolean;busy:boolean;error:string;watched:number}
const empty:State={plan:null,models:[],live:null,active:false,busy:false,error:'',watched:0}
const describe=(e:unknown)=>(e instanceof Error?e.message:'产线已断开。').replace(/LS[234]-[a-f0-9]{32}/gi,'[已隐藏]').slice(0,350)

export function createLine(workspaceId:string,vars:VariableStore,source:SourceStore,request:typeof hmiFetch=hmiFetch){
  let state=empty,epoch=0,handle='',serial=0,seen=0
  let timer:ReturnType<typeof setTimeout>|undefined
  let loading:AbortController|undefined
  const listeners=new Set<()=>void>()
  const update=(change:Partial<State>)=>{state={...state,...change};listeners.forEach(fn=>fn())}
  async function post(op:string,data:unknown){
    const ac=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),op==='start'?40000:12000)
    try{
      const result=await request<Result>(pathFor(workspaceId,'/runtime/'+op),'POST',data,ac.signal)
      if(result.workspaceId!==workspaceId)throw Error('运行信息属于其他项目。')
      return result
    }finally{clearTimeout(timeout)}
  }
  function release(){
    epoch++
    clearTimeout(timer)
    loading?.abort()
    const token=handle
    handle=''
    if(token)void post('stop',{handle:token}).catch(()=>{})
    vars.actions.endLine()
  }
  function end(error=''){
    release()
    update({active:false,busy:false,error})
  }
  function receive(result:Result,id:number,immediate=false){
    if(id<seen)return
    seen=id
    const live=result.live
    if(!live||!live.values||!Array.isArray(live.stations))throw Error('运行数据不完整。')
    vars.actions.acceptLine(live.values,immediate,live.forces)
    update({live})
  }
  async function poll(stamp:number){
    if(stamp!==epoch||!handle)return
    try{
      if(!canShareSource(source.snapshot().status)||vars.snapshot().history)throw Error('项目已切换数据源，仿真已停止。')
      const id=++serial,result=await post('read',{handle})
      if(stamp!==epoch)return
      receive(result,id)
      timer=setTimeout(()=>void poll(stamp),60)
    }catch(e){if(stamp===epoch)end(describe(e))}
  }
  async function write(values:Values){
    if(!handle||!state.active)return false
    const stamp=epoch,id=++serial
    try{
      const result=await post('write',{handle,values})
      if(stamp!==epoch)return false
      receive(result,id,true)
      return true
    }catch(e){if(stamp===epoch)update({error:describe(e)});return false}
  }
  async function start(doc:LineDoc,station=''){
    if(state.busy||state.active||doc.workspaceId!==workspaceId||vars.workspaceId!==workspaceId||source.workspaceId!==workspaceId)return false
    const raw=source.snapshot(),plan=doc.plan&&runningPlan(doc.plan,station)
    if(!plan?.stations.length||warningsFor(doc,plan.stations.map(s=>s.vsimId)).length){update({error:'请先保存并核对设备绑定。'});return false}
    if(raw.replay||raw.busy||!canShareSource(raw.status)||vars.snapshot().history){
      update({error:'请先结束只读接收或退出回放。'});return false
    }
    const stamp=++epoch
    const ac=loading=new AbortController()
    update({...empty,watched:state.watched,busy:true})
    try{
      const api=createVSimApi(workspaceId),seq=createSequenceApi(workspaceId)
      const models=await Promise.all(plan.stations.map(async station=>{
        const [config,sequence]=await Promise.all([api.get(station.vsimId,ac.signal),seq.get(station.sequenceId,ac.signal)])
        return {config,sequence}
      }))
      if(stamp!==epoch)return false
      const current=vars.snapshot()
      const ids=validateLine(plan,models,current.variables)
      const values:Values=Object.fromEntries(ids.map(id=>[id,current.currentFrame?.values[id]??{value:null,q:'bad',timeMs:Date.now()}]))
      vars.actions.beginLine(plan,write)
      const result=await post('start',{revision:doc.revision,variablesRevision:current.revision,values,station})
      if(stamp!==epoch){if(result.handle)void post('stop',{handle:result.handle}).catch(()=>{});return false}
      if(!result.handle)throw Error('运行会话未建立。')
      handle=result.handle
      receive(result,++serial,true)
      update({plan,models,active:true,busy:false})
      void poll(stamp)
      return true
    }catch(e){if(stamp===epoch)end(describe(e));return false}
  }
  async function control(control:LineControl){
    if(!state.active||state.busy)return false
    const stamp=epoch,id=++serial
    update({busy:true,error:''})
    try{
      const result=await post('control',{handle,control})
      if(stamp!==epoch)return false
      receive(result,id,true)
      return true
    }catch(e){if(stamp===epoch)update({error:describe(e)});return false}
    finally{if(stamp===epoch)update({busy:false})}
  }
  async function stop(){
    if(!handle||state.busy)return
    clearTimeout(timer)
    const stamp=++epoch
    update({busy:true,error:''})
    try{
      const result=await post('stop',{handle})
      if(stamp!==epoch)return
      handle=''
      receive(result,++serial,true)
      end()
    }catch(e){if(stamp===epoch)end(describe(e))}
  }
  /** A page showing the run registers here, so the window does not repeat it in a banner. */
  function watch(){
    update({watched:state.watched+1})
    return ()=>update({watched:Math.max(0,state.watched-1)})
  }
  return {workspaceId,actions:{start,stop,control,watch},snapshot:()=>state,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},
    dispose:()=>{release();state=empty},
  }
}
export type LineStore=ReturnType<typeof createLine>
export const LineContext=createContext<LineStore|null>(null)
const noop=()=>()=>{},getEmpty=()=>empty
export function useLine(workspaceId:string){
  const ctx=useContext(LineContext)
  const active=ctx?.workspaceId===workspaceId?ctx:null
  const state=useSyncExternalStore(active?.subscribe??noop,active?.snapshot??getEmpty)
  return {state,actions:active?.actions}
}
