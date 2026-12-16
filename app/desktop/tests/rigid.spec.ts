import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assemble, Assets } from '../src/plc/vsim/assembly/geometry.ts'
import { frictionStation, liftStation, physicsConfig, physicsSequence } from '../src/plc/vsim/assembly/physicsExample.ts'
import { createTrial, trialData } from '../src/plc/vsim/assembly/rigidTrial.ts'
import { loadPhysics, RigidWorld, type Control } from '../src/plc/vsim/kernel/physics.ts'
import { earth, type Body, type Physics } from '../src/plc/vsim/kernel/rigid.ts'
import { checkVSim } from '../src/plc/vsim/kernel/config.ts'
import { scanFaults } from '../src/plc/vsim/kernel/analysis.ts'
import { simulate, Simulation } from '../src/plc/vsim/kernel/simulation.ts'
import { prepareReplay } from '../src/plc/vsim/scene/replay.ts'

beforeAll(loadPhysics)
const box=(id:string,change:Partial<Body>={}):Body=>({
  id,node:id,name:id,mass:1,mode:'dynamic',min:[-.05,-.05,-.05],max:[.05,.05,.05],
  shape:'box',friction:.6,bounce:0,velocity:[0,0,0],...change,
})
function control(positions:Record<string,[number,number,number]>):Control {
  return {poses:new Map(Object.entries(positions).map(([k,position])=>[k,{position,rotation:[0,0,0,1]}])),jaws:new Map()}
}
const physics=(...bodies:Body[]):Physics=>({...earth,bodies,grips:[]})

async function station(){
  const config=physicsConfig('1234567890ab'),drawing=liftStation()
  const bank=new Assets()
  vi.spyOn(bank,'load').mockImplementation(async p=>{
    const b=readFileSync(new URL('../src/plc/vsim/assembly/models/'+p.kind+'.glb',import.meta.url))
    return (await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength) as ArrayBuffer,'')).scene
  })
  const v=await assemble(drawing.parts,bank,config.devices,drawing.physics)
  config.scene={file:'scene.glb',spatial:v.spatial!,bindings:[]}
  v.scene.traverse(o=>{
    const u=o.userData
    if(u.hmi_device)config.scene.bindings.push({node:o.name,device:u.hmi_device,role:u.hmi_role,motion:u.hmi_motion??'translate',
      stroke:u.hmi_stroke??0,axis:u.hmi_axis??'X'})
  })
  v.dispose();bank.dispose()
  return config
}

describe('3D rigid body dynamics',()=>{
  it('distinguishes sliding and static friction on twin 18 degree ramps and scrubs back exactly',async()=>{
    const doc=frictionStation(),bank=new Assets()
    const view=await assemble(doc.parts,bank,[],doc.physics)
    const sim=createTrial(trialData(view.spatial!,view.rigs,doc.parts,[]))
    try {
      const start=sim.seek(0),moving=sim.seek(45),settled=sim.seek(280)
      expect(moving[0]!.center[0]-start[0]!.center[0]).toBeGreaterThan(.1)
      expect(settled[0]!.contacts).toContain('末端挡块 1')
      expect(settled[1]!.center[0]).toBeCloseTo(start[1]!.center[0],3)
      expect(sim.seek(45)).toEqual(moving)
    } finally{sim.dispose();view.dispose();bank.dispose()}
  })
  it('matches free fall and constant horizontal velocity without graphics',()=>{
    const input=control({a:[0,1,0]})
    const w=new RigidWorld(physics(box('a',{velocity:[1000,0,0]})),input)
    const r=w.advance(200,input)[0]!
    expect(r.center[1]).toBeCloseTo(1-.5*9.81*.2*.2,3)
    expect(r.velocity[1]).toBeCloseTo(-1.962,4)
    expect(r.center[0]).toBeCloseTo(.2,4)
    expect(r.contacts).toEqual([])
    w.dispose()
  })
  it('retains the grasp offset and carries horizontal velocity into free flight on release',()=>{
    const at=(x:number,pos:number)=>{
      const next=control({piece:[.01,1,0],tool:[x,1,0]})
      next.jaws.set('claw',{pos,releaseAt:.3})
      return next
    }
    const data:Physics={...physics(box('piece',{shape:'cylinder'})),gravity:0,grips:[
      {id:'claw',name:'Claw',node:'tool',device:'D',finger:'finger',reach:[.08,.08,.08],offset:[0,0,0]},
    ]}
    const world=new RigidWorld(data,at(0,0))
    try {
      expect(world.advance(10,at(0,1))[0]!.heldBy).toBe('Claw')
      const held=world.advance(100,at(.1,.7))[0]!
      expect(held.center[0]).toBeCloseTo(.11,4)
      expect(held.heldBy).toBe('Claw')
      const released=world.advance(10,at(.11,.6))[0]!
      expect(released.heldBy).toBe('')
      expect(released.velocity[0]).toBeCloseTo(1,4)
      expect(world.advance(100,at(.11,0))[0]!.center[0]).toBeCloseTo(.22,4)
    } finally {world.dispose()}
  })
  it('settles at a support, transfers momentum and rebounds',()=>{
    const input=control({a:[0,.32,0],pad:[0,.05,0]})
    const drop=(bounce:number)=>{
      const w=new RigidWorld(physics(box('a',{bounce}),box('pad',{mode:'surface'})),input)
      const states=Array.from({length:100},()=>w.advance(10,input)[0]!)
      w.dispose()
      return states
    }
    const rest=drop(0).at(-1)!
    expect(rest.contacts).toContain('pad')
    expect(rest.center[1]).toBeCloseTo(.15,3)
    expect(Math.max(...drop(.8).map(r=>r.velocity[1]))).toBeGreaterThan(1)
    const pose=control({a:[0,1,0],b:[.3,1,0]})
    const w=new RigidWorld({...physics(box('a',{velocity:[1000,0,0],mass:2,bounce:1}),box('b')),gravity:0},pose)
    const [a,b]=w.advance(300,pose)
    expect(b!.velocity[0]).toBeGreaterThan(1)
    expect(2*a!.velocity[0]+b!.velocity[0]).toBeCloseTo(2,3)
    w.dispose()
  })
  it('uses friction and interpolates a moving pusher through a coarse scan',()=>{
    const slide=(friction:number)=>{
      const input=control({a:[0,.05,0]})
      const w=new RigidWorld(physics(box('a',{friction,velocity:[1500,0,0]})),input)
      const x=w.advance(500,input)[0]!.center[0]
      w.dispose()
      return x
    }
    expect(slide(.1)).toBeGreaterThan(slide(1))
    const initial=control({a:[0,1,0],wall:[-.3,1,0]})
    const w=new RigidWorld({...physics(box('a'),box('wall',{mode:'surface'})),gravity:0},initial)
    expect(w.advance(400,control({a:[0,1,0],wall:[.1,1,0]}))[0]!.center[0]).toBeGreaterThan(.19)
    w.dispose()
  })
  it('closes the loop with a physical jaw, free release, an optical input and replay',async()=>{
    const config=await station(),seq=physicsSequence()
    expect(checkVSim(config,seq).issues).toEqual([])
    const sim=new Simulation(config,seq,{cycles:1},true)
    while(!sim.stopped)sim.tick()
    const result=sim.result()
    const replay=prepareReplay({...result,final:result.status},seq.initial,[])
    expect(result.status.stop).toBe('cycles')
    expect(replay.at(500).values.haspart).toBe(true)
    expect(replay.at(800).rigid![0]!.heldBy).toBe('取料夹爪')
    expect(replay.at(1150).rigid![0]!.center[1]).toBeGreaterThan(.30)
    expect(replay.at(1340).rigid![0]!.velocity[1]).toBeLessThan(-.3)
    expect(replay.at(1340).values.landed).toBe(false)
    expect(result.status.rigid![0]!.contacts).toContain('接料承台')
    expect(simulate(config,seq,{cycles:1}).status.t).toBe(result.status.t)
    const report=scanFaults(config,seq,{cycles:10})
    const longer=simulate(config,seq,{cycles:50})
    expect(longer.status.cycles).toBe(50)
    expect(longer.status.rigid![0]!.contacts).toContain('接料承台')
    expect(report.baseline?.cycles).toBe(10)
    expect(report.scenarios.map(s=>s.stepNo)).toEqual([10,30])
  })
  it('cannot pick outside the capture volume and rejects conflicting conveyor ownership',async()=>{
    const config=await station(),seq=physicsSequence()
    config.scene.spatial!.physics!.grips[0]!.offset[0]+=.1
    const miss=simulate(config,seq,{cycles:1})
    expect(miss.status.stop).toBe('fault')
    expect(miss.status.stepNo).toBe(10)
    expect(miss.status.values.haspart).toBe(false)
    const device=config.devices[1]!
    if(device.kind==='gripper')device.params.dropTo={device:'Feed',at:0}
    expect(checkVSim(config,seq).issues.some(i=>i.text.includes('空间夹持'))).toBe(true)
  })
})
