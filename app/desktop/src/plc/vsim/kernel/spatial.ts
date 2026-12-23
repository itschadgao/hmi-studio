// All world distances are metres. Engineering settings and IO values use mm, degrees, kg and seconds.
import { boxesOverlap, orientedBox } from './collisions.ts'
import { checkPhysics, type BodyPose, type Physics } from './rigid.ts'
import { add, affinePoint, axisVector, bindingDistance, bindingTransform, composeAffine, cross, dot,
  drivesSceneNode, localAffine, multiply, subtract, type Affine } from './sceneTransform.ts'
import { keyOf, type Binding, type Device, type DeviceState, type Part, type SceneAxis, type SceneTransform,
  type SceneVector as V } from './model.ts'

export const sensorTypes = {
  photo: '光电开关', proximity: '接近开关', limit: '限位开关', laser: '激光测距',
  encoder: '编码器', weight: '称重传感器', vision: '视觉检测',
}
export type ProbeKind = keyof typeof sensorTypes
export interface Probe {
  kind: ProbeKind; target: string; items: boolean; axis: SceneAxis; offset: V
  range: number; width: number; height: number; delay: number; normallyClosed: boolean
  input: string; analog: string; replace: boolean
  count: number; measure: 'position'|'speed'|'pulses'
}
export const newProbe = (kind: ProbeKind): Probe => ({
  kind, target:'', items:false, axis:'X', offset:[22,52,0],
  range:kind==='proximity'?30:kind==='limit'?15:300, width:80, height:80, delay:0, normallyClosed:false,
  input:'', analog:'', replace:false, count:1000, measure:'position',
})
export interface Mount extends SceneTransform { node: string; parent: string }
export interface Station extends Probe { id: string; name: string; node: string }
export interface Target {
  id: string; name: string; node: string; min: V; max: V; mass: number; motion: 'fixed'|'translate'|'rotate'
  /** `start` and `end` are this section's share of a conveyor built from several models. */
  belt?: {device:string; node:string; span:number; surface:number; side:number; length?:number; start?:number; end?:number}
}
export interface SpatialScene { probes: Station[]; targets: Target[]; links: Mount[]; origin?:string; physics?:Physics }
export type World = (node: string)=>Affine
export interface Reading {
  id:string; name:string; kind:ProbeKind; input:string; analog:string; raw:boolean; active:boolean
  value:number; unit:string; hit:string; start:V; end:V; direction:V; right:V; width:number; height:number; range:number
}
interface Candidate { id:string; box: NonNullable<ReturnType<typeof orientedBox>>; name:string; mass:number; good:boolean }
const axes = [0,1,2] as const
const length = (v:V)=>Math.hypot(...v)
const norm = (v:V) => multiply(v,1/(length(v)||1))
export function validProbe(p:Probe) {
  return Object.hasOwn(sensorTypes,p.kind) && ['X','Y','Z','-X','-Y','-Z'].includes(p.axis) &&
    [p.width,p.height,p.range].every(v=>v>=.001 && v<=1e6) &&
    p.offset.length===3 && p.offset.every(v=>Math.abs(v)<=1e6) &&
    Number.isInteger(p.count) && p.count>=1 && p.count<=1e6 && Number.isInteger(p.delay) && p.delay>=0 && p.delay<=60000 &&
    ['position','speed','pulses'].includes(p.measure) && (!p.items || p.kind!=='encoder')
}

export function validateSpace(data:SpatialScene, bindings:Binding[], devices:Device[]) {
  if(!data.probes.length&&!data.physics||data.probes.length>32||data.links.length>384||data.targets.length>256)return '空间传感器或检测目标数量无效。'
  if(data.physics) {
    const issue=checkPhysics(data.physics,data.links,bindings,devices)
    if(issue)return issue
  }
  const known=new Set<string>()
  for(const link of data.links) {
    if(!link.node || known.has(link.node) || (link.parent&&!known.has(link.parent))) return '空间传感器坐标链无效。'
    known.add(link.node)
  }
  for(const t of data.targets) {
    if(!known.has(t.node)||t.belt&&(!known.has(t.belt.node)||!((t.belt.end??1)>(t.belt.start??0)))||t.min.some((x,i)=>!(t.max[i]!>x))||!(t.mass>=0&&t.mass<=1e6))return '空间检测目标尺寸或质量无效。'
  }
  const seen=new Set<string>()
  for(const p of data.probes) {
    if(!p.id||!known.has(p.node)||!validProbe(p)||seen.has(p.id))return '空间传感器参数或编号无效。'
    seen.add(p.id)
    const target=data.targets.find(t=>t.id===p.target)
    if((!target && (p.target!=='*'||!data.targets.length))||p.target===p.id)return p.name+' 缺少检测目标。'
    if(p.items) {
      const belt=target?.belt
      if(!belt||!devices.some(d=>d.kind==='conveyor'&&keyOf(d.id)===keyOf(belt.device))||
        bindings.filter(b=>b.node.startsWith(p.target+'_path_')&&b.role==='path'&&keyOf(b.device)===keyOf(belt.device)).length<2)
        return p.name+' 须选择已绑定且路径完整的输送机。'
    }
    if(p.kind==='encoder'&&(!target||!bindings.some(b=>b.node===target.node&&b.motion===target.motion&&
      devices.some(d=>keyOf(d.id)===keyOf(b.device)&&drivesSceneNode(b,d)))))return p.name+' 须绑定可运动的目标轴。'
  }
  return null
}

// Interval clipping against each slab of an oriented box. An origin inside a body reads zero.
export function rayDistance(start:V, direction:V, range:number, box:Candidate['box']) {
  const local=subtract(box.center,start)
  let lo=0,hi=range
  for(const k of axes) {
    const d=dot(direction,box.axes[k]),c=dot(local,box.axes[k]),r=box.half[k]
    if(Math.abs(d)<1e-10) {
      if (Math.abs(c)>r+1e-9) return null
    } else {
      const a=(c-r)/d,b=(c+r)/d
      lo=Math.max(lo,Math.min(a,b)); hi=Math.min(hi,Math.max(a,b))
      if(lo>hi+1e-9)return null
    }
  }
  return Math.min(lo,range)
}
function gap(start:V, box:Candidate['box']) {
  const delta=subtract(start,box.center)
  return Math.hypot(...axes.map(k=>Math.max(0,Math.abs(dot(delta,box.axes[k]))-box.half[k])))
}
export function sense(p: Station, world:Affine, candidates:Candidate[], encoder?: { position:number; speed:number; rotary:boolean }): Reading {
  const start=affinePoint(world,multiply(p.offset,.001)), direction=norm(subtract(affinePoint(world,axisVector(p.axis)),world.position))
  const range=p.range/1000,width=p.width/1000,height=p.height/1000
  const right=norm(cross(world.basis[p.axis.endsWith('Y')?2:1],direction))
  const basis:[V,V,V]=[right,cross(direction,right),direction]
  const volume=p.kind==='weight'||p.kind==='limit'
    ? orientedBox([-width/2,-height/2,0],[width/2,height/2,range],{position:start,basis}):null
  let raw=false,value=-1,unit='mm',hit='',distance=range
  if(p.kind==='encoder' && encoder) {
    const {position,speed,rotary}=encoder
    raw=Math.abs(speed)>1e-8
    value=p.measure==='position'?position:p.measure==='speed'?speed:Math.round(position*p.count/(rotary?360:1))
    unit=p.measure==='pulses'?'脉冲':(rotary?'°':'mm')+(p.measure==='speed'?'/s':'')
  } else if(p.kind==='weight') {
    value=0;unit='kg'
    const included=new Set<string>()
    for(const c of candidates) if(!included.has(c.id)&&volume&&boxesOverlap(volume,c.box)) {
      included.add(c.id)
      raw=true; value+=c.mass;hit=hit?hit+'、'+c.name:c.name
    }
  } else {
    for(const c of candidates) {
      let d:number|null=null
      if(p.kind==='photo'||p.kind==='laser') d=rayDistance(start,direction,range,c.box)
      if(p.kind==='proximity') d=gap(start,c.box)
      if(p.kind==='limit' && volume && boxesOverlap(volume,c.box)) d=Math.max(0,Math.min(range,dot(subtract(c.box.center,start),direction)))
      if(p.kind==='vision') {
        const delta=subtract(c.box.center,start)
        const z=dot(delta,direction)
        if(z>=0 && z<=range && Math.abs(dot(delta,basis[0]))<=width/2 && Math.abs(dot(delta,basis[1]))<=height/2) d=z
      }
      if(d===null || d>distance+1e-9 || hit && d>=distance) continue
      distance=d;hit=c.name
      raw=p.kind!=='vision'||c.good
      value=1000*(p.kind==='vision'?dot(subtract(c.box.center,start),basis[0]):d)
    }
  }
  const end=add(start,multiply(direction,distance))
  return {id:p.id,name:p.name,kind:p.kind,input:p.input,analog:p.analog,raw,active:p.normallyClosed?!raw:raw,
    value,unit,hit,start,end,direction,right,width,height,range}
}
export function targetsFor(p:Station, targets:Target[], world:World, parts:readonly Part[], devices:Device[]) {
  const result:Candidate[]=[]
  for(const target of targets) {
    if(target.id!==p.target && p.target!=='*') continue
    const transform=world(target.node)
    if(!p.items) {
      const box=orientedBox(target.min,target.max,transform)
      if(box)result.push({box,id:target.id,name:target.name,mass:target.mass,good:true})
      continue
    }
    const belt=target.belt
    if(!belt)continue
    const device=devices.find(d=>keyOf(d.id)===keyOf(belt.device))
    if(device?.kind!=='conveyor')continue
    for(const item of parts) {
      if(!('device' in item.at) || keyOf(item.at.device)!==keyOf(device.id)) continue
      const {start=0,end=1}=belt, at=item.at.s/device.params.length
      if(belt.end!==undefined&&(at<start||at>end))continue
      const center=belt.span*((at-start)/(end-start)-.5)
      const half=belt.side/2, along=(belt.length??belt.side)/2
      const box=orientedBox([center-along,belt.surface,-half],[center+along,belt.surface+belt.side,half],world(belt.node))
      if(box)result.push({box,id:item.id,name:item.id,mass:target.mass,good:item.attrs?.ok!==false})
    }
  }
  return result
}
export function sampleSpace(layout:SpatialScene, world:World, parts:readonly Part[], devices:Device[],
  encoder:(target:Target)=>{position:number;speed:number;rotary:boolean}) {
  return layout.probes.map(p=>{
    const target=layout.targets.find(a=>a.id===p.target)
    if(p.kind==='encoder'&&target) {
      const reading=sense(p,world(p.node),[],encoder(target))
      reading.hit=target.name
      reading.end=world(target.node).position
      return reading
    }
    return sense(p,world(p.node),targetsFor(p,layout.targets,world,parts,devices))
  })
}

export function compileSpace(layout:SpatialScene, bindings:Binding[], devices:Device[]) {
  const byDevice=new Map(devices.map(d=>[keyOf(d.id),d]))
  const mounted=new Map(bindings.map(b=>[b.node,b]))
  const links=layout.links.map(source=>{
    const binding=mounted.get(source.node),device=binding&&byDevice.get(keyOf(binding.device))
    return {source,binding,device,base:localAffine(source)}
  })
  const byName=new Map(links.map(l=>[l.source.node,l]))
  const memory=new Map<string,{raw:boolean;since:number;stable:boolean}>()
  const positions=new Map<string,number>()
  let pending=false, lastTime=0
  return {
    pending:()=>pending,
    sample(t:number,state:(id:string)=>DeviceState|undefined,parts:readonly Part[],rigid?:BodyPose[]) {
      const nodes=new Map<string,Affine>()
      const dynamic=rigid&&new Map(rigid.map(r=>[r.node,r]))
      for(const {source,binding,device,base} of links) {
        const free=dynamic?.get(source.node)
        if(free){nodes.set(source.node,localAffine(free));continue}
        const local=binding&&device?localAffine(bindingTransform(source,binding,device,state(device.id))):base
        nodes.set(source.node,source.parent?composeAffine(nodes.get(source.parent)!,local):local)
      }
      const next=new Map<string,number>()
      const readings=sampleSpace(layout,node=>nodes.get(node)!,parts,devices,target=>{
        const {binding,device}=byName.get(target.node)!
        const rotary=target.motion==='rotate'
        const position=binding&&device?bindingDistance(binding,device,state(device.id))*(rotary?1:1000):0
        const old=positions.get(target.node)??position
        next.set(target.node,position)
        return {position,speed:t>lastTime?(position-old)*1000/(t-lastTime):0,rotary}
      })
      lastTime=t
      next.forEach((pos,node)=>positions.set(node,pos))
      pending=false
      readings.forEach((r,i)=>{
        const p=layout.probes[i]!
        const m=memory.get(r.id)??{raw:false,since:0,stable:false}
        if(m.raw!==r.raw){m.raw=r.raw;m.since=t}
        if(t-m.since>=p.delay)m.stable=m.raw
        if(m.stable!==m.raw)pending=true
        memory.set(r.id,m)
        r.active=p.normallyClosed?!m.stable:m.stable
      })
      return readings
    }
  }
}
