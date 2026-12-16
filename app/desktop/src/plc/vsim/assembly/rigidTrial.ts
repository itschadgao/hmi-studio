import { DEFAULT_RELEASE_AT, type Device, type SceneAxis } from '../kernel/model.ts'
import { RigidWorld, type Control } from '../kernel/physics.ts'
import { chainPoses, type BodyPose } from '../kernel/rigid.ts'
import { moveTransform } from '../kernel/sceneTransform.ts'
import type { SpatialScene } from '../kernel/spatial.ts'
import { drive, progress, type Part } from './engine.ts'
import type { Rig } from './geometry.ts'

type Track={node:string;driver:Part;amount:number;axis:SceneAxis;motion:'rotate'|'translate'}
export interface TrialData {layout:SpatialScene;tracks:Track[];release:[string,number][]}
export function trialData(layout:SpatialScene,rigs:Map<string,Rig>,parts:Part[],devices:Device[]):TrialData {
  const tracks:Track[]=[]
  for(const p of parts)if(p.joint!=='fixed') {
    const {driver,amount}=drive(parts,p)
    const {joint,other}=rigs.get(p.id)!
    const amountSI=p.joint==='rotate'?amount:amount/1000
    tracks.push({node:joint.name,driver,amount:amountSI,axis:p.axis,motion:p.joint})
    if(other.children.length)tracks.push({node:other.name,driver,amount:-amountSI,axis:p.axis,motion:p.joint})
  }
  const release:[string,number][]=[]
  for(const d of devices)if(d.kind==='gripper')release.push([d.id,d.params.releaseAt??DEFAULT_RELEASE_AT])
  return {layout,tracks,release}
}

export function createTrial(data:TrialData) {
  const tracks=new Map(data.tracks.map(t=>[t.node,t]))
  const release=new Map(data.release)
  const physics=data.layout.physics!
  function at(t:number):Control {
    const poses=chainPoses(data.layout.links,m=>{
      const track=tracks.get(m.node)
      return track?moveTransform(m,track.axis,track.motion,track.amount*progress(track.driver,t)):m
    })
    const jaws:Control['jaws']=new Map()
    for(const grip of physics.grips) {
      const track=tracks.get(grip.finger)
      if(track)jaws.set(grip.id,{pos:progress(track.driver,t),releaseAt:release.get(grip.device)??DEFAULT_RELEASE_AT})
    }
    return {poses,jaws}
  }
  let world=new RigidWorld(physics,at(0)),last=0
  const history=new Map<number,BodyPose[]>([[0,world.snapshot()]])
  // Cache scans for scrubbing. Rebuild older intervals from the exact zero pose, never integrate backwards.
  return {
    seek(frame:number) {
      if(frame<last&&!history.has(frame)) {
        world.dispose();world=new RigidWorld(physics,at(0));last=0
        history.clear();history.set(0,world.snapshot())
      }
      while(last<frame){
        last++
        history.set(last,world.advance(10,at(last/100)))
        history.delete(last-3000)
      }
      return history.get(frame)!
    },
    dispose:()=>world.dispose(),
  }
}
