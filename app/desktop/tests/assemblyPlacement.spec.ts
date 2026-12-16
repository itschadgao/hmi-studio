import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assemble, Assets } from '../src/plc/vsim/assembly/geometry.ts'
import { createPart, instrumentProbe, type Part, type Vec } from '../src/plc/vsim/assembly/engine.ts'
import { initialPosition, placePart, worldBounds, worldPoint } from '../src/plc/vsim/assembly/placement.ts'

async function drawing(parts: Part[]) {
  const assets=new Assets()
  vi.spyOn(assets,'load').mockImplementation(async part=>{
    const data=readFileSync(new URL('../src/plc/vsim/assembly/models/'+part.kind+'.glb',import.meta.url))
    return (await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer,'')).scene
  })
  const view=await assemble(parts,assets,[])
  view.scene.updateMatrixWorld(true)
  return view
}
const mm=(vector:Vector3)=>vector.multiplyScalar(1000).toArray().map(v=>+v.toFixed(3)||0)
const zero:Vec=[0,0,0]

// Mirror test_assembly_placement.py and verify independently against the Three.js rigs.
it('matches the MCP shaft-end placement example with a 20 mm gap',async()=>{
  const slide=createPart('slide',[0,100,0],{id:'slide',source:'servo',ratio:20})
  const servo=createPart('servo',zero,{id:'servo',rotation:[0,180,0]})
  const parts=[slide,servo]
  servo.position=placePart(parts,servo,'shaftEnd',slide,'shaftEnd',[20,0,0])
  expect(servo.position).toEqual([372.5,97,0])
  expect(worldPoint(parts,slide,'shaftEnd')).toEqual([251,141,0])
  expect(worldPoint(parts,servo,'shaftEnd')).toEqual([271,141,0])
  const view=await drawing(parts)
  try {
    const end=(id:string,coord:Vec)=>mm(view.rigs.get(id)!.base.localToWorld(new Vector3(...coord).multiplyScalar(.001)))
    expect(end('slide',[251,41,0])).toEqual([251,141,0])
    expect(end('servo',[101.5,44,0])).toEqual([271,141,0])
  } finally {view.dispose()}
})

it('places a payload on a rotated, scaled slider and follows its actual carriage',async()=>{
  const slide=createPart('slide',[100,300,-80],{id:'slide',rotation:[0,90,0],scale:2})
  const box=createPart('box',zero,{id:'carton',size:[20,40,25],parent:'slide'})
  const parts=[box,slide]
  box.position=placePart(parts,box,'bottom',slide,'movingTop',[12,0,5])
  expect(box.position).toEqual([12,35.75,5])
  expect(worldPoint(parts,slide,'joint')).toEqual([100,394,216])
  expect(worldPoint(parts,slide,'movingTop')).toEqual([100,429.75,216])
  expect(worldPoint(parts,box,'origin')).toEqual([105,429.75,204])
  const view=await drawing(parts)
  try {
    const base=view.rigs.get('carton')!.base
    const actual=new Box3().setFromObject(base,true)
    expect({min:mm(actual.min),max:mm(actual.max)}).toEqual(worldBounds(parts,box))
    view.rigs.get('slide')!.move(slide.duration)
    expect(mm(base.getWorldPosition(new Vector3()))).toEqual([105,429.75,-92])
  } finally {view.dispose()}
})

it('uses mesh extents on insertion, keeps a dropped origin on its grid and measures mounted probes',()=>{
  const vacuum=createPart('vacuum')
  vacuum.position=initialPosition([],vacuum,[35,0,-5])
  expect(vacuum.position).toEqual([35,-77.4,-5])
  expect(worldBounds([vacuum],vacuum)?.min[1]).toBe(0)
  const conveyor=createPart('conveyor',zero,{rotation:[0,90,0]})
  const servo=createPart('servo')
  servo.position=initialPosition([conveyor],servo)
  expect(worldBounds([servo],servo)!.min[0]-worldBounds([conveyor],conveyor)!.max[0]).toBeGreaterThanOrEqual(60)
  const probe=createPart('sensor',zero,{scale:2,rotation:[0,0,90],probe:instrumentProbe('photo')})
  probe.position=placePart([probe,conveyor],probe,'probe',conveyor,'surface',[0,10,0])
  expect(worldPoint([probe],probe,'probe')).toEqual([0,184,0])
  expect(worldBounds([],createPart('custom'))).toBeUndefined()
})
