import type RAPIER from '@dimforge/rapier3d-compat'
import { DEFAULT_RELEASE_AT, keyOf, type Binding, type Device, type DeviceState, type SceneQuaternion as Q,
  type SceneVector as V } from './model.ts'
import { add, bindingTransform, multiply, rotate, subtract } from './sceneTransform.ts'
import { blendRotation, centerOf, chainPoses, compose, length, lerp, relative, sizeOf,
  type Body, type BodyPose, type Grip, type Physics, type Pose } from './rigid.ts'
import type { Mount } from './spatial.ts'

type Api=typeof RAPIER
let ready:Promise<void>|undefined
let api:Api|undefined

// The loader runs in a dedicated worker. No WASM is requested for conventional stations.
export function loadPhysics() {
  return ready??=import('@dimforge/rapier3d-compat').then(async module=>{
    await module.default.init()
    api=module.default
  }).catch(e=>{ready=undefined;throw new Error('无法初始化本机刚体引擎。'+String(e))})
}

const vector=([x,y,z]:V)=>({x,y,z})
const quaternion=([x,y,z,w]:Q)=>({x,y,z,w})
const tuple=({x,y,z}:RAPIER.Vector):V=>[x,y,z]
function pose(body:RAPIER.RigidBody):Pose {
  const {x,y,z,w}=body.rotation()
  return {position:tuple(body.translation()),rotation:[x,y,z,w]}
}
function center(body:Body,base:Pose):Pose {
  return {position:add(base.position,rotate(base.rotation,centerOf(body))),rotation:base.rotation}
}
export interface Control {
  poses:Map<string,Pose>
  jaws:Map<string,{pos:number;releaseAt:number}>
}
type State=(id:string)=>DeviceState|undefined
export function controlsFor(links:Mount[],physics:Physics,bindings:Binding[],devices:Device[]) {
  const byDevice=new Map(devices.map(d=>[keyOf(d.id),d]))
  const bound=new Map(bindings.map(b=>[b.node,b]))
  return (read:State):Control=>{
    const poses=chainPoses(links,m=>{
      const b=bound.get(m.node),d=b&&byDevice.get(keyOf(b.device))
      return b&&d?bindingTransform(m,b,d,read(d.id)):m
    })
    const jaws:Control['jaws']=new Map()
    for(const g of physics.grips) {
      const d=byDevice.get(keyOf(g.device)),s=read(g.device)
      if(d?.kind==='gripper'&&s?.kind==='gripper')jaws.set(g.id,{pos:s.pos,releaseAt:d.params.releaseAt??DEFAULT_RELEASE_AT})
    }
    return {poses,jaws}
  }
}

interface Entry {
  spec:Body; body:RAPIER.RigidBody; collider:RAPIER.Collider
  held?:{grip:Grip;offset:Pose}
}

export class RigidWorld {
  private readonly world:RAPIER.World
  private readonly pieces:Entry[]=[]
  private readonly surfaces:Entry[]=[]
  private readonly names=new Map<number,string>()
  private disposed=false
  private readonly r:Api
  constructor(private readonly physics:Physics,private previous:Control) {
    if(!api)throw new Error('刚体引擎尚未加载。')
    const r=this.r=api
    const w=this.world=new r.World({x:0,y:-physics.gravity,z:0})
    try {
      w.numSolverIterations=8
      w.integrationParameters.maxCcdSubsteps=4
      w.integrationParameters.allowedLinearError=.00005
      w.integrationParameters.predictionDistance=.0005
      if(physics.floor){
        const floor=w.createCollider(new r.ColliderDesc(new r.HalfSpace({x:0,y:1,z:0})).setFriction(.5))
        this.names.set(floor.handle,'地面')
      }
      for(const spec of physics.bodies) {
        const free=spec.mode==='dynamic'
        const start=center(spec,previous.poses.get(spec.node)!)
        const desc=free?r.RigidBodyDesc.dynamic().setLinvel(...multiply(spec.velocity,.001)).setCcdEnabled(true)
          :r.RigidBodyDesc.kinematicPositionBased()
        const body=w.createRigidBody(desc.setTranslation(...start.position).setRotation(quaternion(start.rotation)))
        const [x,y,z]=multiply(sizeOf(spec),.5)
        const shape=spec.shape==='cylinder'?r.ColliderDesc.cylinder(y,Math.max(x,z)):r.ColliderDesc.cuboid(x,y,z)
        shape.setFriction(spec.friction).setRestitution(spec.bounce).setRestitutionCombineRule(r.CoefficientCombineRule.Max)
        if(free)shape.setMass(spec.mass)
        const collider=w.createCollider(shape,body)
        this.names.set(collider.handle,spec.name)
        const list=free?this.pieces:this.surfaces
        list.push({spec,body,collider})
      }
    } catch(e){this.dispose();throw e}
  }
  dispose() {
    if(!this.disposed)this.world.free()
    this.disposed=true
  }

  // A closed jaw takes one piece on its closing edge. Preserve the actual relative pose.
  private capture(g:Grip,base:Pose) {
    let candidate:Entry|undefined,nearest=Infinity
    for(const piece of this.pieces) {
      if(piece.held)continue
      const delta=subtract(relative(base,pose(piece.body)).position,g.offset)
      if(delta.some((v,i)=>Math.abs(v)>g.reach[i]!*.5+1e-7))continue
      const dist=length(delta)
      if(dist<nearest){candidate=piece;nearest=dist}
    }
    if(!candidate)return
    candidate.held={grip:g,offset:relative(base,pose(candidate.body))}
    candidate.body.setBodyType(this.r.RigidBodyType.KinematicPositionBased,true)
    candidate.body.setLinvel({x:0,y:0,z:0},true)
    candidate.body.setAngvel({x:0,y:0,z:0},true)
  }
  private setJaws(control:Control) {
    for(const g of this.physics.grips) {
      const jaw=control.jaws.get(g.id)
      if(!jaw)continue
      const held=this.pieces.find(p=>p.held?.grip===g)
      if(held&&(jaw.pos<=0||1-jaw.pos>jaw.releaseAt+1e-10)) {
        const velocity=held.body.linvel(), spin=held.body.angvel()
        held.body.setBodyType(this.r.RigidBodyType.Dynamic,true)
        held.body.setLinvel(velocity,true);held.body.setAngvel(spin,true)
        delete held.held
      } else if(!held&&jaw.pos>=1&&(this.previous.jaws.get(g.id)?.pos??0)<1) {
        this.capture(g,control.poses.get(g.node)!)
      }
    }
  }
  holding(id:string) {
    return this.pieces.find(p=>p.held?.grip.id===id)?.spec.id??null
  }
  advance(ms:number,control:Control) {
    // Bound the integration step even for a coarse PLC scan. Move the fixtures over the same interval.
    const count=Math.max(1,Math.ceil(ms/4))
    this.world.timestep=ms*.001/count
    const trajectories=[...this.surfaces,...this.pieces.filter(e=>e.held)].map(e=>{
      const next=e.held?compose(control.poses.get(e.held.grip.node)!,e.held.offset):center(e.spec,control.poses.get(e.spec.node)!)
      return {body:e.body,from:pose(e.body),next}
    })
    for(let i=1;i<=count;i++){
      for(const {body,from,next} of trajectories){
        body.setNextKinematicTranslation(vector(lerp(from.position,next.position,i/count)))
        body.setNextKinematicRotation(quaternion(blendRotation(from.rotation,next.rotation,i/count)))
      }
      this.world.step()
    }
    this.setJaws(control)
    this.previous=control
    return this.snapshot()
  }
  snapshot():BodyPose[] {
    return this.pieces.map(({body,spec,collider,held})=>{
      const {position:center,rotation}=pose(body)
      const velocity=tuple(body.linvel())
      if(![...center,...rotation,...velocity].every(Number.isFinite))throw new Error(spec.name+' 的物理状态异常，请检查尺度和重叠。')
      const contacts=new Set<string>()
      this.world.contactPairsWith(collider,other=>{
        this.world.contactPair(collider,other,manifold=>{
          for(let i=0;i<manifold.numSolverContacts();i++)if(manifold.solverContactDist(i)<=.0001){
            contacts.add(this.names.get(other.handle)??'碰撞面');break
          }
        })
      })
      return {node:spec.node,id:spec.id,name:spec.name,position:subtract(center,rotate(rotation,centerOf(spec))),
        center,rotation,scale:[1,1,1],velocity,contacts:[...contacts],heldBy:held?.grip.name??'',sleeping:body.isSleeping()}
    })
  }
}
