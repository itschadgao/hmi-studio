import { keyOf, type Device, type DeviceState } from '../plc/vsim/kernel/model.ts'
import { drivesSceneNode } from '../plc/vsim/kernel/sceneTransform.ts'
import { compileSpace } from '../plc/vsim/kernel/spatial.ts'
import type { StoredVSim } from '../plc/vsim/vsimApi.ts'
import type { SceneFrame } from '../plc/vsim/scene/types.ts'
import { driveAt, driveOptions } from './sceneDrive.ts'
import type { Signal, Frame, Profile } from './source.ts'

export type Assignment = Record<string,string>
type Reference = { id:string; name:string; tag:string; unit:string; probe?:string; device?:string; analog:boolean; options:Signal[] }
type Target = { id:string; device:Device; options:ReturnType<typeof driveOptions> }
const outputNames = (d:Device) => d.kind === 'cylinder' ? [d.extended,d.retracted]
  : d.kind === 'gripper' ? [d.closed,d.opened] : []

// Stable change detector for a saved rig. The project, source and catalog revision are scoped by the store.
function rigVersion(c:StoredVSim) {
  const str = JSON.stringify([c.sequenceId,c.devices,c.sceneInfo?.revision,c.scene.bindings,c.scene.spatial])
  let a = 2166136261, b = 5381
  for(let i=0;i<str.length;i++) {
    a = Math.imul(a ^ str.charCodeAt(i),16777619)
    b = Math.imul(b,33) ^ str.charCodeAt(i)
  }
  return (a>>>0).toString(36) + '-' + (b>>>0).toString(36)
}

export function drivePlan(c:StoredVSim, p:Profile) {
  const prefix = 'vsim:' + c.id + ':'
  const version = rigVersion(c) + ':'
  const targets:Target[] = [], refs:Reference[] = []
  const bools = p.signals.filter(s => s.type === 'bool')
  for (const d of c.devices) {
    if (!c.scene.bindings.some(b => keyOf(b.device) === keyOf(d.id)
      && (drivesSceneNode(b,d) || (b.role === 'sensor' && (d.kind === 'sensor' || d.kind === 'signal'))))) continue
    if (d.kind === 'doser' || d.kind === 'labeler') continue
    targets.push({ id: version + 'd' + targets.length, device:d, options:driveOptions(d,p.signals) })
    for (const tag of outputNames(d)) if (tag) {
      refs.push({id:version+'f'+refs.length,name:d.name,device:d.id,tag,unit:'',analog:false,options:bools})
    }
  }
  const layout = c.scene.spatial
  if (layout) {
    const initial = compileSpace(layout,c.scene.bindings,c.devices).sample(0,()=>undefined,[])
    for(const r of initial) {
      const probe = layout.probes.find(q => q.id === r.id)
      if (r.input && r.kind !== 'encoder') refs.push({id:version+'f'+refs.length,name:r.name,probe:r.id,
        tag:r.input,unit:'',analog:false,options:bools})
      if (r.analog && !(r.kind==='encoder' && probe?.measure==='speed')) {
        refs.push({id:version+'f'+refs.length,name:r.name,probe:r.id,tag:r.analog,unit:r.unit,analog:true,
          options:p.signals.filter(s => s.type!=='bool' && s.unit.trim()===r.unit)})
      }
    }
  }
  const mapping:Assignment = {}
  const saved = Object.keys(p.bindings).filter(key => key.startsWith(prefix))
  for (const row of [...targets,...refs]) {
    const key = p.bindings[prefix+row.id]
    if (key && row.options.some(o => o.key===key)) mapping[row.id]=key
  }
  return {targets,refs,prefix,mapping,version,stale:saved.length>Object.keys(mapping).length}
}
export type Plan = ReturnType<typeof drivePlan>

// The built-in example is the only catalog where the transfer axis and feedback names are known a priori.
export function demoAssignments(plan:Plan) {
  const values:Assignment = {}
  for (const {device:d,options,id} of plan.targets) {
    if (d.id==='Transfer' && d.kind==='cylinder' && d.extend==='FeedBox' && options.some(o=>o.key==='PositionMm')) values[id]='PositionMm'
  }
  for (const row of plan.refs) if (row.options.some(o=>o.key===row.tag)) values[row.id]=row.tag
  return values
}

export function driveSample(c:StoredVSim,p:Profile,plan:Plan,map:Assignment,frames:readonly Frame[],index:number) {
  const sample = frames[index]
  const t = sample ? sample.timeMs-frames[0]!.timeMs : 0
  const states:Record<string,DeviceState> = Object.create(null)
  const values:Record<string,boolean> = Object.create(null)
  const drives = new Map<string,ReturnType<typeof driveAt>>()
  const times = new Map<string,number>()
  for (const row of plan.targets) {
    const signal = p.signals.find(s=>s.key===map[row.id])
    if (!sample || !signal || !row.options.some(o => o.key === signal.key)) continue
    const item = driveAt(row.device,signal,frames,index,p.info.periodMs)
    const id = row.device.id
    drives.set(id,item)
    if(item.state) states[id]=item.state
    if(item.held || item.warning || !item.state) continue
    const time = sample.values[signal.key]?.timeMs
    if(time !== undefined) times.set(id,time)
    for(const [tag,v] of Object.entries(item.feedback)) values[keyOf(tag)]=v
  }
  const layout = c.scene.spatial
  // Scrubbing is non-monotonic. Use geometry at this pose, without carrying scan timers or encoder speed across seeks.
  const readings = layout ? compileSpace(layout,c.scene.bindings,c.devices).sample(t,id=>states[id],[]) : []
  readings.forEach((r,i) => { r.active = layout!.probes[i]!.normallyClosed ? !r.raw : r.raw })
  const frame:SceneFrame = {t,states,values,parts:[],step:'',cycles:0,readings}
  const complete = plan.targets.length>0 && plan.targets.every(row => times.has(row.device.id))
  const timestamps = new Set(times.values())
  const comparison = plan.refs.map(row => {
    const probe = readings.find(r => r.id === row.probe)
    const missed = complete && row.analog && !!probe && probe.kind!=='weight' && probe.kind!=='encoder' && !probe.hit
    const model = probe ? (complete && !missed ? row.analog ? probe.value : probe.active : undefined)
      : row.device && times.has(row.device) ? drives.get(row.device)?.feedback[row.tag] : undefined
    const point = sample?.values[map[row.id] ?? '']
    const expected = row.device ? times.get(row.device) : timestamps.size===1 ? times.values().next().value : undefined
    const measured = point?.q === 'good' ? point.value : null
    const aligned = measured !== null && model!==undefined && expected!==undefined && point?.timeMs === expected
    const delta = aligned && typeof model==='number' && typeof measured==='number' ? measured-model : null
    return {row,model,measured,aligned,delta,missed,quality:point?.q}
  })
  return {frame,drives,comparison}
}
