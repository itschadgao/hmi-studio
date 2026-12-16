import { keyOf, type Binding, type Device, type SceneQuaternion as Q, type SceneTransform,
  type SceneVector as V } from './model.ts'
import { add, multiply, rotate, subtract } from './sceneTransform.ts'
import type { Mount } from './spatial.ts'

export type RigidMode = 'dynamic'|'surface'|'grip'
export type PhysicsOptions = { gravity:number; floor:boolean }
export const earth:PhysicsOptions={gravity:9.81,floor:true}
export interface RigidSpec {
  mode:RigidMode; shape:'box'|'cylinder'; friction:number; bounce:number
  velocity:V; offset:V; reach:V; hold:number
}
export const defaultRigid=(mode:RigidMode,cylinder=false):RigidSpec=>({
  mode,shape:cylinder?'cylinder':'box',friction:.5,bounce:.12,velocity:[0,0,0],
  offset:[0,10,0],reach:[40,32,40],hold:1.2,
})
export interface Body extends Pick<RigidSpec,'shape'|'friction'|'bounce'|'velocity'> {
  mode:'surface'|'dynamic'; id:string; name:string; node:string; mass:number; min:V; max:V
}
export interface Grip extends Pick<RigidSpec,'offset'|'reach'> {
  id:string; name:string; node:string; finger:string; device:string
}
export interface Physics extends PhysicsOptions { bodies:Body[]; grips:Grip[] }
export interface BodyPose extends SceneTransform {
  id:string; node:string; name:string; center:V; velocity:V; contacts:string[]; heldBy:string; sleeping:boolean
}
export interface Pose {position:V; rotation:Q}
export const length=(v:V)=>Math.hypot(...v)
export const centerOf=(body:Body)=>multiply(add(body.min,body.max),.5)
export const sizeOf=(body:Body)=>subtract(body.max,body.min)
export const inverse=([x,y,z,w]:Q):Q=>[-x,-y,-z,w]
export function product([x,y,z,w]:Q,[a,b,c,d]:Q):Q {
  const q:Q=[w*a+x*d+y*c-z*b,w*b+y*d+z*a-x*c,w*c+z*d+x*b-y*a,w*d-x*a-y*b-z*c]
  const n=Math.hypot(...q)
  return [q[0]/n,q[1]/n,q[2]/n,q[3]/n]
}
export const compose=(a:Pose,b:Pose):Pose=>({
  position:add(a.position,rotate(a.rotation,b.position)),rotation:product(a.rotation,b.rotation),
})
export function relative(a:Pose,b:Pose):Pose {
  const inv=inverse(a.rotation)
  return {position:rotate(inv,subtract(b.position,a.position)),rotation:product(inv,b.rotation)}
}
export const lerp=(a:V,b:V,t:number)=>add(a,multiply(subtract(b,a),t))
export function blendRotation(a:Q,b:Q,t:number):Q {
  const sign=a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3]<0?-1:1
  const q=a.map((v,k)=>(1-t)*v+t*sign*b[k]!) as Q
  const n=Math.hypot(...q)
  return [q[0]/n,q[1]/n,q[2]/n,q[3]/n]
}
export function chainPoses(links:Mount[],local:(m:Mount)=>Pose) {
  const map=new Map<string,Pose>()
  for(const m of links) {
    const pose=local(m)
    map.set(m.node,m.parent?compose(map.get(m.parent)!,pose):pose)
  }
  return map
}
const finite=(v:number,min:number,max:number)=>Number.isFinite(v)&&v>=min&&v<=max
export const validRigid=(p:RigidSpec)=>['dynamic','surface','grip'].includes(p.mode)&&['box','cylinder'].includes(p.shape)
  &&finite(p.friction,0,2)&&finite(p.bounce,0,1)&&finite(p.hold,0,600)
  &&p.velocity.every(v=>finite(v,-50000,50000))&&p.reach.every(v=>finite(v,.1,1e6))&&p.offset.every(v=>finite(v,-1e6,1e6))

export function checkPhysics(data:Physics,links:Mount[],bindings:Binding[],devices:Device[]) {
  const nodes=new Map(links.map(m=>[m.node,m]))
  const free=data.bodies.filter(b=>b.mode==='dynamic')
  if(!finite(data.gravity,0,100)||!free.length||free.length>32||data.bodies.length>256||data.grips.length>32)
    return '请配置 1 至 32 个动态工件并检查重力参数。'
  if(links.some(m=>m.scale.some(v=>Math.abs(1-v)>1e-5)||Math.abs(Math.hypot(...m.rotation)-1)>1e-4))
    return '刚体坐标链需要单位缩放和有效旋转。'
  const identified=new Set<string>()
  const moving=new Set(free.map(b=>b.node))
  if(new Set(free.map(b=>b.id)).size!==free.length)return '动态工件编号重复。'
  for(const link of links)if(moving.has(link.parent))moving.add(link.node)
  for(const b of data.bodies) {
    const mount=nodes.get(b.node)
    if(!b.id||!b.name||!mount||identified.has(b.node)||!sizeOf(b).every(v=>finite(v,.0001,2000))||
      !finite(b.mass,0,1e6)||!['box','cylinder'].includes(b.shape)||!['dynamic','surface'].includes(b.mode)||
      !finite(b.friction,0,2)||!finite(b.bounce,0,1)||!b.velocity.every(v=>finite(v,-50000,50000)))
      return b.name+' 的刚体尺寸、坐标或材质无效。'
    identified.add(b.node)
    if(b.mode==='dynamic'&&(mount.parent||!finite(b.mass,.001,1e6)||bindings.some(m=>m.node===b.node)))
      return b.name+' 须为独立工件且质量至少为 0.001 kg。'
    if(b.mode==='surface'&&moving.has(b.node))return b.name+' 的碰撞面不可安装在动态工件下。'
  }
  const owners=new Set<string>()
  if(new Set(data.grips.map(g=>g.id)).size!==data.grips.length)return '夹持区编号重复。'
  for(const g of data.grips) {
    const key=keyOf(g.device), device=devices.find(d=>keyOf(d.id)===key)
    if(!g.id||!nodes.has(g.node)||nodes.get(g.finger)?.parent!==g.node||moving.has(g.node)||device?.kind!=='gripper'||owners.has(key)||
       !g.reach.every(v=>v>0)||!bindings.some(b=>b.node===g.finger&&b.role==='finger_l'&&b.motion==='translate'&&keyOf(b.device)===key&&b.stroke!==0))
      return g.name+' 须绑定独立的夹爪设备和夹指。'
    if(device.params.pickFrom||device.params.dropTo)return g.name+' 已使用空间夹持，请取消设备的输送带拾取和放料点。'
    owners.add(key)
  }
  return null
}
