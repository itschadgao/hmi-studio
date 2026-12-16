import type { Variable } from '../projectVariables/model.ts'
import {newVariable} from '../projectVariables/model.ts'
import {plantPorts,type PlantPort} from './plant.ts'
import {slotFor,metadata,validateSlots, type Model,type Setup,type Slot} from './types.ts'
import type {Session} from './controller.ts'

export function portsFor(model:Model|null) {
  if(!model)return {ports:[],problem:''}
  try{return {ports:plantPorts(model.config,model.sequence),problem:''}}
  catch(e){return {ports:[],problem:e instanceof Error?e.message:'设备端口不完整。'}}
}
export function propose(ports:PlantPort[],variables:Variable[],current:Slot[]) {
  const selected=new Set<string>(),add:Variable[]=[],signals:Slot[]=[]
  const names=new Set(variables.map(v=>v.name.toLowerCase()))
  for(const p of ports){
    const key=p.port.toLowerCase()
    const previous=current.find(s=>s.port.toLowerCase()===key)
    const compatible=(v:Variable)=>!selected.has(v.id) && p.type===v.type && p.unit===v.unit
    const exact=variables.filter(v=>compatible(v)&&(v.name.toLowerCase()===key||v.signal?.key===p.port))
    let item=variables.find(v=>v.id===previous?.id&&compatible(v))??(exact.length===1?exact[0]:undefined)
    if(!item){
      let name=p.port.slice(0,64),i=1
      while(names.has(name.toLowerCase()))name=p.port.slice(0,55)+' '+(++i)
      names.add(name.toLowerCase())
      item={...newVariable(name,p.type),unit:p.unit}
      add.push(item)
    }
    selected.add(item.id)
    signals.push(slotFor(item,p.port,p.direction))
  }
  return {add,signals}
}
export function checkSetup(setup:Setup,model:Model|null,variables:Variable[]) {
  const problem=validateSlots(setup,variables)
  if(problem||!setup.vsimId)return problem
  if(!model || model.config.id!==setup.vsimId)return '仿真工程尚未加载。'
  const meta=metadata(model.config,model.sequence)
  if((Object.keys(meta) as (keyof typeof meta)[]).some(k=>meta[k]!==setup[k]))return '仿真或步序有变化，请点击「重新核对」并检查映射。'
  const info=portsFor(model)
  if(info.problem)return info.problem
  if(info.ports.length!==setup.signals.length)return '请绑定全部模型端口，也可点击「补齐场景变量」。'
  for(const p of info.ports) {
    const row=setup.signals.find(s=>s.port.toLowerCase()===p.port.toLowerCase())
    if(!row||row.direction!==p.direction||row.type!==p.type||p.unit!==row.unit)return '请核对 '+p.port+' 的类型、单位和方向。'
  }
  return ''
}
export const counts=(setup:Setup)=>{
  const commands=setup.signals.filter(s=>s.direction==='command').length
  return commands+' 路命令 · '+(setup.signals.length-commands)+' 路反馈'
}
export function reportFor(s:Session) {
  const m=s.meter!
  const setup=s.setup!
  const caption=s.model?.config.name||'通用变量交换'
  const checks=[m.ticks>0,!s.error,m.issues.length===0,s.gaps===0,!s.faultId]
  const cylinder=setup.signals.some(r=>r.port==='AtEnd')&&setup.signals.some(r=>r.port==='Home')&&!!s.model
  const passed=checks.every(Boolean)&&(!cylinder||m.cycles>0)
  const detail=[
    'LinkScope · 隔离软 PLC 联调记录',caption+' · '+setup.periodMs+' ms · '+counts(setup),
    '已确认 '+m.ticks+' 拍 · 返回原位 '+m.cycles+' 次 · 工艺时间 '+(m.elapsedMs/1000).toFixed(3)+' s',
    '往返 P95 '+m.p95.toFixed(3)+' ms · 最大 '+m.maxMs.toFixed(3)+' ms · 最大周期抖动 '+m.jitter.toFixed(3)+' ms',
    '超过目标周期 '+m.overruns+' 拍 · 跳过调度 '+m.skipped+' 次 · 监视窗口缺口 '+s.gaps+' 次',
    '二进制收发 '+m.bytes+' 字节 · 故障 '+(s.faultId||'无'),
    s.error||'已结束本次联调。',
    ...(cylinder&&!m.cycles?['尚未确认完整往返。']:[]),
    '本结论只检查仿真会话、模型诊断和可识别的往返，不代表现场设备验收。',
    ...m.issues,...m.events,
  ].join('\n')
  return {name:('联调 · '+caption).slice(0,100),passed,cycles:m.cycles,elapsedMs:m.elapsedMs,detail:detail.slice(0,32000)}
}
