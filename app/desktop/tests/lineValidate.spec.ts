import {describe,expect,it} from 'vitest'
import {normalize} from '../src/plc/sequence/engine.ts'
import {emptyVSim} from '../src/plc/vsim/kernel/config.ts'
import {findBindings,plannedStation,scenePorts} from '../src/line/binding.ts'
import {validateLine} from '../src/line/validate.ts'
import type {Plan,Model} from '../src/line/types.ts'

function model(id:string):Model {
  const sequence={...normalize({initial:'rest',steps:[{id:'rest',no:10,timeout:0,actions:[]}],transitions:[],
    variables:[{name:'Start',type:'Bool',dir:'output'},{name:'Seen',type:'Bool',dir:'input'}]}),
    created_at:'date',updated_at:'date',id}
  const config={...emptyVSim(id),id,updatedAt:'date'}
  config.devices.push({kind:'cylinder',id:'Slide',name:'送料',extend:'Start',extended:'Seen',
    params:{solenoid:'single',stroke:100,tExtend:100,tRetract:100,sensorBand:0}})
  return {sequence,config}
}
function fixture(){
  const m=model('123456789abc')
  const {ports}=scenePorts(m)
  const {signals,add}=findBindings(ports,[],new Map(),true)
  const plan:Plan={stations:[plannedStation(m,signals)],periodMs:20}
  return {m,plan,add,signals}
}

describe('line scene identity and type validation',()=>{
  it('checks the physical port set as well as the saved sequence metadata',()=>{
    const {m,plan,add,signals}=fixture()
    expect(validateLine(plan,[m],add)).toEqual(add.map(v=>v.id))
    m.config.updatedAt='later'
    expect(()=>validateLine(plan,[m],add)).toThrow(/重新核对/)
    m.config.updatedAt='date'
    signals.pop()
    expect(validateLine(plan,[m],add)).toEqual([add[0]!.id])
    signals.pop()
    expect(()=>validateLine(plan,[m],add)).toThrow(/全部命令端口/)
  })
  it('rejects mismatched variable identity, unit, role and port',()=>{
    for(const patch of [{id:'f'.repeat(12)},{unit:'kg'},{type:'int'},{direction:'feedback'},{name:'new'},{port:'Other'}]) {
      const {m,plan,add,signals}=fixture()
      Object.assign(signals[0]!,patch)
      expect(()=>validateLine(plan,[m],add)).toThrow(/绑定已失效/)
    }
  })
  it('allows a feedback to drive the next station but rejects multiple producers',()=>{
    const {m,plan,add,signals}=fixture(),second=model('222222222222')
    const next=findBindings(scenePorts(second).ports,[],new Map(),true)
    add.push(...next.add)
    const two=[{...signals[1]!,port:'Start',direction:'command' as const},next.signals[1]!]
    plan.stations.push(plannedStation(second,two))
    expect(validateLine(plan,[m,second],add)).toHaveLength(3)
    two[0]=next.signals[0]!
    two[1]=signals[1]!
    expect(()=>validateLine(plan,[m,second],add)).toThrow(/同时产生/)
  })
})
