import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assemble, Assets } from '../src/plc/vsim/assembly/geometry.ts'
import {
  builtins, checkLayout, createPart, drive, duplicate, instrumentProbe, matchInstrument, pose, progress, removeBranch, reparent, showroom,
  robot, splitNode, station, totalTime,
} from '../src/plc/vsim/assembly/engine.ts'
import { checkingCell, packagingCell, pumpingSkid, tendingCell, wrappingCell } from '../src/plc/vsim/assembly/factoryExamples.ts'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'
import { simulate } from '../src/plc/vsim/kernel/simulation.ts'
import type { Conveyor, Cylinder } from '../src/plc/vsim/kernel/model.ts'
import { bindingTransform } from '../src/plc/vsim/kernel/sceneTransform.ts'
import { newProbe } from '../src/plc/vsim/kernel/spatial.ts'

const position = (matrix: ReturnType<typeof pose>) => new Vector3().setFromMatrixPosition(matrix).toArray().map(v=>+v.toFixed(5))
const catalog = async (kind: string) => {
  const buffer = readFileSync(new URL('../src/plc/vsim/assembly/models/' + kind + '.glb', import.meta.url))
  const bytes = buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength) as ArrayBuffer
  return (await new GLTFLoader().parseAsync(bytes,'')).scene
}

describe('assembly kinematics',()=>{
  it('composes the two planar links and the vertical axis in the four-axis example',()=>{
    const {parts}=robot()
    checkLayout(parts)
    const wrist=parts.find(p=>p.name.startsWith('J4'))!
    expect(position(pose(parts,wrist))).toEqual([305,243,0])
    // 260 mm at 64 degrees plus 220 mm at 64-110 degrees. Y drops by 110 mm.
    const [x,y,z]=position(pose(parts,wrist,totalTime(parts)))
    const a=64*Math.PI/180,b=-46*Math.PI/180
    expect(x).toBeCloseTo(-175+260*Math.cos(a)+220*Math.cos(b),4)
    expect(y).toBe(133)
    expect(z).toBeCloseTo(-260*Math.sin(a)-220*Math.sin(b),4)
  })
  it('rotates a mounted slide in its parent frame and preserves world pose when detached',()=>{
    const table=createPart('box',[10,20,30],{joint:'rotate',axis:'Y',stroke:90,pivot:[0,50,0]})
    const axis=createPart('box',[100,0,0],{parent:table.id,joint:'translate',stroke:200})
    const parts=[table,axis]
    expect(position(pose(parts,axis))).toEqual([110,70,30])
    // The radius reaches 300 mm and +X rotates to -Z.
    expect(position(pose(parts,axis,2))).toEqual([10,70,-270])
    const free=reparent(parts,axis,'')
    expect(position(pose([free],free))).toEqual([110,70,30])
    expect(()=>reparent(parts,table,axis.id)).toThrow(/自身或下级/)
  })
  it('propagates signed gear and screw ratios with a single source clock',()=>{
    const motor=createPart('servo',[0,0,0],{stroke:720,delay:1,duration:2})
    const gear=createPart('motor',[0,0,0],{source:motor.id,ratio:-.5})
    const slide=createPart('slide',[0,0,0],{source:gear.id,ratio:20})
    const parts=[motor,gear,slide]
    checkLayout(parts)
    const d=drive(parts,slide)
    expect(d.driver).toBe(motor)
    expect(d.amount).toBe(-20)
    expect(totalTime(parts)).toBe(3)
    expect([0,1,2,3,4].map(t=>d.amount*progress(d.driver,t))).toEqual([-0,-0,-10,-20,-20])
    expect(station().parts.find(p=>p.kind==='slide')?.ratio).toBe(20)
  })
  it('copies whole branches with remapped references; deletion preserves surviving travel',()=>{
    const {parts}=station()
    const block=duplicate(parts,parts[0]!.id,2,[500,0,0])
    checkLayout(block.parts)
    expect(block.parts).toHaveLength(parts.length*3)
    const last=block.parts.slice(-parts.length)
    expect(last[0]!.position[0]).toBe(1000)
    const slide=last.find(p=>p.kind==='slide')!
    expect(slide.source).toBe(last.find(p=>p.kind==='servo')!.id)
    const rest=removeBranch(block.parts,slide.source)
    checkLayout(rest)
    expect(rest.find(p=>p.id===slide.id)).toMatchObject({source:'',stroke:210})
    expect(()=>duplicate(parts,parts[0]!.id,32,[1,0,0])).toThrow(/128/)
  })
  it('rejects missing, cyclic or fixed drives and malformed transforms',()=>{
    const a=createPart('motor')
    const b=createPart('motor',[0,0,0],{source:a.id})
    expect(()=>checkLayout([b])).toThrow(/缺失/)
    expect(()=>checkLayout([{...a,source:b.id},b])).toThrow(/循环/)
    expect(()=>checkLayout([{...a,joint:'fixed'},b])).toThrow(/固定/)
    expect(()=>checkLayout([{...a,position:[0,NaN,0]}])).toThrow()
    expect(()=>checkLayout([{...a,scale:0}])).toThrow()
    expect(()=>checkLayout([a,{...b,ratio:1e6}])).toThrow(/范围/)
  })
})

describe('assembly meshes',()=>{
  it('selects dedicated models for legacy instruments without changing calibration or custom assets',async()=>{
    const bank=new Assets()
    const load=vi.spyOn(bank,'load').mockImplementation(p=>catalog(p.kind))
    const target=createPart('slide')
    const probes=(['photo','laser','encoder'] as const).map(kind=>createPart('sensor',[1,2,3],{
      name:'光电传感器 2',probe:{...newProbe(kind),target:target.id,analog:'Value',offset:[32,45,7]},
    }))
    const view=await assemble([target,...probes],bank,[])
    try {
      expect(load.mock.calls.map(([part])=>part.kind)).toEqual(['slide','sensor','laser','encoder'])
      expect(matchInstrument(probes[1]!)).toMatchObject({name:'激光测距仪 2',size:[83,75,46],position:[1,2,3]})
      expect(matchInstrument({...probes[2]!,name:'送料反馈'})).toMatchObject({name:'送料反馈',kind:'encoder'})
      expect(view.spatial!.probes.every(p=>p.analog==='Value'&&p.offset[0]===32)).toBe(true)
      const custom=createPart('custom',undefined,{asset:'a'.repeat(64),probe:newProbe('laser')})
      expect(matchInstrument(custom)).toBe(custom)
    } finally {view.dispose();bank.dispose()}
  })
  it('loads all shipped GLBs and verifies each moving subassembly',async()=>{
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(p=>catalog(p.kind))
    const stand=showroom()
    expect(stand.parts).toHaveLength(12)
    const parts=[...stand.parts,...builtins.filter(k=>!stand.parts.some(p=>p.kind===k)).map(k=>createPart(k))]
    expect(parts).toHaveLength(101)
    expect(parts.map(p=>p.kind).sort()).toEqual([...builtins].sort())
    const view=await assemble(parts,bank,[])
    const names=new Set<string>()
    view.scene.traverse(o=>{
      if (!o.name) return
      expect(names.has(o.name)).toBe(false)
      names.add(o.name)
    })
    for (const item of parts) {
      const rig=view.rigs.get(item.id)!
      if(item.joint!=='fixed')expect(rig.joint.children.length).toBeGreaterThan(0)
      rig.move(1)
    }
    view.scene.updateMatrixWorld(true)
    for(const p of parts) {
      const xyz = view.rigs.get(p.id)!.joint.getWorldPosition(new Vector3()).multiplyScalar(1000)
      expect(xyz.distanceTo(new Vector3().setFromMatrixPosition(pose(parts,p,1)))).toBeLessThan(1e-6)
    }
    view.dispose()
  })
  it('keeps the robot wrist level while it reaches into the machine',()=>{
    const {parts}=tendingCell()
    checkLayout(parts)
    const flange=parts.find(p=>p.kind==='robotflange')!
    const at=(seconds:number)=>new Vector3().setFromMatrixPosition(pose(parts,flange,seconds))
    const facing=(seconds:number)=>new Vector3(1,0,0).transformDirection(pose(parts,flange,seconds))
    // Infeed side first, then the machine door, then a horizontal 205 mm reach.
    expect(at(0).toArray().map(v=>Math.round(v)||0)).toEqual([835,1060,0])
    expect(at(3).toArray().map(v=>Math.round(v)||0)).toEqual([0,1060,-835])
    expect(at(5).toArray().map(v=>Math.round(v)||0)).toEqual([0,1024,-1040])
    expect(facing(5).z).toBeCloseTo(-1,6)
  })
  it('meets every pipe flange on the pumping skid',()=>{
    const {parts}=pumpingSkid()
    checkLayout(parts)
    const point=(name:string,local:[number,number,number])=>{
      const part=parts.find(p=>p.name===name)!
      return new Vector3(...local).applyMatrix4(pose(parts,{...part,joint:'fixed'}))
    }
    for(const [a,p,b,q] of [
      ['立式储罐',[0,109.5,0],'罐底弯头',[0,309,0]],['罐底弯头',[209,100,0],'进口蝶阀',[-30,120,0]],
      ['进口蝶阀',[30,120,0],'吸入管',[-305.5,100,0]],['吸入管',[305.5,100,0],'离心泵',[272.5,170,0]],
      ['离心泵',[160,382.5,-62],'出口立管',[-305.5,100,0]],['出口立管',[305.5,100,0],'出口弯头',[0,309,0]],
      ['出口弯头',[209,100,0],'气动调节阀',[-154.5,110,0]],['气动调节阀',[154.5,110,0],'电磁流量计',[-154,110,0]],
    ] as const) expect(point(a,[...p]).distanceTo(point(b,[...q])),`${a} → ${b}`).toBeLessThan(2.5)
  })
  it('loads the roller path and exports the same conveyor geometry to workpiece sensing',async()=>{
    const roller=createPart('roller',undefined,{device:'Feed',scale:1.5})
    const probe=createPart('sensor',undefined,{probe:{...instrumentProbe('photo'),items:true,target:roller.id}})
    const belt:Conveyor={kind:'conveyor',id:'Feed',name:'Feed',run:'Push',params:{speed:100,length:756,exit:'stop',sensors:[],spawn:null}}
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(item=>catalog(item.kind))
    const drawing=await assemble([roller,probe],bank,[belt])
    try {
      const path=drawing.spatial!.targets[0]!.belt!
      expect(path.span).toBeCloseTo(.756)
      expect(path.surface).toBeCloseTo(.273)
      for(const i of [0,1]){
        const node=drawing.scene.getObjectByName(roller.id+'_path_00'+i)!
        expect(node.userData).toMatchObject({hmi_role:'path',hmi_device:'Feed'})
        expect(node.position.x).toBeCloseTo(i ? .378 : -.378)
        expect(node.position.y).toBeCloseTo(.293)
      }
    } finally {drawing.dispose();bank.dispose()}
  })

  it('numbers one path through every section of a belt and splits its length between them',async()=>{
    const [second,first]=[600,0].map(x=>createPart('conveyor',[x,0,0],{device:'Feed',joint:'fixed',stroke:0,moving:''}))
    const probe=createPart('sensor',undefined,{probe:{...instrumentProbe('photo'),items:true,target:second!.id}})
    const belt:Conveyor={kind:'conveyor',id:'Feed',name:'Feed',run:'Push',params:{speed:100,length:1128,partLength:300,exit:'stop',sensors:[],spawn:null}}
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(item=>catalog(item.kind))
    const drawing=await assemble([second!,first!,probe],bank,[belt])
    try {
      const xs=[first!.id+'_path_000',first!.id+'_path_001',second!.id+'_path_002',second!.id+'_path_003']
        .map(name=>drawing.scene.getObjectByName(name)!.getWorldPosition(new Vector3()).x)
      ;[-.264,.264,.336,.864].forEach((x,i)=>expect(xs[i]).toBeCloseTo(x))
      const track=drawing.spatial!.targets[0]!.belt!
      expect(track).toMatchObject({side:.2,length:.3})
      expect(drawing.scene.getObjectByName(first!.id+'_path_000')!.position.y).toBeCloseTo(.274)
      expect(track.start).toBeCloseTo(600/1128)
      expect(track.end).toBe(1)
    } finally {drawing.dispose();bank.dispose()}
  })

  it('moves the suction head with its carriage and rotates only the pallet load',async()=>{
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(item=>catalog(item.kind))
    const line=packagingCell().parts
    checkLayout(line)
    const head=line.find(p=>p.kind==='vacuum')!
    const [x,y]=position(pose(line,head,0))
    const final=position(pose(line,head,totalTime(line)))
    expect(final[0]!-x!).toBeCloseTo(537.5)
    expect(final[1]!-y!).toBeCloseTo(-38)
    const parts=wrappingCell().parts
    checkLayout(parts)
    const view=await assemble(parts,bank,[])
    try {
      const item=parts.find(p=>p.kind==='carton')!
      const cabinet=parts.find(p=>p.kind==='cabinet')!
      expect(position(pose(parts,cabinet,1))).toEqual(position(pose(parts,cabinet)))
      expect(position(pose(parts,item,1))).not.toEqual(position(pose(parts,item)))
      expect(view.trial!(1.25)[0]!.value).toBeCloseTo(180)
    }finally{view.dispose();bank.dispose()}
  })

  it('drives the load from the rodless carriage and gates return on both scale and camera',async()=>{
    const config=checkingConfig('1234567890ab'), seq=checkingSequence()
    const parts=checkingCell(true).parts
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(p=>catalog(p.kind))
    const view=await assemble(parts,bank,config.devices)
    try{
      const axis=view.rigs.get(parts.find(p=>p.kind==='rodless')!.id)!
      const readings=(t:number)=>{
        view.rigs.forEach(r=>r.move(t))
        return view.trial!(t)
      }
      expect(readings(0).map(r=>r.raw)).toEqual([false,false])
      const arrival=readings(2.5)
      expect(arrival.map(r=>r.raw)).toEqual([true,true])
      expect(arrival[0]!.value).toBe(2.5)
      expect(arrival[1]!.value).toBeCloseTo(0,1)
      config.scene={file:'scene.glb',spatial:view.spatial!,bindings:[{
        device:'Transfer',role:'rod',motion:'translate',node:axis.joint.name,axis:'X',stroke:axis.joint.userData.hmi_stroke}]}
      const result=simulate(config,seq,{cycles:1})
      expect(result.status.stop).toBe('cycles')
      expect(result.status.cycles).toBe(1)
      expect(result.coverage.missedTransitions).toEqual([])
      const lost=simulate(config,seq,{cycles:1,fault:config.faults[0]!})
      expect(lost.status.stop).toBe('fault')
      expect(lost.status.stepNo).toBe(20)
      config.scene.spatial!.targets[0]!.mass=3.2
      expect(simulate(config,seq,{cycles:1}).status.stop).toBe('fault')
    }finally{view.dispose();bank.dispose()}
  })

  it('keeps the same part placement when splitting a named node from a scaled GLB',async()=>{
    const raw=new Group(), body=new Mesh(new BoxGeometry()), pivot=new Group()
    body.name='Body'; pivot.name='Hub'
    raw.add(body,pivot)
    pivot.add(new Mesh(new BoxGeometry()))
    pivot.position.set(.1,.15,0)
    const a=createPart('custom',[10,0,0],{asset:'a'.repeat(64),scale:2})
    const bank=new Assets()
    vi.spyOn(bank,'load').mockResolvedValue(raw)
    const view=await assemble([a],bank,[])
    const hub=view.rigs.get(a.id)!.names.find(n=>n.name==='Hub')!
    const result=splitNode([a],a,hub)
    expect(result.parts[1]!.position).toEqual([200,300,0])
    const after=await assemble(result.parts,bank,[])
    const meshes: Mesh[]=[]
    after.scene.traverse(o=>{if(o instanceof Mesh)meshes.push(o)})
    expect(meshes).toHaveLength(2)
    expect(meshes[1]!.getWorldPosition(new Vector3()).toArray().map(v=>+v.toFixed(5))).toEqual([.21,.3,0])
    expect(raw.children).toHaveLength(2)
    after.dispose();view.dispose()
  })
  it('uses the same position as the running simulation for a tagged cylinder and emits a local zone',async()=>{
    const p=createPart('cylinder',[0,0,0],{device:'Cyl',zone:true})
    const c:Cylinder={id:'Cyl',kind:'cylinder',name:'气缸',extend:'Extend',extended:'Out',retracted:'In',params:{solenoid:'single',tExtend:1000,tRetract:1000,stroke:100}}
    const bank=new Assets()
    vi.spyOn(bank,'load').mockImplementation(item=>catalog(item.kind))
    const view=await assemble([p],bank,[c])
    const rig=view.rigs.get(p.id)!
    const tags=rig.joint.userData
    expect(tags).toMatchObject({hmi_axis:'X',hmi_device:'Cyl',hmi_role:'rod',hmi_stroke:.1})
    const pose0={position:rig.joint.position.toArray(),rotation:rig.joint.quaternion.toArray(),scale:rig.joint.scale.toArray()}
    const live=bindingTransform(pose0,{node:rig.joint.name,device:'Cyl',role:tags.hmi_role,motion:tags.hmi_motion,axis:tags.hmi_axis,stroke:tags.hmi_stroke},
      c,{kind:'cylinder',pos:.5,dir:1,moving:true})
    rig.move(1)
    expect(rig.joint.position.x).toBeCloseTo(.132,9)
    expect(rig.joint.position.toArray()).toEqual(live.position)
    expect(rig.joint.children.some(child=>child.userData.hmi_role==='zone'&&!child.visible)).toBe(true)
    view.dispose()
  })
})
