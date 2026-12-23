import type { Slot, Model, Setup } from '../closedLoop/types.ts'
import type { Reading } from '../linkscope/source.ts'
import type { SceneFrame } from '../plc/vsim/scene/types.ts'

export type { Slot, Model }
/** `inLine: false` keeps a station that only runs on its own, outside the joint line. */
export type Station = Omit<Setup,'periodMs'> & { inLine?:false }
export type Plan = { periodMs:number; stations:Station[] }
export type LineDoc = { workspaceId:string; revision:string; plan:Plan|null; warnings:string[]; stationWarnings?:Record<string,string[]> }
export const pathFor=(workspaceId:string,op='')=>'/plc/line'+op+'?workspaceId='+encodeURIComponent(workspaceId)
/** The part of a plan that runs together: one station, or every station of the line. */
export function runningPlan(plan:Plan,station=''):Plan{
  const own=!station&&plan.stations.length===1?plan.stations[0]!.vsimId:station
  return {...plan,stations:plan.stations.filter(s=>own?s.vsimId===own:s.inLine!==false)}
}
/** Problems that concern these stations. Problems of the whole plan always count. */
export function warningsFor(doc:LineDoc,ids:string[]){
  const byStation=doc.stationWarnings
  if(!byStation)return doc.warnings
  const others=new Set(Object.entries(byStation).filter(([id])=>!ids.includes(id)).flatMap(([,rows])=>rows))
  return doc.warnings.filter(text=>!others.has(text))
}
export const stationId=(m:Model)=>m.config.id
export type Values=Record<string,Reading>
export type StationView={ id:string; frame:SceneFrame; cycles:number; issues:string[]; lastCycleMs?:number;avgCycleMs?:number;countable?:boolean }
export type LineEvent={at:number;text:string}
export type Probe={id:string;test:'rise'|'fall'|'change'|'gte'|'lte';value?:number}
export type LineControl={op:'pause'|'resume'|'step'}|{op:'force';id:string;value:number|boolean|null}
  |{op:'breakpoint';point:Probe|null}|{op:'fault';station:string;faultId:string}
export type LineView={
  line?:{cycles:number;lastCycleMs:number;avgCycleMs:number;links:{id:string;from:string;to:string;changes:number;at:number}[]}
  ticks:number;timeMs:number;paused:boolean;reason:string;stations:StationView[]
  values:Values;events:LineEvent[];issues:string[];forces:Record<string,number|boolean>
  faults:Record<string,string>;breakpoint:Probe|null
}
export type Meter={lastMs:number;p95:number;maxMs:number;jitter:number;skipped:number;overruns:number}
export type LogSummary={alarms:string[];interventions:number;stops:number}
export type LiveView=LineView & {meter:Meter;history?:LogSummary}
