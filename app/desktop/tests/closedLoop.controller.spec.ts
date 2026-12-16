import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLoop } from '../src/closedLoop/controller.ts'
import type { Batch, Meter, Setup } from '../src/closedLoop/types.ts'
import { createSource, type SourceState } from '../src/linkscope/source.ts'
import { newVariable, reference, type Inventory, type Target } from '../src/projectVariables/model.ts'
import { createVariables } from '../src/projectVariables/store.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const workspaceId='a'.repeat(32)
const other='b'.repeat(32)
const meter:Meter={ticks:1,elapsedMs:20,wallMs:25,cycles:0,lastMs:3,p95:3,maxMs:3,jitter:1,overruns:0,skipped:0,bytes:50,issues:[],events:[],frame:null}
const batch=(rows:Batch['rows'],fault='',lost=false):Batch=>({rows,meter,fault,lost})
const target=(id:string,kind:'hmi'|'seq',direction=''):Target=>({id,stamp:'s',kind,owner:'owner',ref:id,name:id,nativeType:'Bool',address:'',direction,scope:'工程',detail:'',type:'bool',disabled:false})
const hmi=target('hmi','hmi'), seq=target('seq','seq','input')
const variables=[{...newVariable('命令','bool'),id:'one',manual:false,targets:[reference(hmi)]},
  {...newVariable('反馈','bool'),id:'two',manual:false,targets:[reference(seq)]},
  {...newVariable('未选定','bool'),id:'private',manual:true}]
const setup:Setup={vsimId:'',sceneRevision:'',configUpdatedAt:'',sequenceId:'',sequenceUpdatedAt:'',periodMs:20,
  signals:[{id:'one',name:'命令',port:'Command',unit:'',type:'bool',direction:'command'},
    {id:'two',name:'反馈',port:'Feedback',unit:'',type:'bool',direction:'feedback'}]}
const opts={setup,revision:'rev',model:null,faultId:'',name:'联调'}
const disposers:(()=>void)[]=[]
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(100000)})
afterEach(()=>{disposers.splice(0).reverse().forEach(fn=>fn());vi.useRealTimers()})
function deferred<T>() {let resolve!:(value:T)=>void, reject!:(error:Error)=>void; const promise=new Promise<T>((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
function fixture(id=workspaceId) {
  const source=createSource(id,vi.fn() as typeof hmiFetch)
  let sourceState:SourceState=source.snapshot()
  const raw={...source,snapshot:()=>sourceState,subscribe:()=>()=>{},ensure:()=>{}}
  const inventory:Inventory={workspaceId:id,revision:'vars',variables,routes:{'scope:a':'one'},targets:[hmi,seq],warnings:[],captures:[]}
  const vrequest=vi.fn(async()=>inventory)
  const store=createVariables(id,raw,vrequest as typeof hmiFetch)
  let publishReply:unknown={workspaceId:id,handle:'handle1',name:'隔离端',commands:1,feedbacks:1}
  let readReply:unknown={workspaceId:id,...batch([{seq:1,timeMs:100100,values:[true,false]}])}
  const calls:{op:string;body:any}[]=[]
  const request=vi.fn(async(path:string,_method:string,body:unknown)=>{
    const op=path.split('?')[0]!.split('/').at(-1)!
    calls.push({op,body})
    if(op==='publish')return await publishReply
    if(op==='status')return {workspaceId:id,ready:true,mapping:'已核对'}
    if(op==='start')return {workspaceId:id}
    if(op==='read')return await readReply
    if(op==='stop')return {workspaceId:id,...batch([])}
    throw Error('Unexpected request '+op)
  })
  const loop=createLoop(id,store,raw,request as typeof hmiFetch)
  disposers.push(()=>{source.dispose();store.dispose();loop.dispose()})
  return {loop,store,calls,request,setPublish:(v:unknown)=>{publishReply=v},setRead:(v:unknown)=>{readReply=v},
    setSource:(v:Partial<SourceState>)=>{sourceState={...sourceState,...v}}}
}
async function flush(){await vi.advanceTimersByTimeAsync(0)}

describe('isolated closed loop controller and real variable store',()=>{
  it('publishes only references, applies mapped values and freezes them on stop',async()=>{
    const f=fixture();expect(await f.store.actions.refresh()).toBe(true)
    expect(await f.loop.actions.publish(opts,' LS3-'+ 'c'.repeat(32)+' ')).toBe(true)
    const publish=f.calls.find(c=>c.op==='publish')!
    expect(publish.body).toEqual({revision:'rev',variablesRevision:'vars',faultId:'',name:'联调',code:'LS3-'+ 'c'.repeat(32)})
    expect(JSON.stringify(publish.body)).not.toContain('private')
    await f.loop.actions.start();await flush()
    expect(f.loop.snapshot().phase).toBe('running')
    expect(f.store.snapshot().links.map(x=>[x.target.id,x.value,x.quality])).toEqual([['hmi',true,'good'],['seq',false,'good']])
    expect(f.store.snapshot().currentFrame?.values.private?.value).toBe(true)
    expect(f.store.snapshot().feed?.bindings['scope:a']).toBe('one')
    await f.loop.actions.stop()
    expect(f.loop.snapshot().phase).toBe('halted')
    expect(f.loop.snapshot().latest?.values).toEqual([true,false])
    expect(f.store.snapshot().links.map(x=>x.quality)).toEqual(['missing','missing'])
    expect(f.store.snapshot().online).toBe(false)
    f.loop.actions.leave()
    expect(f.store.snapshot().loop).toBeNull()
    expect(f.store.snapshot().links[0]?.value).toBe(false)
  })
  it('rejects out of order, wrong count and type without replacing good data',async()=>{
    const f=fixture();await f.store.actions.refresh();f.store.actions.beginLoop(setup)
    f.store.actions.acceptLoop([{seq:1,timeMs:100100,values:[true,false]}],false)
    for(const row of [{seq:1,timeMs:100101,values:[true,false]},{seq:2,timeMs:100100,values:[true,false]},
      {seq:2,timeMs:100101,values:[true]},{seq:2,timeMs:100101,values:[true,5]}]) {
      expect(()=>f.store.actions.acceptLoop([row],false)).toThrow()
      expect(f.store.snapshot().currentFrame?.seq).toBe(1)
    }
    f.store.actions.acceptLoop([{seq:9,timeMs:100200,values:[false,true]}],true)
    expect(f.store.snapshot().frames.map(x=>x.seq)).toEqual([9])
    f.store.actions.haltLoop();expect(f.store.snapshot().online).toBe(false)
    f.store.actions.endLoop();expect(f.store.snapshot().loop).toBeNull()
  })
  it('checks the full backlog and retains only the latest project window',async()=>{
    const f=fixture();await f.store.actions.refresh();f.store.actions.beginLoop(setup)
    const rows=Array.from({length:4100},(_,i)=>({seq:i+1,timeMs:100000+i,values:[true,false]}))
    const accept=f.store.actions.acceptLoop
    expect(()=>accept([{...rows[0]!,values:[1,true]},...rows.slice(1)],false)).toThrow(/类型/)
    expect(()=>accept([rows[0]!,...rows.slice(2)],false)).toThrow(/顺序/)
    accept(rows,false)
    const {frames,currentFrame}=f.store.snapshot()
    expect(frames.length).toBe(4096)
    expect(frames[0]?.seq).toBe(5)
    expect(currentFrame?.seq).toBe(4100)
  })
  it('clears local loop on denied pairing and redacts the code',async()=>{
    const f=fixture();await f.store.actions.refresh();f.setPublish(Promise.reject(new Error('拒绝 LS3-'+ 'c'.repeat(32))))
    expect(await f.loop.actions.publish(opts,'code')).toBe(false)
    expect(f.store.snapshot().loop).toBeNull();expect(f.loop.snapshot().phase).toBe('idle')
    expect(f.loop.snapshot().error).not.toContain('LS3-')
  })
  it('releases a successful pairing that arrives after project disposal',async()=>{
    const f=fixture();await f.store.actions.refresh();const pending=deferred<unknown>();f.setPublish(pending.promise)
    const started=f.loop.actions.publish(opts,'code');f.loop.dispose()
    pending.resolve({workspaceId,handle:'late',name:'晚到',commands:1,feedbacks:1})
    expect(await started).toBe(false);await flush()
    expect(f.calls.some(c=>c.op==='stop' && c.body.handle==='late')).toBe(true)
    expect(f.store.snapshot().loop).toBeNull();expect(f.loop.snapshot().phase).toBe('idle')
  })
  it('halts on invalid monitor frames and disconnects',async()=>{
    const f=fixture();await f.store.actions.refresh();await f.loop.actions.publish(opts,'code')
    f.setRead({workspaceId,...batch([{seq:1,timeMs:100100,values:['bad',false]}] as any)})
    await f.loop.actions.start();await flush()
    expect(f.loop.snapshot().phase).toBe('halted');expect(f.loop.snapshot().error).toContain('类型')
    expect(f.calls.some(c=>c.op==='stop' && c.body.handle==='handle1')).toBe(true)
  })
  it('halts and freezes after a transport disconnect',async()=>{
    const f=fixture();await f.store.actions.refresh();await f.loop.actions.publish(opts,'code')
    const pending=deferred<unknown>();f.setRead(pending.promise)
    await f.loop.actions.start()
    pending.reject(new Error('连接已断开'));await flush()
    expect(f.loop.snapshot().phase).toBe('halted')
    expect(f.loop.snapshot().error).toContain('断开')
    expect(f.store.snapshot().online).toBe(false)
    expect(f.calls.some(c=>c.op==='stop' && c.body.handle==='handle1')).toBe(true)
  })
  it('releases an allocated handle if pairing response belongs to another workspace',async()=>{
    const f=fixture();await f.store.actions.refresh()
    f.setPublish({workspaceId:other,handle:'wrong-project',name:'隔离端',commands:1,feedbacks:1})
    expect(await f.loop.actions.publish(opts,'code')).toBe(false);await flush()
    expect(f.store.snapshot().loop).toBeNull()
    expect(f.calls.some(c=>c.op==='stop' && c.body.handle==='wrong-project')).toBe(true)
  })
  it('rejects competing live source or workspace mismatch before pairing',async()=>{
    const f=fixture();await f.store.actions.refresh();f.setSource({status:'live'})
    expect(await f.loop.actions.publish(opts,'code')).toBe(false)
    expect(f.calls).toHaveLength(0)
    const source=createSource(other,vi.fn() as typeof hmiFetch)
    const mismatched=createLoop(workspaceId,f.store,source,vi.fn() as typeof hmiFetch)
    disposers.push(()=>{mismatched.dispose();source.dispose()})
    expect(await mismatched.actions.publish(opts,'code')).toBe(false)
  })
})
