import {useEffect,useState} from 'react'
import {KitButton} from '../ui-kit/index.tsx'
import {hmiFetch} from '../workbench/api/hmiApi.ts'
import {useVariables} from '../projectVariables/useVariables.ts'
import {usePlcLicence} from '../plc/PlcModule.tsx'
import Bindings from './Bindings.tsx'
import {useLine} from './controller.ts'
import LiveMonitor from './LiveMonitor.tsx'
import DebugPanel from './DebugPanel.tsx'
import Reports from './Reports.tsx'
import {pathFor,type LineDoc} from './types.ts'
import styles from './LineStudio.module.css'

type Props={workspaceId:string;preferredId:string;refresh:number;openVariables:()=>void}
export default function LineStudio({workspaceId,preferredId,refresh,openVariables}:Props){
  const {state:vars,actions:table}=useVariables(workspaceId)
  const {state:run,actions}=useLine(workspaceId)
  const [tab,show]=useState<'binding'|'monitor'|'debug'|'reports'>(run.active?'monitor':'binding')
  const license=usePlcLicence()
  const [doc,setDoc]=useState<LineDoc|null>(null)
  const [preferred,prefer]=useState(preferredId)
  const [dirty,mark]=useState(false)
  const [error,fail]=useState('')
  useEffect(()=>{
    const ac=new AbortController()
    fail('')
    void hmiFetch<LineDoc>(pathFor(workspaceId),'GET',undefined,ac.signal).then(data=>{
      if(data.workspaceId!==workspaceId)throw Error('产线配置属于其他项目。')
      if(!ac.signal.aborted)setDoc(data)
    }).catch(e=>{if(!ac.signal.aborted)fail(e instanceof Error?e.message:'产线配置读取失败。')})
    return ()=>ac.abort()
  },[workspaceId,refresh])
  const locked=!!license||!!vars?.history||!!vars?.loop||!!vars?.sharing||run.active||run.busy
  const paused=run.live?.paused
  const canStart=doc?.plan&&!dirty&&!doc.warnings.length&&!locked&&vars?.ready&&!vars.busy
  const message=error||run.error
  const forced=Object.keys(run.live?.forces??{}).length
  const faults=Object.keys(run.live?.faults??{}).length
  return <div className={styles.panel}>
    <div className={styles.toolbar}>
      <div className={styles.tabs}>
        <button type="button" aria-pressed={tab==='binding'} onClick={()=>show('binding')}>设备绑定</button>
        <button type="button" aria-pressed={tab==='monitor'} disabled={!run.live||dirty} onClick={()=>show('monitor')}>运行监视</button>
        <button type="button" aria-pressed={tab==='debug'} disabled={!run.live||dirty} onClick={()=>show('debug')}>调试</button>
        <button type="button" aria-pressed={tab==='reports'} disabled={dirty} onClick={()=>show('reports')}>诊断报告</button>
      </div>
      <span className={styles.badge} data-active={run.active}>{run.active?(tab==='monitor'?vars?.share?.status==='connected'?'LinkScope 已连接':'':paused?'已暂停':'运行中'):dirty?'有未保存的绑定':doc?.plan?doc.plan.stations.length+' 个工位 · '+doc.plan.periodMs+' ms':'尚未绑定'}</span>
      <span className={styles.rest}/>
      <KitButton className="desktop-button" onClick={openVariables}>变量中心</KitButton>
      {!run.active?<KitButton className="desktop-button desktop-primary" disabled={!canStart}
        onClick={()=>{if(doc)void actions?.start(doc).then(ok=>{if(ok)show('monitor')})}}>启动仿真</KitButton>:<>
        <KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.control({op:paused?'resume':'pause'})}>{paused?'继续':'暂停'}</KitButton>
        {paused&&<KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.control({op:'step'})}>单拍</KitButton>}
        <KitButton className="desktop-button" disabled={run.busy} onClick={()=>void actions?.stop()}>停止仿真</KitButton>
      </>}
    </div>
    {!!message&&<p role="alert">{message}</p>}
    {tab==='binding'&&run.active&&paused&&run.live?.reason&&<p role="status">{run.live.reason}</p>}
    {tab!=='debug'&&run.active&&!!(forced||faults)&&<p role="alert">本次仿真有 {forced} 个强制点、{faults} 个工位故障。共享变量会反映调试结果，可在「调试」解除。</p>}
    {tab==='reports'?<Reports workspaceId={workspaceId} live={run.live} models={run.models} plan={run.plan} locked={!!license} error={run.error}/>:
      tab==='debug'&&run.live&&run.plan&&actions?<DebugPanel live={run.live} plan={run.plan} models={run.models} stopped={!run.active} busy={run.busy} control={actions.control}/>:
      tab==='monitor'&&run.live&&run.plan&&table?<LiveMonitor live={run.live} plan={run.plan} models={run.models} stopped={!run.active} assign={table.assign}/>:
      doc?<Bindings workspaceId={workspaceId} doc={doc} preferredId={preferred} locked={locked}
        onSaved={data=>{prefer('');setDoc(data)}} onDirty={mark} openVariables={openVariables}/>:!error&&<p role="status">正在读取设备绑定…</p>}
  </div>
}
