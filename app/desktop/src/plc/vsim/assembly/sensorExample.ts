import { normalize } from '../../sequence/engine.ts'
import { emptyVSim } from '../kernel/config.ts'
import { newProbe } from '../kernel/spatial.ts'
import { createPart, empty, type Layout } from './engine.ts'
import { Assets, exportGLB } from './geometry.ts'
import { storeModel } from './files.ts'

export function sensorStation():Layout {
  // The flag centre travels from -148 to +148 mm in one second.
  const axis=createPart('slide',[0,0,0],{name:'送料滑台',id:'rail',device:'Slide',duration:1,curve:'linear'})
  const flag=createPart('box',[0,17,0],{name:'检测块',id:'flag',parent:axis.id,size:[40,46,40],color:'#da762e',mass:.35})
  const eye=createPart('sensor',[20,35,132],{name:'到位光电',id:'eye',rotation:[0,90,0],
    probe:{...newProbe('photo'),target:'flag',input:'AtMark',range:230}})
  const meter=createPart('laser',[315,35,0],{name:'激光测距',id:'meter',rotation:[0,180,0],
    probe:{...newProbe('laser'),target:'flag',analog:'GapMM',range:550}})
  // Match the encoder shaft to the 41 mm screw centreline and the left end of the slide.
  const encoder=createPart('encoder',[-219.5-22*41/52,0,0],{name:'滑台编码器',id:'encode',scale:41/52,
    probe:{...newProbe('encoder'),target:'rail',analog:'TravelMM'}})
  const base=createPart('profile',[0,-35,0],{name:'光电支架',parent:eye.id,size:[52,35,56]})
  const foot=createPart('profile',[-12,-35,0],{name:'测距支架',parent:meter.id,size:[68,35,48]})
  return {...empty('光电定位工站'), parts:[axis,flag,eye,meter,encoder,base,foot]}
}

export const sampleSequence=()=>normalize({
  name:'光电定位步序',blockName:'FB_PhotoStop',initial:'advance',
  variables:[
    {name:'Push',type:'Bool',dir:'output'}, {name:'Home',type:'Bool',dir:'input'},
    {name:'AtMark',type:'Bool',dir:'input'}, {name:'GapMM',type:'Real',dir:'input'}, {name:'TravelMM',type:'Real',dir:'input'},
  ],
  steps:[{id:'advance',no:10,name:'前进找标',timeout:1600,actions:[{qualifier:'N',target:'Push',value:''}]},
    {id:'back',no:20,name:'滑台返回',timeout:1600,actions:[]}],
  transitions:[{id:'mark',from:'advance',to:'back',condition:'AtMark'},{id:'home',from:'back',to:'advance',condition:'Home'}],
})
export function demoConfig(sequenceId:string) {
  const config=emptyVSim(sequenceId,'光电定位工站')
  config.devices.push({id:'Slide',name:'送料滑台',kind:'cylinder',extend:'Push',retracted:'Home',
    params:{solenoid:'single',stroke:296,tExtend:1000,tRetract:1000,sensorBand:0}})
  config.faults.push({id:'blind',name:'光电常断',kind:'stuck_off',target:'AtMark',from:0,expect:'alarm'})
  return config
}
export async function buildDemo(workspaceId: string) {
  const assets=new Assets(workspaceId)
  try {
    const drawing=sensorStation()
    const config=demoConfig('')
    return (await storeModel(workspaceId,await exportGLB(drawing.parts,assets,config.devices,'photo-stop'),drawing.name)).file
  } finally {assets.dispose()}
}
