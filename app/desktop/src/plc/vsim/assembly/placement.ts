import { Box3, Matrix4, Vector3 } from 'three'
import { degrees, library, matchInstrument, pose, round, type Part, type Vec } from './engine.ts'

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
