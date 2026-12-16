import { normalize } from '../../sequence/engine.ts'
import { emptyVSim } from '../kernel/config.ts'
import { defaultRigid, earth } from '../kernel/rigid.ts'
import { newProbe } from '../kernel/spatial.ts'
import { createPart, empty, type Layout, type Vec } from './engine.ts'
import { Assets, exportGLB } from './geometry.ts'
import { storeModel } from './files.ts'

export function liftStation():Layout {
  const rail=createPart('slide',[105,260,0],{name:'垂直模组',id:'lift',rotation:[0,0,90],stroke:200,device:'Lift',delay:.35,duration:.9})
  const jaw=createPart('gripper',[0,108,0],{name:'取料夹爪',id:'jaw',rotation:[0,0,-90],parent:rail.id,
    stroke:6,device:'Grip',duration:.25,rigid:{...defaultRigid('grip'),reach:[24,22,36],hold:1.2}})
  const work=createPart('box',[-50,104,0],{name:'金属工件',id:'blank',size:[32,32,44],color:'#eb812c',mass:.35,
    rigid:{...defaultRigid('dynamic'),bounce:.05}})
  const pad=createPart('box',[-50,92,0],{name:'接料承台',id:'pad',size:[126,12,114],color:'#277978',
    rigid:{...defaultRigid('surface'),friction:.78,bounce:.025}})
  const stops=[-1,1].flatMap(side=>[
    createPart('box',[-50+side*23,104,0],{name:side===1?'右定位边':'左定位边',size:[10,6,48],color:'#445f73',
      rigid:{...defaultRigid('surface'),bounce:.02}}),
    createPart('box',[-50,104,side*29],{name:side===1?'前定位边':'后定位边',size:[56,6,10],color:'#445f73',
      rigid:{...defaultRigid('surface'),bounce:.02}}),
  ])
  const eye=createPart('sensor',[-50,68,116],{name:'落料光电',id:'eye',rotation:[0,90,0],
    probe:{...newProbe('photo'),target:'blank',input:'Landed',range:200,delay:80}})
  const profile=(name:string,position:Vec,size:Vec)=>createPart('profile',position,{name,size})
  const bracket=(name:string,position:Vec,size:Vec)=>createPart('box',position,{name,size,parent:rail.id,
    rotation:[0,0,-90],color:'#647787'})
  return {...empty('夹取落料工站'),physics:{...earth},parts:[
    work,rail,jaw,bracket('提升连接板',[-20,31,0],[28,122,64]),bracket('夹具悬臂',[102,79,0],[126,16,68]),
    pad,...stops,eye,profile('底座',[-8,0,0],[324,22,298]),profile('模组安装座',[81,22,0],[94,5,116]),
    profile('承台左支撑',[-93,22,0],[26,70,88]),profile('承台右支撑',[-7,22,0],[26,70,88]),
    profile('光电立柱',[-50,22,116],[44,46,46]),
  ]}
}

export function physicsSequence() {
  const actions=(...names:string[])=>names.map(target=>({qualifier:'N',target,value:''}))
  return normalize({name:'夹取落料步序',blockName:'FB_RigidLift',initial:'pick',
    variables:[...['CloseJaw','Raise'].map(name=>({name,dir:'output',type:'Bool'})),
      ...['HasPart','Closed','Opened','Up','Down','Landed'].map(name=>({name,dir:'input',type:'Bool'}))],
    steps:[
      {id:'pick',no:10,name:'合爪拾料',timeout:1200,actions:actions('CloseJaw')},
      {id:'lift',no:20,name:'夹持提升',timeout:1800,actions:actions('CloseJaw','Raise')},
      {id:'release',no:30,name:'松爪等落料',timeout:1800,actions:actions('Raise')},
      {id:'lower',no:40,name:'下降复位',timeout:1800,actions:[]},
    ],
    transitions:[
      {id:'taken',from:'pick',to:'lift',condition:'Closed AND HasPart'},
      {id:'top',from:'lift',to:'release',condition:'Up AND NOT Landed'},
      {id:'arrived',from:'release',to:'lower',condition:'Opened AND Landed'},
      {id:'bottom',from:'lower',to:'pick',condition:'Down'},
    ],
  })
}

export function frictionStation():Layout {
  const a=Math.PI/10,c=Math.cos(a),s=Math.sin(a)
  const pair=[1,-1].flatMap((side,index)=>{
    const z=side*73,rotation:Vec=[0,0,-18]
    const point=(along:number,height:number):Vec=>[+(along*c+height*s).toFixed(2),+(120-along*s+height*c).toFixed(2),z]
    const surface={...defaultRigid('surface'),friction:.2,bounce:.05}
    const load=createPart('box',point(-205,12.1),{
      name:index?'高摩擦滑块':'低摩擦滑块',rotation,size:[56,34,54],color:index?'#3374b3':'#ed7f32',mass:.5,
      rigid:{...defaultRigid('dynamic'),friction:index?1.1:.08,bounce:.05},
    })
    return [load,createPart('box',point(0,0),{name:'斜面 '+(index+1),rotation,size:[540,12,106],color:'#93a9b7',rigid:surface}),
      createPart('box',point(241,12),{name:'末端挡块 '+(index+1),rotation,size:[16,46,106],color:'#34505f',rigid:{...surface,bounce:.35}}),
      ...[-195,195].map(x=>createPart('profile',[x,16,z],{name:'斜面支架',size:[24,104-x*s/c,84]}))]
  })
  return {...empty('斜面摩擦对照'),physics:{...earth},parts:[...pair,
    createPart('box',[0,0,0],{name:'底板',size:[566,16,292],color:'#465768',rigid:defaultRigid('surface')})]}
}

export function physicsConfig(sequenceId:string) {
  const config=emptyVSim(sequenceId,'夹取落料工站')
  config.devices.push({id:'Lift',name:'垂直模组',kind:'cylinder',extend:'Raise',extended:'Up',retracted:'Down',
    params:{solenoid:'single',stroke:200,tExtend:900,tRetract:850,sensorBand:0}},
    {id:'Grip',name:'取料夹爪',kind:'gripper',close:'CloseJaw',closed:'Closed',opened:'Opened',part:'HasPart',
      params:{kind:'jaw',tClose:250,tOpen:250,releaseAt:.3}})
  config.faults.push({id:'miss',name:'夹爪不动作',kind:'no_move',target:'Grip',from:0,expect:'alarm'},
    {id:'blind',name:'落料光电常断',kind:'stuck_off',target:'Landed',from:0,expect:'alarm'})
  return config
}
export async function buildPhysicsDemo(workspaceId: string) {
  const assets=new Assets(workspaceId),layout=liftStation()
  try {
    const model=await exportGLB(layout.parts,assets,physicsConfig('').devices,'rigid-lift',layout.physics)
    return (await storeModel(workspaceId,model,layout.name)).file
  } finally {assets.dispose()}
}
