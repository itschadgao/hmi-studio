import { Box3, Matrix4, Vector3 } from 'three'
import { conveyorTrack, degrees, library, matchInstrument, pose, round, type Part, type Vec } from './engine.ts'

// Local millimetres, before scale. Keep this convention in sync with assembly_placement.py.
export const anchorNames = {
  origin:'模型原点', center:'外形中心', bottom:'底面中心', top:'顶面中心',
  xMin:'−X 面中心', xMax:'+X 面中心', zMin:'−Z 面中心', zMax:'+Z 面中心',
  joint:'关节原点', movingCenter:'活动件中心', movingTop:'活动件顶面', movingBottom:'活动件底面',
  surface:'输送承载面', shaftEnd:'轴端中心', probe:'检测原点',
}
export type Anchor = keyof typeof anchorNames
type Points = Partial<Record<Anchor, Vec>>
const vector = (v:Vector3) => v.toArray().map(value=>round(value) || 0) as Vec
function localBox(part: Part) {
  if (part.kind === 'custom') return
  const box = library[matchInstrument(part).kind].boundsMm
  if (box) return box
  const [x,y,z] = part.size
  const lip = part.kind === 'profile' ? .006 : 0
  return { min: [-x/2, -lip*y, -(.5+lip)*z] as Vec, max: [x/2,(1+lip)*y,(.5+lip)*z] as Vec }
}
function center({min,max}:{min: Vec; max: Vec}) {
  return min.map((v,i)=>(v+max[i]!)/2) as Vec
}
export function anchors(part: Part): Points {
  const box=localBox(part), model=library[matchInstrument(part).kind]
  const points:Points={origin:[0,0,0]}
  if (box) {
    const [x,y,z]=center(box)
    points.center=[x,y,z]
    points.bottom=[x,box.min[1],z]; points.top=[x,box.max[1],z]
    points.xMin=[box.min[0],y,z]; points.xMax=[box.max[0],y,z]
    points.zMin=[x,y,box.min[2]]; points.zMax=[x,y,box.max[2]]
  }
  if (part.joint!=='fixed') {
    points.joint=part.pivot
    const moving=!part.moving ? box : part.moving==='Drive' ? model.movingBoundsMm : undefined
    if (moving) {
      const [x,y,z]=center(moving)
      points.movingCenter=[x,y,z]
      points.movingTop=[x,moving.max[1],z]; points.movingBottom=[x,moving.min[1],z]
    }
  }
  if (model.trackMm) points.surface=[0,model.trackMm.surface,0]
  if (model.shaftEndMm) points.shaftEnd=model.shaftEndMm
  if (part.probe) points.probe=part.probe.offset
  return points
}

function mountFrame(parts: Part[], part: Part) {
  const parent=part.parent && parts.find(p=>p.id===part.parent)
  return parent ? pose(parts,parent) : new Matrix4()
}
function baseFrame(parts: Part[], part: Part) {
  return mountFrame(parts,part).multiply(new Matrix4().makeTranslation(...part.position))
    .multiply(new Matrix4().makeRotationFromEuler(degrees(part.rotation)))
}
function localPoint(part: Part, key: Anchor) {
  const point=anchors(part)[key]
  if (!point) throw new Error('当前部件没有该定位点。')
  return new Vector3(...point).multiplyScalar(part.scale)
}
export function worldPoint(parts: Part[], part: Part, key: Anchor) {
  return vector(localPoint(part,key).applyMatrix4(baseFrame(parts,part)))
}
export function worldBounds(parts: Part[], part: Part) {
  const box=localBox(part)
  if (!box) return
  const frame=baseFrame(parts,part).scale(new Vector3().setScalar(part.scale))
  const bounds=new Box3(new Vector3(...box.min),new Vector3(...box.max)).applyMatrix4(frame)
  return {min:vector(bounds.min),max:vector(bounds.max)}
}

interface Ends { part: Part; from: Vector3; to: Vector3 }
function trackEnds(parts: Part[], part: Part): Ends {
  const track=conveyorTrack(part)!, frame=baseFrame(parts,part)
  const at=(side:number)=>new Vector3(side*track.span*500,track.surface*1000,0).applyMatrix4(frame)
  return {part,from:at(-1),to:at(1)}
}
/** Sections butted together. The gap covers the frame and pulley beyond each track end. */
const joined=(a:Ends,b:Ends)=>{
  const gap=Math.min(a.from.distanceTo(a.to),b.from.distanceTo(b.to))/4
  return a.to.distanceTo(b.from)<=gap||b.to.distanceTo(a.from)<=gap
}
/** The candidates that continue the line of `seed`, directly or through each other. */
export function adjoining(parts: Part[], seed: Part[], candidates: Part[]) {
  const line=seed.map(p=>trackEnds(parts,p)), found:Part[]=[]
  let rest=candidates.map(p=>trackEnds(parts,p))
  for(const section of line) {
    const next=rest.filter(item=>joined(section,item))
    rest=rest.filter(item=>!next.includes(item))
    line.push(...next); found.push(...next.map(item=>item.part))
  }
  return found
}
export interface BeltSection { index: number; start: number; end: number }
/** Orders the sections that share a conveyor and gives each its share of the whole length, gaps included. */
export function beltSections(parts: Part[]) {
  const groups=new Map<string,Ends[]>()
  for(const p of parts) if(p.device&&!p.source&&conveyorTrack(p)) groups.set(p.device,[...groups.get(p.device)??[],trackEnds(parts,p)])
  const result=new Map<string,BeltSection>()
  for(const group of groups.values()) {
    const lead=(a:Ends)=>Math.min(...group.filter(b=>b!==a).map(b=>b.to.distanceTo(a.from)))
    let current=group.reduce((best,item)=>lead(item)>lead(best)?item:best)
    const rest=new Set(group), stops:{id:string;start:number;end:number}[]=[]
    let distance=0
    for(;;) {
      rest.delete(current)
      const start=distance
      distance+=current.from.distanceTo(current.to)
      stops.push({id:current.part.id,start,end:distance})
      if(!rest.size)break
      const next=[...rest].reduce((best,item)=>item.from.distanceTo(current.to)<best.from.distanceTo(current.to)?item:best)
      distance+=next.from.distanceTo(current.to)
      current=next
    }
    stops.forEach(({id,start,end},index)=>result.set(id,{index,start:start/distance,end:end/distance}))
  }
  return result
}

// Resolve a single current edit. Only the returned local position is persisted.
export function placePart(parts: Part[], part: Part, anchor: Anchor, target: Part | undefined, targetAnchor: Anchor, offset: Vec): Vec {
  const desired=new Vector3(...offset)
  if (target) desired.add(localPoint(target,targetAnchor)).applyMatrix4(baseFrame(parts,target))
  else if (targetAnchor!=='origin') throw new Error('世界坐标只支持原点。')
  const own=localPoint(part,anchor).applyEuler(degrees(part.rotation))
  return vector(desired.applyMatrix4(mountFrame(parts,part).invert()).sub(own))
}

export function initialPosition(parts: Part[], part: Part, drop?: Vec): Vec {
  const floor = drop ?? [0,0,0]
  const pos:Vec=[...floor]
  const box=worldBounds([],part)
  if (box) pos[1]=round(pos[1]-box.min[1])
  if (!drop && parts.length) {
    const right=Math.max(...parts.map(p=>worldBounds(parts,p)?.max[0] ?? (worldPoint(parts,p,'origin')[0]+p.size[0]*p.scale/2)))
    const left=box?.min[0] ?? -part.size[0]*part.scale/2
    pos[0]=Math.ceil((right-left+60)/5)*5
    pos[2]=parts.filter(p=>!p.parent).at(-1)?.position[2] ?? 0
  }
  return pos
}
