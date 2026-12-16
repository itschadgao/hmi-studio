// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import Monitor from '../src/closedLoop/Monitor.tsx'
import type { Meter, Setup } from '../src/closedLoop/types.ts'

vi.mock('../src/plc/vsim/scene/webgl.ts', () => ({inspectWebGL2:()=>({available:false})}))
vi.mock('../src/WorkbenchContext.tsx', () => ({useProjectApi:()=>({sceneUrl:()=>'/scene'})}))
const meter:Meter = {ticks:1,elapsedMs:20,wallMs:21,cycles:0,lastMs:3,p95:4,maxMs:5,jitter:2,overruns:1,skipped:2,bytes:64,issues:['超时'],events:['启动'],frame:null}
const setup:Setup = {vsimId:'',sceneRevision:'',configUpdatedAt:'',sequenceId:'',sequenceUpdatedAt:'',periodMs:20,
  signals:Array.from({length:2000},(_,i)=>({id:String(i),name:'变量'+i,port:'Port'+i,unit:'',type:'int',direction:i<1000?'command':'feedback'}))}
afterEach(cleanup)
describe('closed loop monitor',()=>{
  it('limits rows, filters direction and preserves signal index',()=>{
    render(<Monitor setup={setup} config={null} meter={meter} latest={{seq:7,timeMs:1,values:setup.signals.map((_,i)=>i)}} stopped={false}/> )
    expect(screen.getByText('运行中 · 实时读数')).toBeTruthy()
    expect(screen.getByText('变量99')).toBeTruthy()
    expect(screen.queryByText('变量100')).toBeNull()
    fireEvent.change(screen.getByLabelText('筛选方向'),{target:{value:'feedback'}})
    expect(screen.getByText('变量1000')).toBeTruthy()
    expect(screen.getByText('1000')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('搜索端口'),{target:{value:'Port1999'}})
    expect(screen.getByText('变量1999')).toBeTruthy()
    expect(screen.getByText('1999')).toBeTruthy()
    expect(screen.getByText('超时')).toBeTruthy()
  })
  it('shows frozen values and measurements when WebGL is unavailable',()=>{
    const config = {id:'x',sceneInfo:{nodes:[],revision:'1',warnings:[],size:0,triangles:0},scene:{file:'scene.glb',bindings:[]},devices:[]} as any
    const frame = {t:20,states:{},values:{},step:'',cycles:0,readings:[{id:'s',name:'测距',hit:'工件',value:12,unit:'mm',kind:'distance'}]} as any
    render(<Monitor setup={{...setup,signals:setup.signals.slice(0,1)}} config={config} meter={{...meter,frame}} latest={{seq:1,timeMs:1,values:[42]}} stopped/>)
    expect(screen.getByText('已停止 · 历史读数冻结')).toBeTruthy()
    expect(screen.getByText(/无法使用 WebGL/)).toBeTruthy()
    expect(screen.getByText('12 mm')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
  })
})
