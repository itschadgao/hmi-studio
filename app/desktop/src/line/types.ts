import type { Slot, Model, Setup } from '../closedLoop/types.ts'
import type { Reading } from '../linkscope/source.ts'
import type { SceneFrame } from '../plc/vsim/scene/types.ts'

export type { Slot, Model }
export type Station = Omit<Setup,'periodMs'>
export type Plan = { periodMs:number; stations:Station[] }
export type LineDoc = { workspaceId:string; revision:string; plan:Plan|null; warnings:string[] }
export const pathFor=(workspaceId:string,op='')=>'/plc/line'+op+'?workspaceId='+encodeURIComponent(workspaceId)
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
