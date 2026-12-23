import type { Frame, Profile, Reading, Signal, SourceInfo } from '../linkscope/source.ts'

export const sourceNames = { manual:'手动赋值', simulation:'测试波形', linkscope:'LinkScope', replay:'历史回放', sequence:'逻辑输出', station:'工站运行' }
export const typeNames = { bool:'开关', int:'整数', real:'实数' }
export const targetNames = { io:'PLC 点表', hmi:'画面变量', seq:'逻辑变量' }
export type Origin = keyof typeof sourceNames
export type Target = {
  id:string; stamp:string; kind:keyof typeof targetNames; owner:string; ref:string; name:string
  nativeType:string; address:string; point?:string; direction:string; scope:string; detail:string
  type:Signal['type']; disabled:boolean
}
export type TargetRef = Pick<Target,'id'|'stamp'> & {label:string; last?:Target|null}
export type Point = Pick<SourceInfo,'sourceId'|'revision'|'mode'> & Pick<Signal,'key'|'type'|'unit'>
export type Variable = {
  id:string; name:string; type:Signal['type']; unit:string; source:Origin; manual:boolean|number
  min:number; max:number; periodMs:number; signal:Point|null; targets:TargetRef[]
}
export type Clip = {id:string; name:string; count:number; startMs:number; endMs:number}
export type Config = { variables:Variable[]; routes:Record<string,string> }
export type Inventory = Config & { revision:string; workspaceId:string; targets:Target[]; warnings:string[]; captures:Clip[] }
export type CaptureOrigin = {periodMs:number;vsimId:string;signals:{id:string;port:string;direction:'command'|'feedback'}[]}
export type Recording = Config & { loop?:CaptureOrigin; workspaceId:string; frames:Frame[]; summary:Clip }
export type Quality = Reading['q']|'missing'
export type VariableLink = {
  target:Target; variable:Variable; value:number|boolean|null; quality:Quality; label:string
}
export const external = (s:Origin) => s==='linkscope'||s==='replay'
export const publisher = (t:Target) => t.kind==='seq' && t.direction!=='input'
/** Whether the object supplies the variable. A station run also knows the inputs its devices write. */
export const feeds = (source:Origin,t:Target) => source==='station' ? t.kind==='seq' : publisher(t)
export const accepts = (type:Signal['type'], input:Signal['type']) => type===input || (type==='real' && input==='int')
export function compatible(v:Variable,t:Target) {
  if (t.disabled || t.nativeType==='Time' && v.unit!=='ms') return false
  if (feeds(v.source,t)) return (v.source==='sequence'||v.source==='station') && accepts(v.type,t.type)
  return !publisher(t) && accepts(t.type,v.type)
}
export function reference(t:Target):TargetRef {
  return {id:t.id,stamp:t.stamp,label:(t.scope+' · '+t.name).slice(0,320)}
}
export function pointFor(p:Profile,signal:Signal):Point {
  const {sourceId,revision,mode}=p.info
  return {sourceId,revision,mode,key:signal.key,type:signal.type,unit:signal.unit}
}
export function effectiveSignals(p:Profile|null):Signal[] {
  return p?.signals.map(s=>!s.unit.trim() && p.units && Object.hasOwn(p.units,s.key)?{...s,unit:p.units[s.key]!}:s)??[]
}
export function matches(v:Variable,p:Profile|null,signals:Signal[]) {
  const a=v.signal
  if(!a || !p || a.sourceId!==p.info.sourceId || a.revision!==p.info.revision || a.mode!==p.info.mode) return false
  return accepts(v.type,a.type) && v.unit===a.unit && signals.some(s=>s.key===a.key && s.type===a.type && s.unit===a.unit)
}
export function newVariable(name='',type:Signal['type']='real'):Variable {
  const id=Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,'0')).join('')
  return {id,name,type,unit:'',source:'manual',manual:type==='bool'?false:0,min:0,max:100,periodMs:4000,signal:null,targets:[]}
}
export const goodValue=(type:Signal['type'],value:unknown):value is boolean|number=>type==='bool'?typeof value==='boolean'
  :typeof value==='number' && Number.isFinite(value) && (type==='real' || Number.isSafeInteger(value))
export const includesShareCode=(s:string)=>/LS4-[0-9a-f]{32}/i.test(s)
export function validateVariable(v:Variable,items:Variable[],targets:Map<string,Target>) {
  if(includesShareCode(v.name)||includesShareCode(v.unit))return '变量名和单位不能包含临时连接码。'
  if(!v.name.trim() || v.name.trim().length>64 || /[\u0000-\u001f\u007f]/.test(v.name))return '请输入 1 至 64 个字符的变量名。'
  if(items.some(item=>item.id!==v.id && item.name.toLowerCase()===v.name.trim().toLowerCase())) return '项目中已有同名变量。'
  if(!goodValue(v.type,v.manual)) return '手动值与变量类型不符。'
  if(v.type==='bool' && v.unit || v.unit.length>64) return '请检查工程单位。'
  if(!Number.isInteger(v.periodMs)||v.periodMs<200||v.periodMs>3600000) return '周期应为 200 至 3600000 毫秒的整数。'
  if(!Number.isFinite(v.min)||!Number.isFinite(v.max)||v.min>v.max||v.type==='int'&&
    (!Number.isSafeInteger(v.min)||!Number.isSafeInteger(v.max))) return '请检查仿真上下限及数值类型。'
  if(external(v.source) && !v.signal)return '请选择一个已核对的来源信号。'
  if(v.signal && (!accepts(v.type,v.signal.type)||v.signal.unit!==v.unit))return '来源信号与当前类型或单位不符，请重新选点。'
  const used=v.targets.map(ref=>targets.get(ref.id)??ref.last).filter((t):t is Target=>!!t)
  if(v.source!=='station' && used.some(t=>publisher(t)&&used.some(other=>other.kind==='seq' && other.owner===t.owner && other.direction==='input')))return '同一个变量不能把逻辑输出接回自身输入。'
  let outputs=0
  for(const ref of v.targets) {
    const t=targets.get(ref.id)
    if(t && t.stamp===ref.stamp) {
      if(!compatible(v,t)) return ref.label+' 的类型或方向不兼容，请核对引用。'
      if(feeds(v.source,t))outputs++
    } else if(ref.last && feeds(v.source,ref.last) && items.some(old=>old.id===v.id&&old.targets.some(r=>r.id===ref.id && r.stamp===ref.stamp)))outputs++
  }
  if(v.source==='sequence' && outputs!==1) return '请在「逻辑变量」中选择一个输出或内部变量作为来源。'
  if(v.source==='station' && outputs!==1) return '请在「逻辑变量」中只选择一个变量，作为工站运行值的来源。'
  return ''
}
export function simulate(v:Variable,elapsed:number) {
  const x=(Math.max(0,elapsed)%v.periodMs)/v.periodMs
  if(v.type==='bool')return x<.5
  const t=1-Math.abs(2*x-1)
  const n=v.min*(1-t)+v.max*t
  return v.type==='int' ? Math.round(n) : n
}
export const formatValue=(v:unknown)=>typeof v==='boolean'?v?'开':'关':typeof v==='number'?String(Number(v.toPrecision(7))):'—'
export const qualityNames={good:'有效',bad:'坏值',stale:'过期',missing:'无数据'}
export const labelFor=(v:Variable)=>sourceNames[v.source]+(external(v.source)&&v.signal?.mode==='demo'?' · 演示':'')
export const capacity=(n:number)=>Math.min(4096,Math.floor(65536/Math.max(1,n)))
