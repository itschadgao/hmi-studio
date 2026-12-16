import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {createVariables} from '../src/projectVariables/store.ts'
import {createSource} from '../src/linkscope/source.ts'
import {newVariable,reference,type Inventory,type Target} from '../src/projectVariables/model.ts'
import type {hmiFetch} from '../src/workbench/api/hmiApi.ts'

const workspaceId='a'.repeat(32)
const initial=1700000000000
const code='LS4-'+'c'.repeat(32)
const pressure={...newVariable('压力'),manual:3.4}
const counter={...newVariable('总数','int'),manual:4}
const target:Target={id:'h',stamp:'a',kind:'hmi',name:'压力',type:'real',scope:'页面',direction:'',disabled:false,
  nativeType:'number',owner:'page',ref:'pressure',detail:'',address:''}
const handle='handle'
const frame=(version:number,val:number)=>({workspaceId,version,syncs:version,status:'connected',values:[['good',val,initial+version]]})
const ticket={...frame(0,3.4),handle,code}
const stops:(()=>void)[]=[]
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(initial)})
afterEach(()=>{stops.splice(0).forEach(f=>f());vi.useRealTimers()})

function defer(){
  let resolve!:(reply:unknown)=>void
  const promise=new Promise<unknown>(done=>{resolve=done})
  return {resolve,promise}
}

async function fixture(){
  const source=createSource(workspaceId,vi.fn() as typeof hmiFetch)
  const data:Inventory={workspaceId,revision:'rev',variables:[{...pressure,targets:[reference(target)]},counter],
    targets:[target],warnings:[],routes:{},captures:[]}
  const answers:Record<string,unknown>={start:ticket,read:frame(1,5),write:frame(2,7),stop:{workspaceId}}
  const calls:{op:string;data:any}[]=[]
  const request=vi.fn(async (path:string,method:string,params:any)=>{
    const op=path.split('?')[0]!.split('/').at(-1)!
    calls.push({op,data:params})
    if(op==='project-variables'&&method==='GET')return data
    if(Object.hasOwn(answers,op))return answers[op]
    throw Error('unexpected request')
  })
  const store=createVariables(workspaceId,source,request as typeof hmiFetch,'产线')
  stops.push(()=>{store.dispose();source.dispose()})
  await store.actions.refresh()
  return {state:store.snapshot,actions:store.actions,store,answers,calls}
}

describe('project-owned LinkScope V4 runtime',()=>{
  it('keeps local current values on refresh and only publishes chosen IDs and typed values',async()=>{
    const {actions,state,calls}=await fixture()
    expect(await actions.assign(pressure.id,8.1)).toBe(true)
    expect(await actions.assign(counter.id,7.1)).toBe(false)
    expect(await actions.assign(counter.id,8)).toBe(true)
    await actions.refresh()
    expect(state().links[0]?.value).toBe(8.1)
    expect(state().variables[0]?.manual).toBe(3.4)
    expect(await actions.startShare([counter.id,counter.id])).toBe(false)
    expect(await actions.startShare([pressure.id])).toBe(true)
    expect(calls.at(-1)).toEqual({op:'start',data:{revision:'rev',name:'产线',ids:[pressure.id],values:[['good',8.1,initial]]}})
    expect(await actions.assign(counter.id,17)).toBe(true)
    expect(calls.map(c=>c.op)).toEqual(['project-variables','project-variables','start'])
    expect(state().currentFrame?.values[counter.id]?.value).toBe(17)
    expect(await actions.save(state().variables,{},'rev')).toBe(false)
    expect(await actions.record('片段 '+code)).toBe(false)
    expect(state().error).not.toContain(code)
  })
  it('reuses idle snapshots while keeping the bounded capture clock and point times distinct',async()=>{
    const {actions,answers,state,calls}=await fixture()
    const samples=[['good',3.4,initial],['good',4,initial]]
    answers.start={...ticket,values:samples}
    answers.read={...ticket,values:structuredClone(samples),syncs:25}
    await actions.startShare([pressure.id,counter.id])
    const before=state()
    await vi.advanceTimersByTimeAsync(500)
    expect(state().frames.length).toBe(before.frames.length+5)
    expect(state().currentFrame?.timeMs).toBeGreaterThan(before.currentFrame!.timeMs)
    expect(state().share?.syncs).toBe(25)
    expect(state().currentFrame?.values).toBe(before.currentFrame?.values)
    expect(state().issues).toBe(before.issues)
    expect(state().links).toBe(before.links)
    answers.read={...ticket,version:1,syncs:29,values:[['good',3.4,initial+300],samples[1]]}
    await vi.advanceTimersByTimeAsync(100)
    expect(state().currentFrame?.values[pressure.id]?.timeMs).toBe(initial+300)
    expect(before.currentFrame?.values[pressure.id]?.timeMs).toBe(initial)
    expect(state().currentFrame?.values[counter.id]).toBe(before.currentFrame?.values[counter.id])
    expect(calls.filter(c=>!['start','read','project-variables'].includes(c.op))).toHaveLength(0)
    // An invalid response cannot bypass validation by keeping the previous version number.
    answers.read={...ticket,version:1,syncs:30,values:[['good',true,initial+300],samples[1]]}
    await vi.advanceTimersByTimeAsync(100)
    expect(state().error).toMatch(/格式无效/)
    expect(state().share).toBeNull()
  })
  it('does not freeze unshared values or reuse a stale model overlay',async()=>{
    const {actions,answers,state}=await fixture()
    answers.read={...ticket,syncs:1}
    await actions.startShare([pressure.id])
    await actions.assign(counter.id,9)
    await vi.advanceTimersByTimeAsync(300)
    expect(state().currentFrame?.values[counter.id]?.value).toBe(9)
    expect(state().currentFrame?.values[pressure.id]?.value).toBe(3.4)
    expect(state().frames.at(-1)?.values).not.toBe(state().frames.at(-2)?.values)
  })
  it('ignores a slower read that predates a successful local write',async()=>{
    const {actions,answers,state}=await fixture()
    await actions.startShare([pressure.id])
    const pending=defer()
    answers.read=pending.promise
    await vi.advanceTimersByTimeAsync(100)
    expect(await actions.assign(pressure.id,7)).toBe(true)
    pending.resolve(frame(1,5))
    await vi.advanceTimersByTimeAsync(0)
    expect(state().links[0]?.value).toBe(7)
    answers.read=frame(3,6.2)
    await vi.advanceTimersByTimeAsync(100)
    expect(state().links[0]?.value).toBe(6.2)
    await actions.stopShare()
    expect(state().links[0]?.value).toBe(6.2)
    expect(state().variables[0]?.manual).toBe(3.4)
  })
  it('marks remote points stale, then accepts a local write even before reconnection',async()=>{
    const {actions,answers,state}=await fixture()
    await actions.startShare([pressure.id])
    answers.read={...frame(1,0),status:'disconnected',values:[['stale',null,initial]]}
    await vi.advanceTimersByTimeAsync(100)
    expect(state().links[0]).toMatchObject({value:null,quality:'stale'})
    answers.write={...frame(2,7),status:'disconnected'}
    await actions.assign(pressure.id,7)
    expect(state().links[0]).toMatchObject({value:7,quality:'good'})
    expect(state().share?.status).toBe('disconnected')
  })
  it('detaches a delayed start after the project was closed and ignores delayed reads',async()=>{
    const {store,actions,answers,calls,state}=await fixture()
    const pending=defer()
    answers.start=pending.promise
    const first=actions.startShare([pressure.id])
    store.dispose()
    pending.resolve(ticket)
    expect(await first).toBe(false)
    expect(state().share).toBeNull()
    expect(calls.at(-1)).toEqual({op:'stop',data:{handle}})
    const second=await fixture()
    const delayed=defer()
    await second.actions.startShare([pressure.id])
    second.answers.read=delayed.promise
    await vi.advanceTimersByTimeAsync(100)
    await second.actions.stopShare()
    delayed.resolve(frame(8,9))
    await vi.advanceTimersByTimeAsync(100)
    expect(second.state().share).toBeNull()
    expect(second.state().links[0]?.value).toBe(3.4)
  })
  it('never accepts wrong-project responses or exposes sensitive details in errors',async()=>{
    const {actions,answers,state}=await fixture()
    answers.start={...ticket,workspaceId:'local'}
    expect(await actions.startShare([pressure.id])).toBe(false)
    expect(state().share).toBeNull()
    expect(state().error).toMatch(/另一项目/)
    answers.start=ticket
    await actions.startShare([pressure.id])
    answers.read={...frame(1,1),values:[['good',false,initial]]}
    await vi.advanceTimersByTimeAsync(100)
    expect(state().error).toMatch(/格式无效/)
    expect(state().share).toBeNull()
    expect(JSON.stringify(state())).not.toContain(code)
  })
})
