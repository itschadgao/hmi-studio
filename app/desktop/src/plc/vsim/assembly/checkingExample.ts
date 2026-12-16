import { normalize } from '../../sequence/engine.ts'
import { emptyVSim } from '../kernel/config.ts'
import { checkingCell } from './factoryExamples.ts'
import { Assets, exportGLB } from './geometry.ts'
import { saveDesign, storeModel } from './files.ts'
import type { Layout } from './engine.ts'

export const checkingSequence = () => normalize({
  name: '检重与视觉复核', blockName:'FB_WeightVision', initial:'feed',
  variables:[
    {name:'FeedBox',type:'Bool',dir:'output'}, {name:'Home',type:'Bool',dir:'input'},
    {name:'AtEnd',type:'Bool',dir:'input'}, {name:'Seen',type:'Bool',dir:'input'},
    {name:'WeightKg',type:'Real',dir:'input'}, {name:'OffsetMM',type:'Real',dir:'input'},
  ],
  steps:[
    {id:'feed',no:10,name:'送至秤台',timeout:3500,actions:[{qualifier:'N',target:'FeedBox',value:''}]},
    {id:'check',no:20,name:'确认重量和位置',timeout:1200,actions:[{qualifier:'N',target:'FeedBox',value:''}]},
    {id:'back',no:30,name:'样箱退回',timeout:3500,actions:[]},
  ],
  transitions:[
    {id:'sent',from:'feed',to:'check',condition:'AtEnd'},
    {id:'verified',from:'check',to:'back',condition:'StepTime >= T#300ms AND Seen AND WeightKg >= 2.3 AND WeightKg <= 2.7 AND OffsetMM >= -5 AND OffsetMM <= 5'},
    {id:'reset',from:'back',to:'feed',condition:'Home AND NOT Seen AND WeightKg < 0.01'},
  ],
})

export function checkingConfig(sequenceId:string) {
  const config=emptyVSim(sequenceId,'称重与视觉检测')
  config.devices.push({id:'Transfer',name:'检重滑台',kind:'cylinder',extend:'FeedBox',extended:'AtEnd',retracted:'Home',
    params:{solenoid:'single',stroke:505,tExtend:2500,tRetract:2500,sensorBand:0}})
  config.faults.push({id:'lost',name:'相机未检出样箱',kind:'stuck_off',target:'Seen',from:0,expect:'alarm'})
  return config
}

// Keep the project-owned assembly on retry. An applied GLB always records the actual source id.
export async function buildCheckingCell(workspaceId:string, state:{ design?:Layout }) {
  const assets=new Assets(workspaceId)
  try {
    const layout=state.design ??= await saveDesign(checkingCell(true),workspaceId)
    const glb=await exportGLB(layout.parts,assets,checkingConfig('').devices,layout.id)
    return (await storeModel(workspaceId,glb,layout.name)).file
  } finally { assets.dispose() }
}
