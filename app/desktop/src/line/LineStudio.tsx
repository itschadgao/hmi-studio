import {useEffect,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {KitButton} from '../ui-kit/index.tsx'
import {IconPlusOutlineRegular} from '../ui-primitives.ts'
import {hmiFetch} from '../workbench/api/hmiApi.ts'
import {useVariables} from '../projectVariables/useVariables.ts'
import {usePlcLicence} from '../plc/PlcModule.tsx'
import Bindings from './Bindings.tsx'
import {useLine} from './controller.ts'
import LiveMonitor from './LiveMonitor.tsx'
import DebugPanel from './DebugPanel.tsx'
import Reports from './Reports.tsx'
import StationFlow from './StationFlow.tsx'
import {pathFor,runningPlan,warningsFor,type LineDoc} from './types.ts'
import {createVSimApi,type VSimSummary} from '../plc/vsim/vsimApi.ts'
import styles from './LineStudio.module.css'

type Props={workspaceId:string;preferredId:string;refresh:number;openVariables:()=>void;openScene?:((vsimId:string)=>void)|undefined
  /** Set on a station page: only this station, without the tools for joining several. */
  station?:{id:string;name:string};openLine?:(()=>void)|undefined;onDirty?:((dirty:boolean)=>void)|undefined
  /** Set on the line page: how to reach and arrange the stations. */
  line?:{busy:boolean;add():void;open(id:string):void;reordered():void}
  /** Where the page header takes the run buttons. */
  actions?:HTMLElement|null;reports?:ReactNode}
export default function LineStudio({workspaceId,preferredId,refresh,openVariables,openScene,station,openLine,onDirty,line,actions:header,reports}:Props){
  const {state:vars,actions:table}=useVariables(workspaceId)
  const {state:run,actions}=useLine(workspaceId)
  const [tab,show]=useState<'binding'|'monitor'|'debug'|'reports'>(run.active?'monitor':'binding')
  const license=usePlcLicence()
  const [doc,setDoc]=useState<LineDoc|null>(null)
  const [preferred,prefer]=useState(preferredId)
  const [dirty,mark]=useState(false)
  const [error,fail]=useState('')
  const [all,setAll]=useState<VSimSummary[]|null>(null)
  const [version,reload]=useState(0)
  const [moving,setMoving]=useState(false)
  useEffect(()=>actions?.watch(),[actions])
  useEffect(()=>{onDirty?.(dirty);return ()=>onDirty?.(false)},[dirty,onDirty])
  // An agent can start the line while this page shows the bindings.
  useEffect(()=>{if(run.active)show('monitor')},[run.active])
  useEffect(()=>{
    let live=true
    if(!station&&line||doc?.plan)void createVSimApi(workspaceId).list().then(({vsims,order=[]})=>{
      if(live)setAll([...vsims].sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id)))
    }).catch(e=>{if(live&&!station)fail(e instanceof Error?e.message:'工站列表读取失败。')})
    return ()=>{live=false}
  },[workspaceId,doc,!!station,!!line])
  useEffect(()=>{
    const ac=new AbortController()
    fail('')
    void hmiFetch<LineDoc>(pathFor(workspaceId),'GET',undefined,ac.signal).then(data=>{
      if(data.workspaceId!==workspaceId)throw Error('仿真配置属于其他项目。')
      if(!ac.signal.aborted)setDoc(data)
    }).catch(e=>{if(!ac.signal.aborted)fail(e instanceof Error?e.message:'仿真配置读取失败。')})
    return ()=>ac.abort()
  },[workspaceId,refresh,version])
  const locked=!!license||!!vars?.history||!!vars?.loop||!!vars?.sharing||run.active||run.busy
  const paused=run.live?.paused
  const planned=doc?.plan?runningPlan(doc.plan,station?.id).stations:[]
  const flat=all?.filter(v=>!v.hasScene&&planned.some(s=>s.vsimId===v.id))??[]
  // One run at a time. It may belong to the line or to another station.
  const elsewhere=!!station&&(run.active||run.busy)&&!!run.plan&&!run.plan.stations.some(s=>s.vsimId===station.id)
  const joint=!!station&&run.active&&(run.plan?.stations.length??0)>1&&!elsewhere
  const canStart=!!planned.length&&!dirty&&!warningsFor(doc!,planned.map(s=>s.vsimId)).length&&!locked&&vars?.ready&&!vars.busy
  const message=error||run.error
  const arrange=(order:string[])=>{
    if(moving)return
    const before=all
    setMoving(true);fail('')
    setAll(rows=>rows&&[...rows].sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id)))
    void hmiFetch(pathFor(workspaceId,'/order'),'POST',{order}).then(()=>{reload(n=>n+1);line?.reordered()},e=>{
      setAll(before);fail(e instanceof Error?e.message:'工站顺序保存失败。')
    }).finally(()=>setMoving(false))
  }
  const forced=Object.keys(run.live?.forces??{}).length
  const faults=Object.keys(run.live?.faults??{}).length
  if(elsewhere||joint)return <div className={styles.panel}>
    <p role="status">{joint?'此工站正在联合运行。':'「'+run.models.map(m=>m.config.name).join('、')+'」正在运行。请先停止，再运行此工站。'}</p>
    <div className={styles.toolbar}>
      {joint&&openLine&&<KitButton className="desktop-button desktop-primary" onClick={openLine}>打开仿真页</KitButton>}
      <KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.stop()}>停止仿真</KitButton>
    </div>
  </div>
  const runButtons=!run.active?<KitButton className="desktop-button desktop-primary" disabled={!canStart}
        onClick={()=>{if(doc)void actions?.start(doc,station?.id).then(ok=>{if(ok)show('monitor')})}}>{line?'联合运行':'启动仿真'}</KitButton>:<>
        <KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.control({op:paused?'resume':'pause'})}>{paused?'继续':'暂停'}</KitButton>
        {paused&&<KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.control({op:'step'})}>单拍</KitButton>}
        <KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.stop()}>停止仿真</KitButton>
      </>
  if(line&&all&&!all.length)return <div className={styles.panel}>
    {!!message&&<p role="alert">{message}</p>}
    <div className={styles.empty}><strong>还没有工站</strong>
      <span>一个工站包含设备、3D 场景和控制逻辑。建好后按加工顺序排列。</span>
      <KitButton className="desktop-button desktop-primary" disabled={line.busy} onClick={line.add}><IconPlusOutlineRegular size={14}/>新建工站</KitButton></div>
    {reports}
  </div>
  const needsBinding=!planned.length||!!doc&&!!warningsFor(doc,planned.map(s=>s.vsimId)).length
  return <div className={styles.panel}>
    {line&&header&&createPortal(<>
      <KitButton className="desktop-button" onClick={openVariables}>变量中心</KitButton>
      <KitButton className="desktop-button" disabled={line.busy||run.active} onClick={line.add}><IconPlusOutlineRegular size={14}/>工站</KitButton>
      {runButtons}
    </>,header)}
    {line&&doc&&all&&<StationFlow stations={all} doc={doc} live={run.live} active={run.active} locked={locked||dirty} fixed={locked||dirty||moving||line.busy}
      open={line.open} bind={id=>{prefer(id);show('binding')}} arrange={arrange}/>}
    <div className={styles.toolbar}>
      <div className={styles.tabs}>
        <button type="button" aria-pressed={tab==='binding'} onClick={()=>show('binding')}>设备绑定</button>
        <button type="button" aria-pressed={tab==='monitor'} disabled={!run.live||dirty} onClick={()=>show('monitor')}>运行监视</button>
        <button type="button" aria-pressed={tab==='debug'} disabled={!run.live||dirty} onClick={()=>show('debug')}>调试</button>
        <button type="button" aria-pressed={tab==='reports'} disabled={dirty} onClick={()=>show('reports')}>诊断报告</button>
      </div>
      <span className={styles.badge} data-active={run.active}>{run.active?(tab==='monitor'?vars?.share?.status==='connected'?'LinkScope 已连接':'':paused?'已暂停':'运行中'):dirty?'有未保存的绑定':planned.length?(station?'':planned.length+' 个工站 · ')+doc!.plan!.periodMs+' ms':'尚未绑定'}</span>
      <span className={styles.rest}/>
      {!line&&<><KitButton className="desktop-button" onClick={openVariables}>变量中心</KitButton>{runButtons}</>}
    </div>
    {!!message&&<p role="alert">{message}</p>}
    {tab==='binding'&&<p className={styles.hint}>{!line?'把设备信号绑定到项目变量后启动。外部程序写入命令，设备返回到位信号。'
      :'联合运行由外部程序（PLC、LinkScope 或 Python）控制，工站关联的逻辑只在单独运行时执行。'+(needsBinding?'请先把各工站的命令绑定到项目变量并保存，再联合运行。':'')}</p>}
    {tab==='binding'&&!run.active&&!!flat.length&&<div className={styles.missing} role="status">
      <span>{flat.map(v=>'「'+v.name+'」').join('')}还没有 3D 场景，运行时只能看到数据。</span>
      {openScene&&<KitButton className="desktop-button" disabled={dirty} onClick={()=>openScene(flat[0]!.id)}>选择 3D 场景</KitButton>}</div>}
    {tab==='binding'&&run.active&&paused&&run.live?.reason&&<p role="status">{run.live.reason}</p>}
    {tab!=='debug'&&run.active&&!!(forced||faults)&&<p role="alert">本次仿真有 {forced} 个强制点、{faults} 个工站故障。共享变量会反映调试结果，可在「调试」解除。</p>}
    {tab==='reports'?<><Reports workspaceId={workspaceId} live={run.live} models={run.models} plan={run.plan} locked={!!license} error={run.error}/>{reports}</>:
      tab==='debug'&&run.live&&run.plan&&actions?<DebugPanel live={run.live} plan={run.plan} models={run.models} stopped={!run.active} busy={run.busy} control={actions.control}/>:
      tab==='monitor'&&run.live&&run.plan&&table?<LiveMonitor live={run.live} plan={run.plan} models={run.models} stopped={!run.active} assign={table.assign}
        source={vars?.share?vars.share.status==='connected'?'LinkScope 已连接，由外部程序写入命令':'已共享变量，等待 LinkScope 连接':'尚未连接外部程序，可在右侧手动写入变量'} openScene={openScene}/>:
      doc?<Bindings single={!!station} workspaceId={workspaceId} doc={doc} preferredId={preferred} locked={locked}
        onSaved={data=>{prefer('');setDoc(data)}} onDirty={mark}/>:!error&&<p role="status">正在读取设备绑定…</p>}
  </div>
}
