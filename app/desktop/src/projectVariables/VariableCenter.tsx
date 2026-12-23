import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import { usePlcLicence } from '../plc/PlcModule.tsx'
import { useDataSource, type Frame, type Reading } from '../linkscope/source.ts'
import { useVariables } from './useVariables.ts'
import { capacity, external, feeds, formatValue, goodValue, labelFor, newVariable, qualityNames, sourceNames, targetNames,
  typeNames, type Clip, type Quality, type Target, type Variable } from './model.ts'
import { Playback } from './SignalFeed.tsx'
import type { VariableStore, View } from './store.ts'
import { canShareSource } from './share.ts'
import { ImportVariables, VariableEditor } from './VariableEditor.tsx'
import { LinkScopeShare, LinkScopeSharePicker } from './LinkScopeShare.tsx'
import styles from './VariableCenter.module.css'

const stamp=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'})
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
const kinds:Record<string,string>={scope:'示波器',pid:'PID 分析',motion:'运动分析',vsim:'3D 数据驱动'}
type Modal = {kind:'edit';v:Variable}|{kind:'import'|'record'|'share'}|{kind:'remove';v:Variable}|{kind:'open';clip:Clip}
const pageSize=100
function routesFor(routes:Record<string,string>,v:Variable) {
  const slots:Record<string,string>={sp:'设定值',pv:'过程值',out:'输出',target:'目标位置',position:'实际位置',speed:'速度'}
  return Object.entries(routes).filter(([,id])=>id===v.id).map(([key])=>{
    const [group,field]=key.split(':')
    return (kinds[group!]??group)+' · '+(slots[field!]??(group==='vsim'?field:field!.toUpperCase()))
  })
}

function Trace({frames,v,cursor}:{frames:Frame[];v:Variable;cursor:number}) {
  const subset=frames.slice(Math.max(0,cursor-119),cursor+1)
  const points=subset.map(f=>f.values[v.id]).map(p=>p?.q==='good'?Number(p.value):null)
  const good=points.filter((p):p is number=>p!==null)
  if(good.length<2)return null
  const min=Math.min(...good), max=Math.max(...good)
  const mag=Math.max(Math.abs(min),Math.abs(max),1)
  let move=true, d=''
  for(const [i,n] of points.entries()) {
    if(n===null){move=true;continue}
    const x=3+i*274/Math.max(1,points.length-1)
    const y=min===max?25:44-38*(n/mag-min/mag)/(max/mag-min/mag)
    d+=move?'M'+x+' '+y:v.type==='bool'?'H'+x+'V'+y:'L'+x+' '+y
    move=false
  }
  return <div className={styles.trace}><svg aria-hidden="true" viewBox="0 0 280 50" preserveAspectRatio="none">
    <path d="M0 6H280M0 25H280M0 44H280" stroke="var(--line)" strokeDasharray="3 3"/>
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
  </svg><small>{stamp.format(subset[0]!.timeMs)} – {stamp.format(subset.at(-1)!.timeMs)} · {good.length} 个有效点</small></div>
}

const VariableRow=memo(function VariableRow({v,quality,value,issue,selected,shared,role,loopSlot,forced,select,edit}:{
  v:Variable; quality:Quality; value:Reading['value']; issue:string|undefined; selected:boolean; shared:boolean
  role:string|undefined; loopSlot:string|undefined; forced:boolean; select:(id:string)=>void; edit:((v:Variable)=>void)|undefined
}) {
  const ok=quality==='good'&&(!issue||shared)
  return <button type="button" className={styles.row} aria-pressed={selected} onClick={()=>select(v.id)}
    onDoubleClick={edit?()=>edit(v):undefined}>
    <span><b title={v.name}>{v.name}</b><small>{typeNames[v.type]}{v.unit?' · '+v.unit:''}</small></span>
    <span title={ok?String(value):issue} className={styles.value} data-ok={ok}>
      {ok?formatValue(value):issue&&!shared?'待核对':qualityNames[quality]}</span>
    <span title={labelFor(v)}>{shared?'LinkScope 共享':role??loopSlot??sourceNames[v.source]}
      {forced?<small className={styles.warn}>仿真强制</small>:shared&&role&&<small>{role}</small>}
      {!shared&&!loopSlot&&external(v.source)&&v.signal?.mode==='demo'&&<small>演示源</small>}</span>
    <span>{v.targets.length}</span>
  </button>
})

/** A generated waveform and the value left by a finished run are readable, but not a live reading. */
function standing(state:View,v:Variable,overlaid:boolean):''|'wave'|'last' {
  if(overlaid)return ''
  if(v.source==='simulation')return 'wave'
  const last=!state.history&&v.source==='station'&&!v.targets.some(ref=>state.targets.some(t=>t.id===ref.id&&t.owner===state.station))
  return last?'last':''
}
const standingNames={wave:'测试波形',last:'上次运行值'}

function Inspector({state,v,targets,locked,shared,open,actions}:{
  state:View; v:Variable; targets:Map<string,Target>; locked:boolean; shared:boolean; open:(m:Modal)=>void; actions:VariableStore['actions']
}) {
  const frame=state.currentFrame
  const point=frame?.values[v.id]
  const routes=routesFor(state.feed?.bindings??{},v)
  const slot=(state.loop??state.clip?.loop)?.signals.find(s=>s.id===v.id)
  const stations=state.line?.stations.flatMap((s,i)=>s.signals.filter(item=>item.id===v.id)
    .map(item=>'工位 '+(i+1)+' · '+item.port+(item.direction==='feedback'?' 反馈':' 命令')))??[]
  const issue=state.issues[v.id]
  const quality=issue&&!shared?'missing':point?.q??'missing'
  const disabled=state.busy||state.sharing||locked
  const kept=quality==='good'?standing(state,v,shared||stations.length>0||!!slot):''
  const [value,change]=useState('')
  const n=Number(value)
  const invalid=!value.trim()||!goodValue(v.type,n)
  const live=quality==='good'&&goodValue(v.type,point?.value)?point!.value:null
  const manualSource=v.source==='manual'
  const editable=!state.history&&!state.loop
  const definitionsLocked=disabled||!!state.share||!!state.line
  const assignNumber=()=>void actions.assign(v.id,n).then(ok=>{
    if(ok)change(text=>text===value?'':text)
  })
  function saveInitial(manual:number|boolean) {
    return actions.save(state.variables.map(row=>row.id===v.id?{...row,manual}:row),state.routes,state.revision)
  }
  return <aside className={styles.inspector} aria-label="变量详情">
    <div className={styles.line}><strong>{v.name}</strong><small>{typeNames[v.type]}</small></div>
    <div className={styles.reading}>
      <small>{state.history?'回放值':'当前值'}</small>
      <b title={point?.value==null?undefined:String(point.value)}>{quality==='good'?formatValue(point?.value):'—'} <small>{v.unit}</small></b>
      <span className={styles.status} data-ok={quality==='good'&&!kept} data-kept={!!kept}>{kept?standingNames[kept]:qualityNames[quality]}</span>
    </div>
    <small>{slot?(slot.direction==='command'?'软 PLC 命令':'仿真反馈')+' · '+slot.port:labelFor(v)+(external(v.source)&&v.signal?' · '+v.signal.key:'')}
      {shared&&' · LinkScope 双向共享'}</small>
    {kept==='wave'&&<small>按周期自动生成，用于检查画面和通讯，不是工站的运行值。</small>}
    {point && !issue && <small>来源时间 {stamp.format(point.timeMs)}</small>}
    {issue&&<p className={styles.warn}>{issue}</p>}
    {stations.map(label=><small key={label}>{label}</small>)}
    {Object.hasOwn(state.lineForced,v.id)&&<p className={styles.warn}>此点在仿真中已强制。写入值将在解除后生效。</p>}
    <Trace frames={state.frames} v={v} cursor={state.cursor}/>
    {(manualSource||shared||stations.length>0)&&editable&&<section className={styles.assignment} aria-label={manualSource?'运行值与初始值':'运行值'}>
      <div className={styles.filters}>
        {v.type==='bool'?<>
          <KitButton className="desktop-button" disabled={disabled} onClick={()=>void actions.assign(v.id,true)}>设为开</KitButton>
          <KitButton className="desktop-button" disabled={disabled} onClick={()=>void actions.assign(v.id,false)}>设为关</KitButton>
        </>:<>
          <input aria-label="新的运行值" type="number" step={v.type==='int'?1:'any'} value={value} placeholder="输入运行值"
            onChange={e=>change(e.target.value)} onKeyDown={e=>{
              if(e.key==='Enter'&&!disabled&&!invalid){e.preventDefault();assignNumber()}
            }}/>
          <KitButton className="desktop-button" disabled={disabled||invalid} onClick={assignNumber}>设置运行值</KitButton>
        </>}
      </div>
      {manualSource&&<div className={styles.initial}>
        <small title={String(v.manual)}>初始值 {formatValue(v.manual)} {v.unit}</small>
        <KitButton className="desktop-button" disabled={definitionsLocked||live===null||live===v.manual}
          onClick={()=>{if(live!==null)void saveInitial(live)}}>保存为初始值</KitButton>
      </div>}
    </section>}
    {editable && <div className={styles.filters}>
      <KitButton className="desktop-button desktop-primary" disabled={definitionsLocked} onClick={()=>open({kind:'edit',v})}>编辑变量与绑定</KitButton>
      <KitButton className="desktop-button" disabled={definitionsLocked} onClick={()=>open({kind:'remove',v})}>移除</KitButton>
    </div>}
    <h4>工程对象 · {v.targets.length}</h4>
    {v.targets.length===0&&<small>尚未关联。可在编辑时勾选画面变量、PLC 点位和逻辑变量。</small>}
    {v.targets.map(ref=>{
      const t=targets.get(ref.id)
      return <div key={ref.id} className={styles.ref}>
        <span>{t?feeds(v.source,t)?v.source==='station'?'工站来源':'逻辑来源':targetNames[t.kind]:'工程对象'} · {t?.name??ref.label}</span>
        {t&&<small>{[t.scope,t.nativeType==='switch'?'开关':t.nativeType==='number'?'数值':t.nativeType,t.address].filter(Boolean).join(' · ')}</small>}
        {(!t || t.stamp!==ref.stamp || t.disabled)&&<small className={styles.warn}>来源已变，请重新核对</small>}
      </div>
    })}
    <h4>分析与仿真 · {routes.length}</h4>
    {routes.length?routes.map((name,i)=><small key={i}>{name}</small>):<small>在「信号分析」或工站「运行」的「项目数据」选择项目变量，保存映射后在这里查看。</small>}
  </aside>
}

export default function VariableCenter({workspaceId}:{workspaceId:string}) {
  const {state,actions}=useVariables(workspaceId)
  const raw=useDataSource(workspaceId)
  const locked=usePlcLicence()
  const [modal,open]=useState<Modal|null>(null)
  const [query,search]=useState('')
  const [filter,setFilter]=useState('')
  const [current,select]=useState('')
  const [page,setPage]=useState(0)
  const table=useRef<HTMLElement>(null)
  const [title,name]=useState('')
  const [records,showRecords]=useState(false)
  const [message,note]=useState('')
  const targets=useMemo(()=>new Map(state?.targets.map(t=>[t.id,t])),[state?.targets])
  const ids=state?.share?.ids
  const roles=useMemo(()=>{
    const result=new Map<string,string>()
    for(const st of state?.line?.stations??[])for(const s of st.signals){
      const label=s.direction==='feedback'?'机构反馈':'机构命令'
      result.set(s.id,result.has(s.id)&&result.get(s.id)!==label?'工位联动':label)
    }
    return result
  },[state?.line])
  const shared=useMemo(()=>new Set(ids),[ids])
  const closeShare=useCallback(()=>open(null),[])
  const chooseShare=useCallback(()=>{note('');open({kind:'share'})},[])
  const stopShare=useCallback(()=>{if(actions)void actions.stopShare()},[actions])
  const variables=state?.variables
  const startAll=useCallback(()=>{
    if(actions&&variables?.length){note('');void actions.startShare(variables.map(v=>v.id))}
  },[actions,variables])
  const items=state?.clip?.variables??state?.variables
  const rows=useMemo(()=>{
    if(!items)return []
    const q=query.trim().toLowerCase()
    if(!q&&!filter)return items
    return items.filter(v=>(!filter||v.source===filter)&&(!q||
      [v.name,v.unit,v.signal?.key,...v.targets.map(ref=>ref.label)].join(' ').toLowerCase().includes(q)))
  },[items,filter,query])
  const visiblePage=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1))
  const first=visiblePage*pageSize
  const visible=useMemo(()=>rows.slice(first,first+pageSize),[rows,first])
  const active=useMemo(()=>visible.find(v=>v.id===current)??visible[0],[visible,current])
  const loopSignals=(state?.loop??state?.clip?.loop)?.signals
  const loopSlots=useMemo(()=>new Map(loopSignals?.map(s=>[s.id,s.direction==='command'?'软 PLC 命令':'仿真反馈'])),[loopSignals])
  const hasExternal=useMemo(()=>variables?.some(v=>external(v.source)),[variables])
  const sample=state?.currentFrame
  const readings=sample?.values
  const issues=state?.issues
  const [valid,waves]=useMemo(()=>{
    if(records||!readings||!issues||!items||!state)return [0,0]
    let count=0,generated=0
    for(const v of items)if(readings[v.id]?.q==='good'&&!issues[v.id]){
      const kept=standing(state,v,shared.has(v.id)||roles.has(v.id)||loopSlots.has(v.id))
      if(kept==='wave')generated++
      else if(!kept)count++
    }
    return [count,generated]
  },[items,issues,readings,records,state?.targets,state?.station,state?.history,shared,roles,loopSlots])
  const begin=useCallback((m:Modal)=>{note('');open(m)},[])
  const edit=useCallback((v:Variable)=>begin({kind:'edit',v}),[begin])
  useEffect(()=>{if(actions&&state?.ready)void actions.refresh()},[actions])
  if(!state || !actions)return <p>请选择已启用自动化工程的项目。</p>
  if(!state.ready)return <p role="status">{state.error || '正在汇集点表、画面和逻辑变量…'}</p>
  const disabled=!!locked||state.busy||state.sharing||!!state.history||!!state.loop
  const definitionsLocked=disabled||!!state.share||!!state.line
  const sourceInUse=!canShareSource(raw.state.status)||raw.state.busy||!!raw.state.replay||!!raw.state.candidate
  const profile=raw.state.active
  const finish=(id?:string)=>{
    open(null)
    if(id){
      const index=state.variables.findIndex(v=>v.id===id)
      select(id);search('');setFilter('');setPage(Math.floor((index<0?state.variables.length:index)/pageSize));showRecords(false);note('已保存到本项目')
    }
  }
  const props={state,actions,profile,close:finish,locked:definitionsLocked}
  const showPage=(next:number)=>{setPage(next);if(table.current)table.current.scrollTop=0}
  const available=items?.length??0
  const openClip=async (clip:Clip)=>{
    if(raw.state.status==='live' && !await raw.actions.disconnect())return
    if(raw.state.replay && !await raw.actions.exitReplay())return
    if(await actions.open(clip.id)){open(null);showRecords(false);search('');setFilter('');showPage(0);note('')}
  }
  const alert=state.error||(!state.loop && !state.clip && hasExternal?raw.state.error:'')
  return <div className={styles.page}>
    <div className={styles.bar}>
      <div role="group" aria-label="变量视图" className={styles.tabs}>
        <button type="button" aria-pressed={!records} onClick={()=>showRecords(false)}>变量表 · {available}</button>
        <button type="button" aria-pressed={records} onClick={()=>showRecords(true)}>已存片段 · {state.captures.length}</button>
      </div>
      {!state.history&&!state.loop && <div className={styles.filters}>
        <KitButton className="desktop-button" disabled={disabled||!sample} onClick={()=>{name('变量采样 '+date.format(Date.now()));begin({kind:'record'})}}>留存片段</KitButton>
        <KitButton className="desktop-button" disabled={definitionsLocked||available>=2000} onClick={()=>begin({kind:'import'})}>批量带入</KitButton>
        <KitButton className="desktop-button desktop-primary" disabled={definitionsLocked||available>=2000} onClick={()=>begin({kind:'edit',v:newVariable()})}>新建变量</KitButton>
      </div>}
      {state.history&&<KitButton className="desktop-button" disabled={state.busy} onClick={()=>void actions.leave()}>退出回放</KitButton>}
    </div>
    {state.line&&<small>仿真已接入 · {state.line.stations.length} 个工位 · 模型周期 {state.line.periodMs} ms。停止仿真后可修改绑定或回放。</small>}
    {(!state.history&&!state.loop||state.share)&&<LinkScopeShare code={state.share?.code} status={state.share?.status}
      count={shared.size} total={state.variables.length} disabled={disabled||sourceInUse} busy={state.sharing} sourceInUse={sourceInUse}
      start={startAll} choose={chooseShare} stop={stopShare}/>}
    {state.loop && <div className={styles.history}><strong>隔离闭环 · {state.loop.signals.length} 个共享变量</strong><small>本次联调临时接管已选信号，其他工程定义不变。解除接管后可编辑。</small>
      <KitButton disabled={!!locked||!sample||state.busy} className="desktop-button" onClick={()=>{name('闭环采样 '+date.format(Date.now()));begin({kind:'record'})}}>留存联调片段</KitButton></div>}
    {state.history && <div className={styles.history}>
      <strong>{state.clip?.loop?'隔离闭环片段':state.clip?'变量片段':'LinkScope 片段'} · {state.history.name}</strong>
      <small>只读回放 · 切换到画面模拟或逻辑后仍跟随此游标。当前工程只接收编号、类型和单位一致的变量。</small>
      <Playback state={state} actions={actions}/>
    </div>}
    {locked&&<small>{locked}。可查看已配置的变量和历史记录。</small>}
    {alert&&!modal&&<p role="alert" className={styles.warn}>{alert}</p>}
    {!!state.warnings.length&&<details className={styles.warningList}>
      <summary>有 {state.warnings.length} 项需要核对</summary>
      {state.warnings.map((w,i)=><p key={i}>{w}</p>)}
    </details>}
    {records?<div className={styles.records}>
      {state.captures.map(c=><button type="button" key={c.id} disabled={state.busy||state.sharing||!!state.loop||!!state.line} onClick={()=>{
        if(state.share||raw.state.status==='live'||raw.state.replay)begin({kind:'open',clip:c})
        else void openClip(c)
      }}><b>{c.name}</b><small>{date.format(c.startMs)} · {c.count} 帧 · {((c.endMs-c.startMs)/1000).toFixed(2)} s</small>
        <span>{state.clip?.summary.id===c.id?'回放中':'打开回放 ›'}</span></button>)}
      {!state.captures.length&&<p>尚未留存变量片段。回到变量表，点击「留存片段」保存当前窗口。</p>}
    </div>:<>
      <div className={styles.line}>
        <div className={styles.filters}>
          <input type="search" aria-label="搜索项目变量" placeholder="搜索变量、信号或工程" value={query} onChange={e=>{search(e.target.value);showPage(0)}}/>
          <NativeSelect aria-label="按来源筛选" value={filter} onChange={e=>{setFilter(e.target.value);showPage(0)}}>
            <option value="">全部来源</option>{Object.entries(sourceNames).map(([k,n])=><option key={k} value={k}>{n}</option>)}
          </NativeSelect>
        </div>
        <div className={styles.filters}>
          <small>{message?message+' · ':''}有效 {valid} / {available}{waves?' · 测试波形 '+waves:''} · {state.frames.length} 帧</small>
          {rows.length>pageSize&&<div className={styles.filters} role="group" aria-label="项目变量分页">
            <KitButton className="desktop-button" disabled={!visiblePage} onClick={()=>showPage(visiblePage-1)}>上一页</KitButton>
            <small>{first+1}–{Math.min(first+pageSize,rows.length)} / {rows.length}</small>
            <KitButton className="desktop-button" disabled={first+pageSize>=rows.length} onClick={()=>showPage(visiblePage+1)}>下一页</KitButton>
          </div>}
        </div>
      </div>
      {available>0 ? <div className={styles.workspace}>
        <section ref={table} className={styles.list} aria-label="项目变量表">
          <div className={styles.columns}><span>名称 / 类型</span><span>数值</span><span>来源</span><span>关联</span></div>
          {visible.map(v=>{
            const p=readings?.[v.id]
            return <VariableRow key={v.id} v={v} quality={p?.q??'missing'} value={p?.value??null}
              issue={state.issues[v.id]} selected={active===v} shared={shared.has(v.id)} role={roles.get(v.id)}
              loopSlot={loopSlots.get(v.id)} forced={Object.hasOwn(state.lineForced,v.id)}
              select={select} edit={definitionsLocked?undefined:edit}/>
          })}
          {!rows.length&&<p>没有符合条件的变量。</p>}
        </section>
        {active&&<Inspector key={active.id} state={state} v={active} targets={targets} actions={actions} locked={!!locked} shared={shared.has(active.id)} open={begin}/>}
      </div> : <div className={styles.empty}>
        <svg width="48" height="48" viewBox="0 0 40 40" fill="none" aria-hidden="true"><rect x="3" y="5" width="34" height="30" rx="6" stroke="currentColor" strokeWidth="2"/><path d="M3 14H37M14 14V35M7 24H10M18 25H22L25 19L29 30L32 25H34" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/></svg>
        <strong>建立项目共用的变量表</strong>
        <p>从 {state.targets.filter(t=>!t.disabled).length} 个工程对象{profile?'和 '+profile.signals.length+' 个已选信号':''}中带入变量，或新建一个手动值、测试波形。画面、逻辑和 3D 可使用同一个值。</p>
        <KitButton className="desktop-button" disabled={definitionsLocked} onClick={()=>begin({kind:'import'})}>选择带入来源</KitButton>
      </div>}
    </>}
    {modal?.kind==='edit'&&<VariableEditor {...props} initial={modal.v}/>}
    {modal?.kind==='import'&&<ImportVariables {...props} rawReplay={!!raw.state.replay}/>}
    {modal?.kind==='share'&&<LinkScopeSharePicker variables={state.variables} disabled={disabled||sourceInUse} busy={state.sharing} error={state.error}
      close={closeShare} start={actions.startShare}/>}
    {modal?.kind==='record'&&<Dialog open title="留存变量片段" onOpenChange={v=>{if(!v&&!state.busy)open(null)}}
      confirmLabel="保存片段" {...(!state.busy&&!locked&&!state.history&&title.trim()?{onConfirm:()=>void actions.record(title).then(ok=>{
        if(ok){open(null);showRecords(true)}
      })}:{})}>
      <div className={styles.form}><p>保存确认时的采样窗口和变量映射。当前 {state.frames.length} 帧，上限 {capacity(available)} 帧。</p>
        <input className="hmi-field" aria-label="片段名称" maxLength={80} value={title} onChange={e=>name(e.target.value)}/>
        {state.error&&<p role="alert">{state.error}</p>}</div>
    </Dialog>}
    {modal?.kind==='open'&&<Dialog open title="切换到变量片段？" onOpenChange={v=>{if(!v)open(null)}} confirmLabel="切换回放"
      {...(state.busy||state.sharing?{}:{onConfirm:()=>void openClip(modal.clip)})}>
      <p>{state.share?'将停止 LinkScope 双向共享，当前连接码随即失效。':'将结束当前 LinkScope 读取或回放。'}需要保留实时窗口时，请先留存片段。</p>
      {alert&&<p role="alert">{alert}</p>}</Dialog>}
    {modal?.kind==='remove'&&<Dialog open title={'移除「'+modal.v.name+'」？'} onOpenChange={v=>{if(!v)open(null)}} confirmLabel="确认移除"
      {...(definitionsLocked?{}:{onConfirm:()=>void actions.save(state.variables.filter(v=>v.id!==modal.v.id),
        Object.fromEntries(Object.entries(state.routes).filter(([,id])=>id!==modal.v.id)),state.revision).then(ok=>{if(ok)finish()})})}>
      <p>同时解除 {modal.v.targets.length} 个工程对象和 {routesFor(state.routes,modal.v).length} 个分析或仿真映射。保留原工程和历史片段。</p>
      {state.error&&<p role="alert">{state.error}</p>}
    </Dialog>}
  </div>
}
