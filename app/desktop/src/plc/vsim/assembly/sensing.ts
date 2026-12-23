import { type Object3D } from 'three'
import type { Device } from '../kernel/model.ts'
import { sampleSpace, type SpatialScene } from '../kernel/spatial.ts'
import { conveyorTrack, drive, progress, type Part, type Vec } from './engine.ts'
import type { Rig } from './geometry.ts'
import { beltSections } from './placement.ts'
import { earth, type PhysicsOptions } from '../kernel/rigid.ts'

/** Persist only the rigid coordinate frames, never visual geometry or a recorded animation. */
export function makeSpatial(parts: Part[], rigs: Map<string,Rig>,options:PhysicsOptions=earth,sections=beltSections(parts),item={length:.04,side:.04}):SpatialScene|undefined {
  if(!parts.some(p=>p.probe||p.rigid))return
  const result:SpatialScene={probes:[],targets:[],links:[]}
  if(parts.some(p=>p.rigid))result.physics={...options,bodies:[],grips:[]}
  const known=new Set<string>()
  function include(node:Object3D) {
    if(known.has(node.name))return
    const parent=node.parent
    if(parent&&parent.name)include(parent)
    known.add(node.name)
    result.links.push({node:node.name,parent:parent?.name??'',position:node.position.toArray(),rotation:node.quaternion.toArray(),scale:node.scale.toArray()})
  }
  for(const p of parts) {
    const rig=rigs.get(p.id)!
    const rigid=p.rigid
    if(rigid?.mode==='grip') {
      include(rig.joint)
      result.physics!.grips.push({id:p.id,name:p.name,node:rig.base.name,finger:rig.joint.name,device:p.device,
        offset:rigid.offset.map(v=>v*p.scale/1000) as Vec,reach:rigid.reach.map(v=>v*p.scale/1000) as Vec})
    }
    if(p.probe) {
      include(rig.base)
      result.probes.push({...p.probe,id:p.id,name:p.name,node:rig.base.name,offset:p.probe.offset.map(x=>x*p.scale) as Vec})
    } else for(const shape of rig.shapes) {
      const node=shape.node===rig.base.name?rig.base:shape.node===rig.joint.name?rig.joint:rig.other
      include(node)
      if(rigid&&rigid.mode!=='grip') {
        const {mode,shape:form,velocity,friction,bounce}=rigid
        result.physics!.bodies.push({...shape,id:p.id,name:p.name,mass:p.mass??1,mode,shape:form,velocity,friction,bounce})
        if(shape.max.some((v,i)=>v-shape.min[i]!<.0001))throw new Error(p.name+' 的碰撞体尺寸须至少为 0.1 mm。')
      }
      if(!parts.some(t=>t.probe&&(t.probe.target==='*'||t.probe.target===p.id)))continue
      const track=conveyorTrack(p)
      const section=sections.get(p.id)
      const belt=track&&section
        ? {device:p.device,...track,side:item.side,...(item.length>item.side?{length:item.length}:{}),...(section.end-section.start<1?{start:section.start,end:section.end}:{})}:undefined
      if(belt)include(rig.base)
      result.targets.push({...shape,id:p.id,name:p.name,mass:p.mass??1,motion:p.joint,...(belt?{belt:{...belt,node:rig.base.name}}:{})})
    }
  }
  return result
}

export function trialReadings(parts:Part[],rigs:Map<string,Rig>,layout:SpatialScene,devices:Device[]) {
  const objects=new Map<string,Object3D>()
  rigs.forEach(r=>{for(const o of [r.base,r.joint,r.other])objects.set(o.name,o)})
  return (seconds:number)=>sampleSpace(layout,node=>{
    const o=objects.get(node)!
    o.updateWorldMatrix(true,false)
    const e=o.matrixWorld.elements
    return {position:[e[12],e[13],e[14]],basis:[[e[0],e[1],e[2]],[e[4],e[5],e[6]],[e[8],e[9],e[10]]]}
  },[],devices,target=>{
    const {driver,amount}=drive(parts,parts.find(p=>p.id===target.id)!)
    const position=amount*progress(driver,seconds)
    const speed=(position-amount*progress(driver,seconds-.001))*1000
    return {position,speed,rotary:target.motion==='rotate'}
  })
}
