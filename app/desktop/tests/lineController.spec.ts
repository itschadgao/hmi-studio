import {beforeEach,afterEach,vi,it,expect} from 'vitest'
import {createSource} from '../src/linkscope/source.ts'
import {createVariables} from '../src/projectVariables/store.ts'
import {createLine} from '../src/line/controller.ts'
import {newVariable,type Inventory} from '../src/projectVariables/model.ts'
import type {hmiFetch} from '../src/workbench/api/hmiApi.ts'
import {plannedStation,findBindings,scenePorts} from '../src/line/binding.ts'
import {emptyVSim} from '../src/plc/vsim/kernel/config.ts'
import {normalize} from '../src/plc/sequence/engine.ts'
import {createLineEngine} from '../src/line/engine.ts'
import type {LineDoc,Model,Plan} from '../src/line/types.ts'

const api=vi.hoisted(()=>({scene:vi.fn(),step:vi.fn()}))
vi.mock('../src/plc/vsim/vsimApi.ts',()=>({createVSimApi:()=>({get:api.scene})}))
vi.mock('../src/plc/sequence/sequenceApi.ts',()=>({createSequenceApi:()=>({get:api.step})}))
const stamp=1797176200000
const cleanups:(()=>void)[]=[]
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(stamp)})
afterEach(()=>{cleanups.splice(0).forEach(fn=>fn());vi.useRealTimers()})
async function harness(){
  const id='a'.repeat(12),workspaceId='local'
  const sequence={...normalize({initial:'idle',steps:[{id:'idle',no:10,timeout:1,actions:[]}],transitions:[],
    variables:[{name:'Run',dir:'output',type:'Bool'},{name:'Full',dir:'input',type:'Bool'}]}),id,created_at:'seq',updated_at:'seq'}
  const config={...emptyVSim(id),id,updatedAt:'scene'}
  config.devices.push({kind:'cylinder',id:'Push',name:'气缸',extend:'Run',extended:'Full',
    params:{solenoid:'single',stroke:120,tExtend:20,tRetract:20,sensorBand:0}})
  const model:Model={config,sequence}
  const {signals,add}=findBindings(scenePorts(model).ports,[],new Map(),true)
  const plan:Plan={periodMs:20,stations:[plannedStation(model,signals)]}
  const doc:LineDoc={workspaceId,plan,revision:'a'.repeat(24),warnings:[]}
  api.scene.mockResolvedValue(config)
  api.step.mockResolvedValue(sequence)
  const inventory:Inventory={workspaceId,variables:[...add,newVariable('不共享')],revision:'b'.repeat(24),
    warnings:[],routes:{},targets:[],captures:[]}
  const source=createSource(workspaceId)
  let engine:ReturnType<typeof createLineEngine>
  const control:{start?:Promise<void>;read?:Promise<void>}={}
  const calls:string[]=[]
  const request=vi.fn(async(path:string,_method:string,body:any)=>{
    const op=path.split('?')[0]!.split('/').at(-1)!
    calls.push(op)
    if(op==='project-variables')return inventory
    if(op==='start'){
      expect(Object.keys(body.values)).toEqual(add.map(v=>v.id))
      engine=createLineEngine(plan,[model],body.values)
      await control.start
      return {workspaceId,handle:'test',live:engine.snapshot()}
    }
    expect(body.handle).toBe('test')
    if(op==='stop')return {workspaceId,live:engine.snapshot()}
    if(op==='control')return {workspaceId,live:engine.control(body.control)}
    if(op==='write')return {workspaceId,live:engine.update(body.values)}
    if(op==='read'){
      const live=engine.tick({})
      await control.read
      return {workspaceId,live}
    }
    throw Error('unexpected operation')
  }) as typeof hmiFetch
  const vars=createVariables(workspaceId,source,request)
  const line=createLine(workspaceId,vars,source,request)
  cleanups.push(()=>{line.dispose();vars.dispose();source.dispose()})
  await vars.actions.refresh()
  return {line,vars,doc,calls,control,command:add[0]!.id,feedback:add[1]!.id}
}

it('uses only mapped variables, routes writes, pauses and invalidates feedback without saving values',async()=>{
  const {vars,line,doc,calls,command,feedback}=await harness()
  expect(await line.actions.start(doc)).toBe(true)
  expect(await vars.actions.assign(command,true)).toBe(true)
  await vi.advanceTimersByTimeAsync(110)
  expect(vars.snapshot().currentFrame?.values[feedback]?.value).toBe(true)
  expect(await line.actions.control({op:'pause'})).toBe(true)
  const ticks=line.snapshot().live!.ticks
  await vi.advanceTimersByTimeAsync(150)
  expect(line.snapshot().live?.ticks).toBe(ticks)
  await line.actions.control({op:'step'})
  expect(line.snapshot().live?.ticks).toBe(ticks+1)
  expect(await vars.actions.save([],{},vars.snapshot().revision)).toBe(false)
  await line.actions.stop()
  expect(line.snapshot().active).toBe(false)
  expect(vars.snapshot().currentFrame?.values[feedback]?.q).toBe('stale')
  expect(vars.snapshot().variables[0]?.manual).toBe(false)
  expect(calls.filter(x=>x==='project-variables')).toHaveLength(1)
})
it('drops a late start token on project switch',async()=>{
  const {line,doc,calls,control}=await harness()
  let finish!:()=>void
  control.start=new Promise<void>(ok=>{finish=ok})
  const pending=line.actions.start(doc)
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toContain('start')
  line.dispose()
  finish()
  expect(await pending).toBe(false)
  expect(calls.at(-1)).toBe('stop')
  expect(line.snapshot().live).toBeNull()
})
it('does not revive disposed stations on a delayed poll',async()=>{
  const {line,doc,vars,control}=await harness()
  let finish!:()=>void
  control.read=new Promise<void>(ok=>{finish=ok})
  expect(await line.actions.start(doc)).toBe(true)
  line.dispose()
  finish()
  await vi.advanceTimersByTimeAsync(300)
  expect(vars.snapshot().line).toBeNull()
  expect(line.snapshot().live).toBeNull()
})
