import type { StoredVSim } from '../plc/vsim/vsimApi.ts'
import type { StoredSequence } from '../plc/sequence/sequenceApi.ts'
import type { SceneFrame } from '../plc/vsim/scene/types.ts'
import type { Variable } from '../projectVariables/model.ts'
export type Slot={id:string;name:string;port:string;unit:string;type:Variable['type'];direction:'command'|'feedback'}
export type Setup={
  vsimId:string;sceneRevision:string;configUpdatedAt:string;sequenceId:string;sequenceUpdatedAt:string
  periodMs:number; signals:Slot[]
}
export type Result={id:string;name:string;createdAt:string;passed:boolean;cycles:number;elapsedMs:number}
export type Directory={workspaceId:string;revision:string;setup:Setup|null;warnings:string[];reports:Result[]}
export type Trial={passed:boolean;cycles:number;elapsedMs:number;message:string;checks:{name:string;passed:boolean;detail:string}[]}
export type Model={config:StoredVSim;sequence:StoredSequence}
export type Value=number|boolean
export type Row={seq:number;timeMs:number;values:Value[]}
export type Meter={
  ticks:number;elapsedMs:number;wallMs:number;cycles:number;lastMs:number;p95:number;maxMs:number
  jitter:number;overruns:number;skipped:number;bytes:number;issues:string[];events:string[];frame:SceneFrame|null
}
export type Batch={rows:Row[];meter:Meter;lost:boolean;fault:string}
export type Ticket={name:string;handle:string;commands:number;feedbacks:number}
export const apiPath=(workspaceId:string,action='')=>'/plc/closed-loop'+action+'?workspaceId='+encodeURIComponent(workspaceId)
export const emptySetup=(periodMs=20):Setup=>({vsimId:'',sceneRevision:'',configUpdatedAt:'',sequenceId:'',sequenceUpdatedAt:'',periodMs,signals:[]})
export function metadata(config:StoredVSim,sequence:StoredSequence){
  return {vsimId:config.id,sceneRevision:config.sceneInfo?.revision??'',configUpdatedAt:config.updatedAt,
    sequenceId:sequence.id,sequenceUpdatedAt:sequence.updated_at}
}
export const slotFor=(v:Variable,port:string,direction:Slot['direction']):Slot=>({
  id:v.id,name:v.name,type:v.type,unit:v.unit,port,direction,
})
export function validateSlots(setup:Setup,variables:Variable[]) {
  const seen=new Set<string>(),ids=new Set<string>()
  const byId=new Map(variables.map(v=>[v.id,v]))
  let commands=0
  if(!setup.signals.length)return '请至少选择一个需要共享的变量。'
  for(const s of setup.signals) {
    const v=byId.get(s.id)
    if(!v||v.type!==s.type||v.name!==s.name||v.unit!==s.unit)return '变量 '+s.name+' 已变化，请核对后重新选择。'
    if(!/^[a-zA-Z_][a-zA-Z0-9_]{0,95}$/.test(s.port))return '端口名须以英文字母或下划线开头，只能包含英文字母、数字、下划线。'
    if(ids.has(s.id)||seen.has(s.port.toLowerCase()))return '同一变量或端口只能绑定一次，请检查 '+s.port+'。'
    if(s.direction==='command')commands++
    else if(!setup.vsimId && !['manual','simulation'].includes(v.source))return '独立交换的反馈仅接受手动值和内部仿真，需模型反馈时请选择仿真工程。'
    ids.add(s.id);seen.add(s.port.toLowerCase())
  }
  return commands>1000||setup.signals.length-commands>1000?'单方向最多 1000 点。':''
}
