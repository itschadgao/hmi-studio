import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assemble, Assets } from '../src/plc/vsim/assembly/geometry.ts'
import { createPart, duplicate, removeBranch } from '../src/plc/vsim/assembly/engine.ts'
import { demoConfig, sampleSequence, sensorStation } from '../src/plc/vsim/assembly/sensorExample.ts'
import { checkVSim } from '../src/plc/vsim/kernel/config.ts'
import type { Binding, Conveyor, Part, SceneVector, VSim } from '../src/plc/vsim/kernel/model.ts'
import { localAffine } from '../src/plc/vsim/kernel/sceneTransform.ts'
import { simulate, Simulation } from '../src/plc/vsim/kernel/simulation.ts'
import { compileSpace, newProbe, sampleSpace, validateSpace, type Mount, type Probe, type SpatialScene,
  type Station, type Target } from '../src/plc/vsim/kernel/spatial.ts'
import { prepareReplay } from '../src/plc/vsim/scene/replay.ts'

const seq=sampleSequence()
const sid='1234567890ab'
const mount=(node:string,position:SceneVector=[0,0,0],parent=''):Mount=>({
  node,parent,position,rotation:[0,0,0,1],scale:[1,1,1],
})
const probe=(changes:Partial<Probe>={}):Station=>({...newProbe('photo'),offset:[0,0,0],id:'eye',node:'eye',name:'Eye',target:'flag',...changes})
const flag:Target={id:'flag',name:'Block',node:'flag',mass:1.2,min:[-.01,-.02,-.03],max:[.01,.02,.03],motion:'fixed'}
const space=(p:Station,point:SceneVector=[.1,0,0]):SpatialScene=>({
  probes:[p],targets:[flag],links:[mount('eye'),mount('flag',point)],
})
const sense=(scene:SpatialScene,parts:Part[]=[],devices:Conveyor[]=[])=>sampleSpace(scene,
  node=>localAffine(scene.links.find(l=>l.node===node)!),parts,devices,()=>({position:0,speed:0,rotary:false}))[0]!
const belt:Conveyor={kind:'conveyor',id:'Feed',name:'Feed',run:'Push',params:{speed:100,length:1000,exit:'stop',sensors:[],spawn:null}}

describe('spatial sensing in device coordinates',()=>{
  it('clips rays at both ends, handles grazing and rotated surfaces and chooses the nearest part',()=>{
    const s=space(probe({kind:'laser',range:90}))
    expect(sense(s).value).toBeCloseTo(90)
    s.probes[0]!.range=89
    expect(sense(s)).toMatchObject({raw:false,value:-1})
    s.probes[0]!.range=300
    s.links[1]!.rotation=[0,Math.SQRT1_2,0,Math.SQRT1_2]
    expect(sense(s).value).toBeCloseTo(70)
    s.probes[0]!.target='*'
    s.targets.push({...flag,id:'near',node:'near',name:'Nearest'})
    s.links.push(mount('near',[.02,.02,0]))
    expect(sense(s)).toMatchObject({raw:true,hit:'Nearest'})
    expect(sense(space(probe(),[-.02,0,0])).raw).toBe(false)
    expect(sense(space(probe(),[0,0,0])).value).toBe(0)
  })

  it('uses surface gap for proximity and the rotated rectangular field for limits',()=>{
    const s=space(probe({kind:'proximity',range:14}),[0,.03,.04])
    expect(sense(s).raw).toBe(false)
    s.probes[0]!.range=15
    expect(sense(s).value).toBeCloseTo(Math.sqrt(200))
    const limit=space(probe({kind:'limit',width:20,height:120}),[.05,.07,0])
    expect(sense(limit).raw).toBe(true)
    limit.links[0]!.rotation=[Math.SQRT1_2,0,0,Math.SQRT1_2]
    expect(sense(limit).raw).toBe(false)
  })

  it('counts one mass per body even when two jaws overlap the weighing volume',()=>{
    const s=space(probe({kind:'weight',target:'*'}))
    s.targets.push({...flag},{...flag,id:'b',mass:2})
    expect(sense(s)).toMatchObject({raw:true,value:3.2,unit:'kg'})
    s.probes[0]!.range=50
    expect(sense(s)).toMatchObject({raw:false,value:0})
  })

  it('restricts vision and mass to on-belt items and uses the part quality flag',()=>{
    const s=space(probe({kind:'vision',items:true,axis:'-Y',offset:[0,300,0]}),[0,0,0])
    s.targets=[{...flag,belt:{device:'Feed',node:'flag',span:.528,surface:.174,side:.04}}]
    const parts:Part[]=[{id:'p1',at:{device:'Feed',s:550},attrs:{ok:false}},{id:'p2',at:{held:'Grip'}},
      {id:'p3',at:{device:'other',s:500}},{id:'p4',at:{device:'Feed',s:980}}]
    const r=sense(s,parts,[belt])
    expect(r).toMatchObject({raw:false,hit:'p1'})
    expect(r.value).toBeCloseTo(26.4)
    parts[0]!.attrs={ok:true}
    expect(sense(s,parts,[belt]).raw).toBe(true)
    // The same place on the second half of a longer line sees only the workpieces that reached it.
    s.targets[0]!.belt={...s.targets[0]!.belt!,start:.5,end:1}
    expect(sense(s,parts,[belt]).hit).toBe('')
    parts[3]!.at={device:'Feed',s:775}
    expect(sense(s,parts,[belt])).toMatchObject({hit:'p4'})
    expect(sense(s,parts,[belt]).value).toBeCloseTo(26.4)
    s.targets[0]!.belt={device:'Feed',node:'flag',span:.528,surface:.174,side:.04}
    s.probes[0]!.kind='weight'
    expect(sense(s,parts,[belt]).value).toBe(1.2)
    const paths:Binding[]=[0,1].map(i=>({device:'Feed',node:'flag_path_00'+i,role:'path',motion:'translate',axis:'X',stroke:0}))
    expect(validateSpace(s,paths,[belt])).toBeNull()
    expect(validateSpace(s,paths.slice(1),[belt])).toContain('路径')
  })

  it('measures signed rotary position, speed and counts without wrapping',()=>{
    const s=space(probe({kind:'encoder',count:400}))
    s.targets=[{...flag,motion:'rotate'}]
    s.probes.push({...s.probes[0]!,id:'v',measure:'speed'},{...s.probes[0]!,id:'n',measure:'pulses'})
    const compiled=compileSpace(s,[{node:'flag',device:'Slide',role:'rod',motion:'rotate',stroke:-720,axis:'X'}],demoConfig(sid).devices)
    const read=(t:number,pos:number)=>compiled.sample(t,()=>({kind:'cylinder',pos,dir:1,moving:true}),[]).map(r=>r.value)
    expect(read(0,0)[1]).toBe(0)
    expect(read(500,.75)).toEqual([-540,-1080,-600])
    expect(read(750,.5)).toEqual([-360,720,-400])
  })

  it('requires sustained detection on both edges before inverting the switch',()=>{
    const s=space(probe({delay:20,normallyClosed:true}))
    const compiled=compileSpace(s,[{node:'flag',device:'Slide',role:'rod',motion:'translate',stroke:.1,axis:'Y'}],demoConfig(sid).devices)
    const at=(t:number,pos:number)=>compiled.sample(t,()=>({kind:'cylinder',pos,dir:1,moving:true}),[])[0]!.active
    expect([at(0,0),at(10,1),at(20,0),at(30,0),at(40,0),at(50,1),at(70,1)]).toEqual([true,true,true,true,false,false,true])
    expect(compiled.pending()).toBe(false)
  })
})

async function station(x=20) {
  const config=demoConfig(sid)
  const {parts}=sensorStation()
  expect(parts.filter(p=>p.probe).map(p=>p.kind)).toEqual(['sensor','laser','encoder'])
  parts.find(p=>p.id==='eye')!.position[0]=x
  const bank=new Assets()
  vi.spyOn(bank,'load').mockImplementation(async p=>{
    const buffer=readFileSync(new URL('../src/plc/vsim/assembly/models/'+p.kind+'.glb',import.meta.url))
    return (await new GLTFLoader().parseAsync(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength) as ArrayBuffer,'')).scene
  })
  const drawing=await assemble(parts,bank,config.devices)
  try {
    const joint=drawing.rigs.get('rail')!.joint
    config.scene={file:'scene.glb',spatial:drawing.spatial!,bindings:[{device:'Slide',node:joint.name,role:'rod',
      axis:'X',motion:'translate',stroke:joint.userData.hmi_stroke}]}
    drawing.rigs.forEach(r=>r.move(.5))
    const trial=drawing.trial!(.5)
    expect(trial.map(r=>r.raw)).toEqual([x===20,true,true])
    expect(trial[1]!.value).toBeCloseTo(273)
    expect(trial[2]!.value).toBeCloseTo(148)
    return config
  } finally {drawing.dispose();bank.dispose()}
}
function run(config:VSim,blind=false) {
  const sim=new Simulation(config,seq,{cycles:1,...(blind?{fault:config.faults[0]!}:{})},true)
  while(!sim.stopped)sim.tick()
  const result=sim.result()
  return prepareReplay({...result,final:result.status},seq.initial,[])
}

describe('assembly to sequence and replay',()=>{
  it.each([[20,510,1010],[80,720,1430]])('moves the return edge with the mounting position X=%i',async(x,edge,end)=>{
    const config=await station(x)
    expect(checkVSim(config,seq).issues).toEqual([])
    const replay=run(config)
    expect(replay.at(edge-1).values.atmark).toBe(false)
    const frame=replay.at(edge)
    expect(frame.step).toBe('back')
    expect(frame.values.atmark).toBe(true)
    expect(frame.readings![0]!.hit).toBe('检测块')
    expect(frame.values.gapmm).toBeCloseTo(421-(edge-10)*.296)
    expect(frame.values.travelmm).toBeCloseTo((edge-10)*.296)
    expect(replay.end).toBe(end)
    expect(simulate(config,seq,{cycles:1}).status.t).toBe(end)
  })
  it('forces a stuck input after sampling and times out if the target is unreachable',async()=>{
    const replay=run(await station(),true)
    expect(replay.at(510).readings![0]!.raw).toBe(true)
    expect(replay.at(510).values.atmark).toBe(false)
    expect(replay.end).toBe(1610)
    expect(simulate(await station(240),seq,{cycles:1}).status.stop).toBe('fault')
  })
  it('checks IO type, exclusive writers, opt-in replacement and encoder bindings',async()=>{
    const config=await station()
    const [eye,laser]=config.scene.spatial!.probes
    const errors=()=>checkVSim(config,seq).errors
    eye!.input='Push';expect(errors()).toBeGreaterThan(0)
    eye!.input='GapMM';expect(errors()).toBeGreaterThan(0)
    eye!.input='Home';expect(errors()).toBeGreaterThan(0)
    eye!.replace=true;expect(errors()).toBe(0)
    laser!.input='home';laser!.replace=true;expect(errors()).toBeGreaterThan(0)
    laser!.input='';config.scene.bindings[0]!.role='body'
    expect(errors()).toBeGreaterThan(0)
  })
  it('remaps copied targets, releases IO and clears dangling target references',()=>{
    const base=createPart('box')
    const target=createPart('box',[100,0,0],{parent:base.id})
    const eye=createPart('sensor',[0,0,0],{parent:base.id,probe:probe({input:'Mark',target:target.id})})
    const copies=duplicate([base,target,eye],base.id,1,[0,0,100]).parts
    expect(copies[5]!.probe).toMatchObject({target:copies[4]!.id,input:''})
    expect(removeBranch(copies,target.id).find(p=>p.id===eye.id)!.probe?.target).toBe('')
  })
})
