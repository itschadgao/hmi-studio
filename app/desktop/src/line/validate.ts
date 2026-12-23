import type {Variable} from '../projectVariables/model.ts'
import {scenePorts,sameScene,sameKind,portKey,linePeriods} from './binding.ts'
import type {Model,Plan,Slot} from './types.ts'

// A role belongs to one device port. Nothing in the variable directory is made read- or write-only.
export function validateLine(plan:Plan,models:Model[],variables:Pick<Variable,'id'|'type'|'name'|'unit'>[]){
  if(!linePeriods.some(x=>x===plan.periodMs)||!plan.stations.length||plan.stations.length>8||
     models.length!==plan.stations.length)throw Error('请检查工站和扫描周期。')
  const ids=new Set<string>(),owners=new Map<string,string>()
  const catalog=new Map(variables.map(v=>[v.id,v]))
  const selected=new Map<string,Slot>()
  for(const [index,station] of plan.stations.entries()){
    const model=models[index]!
    if(ids.has(station.vsimId)||model.config.sequenceId!==model.sequence.id||!sameScene(station,model))
      throw Error('工站重复或场景已更改，请重新核对设备绑定。')
    ids.add(station.vsimId)
    const {ports,error}=scenePorts(model)
    const name=model.config.name
    if(error)throw Error(name+' · '+error)
    const lookup=new Map(ports.map(p=>[portKey(p.port),p]))
    const assigned=new Set<string>()
    for(const s of station.signals) {
      const ref=catalog.get(s.id),p=lookup.get(portKey(s.port))
      if(!p||!ref||assigned.has(s.id)||p.port!==s.port||p.direction!==s.direction||ref.name!==s.name||
         !sameKind(p,ref)||s.type!==ref.type||s.unit!==ref.unit)
        throw Error(name+' · '+s.port+' 绑定已失效，请核对变量、类型和单位。')
      assigned.add(s.id);lookup.delete(portKey(s.port))
      selected.set(s.id,s)
      if(s.direction==='feedback'){
        if(owners.has(s.id))throw Error(owners.get(s.id)+' 和 '+name+' 同时产生「'+s.name+'」反馈，请分开绑定。')
        owners.set(s.id,name)
      }
    }
    // Feedback may stay unbound. A command without a variable would leave the device idle.
    const missing=[...lookup.values()].filter(p=>p.direction==='command').map(p=>p.port)
    if(missing.length||!assigned.size)throw Error(name+' · 请绑定全部命令端口。'+missing.slice(0,6).join('、'))
  }
  if(!selected.size||selected.size>2000)throw Error('产线需要 1 至 2000 个项目变量。')
  return [...selected.keys()]
}
