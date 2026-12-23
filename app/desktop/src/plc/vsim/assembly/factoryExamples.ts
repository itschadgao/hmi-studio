import { createPart, empty, instrumentProbe, sixAxisRobot, type Layout, type Part, type Vec } from './engine.ts'

// Coordinates are in mm. The moving vacuum head is attached to the gantry carriage.
// Its minimum height is set against the lid. The box stays on the roller bed.
export function packagingCell():Layout {
  const beam=createPart('gantry',[0,0,0],{name:'横移龙门',scale:1.25,stroke:537.5,duration:2.4})
  const head=createPart('vacuum',[0,-228.5,89],{name:'真空升降头',scale:.62,parent:beam.id,stroke:38,delay:2.4,duration:.7})
  const box=createPart('carton',[200,182.5,89],{name:'待取包装箱',scale:.18,mass:1.8})
  const cabinet=createPart('cabinet',[-615,0,-355],{scale:.54})
  return {...empty('包装输送与龙门定位'),parts:[
    beam,head,createPart('roller',[200,0,89],{rotation:[0,90,0],duration:2.4}),box,
    createPart('pallet',[-231,0,136],{scale:.29}),
    ...[-311,-206,-101].flatMap((x,i)=>[-1,1].map((z,j)=>createPart('carton',[x,40.5,136+z*50],{name:'托盘箱 '+(i*2+j+1),scale:.24,mass:2.5}))),
    cabinet,createPart('panel',[0,326,101],{parent:cabinet.id,scale:.78}),
    createPart('stacklight',[-110,521,0],{parent:cabinet.id,scale:.56}),
    createPart('fence',[-87,0,-383],{scale:.65}),
    createPart('fence',[586,0,-383],{scale:.65}),
    createPart('profile',[364,0,89],{size:[32,224,32]}),
    createPart('sensor',[348,151,89],{rotation:[0,180,0],name:'包装箱到位',
      probe:{...instrumentProbe('photo'),target:box.id}}),
  ]}
}

// Start with an unloaded scale. The approach, weighing and return can be inspected on the timeline.
export function checkingCell(linked = false):Layout {
  const slide=createPart('rodless',[-376,0,290],{name:'检重滑台',scale:1.7,stroke:505,duration:2.5,
    device:linked?'Transfer':''})
  const item=createPart('carton',[132.8,-36.2,-290],{name:'样箱 · 2.5 kg',scale:.61,mass:2.5,parent:slide.id})
  const camera=createPart('vision',[0,89,-265],{name:'外观检测',rotation:[0,-90,0],
    probe:{...instrumentProbe('vision'),target:item.id,range:330,width:140,height:140,input:linked?'Seen':'',analog:linked?'OffsetMM':''}})
  const stand=(name:string,position:Vec,size:Vec):Part=>createPart('box',position,{name,size,color:'#52697a'})
  return {...empty('称重与视觉检测'),parts:[
    createPart('scale',[0,0,0],{name:'检重秤',probe:{...instrumentProbe('weight'),target:item.id,analog:linked?'WeightKg':''}}),
    item,camera,stand('相机支座',[0,0,-282],[74,89,95]),
    stand('上料平台',[-452,0,0],[449,58,332]),
    slide,
    createPart('box',[0,49,-161],{name:'推料悬臂',parent:slide.id,size:[15,23,378],color:'#8c9ba8'}),
    createPart('box',[0,-11,-290],{name:'推板',parent:slide.id,size:[15,60,140],color:'#246b92'}),
    createPart('stacklight',[326,0,-125]),
    createPart('panel',[335,43,64],{scale:.68,rotation:[-12,0,0]}),
    stand('显示支架',[335,0,47],[128,52,55]),
  ]}
}

// The pallet is mounted on the turntable. The film carriage remains on the fixed mast.
export function wrappingCell():Layout {
  const deck=createPart('wrapper',[0,0,0],{name:'缠膜工位',duration:5,stroke:720,curve:'linear'})
  const pallet=createPart('pallet',[0,16.5,0],{name:'待包装托盘',parent:deck.id,scale:.255})
  const cartons:Part[]=[]
  for(let layer=0;layer<3;layer++)for(const x of [-98,0,98])for(const z of [-42,42]){
    cartons.push(createPart('carton',[x,36+layer*64,z],
      {name:'第 '+(layer+1)+' 层 · 箱 '+(cartons.length%6+1),scale:.23,parent:pallet.id,mass:1.8}))
  }
  return {...empty('托盘码垛与缠膜转台'),parts:[
    deck,pallet,...cartons,createPart('cabinet',[435,0,-95],{scale:.42}),
    createPart('panel',[435,241,-18],{scale:.65}),createPart('stacklight',[478,405,-112],{scale:.5}),
    createPart('fence',[70,0,-329],{scale:.88}),
    createPart('encoder',[-358,0,176],{name:'转盘角度',rotation:[0,23,0],
      probe:{...instrumentProbe('encoder'),target:deck.id}}),
  ]}
}

// J1 turns from the infeed to the machine after the door opens. J2 and J3 cancel out, so the wrist stays level.
export function tendingCell():Layout {
  const robot=sixAxisRobot()
  const strokes=[90,20,-20,0,0,90], delays=[1.2,3,3,3,3,2]
  robot.forEach((p,i)=>Object.assign(p,{stroke:strokes[i],delay:delays[i],duration:1.8}))
  return {...empty('六轴机器人机床上下料'),parts:[
    ...robot,
    createPart('gripper',[132,0,0],{name:'工件夹爪',rotation:[0,0,90],parent:robot[5]!.id,delay:4.8,duration:.5}),
    createPart('cnc',[180,0,-1650],{duration:1.2}),
    createPart('roller',[960,0,0],{name:'上料辊道',scale:2}),
    createPart('tote',[1100,365,0],{name:'毛坯料箱',scale:.6,rotation:[0,90,0]}),
    createPart('cabinet',[-1250,0,-1600]),
    createPart('panel',[-1250,560,-1400],{scale:.9}),
    createPart('fence',[-860,0,557],{rotation:[0,90,0]}),createPart('fence',[-860,0,-488],{rotation:[0,90,0]}),
    createPart('fence',[-337,0,1080]),
    createPart('safetydoor',[726,0,1080],{delay:5.4,duration:1}),
    createPart('lightcurtain',[1690,0,0],{rotation:[0,90,0]}),
  ]}
}

// Every flange face meets the next one. The process line starts at the tank outlet and is 170 mm above the floor.
export function pumpingSkid():Layout {
  const leg=(i:number)=>{
    const a=Math.PI/6+i*2*Math.PI/3
    return createPart('round',[Math.round(300*Math.cos(a)),0,-Math.round(300*Math.sin(a))],{name:'储罐支墩 '+(i+1),size:[150,269,150],color:'#7f8d98'})
  }
  return {...empty('储罐与离心泵管路'),parts:[
    createPart('tank',[0,269,0]),leg(0),leg(1),leg(2),
    createPart('leveltx',[-190,1761,0],{scale:.5}),
    createPart('elbow',[0,70,0],{name:'罐底弯头'}),
    createPart('butterfly',[239,50,0],{name:'进口蝶阀',duration:1.5}),
    createPart('pipeline',[575,70,0],{name:'吸入管'}),
    createPart('pump',[1154,0,0],{rotation:[0,180,0],delay:1.5,duration:4,stroke:2880}),
    createPart('pipeline',[1094,689,62],{name:'出口立管',rotation:[0,0,90]}),
    createPart('elbow',[994,1303,62],{name:'出口弯头',rotation:[180,0,0]}),
    createPart('controlvalve',[1358,1093,62],{delay:2.5,duration:1.5}),
    createPart('flowmeter',[1668,1093,62]),
    createPart('box',[1812,0,62],{name:'管架',size:[50,1103,50],color:'#52697a'}),
    createPart('cabinet',[1500,0,-620]),
  ]}
}
