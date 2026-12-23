import type { hmiFetch } from '../workbench/api/hmiApi.ts'
import type { Reading } from '../linkscope/source.ts'
import { goodValue, type Variable } from './model.ts'

export type Share = {code:string;ids:string[];status:'waiting'|'connected'|'disconnected';syncs:number}
type Value = [Reading['q'], Reading['value'], number]
type Response = {workspaceId:string;version:number;status:Share['status'];syncs:number;values:Value[]}
type Ticket = Response & {handle:string;code:string}
const errorText=(error:unknown)=>(error instanceof Error?error.message:'共享连接已中断。').replace(/LS[234]-[a-f0-9]{32}/ig,'[已隐藏]').slice(0,250)
export const canShareSource=(status:string)=>status==='idle'||status==='offline'
function unpack(values:Value[],variables:Variable[],previous?:Map<string,Reading>) {
  if(!Array.isArray(values)||values.length!==variables.length)throw Error('共享变量数量有变化。')
  let points=previous
  for(const [i,v] of variables.entries()) {
    const item=values[i]
    if(!Array.isArray(item)||item.length!==3)throw Error('共享变量读数不完整。')
    const [q,value,timeMs]=item
    if(!Number.isSafeInteger(timeMs)||timeMs<=0||
       (q==='good'?!goodValue(v.type,value):((q!=='bad'&&q!=='stale')||value!==null)))throw Error('共享变量读数格式无效。')
    const old=previous?.get(v.id)
    if(old&&old.q===q&&old.value===value&&old.timeMs===timeMs)continue
    // Copy on the first changed reading. An idle poll must not replace all sample objects.
    if(!points||points===previous)points=new Map(previous)
    // The wire permits safe integers. Date and the capture format have a narrower range.
    points.set(v.id,timeMs>8640000000000000?{q:'bad',value:null,timeMs:Date.now()}:{q,value,timeMs})
  }
  return points??new Map<string,Reading>()
}

// Only the process-local publisher owns the live bank. Delayed reads may never undo a newer write.
export function createShareClient(workspaceId:string,request:typeof hmiFetch,
  onData:(share:Share,points:Map<string,Reading>)=>void,onError:(message:string)=>void) {
  let epoch=0,version=-1,handle='',code='',items:Variable[]=[],ids:string[]=[]
  let reading=false,latest:Map<string,Reading>|undefined,lastSync=-1
  let queue=Promise.resolve(true)
  async function post<T extends {workspaceId:string}>(op:string,body:unknown) {
    const url='/plc/variable-share/'+op+'?workspaceId='+encodeURIComponent(workspaceId)
    const ac=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),op==='start'?20000:op==='pair'?30000:5000)
    try{
      const result=await request<T>(url,'POST',body,ac.signal)
      if(result.workspaceId!==workspaceId)throw Error('共享信息属于另一项目。')
      return result
    }finally{clearTimeout(timeout)}
  }
  const drop=async(token:string)=>{
    if(!token)return true
    try{await post('stop',{handle:token});return true}catch{return false}
  }
  function stop() {
    const token=handle
    epoch++;handle='';code='';items=[];ids=[];reading=false;version=-1;latest=undefined;lastSync=-1
    queue=Promise.resolve(true)
    return drop(token)
  }
  function fail(error:unknown) {
    void stop()
    onError(errorText(error))
  }
  function apply(reply:Response) {
    if(!Number.isSafeInteger(reply.version)||reply.version<0||!Number.isSafeInteger(reply.syncs)||reply.syncs<0||
      !['waiting','connected','disconnected'].includes(reply.status))throw Error('共享会话状态无效。')
    if(reply.version<version||(reply.version===version&&reply.syncs<lastSync))return
    const points=unpack(reply.values,items,latest)
    version=reply.version
    lastSync=reply.syncs
    latest=points
    onData({code,ids,status:reply.status,syncs:reply.syncs},points)
  }
  async function start(name:string,revision:string,variables:Variable[],current:Record<string,Reading>) {
    if(handle)return false
    const stamp=++epoch
    const values:Value[]=variables.map(v=>{
      const p=current[v.id]
      if(!p||p.timeMs<=0)return ['bad',null,Date.now()]
      return [p.q,p.value,p.timeMs]
    })
    try{
      const selected=variables.map(v=>v.id)
      const ticket=await post<Ticket>('start',{name,revision,ids:selected,values})
      if(stamp!==epoch){void drop(ticket.handle);return false}
      handle=ticket.handle
      if(!handle||!/^LS4-[0-9a-f]{32}$/.test(ticket.code))throw Error('连接码格式无效。')
      items=variables
      ids=selected
      code=ticket.code
      apply(ticket)
      return true
    }catch(e){if(stamp===epoch)fail(e);return false}
  }
  // The service passes the code to LinkScope itself.
  async function pair(){
    if(!handle)throw Error('变量共享尚未开始。')
    const stamp=epoch
    try{
      const reply=await post<Response>('pair',{handle})
      if(stamp===epoch)apply(reply)
    }catch(e){throw Error(errorText(e))}
  }
  async function read(){
    if(!handle||reading)return
    reading=true
    const stamp=epoch
    try{
      const reply=await post<Response>('read',{handle})
      if(stamp===epoch)apply(reply)
    }catch(e){if(stamp===epoch)fail(e)}
    finally{if(stamp===epoch)reading=false}
  }
  function write(points:Map<string,Reading>){
    if(!handle)return Promise.resolve(false)
    const writes=ids.flatMap((id,i)=>{
      const item=points.get(id)
      return item?[[i,item.q,item.value,item.timeMs]]:[]
    })
    if(!writes.length)return Promise.resolve(false)
    const stamp=epoch
    queue=queue.then(async()=>{
      if(stamp!==epoch)return false
      try{
        const reply=await post<Response>('write',{handle,writes})
        if(stamp!==epoch)return false
        apply(reply);return true
      }catch(e){if(stamp===epoch)fail(e);return false}
    })
    return queue
  }
  return {start,read,write,stop,pair}
}
