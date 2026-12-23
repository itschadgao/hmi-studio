import { NativeSelect } from '../../../ui-kit/NativeSelect.tsx'
import { useProjectApi, useWorkbenchFocus, useWorkspaceId } from '../../../WorkbenchContext.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog, Dialog, KitButton } from '../../../ui-kit/index.tsx'
import type { RegisterPlcLeave } from '../../navigation.tsx'
import { usePlcLeave } from '../../navigation.tsx'
import { errorText } from '../../api.ts'
import { createSequenceApi, type StoredSequence } from '../../sequence/sequenceApi.ts'
import { sensorStation } from './sensorExample.ts'
import { initialPosition } from './placement.ts'
import { frictionStation, liftStation } from './physicsExample.ts'
import { earth } from '../kernel/rigid.ts'
import { createVSimApi, type StoredVSim, type VSimSummary } from '../vsimApi.ts'
import { autoBind, drivable, hasTarget, syncDesign } from './apply.ts'
import { useLine } from '../../../line/controller.ts'
import type { Device } from '../kernel/model.ts'
import { packagingCell, checkingCell, wrappingCell, tendingCell, pumpingSkid } from './factoryExamples.ts'
import { branch, builtins, checkLayout, createPart, instrumentProbe, duplicate, empty, kits, library, removeBranch, robot, showroom, splitNode, station,
  totalTime, type Kind, type Layout, type NodeInfo, type Part, type Vec } from './engine.ts'
import { deleteDesign, listDesigns, readDesign, saveDesign, storeModel, type DesignRow } from './files.ts'
import { Assets, exportGLB } from './geometry.ts'
import Viewport, { type CameraView, type Tool } from './Viewport.tsx'
import Inspector, { Numeric, VectorInputs } from './Inspector.tsx'
import { Shelf } from './Shelf.tsx'
import { IconChevronDownOutlineRegular, Menu } from '../../../ui-primitives.ts'
import plc from '../../Plc.module.css'
import s from './Assembly.module.css'

const noDevices: Device[] = []
const xyz: Vec = [0,0,0]
type Props = { onInventoryChange?: (() => void) | undefined; onDesign?: ((id: string) => void) | undefined; backToProject?: (() => void) | undefined; newDesign?: boolean; projectName?: string | undefined; designId?: string | undefined; partId?: string | undefined; config: StoredVSim | null; registerLeave: RegisterPlcLeave | undefined; locked: boolean
  /** Stations whose scene was just rebuilt. */
  applied(configs: StoredVSim[]): void; close(applied: boolean, vsimId?: string, message?: string): void }
type History = { past: Layout[]; doc: Layout; next: Layout[] }
function mutedProbes(parts: Part[]) {
  const quiet=parts.filter(p=>p.probe&&!hasTarget(parts,p))
  return {parts:quiet.length?parts.map(p=>quiet.includes(p)?{...p,probe:null}:p):parts,skipped:quiet.length}
}
const start = (doc: Layout): History => ({past:[],doc,next:[]})

export default function AssemblyEditor({onInventoryChange,onDesign,designId,partId,projectName,newDesign,backToProject,config,registerLeave,locked,applied,close}: Props) {
  const workspaceId = useWorkspaceId()
  const sequenceApi = useProjectApi(createSequenceApi)
  const origin=designId || config?.scene.spatial?.origin || config?.sceneInfo?.assemblyId
  const line=useLine(workspaceId).state
  // The design the station shows. A station without a scene adopts the first one saved here.
  const shown=useRef(origin??'')
  const adopts=(design:string)=>!!config&&(!config.scene.file||!!design&&shown.current===design)
  const linked=!!origin&&origin!=='photo-stop'&&origin!=='rigid-lift'
  const [history,setHistory] = useState(()=>start(origin==='photo-stop'?sensorStation():origin==='rigid-lift'?liftStation():linked||newDesign||config&&!config.scene.file?empty():showroom()))
  const {doc,past,next} = history
  const parts = doc.parts
  useEffect(() => onDesign?.(doc.id), [doc.id, onDesign])
  const [saved,setSaved] = useState(doc)
  const [rows,setRows] = useState<DesignRow[]>([])
  const [names,setNames] = useState(new Map<string,NodeInfo[]>())
  const [id,pick] = useState(parts.find(p=>p.rigid?.mode==='dynamic')?.id??parts.find(p=>p.probe)?.id??parts[0]?.id??'')
  const [mode,setMode] = useState<Tool>('view')
  const [grid,setGrid] = useState(true)
  const [snap,setSnap] = useState(5)
  const [camera,setCamera] = useState<{view:CameraView}>({view:'all'})
  const [menu,setMenu] = useState(false)
  const [dialog,setDialog] = useState<'array'|'remove'|'apply'|'name'|'delete-scene'|null>(null)
  const [draftName,setDraftName] = useState('')
  const [nameError,setNameError] = useState('')
  const [step,setStep] = useState<Vec>([200,0,0])
  const [copies,setCopies] = useState(3)
  const [message,notify] = useState('')
  const [error,fail] = useState('')
  const [busy,setBusy] = useState(linked)
  const [time,seek] = useState(0)
  const [playing,play] = useState(false)
  const [speed,setSpeed] = useState(1)
  const pending = useRef<Promise<void>|null>(null)
  // Opened from the project there is no simulation yet, so the operator picks one when applying.
  const [targets,setTargets] = useState<VSimSummary[]|null>(null)
  const [target,setTarget] = useState('')
  const assets = useMemo(()=>new Assets(workspaceId),[workspaceId])
  const devices = config?.devices ?? noDevices
  const [sequence, setSequence] = useState<StoredSequence|null>(null)
  useEffect(()=>{
    const request = new AbortController()
    setSequence(null)
    if(config?.sequenceId) void sequenceApi.get(config.sequenceId,request.signal).then(setSequence).catch(e=>{
      if(!request.signal.aborted) fail('步序输入读取失败。'+errorText(e))
    })
    return ()=>request.abort()
  },[config?.sequenceId])
  const selected = parts.find(p=>p.id===id)
  const duration = totalTime(parts)
  const physical=parts.some(p=>p.rigid?.mode==='dynamic')
  const dirty = saved!==doc
  useWorkbenchFocus({ tab: 'assembly', layout: doc, dirty, running: playing, selectedPartId: selected?.id,
    vsimId: config?.id, sequenceId: config?.sequenceId })
  const driven = parts.filter(p=>p.joint!=='fixed' && !p.source)
  const changes = useRef(0)
  function setTime(value: number) {play(false); seek(value)}
  function fit(view:CameraView='all') {setCamera({view})}
  const refresh = async()=>{const result=await listDesigns(workspaceId);setRows(result.items)}
  useEffect(()=>{
    // Saving a new scene links it. The editor already holds that document.
    if(!origin||!linked||origin===doc.id)return
    let active=true
    void readDesign(origin,workspaceId).then(value=>{
      if(!active)return
      activate(value)
      if (partId) {
        const part=value.parts.find(p=>p.id===partId)
        pick(part?.id ?? '')
        if (!part) fail('目标部件已移除或改名，请回到工程检查重新检查。')
        else notify('已定位到保存版中的「'+part.name+'」。')
        return
      }
      pick(value.parts.find(p=>p.rigid?.mode==='dynamic')?.id??value.parts.find(p=>p.probe)?.id??value.parts[0]?.id??'')
      notify(designId ? '' : '已打开此工站的 3D 场景，保存后立即生效。')
    }).catch(e=>{if(active)fail('无法打开关联场景，请从“新建 / 打开”中选择。'+errorText(e))})
      .finally(()=>{if(active)setBusy(false)})
    return ()=>{active=false}
  },[origin,linked,partId])
  useEffect(()=>{
    void refresh().catch(e=>fail(errorText(e)))
    return ()=>assets.dispose()
  },[assets])
  useEffect(()=>{
    if (!playing) return
    let frame=0, last=performance.now(), t=physical&&time>=duration?0:time
    const advance=(now:number)=>{
      t+=Math.max(0,now-last)*speed/1000
      last=now
      if(physical&&t>=duration){seek(duration);play(false);return}
      t%=duration*2
      seek(Math.min(t,2*duration-t))
      frame=requestAnimationFrame(advance)
    }
    frame=requestAnimationFrame(advance)
    return ()=>cancelAnimationFrame(frame)
  // Time is advanced by this loop. Manual seeking always pauses it.
  },[playing,duration,speed,physical])

  function request(action:()=>Promise<void>) {
    if (pending.current) return pending.current
    setBusy(true); fail(''); notify('')
    const operation = Promise.resolve().then(action).finally(()=>{pending.current=null;setBusy(false)})
    pending.current=operation
    return operation
  }
  const perform = (action:()=>Promise<void>) => void request(action).catch(e=>fail(errorText(e)))
  function commit(value: Layout, active=id) {
    try { checkLayout(value.parts) } catch(e) { fail(errorText(e)); return }
    setTime(0);notify('');fail('');pick(active)
    setHistory(old=>({past:[...old.past.slice(-59),old.doc],doc:value,next:[]}))
  }
  function patch(delta:Partial<Part>) {
    if (!selected || busy) return
    commit({...doc,parts:parts.map(p=>p===selected?{...p,...delta}:p)})
  }
  function undo(forward:boolean) {
    const val=forward ? next[0] : past.at(-1)
    if (!val || busy) return
    setTime(0);fail('');notify('')
    if (!val.parts.some(p=>p.id===id)) pick(val.parts.at(-1)?.id ?? '')
    setHistory(forward ? {past:[...past,doc],doc:val,next:next.slice(1)} : {past:past.slice(0,-1),doc:val,next:[doc,...next]})
  }
  function activate(value:Layout) {
    checkLayout(value.parts)
    setHistory(start(value)); setTime(0); setSaved(value); pick(value.parts[0]?.id ?? '')
    changes.current++
    setMode('view'); notify('');fail('')
  }
  async function persist(copy=false) {
    if (locked) throw new Error('保存需要 IO 点表授权。')
    if (!copy&&(line.active||line.busy)) throw new Error('仿真正在运行。请先停止仿真，再保存 3D 场景。')
    checkLayout(parts)
    if (!doc.name.trim()) throw new Error('请填写场景名称。')
    const data=await saveDesign(copy?{...doc,id:'',revision:'',name:doc.name.slice(0,60)+' 副本'}:doc,workspaceId)
    // Undo edits without reverting the server revision or overwriting the source after Save As.
    const retain=(value: Layout)=>({...value,id:data.id,revision:data.revision})
    setHistory({doc:data,past:past.map(retain),next:next.map(retain)})
    setSaved(data);notify('已保存 · '+data.name)
    await refresh().catch(e=>fail(errorText(e)))
    try{
      if(!copy&&!parts.length)notify('已保存 · '+data.name+'。添加部件后再保存，工站才会显示。')
      else if(!copy)await use(data.id,adopts(data.id)?config!.id:'')
    } finally{onInventoryChange?.()}
    return data.id
  }
  /** Rebuilds the scene of every station that shows this design. */
  async function use(design:string,into='') {
    const result=await syncDesign(workspaceId,design,into).catch(e=>{throw new Error('场景已保存，工站未更新。'+errorText(e))})
    const started=!config||!!into&&shown.current!==design
    if(result.configs.length)applied(result.configs)
    if(into&&result.configs.some(v=>v.id===into))shown.current=design
    if(result.done.length)notify(into&&started&&result.note?'已保存。'+result.note:'已保存，并更新工站：'+result.done.join('、')+'。')
    if(result.failed.length)throw new Error('场景已保存。工站'+result.failed.join('；'))
    return result
  }
  function rename() {
    const name=draftName.replace(/[\r\n]+/g,' ').trim()
    if (!name) {setNameError('请填写场景名称。');return}
    if (name!==doc.name) commit({...doc,name})
    setDialog(null)
  }
  function removeDesign() {
    if (busy||locked||dirty||!doc.id) return
    setDialog(null)
    perform(async()=>{
      await deleteDesign(doc,workspaceId)
      onInventoryChange?.()
      activate(empty())
      setRows(list=>list.filter(item=>item.id!==doc.id))
      notify('已将「'+doc.name+'」移至回收目录。')
      await refresh().catch(e=>fail(errorText(e)))
    })
  }
  const {requestLeave,prompt}=usePlcLeave(registerLeave,{
    hasDraft:()=>dirty,saving:()=>pending.current,save:()=>request(async()=>{await persist()}),
  })
  function choose(value:string) {
    if (!value) return
    setTime(0)
    requestLeave(()=> {
      if (value==='empty') activate(empty())
      else if (value==='showroom') activate(showroom())
      else if (value==='packaging') activate(packagingCell())
      else if (value==='checking') activate(checkingCell())
      else if (value==='wrapping') activate(wrappingCell())
      else if (value==='tending') activate(tendingCell())
      else if (value==='pumping') activate(pumpingSkid())
      else if (value==='station') activate(station())
      else if (value==='robot') activate(robot())
      else if (value==='sensors') { activate(sensorStation()); pick('eye') }
      else if (value==='rigid') activate(liftStation())
      else if (value==='friction') activate(frictionStation())
      else perform(async()=>activate(await readDesign(value,workspaceId)))
    })
  }
  function addKit(kitId:string, position?:Vec) {
    const kit=kits.find(item=>item.id===kitId)
    if (!kit) return
    const members=kit.make(), root=members[0]!
    root.position=initialPosition(parts,root,position)
    commit({...doc,parts:[...parts,...members]},root.id)
    setMode('translate')
    if (!position) changes.current++
  }
  function add(kind:Kind, position?:Vec, custom?:Partial<Part>) {
    if (kits.some(item=>item.id===kind)) { addKit(kind,position); return }
    if (!builtins.includes(kind) && !['custom','box','round','profile'].includes(kind)) return
    const count=parts.filter(p=>p.kind===kind).length
    const detection=library[kind].detection
    const item=createPart(kind,[0,0,0],{name:library[kind].title+(count?' '+(count+1):''),
      ...(detection?{probe:instrumentProbe(detection)}:{}),...custom})
    item.position=initialPosition(parts,item,position)
    commit({...doc,parts:[...parts,item]},item.id)
    setMode('translate')
    if (!position) changes.current++
  }
  function copy(count:number,offset:Vec) {
    if (!selected) return
    try {
      const result=duplicate(parts,id,count,offset)
      commit({...doc,parts:result.parts},result.selected)
      setDialog(null); changes.current++
    } catch(e) { fail(errorText(e)); setDialog(null) }
  }
  const upload=(file:File)=>perform(async()=>{
    if (!file.name.toLowerCase().endsWith('.glb')) throw new Error('请选择 .glb 文件。')
    const result=await storeModel(workspaceId,file)
    const custom={name:file.name.slice(0,-4).slice(0,64)||'自制模型',asset:result.asset}
    const part=createPart('custom',[0,0,0],custom)
    await assets.load(part)
    add('custom',undefined,custom)
    notify(result.warnings.join(' ') || '模型已添加，原文件保持不变。')
  })
  const exportModel=()=>perform(async()=>{
    setTime(0)
    if (locked) throw new Error('导出需要 IO 点表授权。')
    if(!physical&&parts.some(p=>p.rigid))throw new Error('物理场景至少需要一个动态工件。')
    const {parts:ready,skipped}=mutedProbes(parts)
    const result=await storeModel(workspaceId,await exportGLB(ready,assets,devices,undefined,doc.physics),doc.name.trim()||'3D 场景')
    notify(['已导出 '+result.file,skipped?skipped+' 个传感器未选检测目标，仅导出外形。':'',...result.warnings].filter(Boolean).join(' '))
  })
  /** Makes this scene the one a chosen station shows, replacing what it had. */
  const replace=()=>perform(async()=>{
    setDialog(null);setTime(0)
    const into=config?.id??target
    if(!into)throw new Error('请选择要使用此场景的工站。')
    if(line.active||line.busy)throw new Error('仿真正在运行。请先停止仿真，再更换 3D 场景。')
    const design=!doc.id||dirty?await persist():doc.id
    const result=await use(design,into)
    if(!config&&result.configs.some(v=>v.id===into))close(true,into,result.note||'已使用 3D 场景「'+doc.name+'」。')
  })
  const save=()=>{
    if(config&&!adopts(doc.id))setDialog('apply')
    else perform(async()=>{await persist()})
  }
  const askTarget=()=>{
    perform(async()=>{
      const {vsims}=await createVSimApi(workspaceId).list()
      if(!vsims.length)throw new Error('当前项目还没有工站。请先保存场景，再新建工站并在「3D 场景」选择它。')
      setTargets(vsims)
      setTarget((vsims.find(v=>!v.hasScene)??vsims[0]!).id)
      setDialog('apply')
    })
  }
  const action=(e:React.KeyboardEvent<HTMLElement>)=>{
    if (busy||dialog||prompt||/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) return
    const key=e.key.toLowerCase()
    if (e.ctrlKey && ['z','y','d','s'].includes(key)) {
      e.preventDefault();e.stopPropagation()
      if(key==='s'&&!locked) save()
      else if(key==='d') copy(1,[200,0,0])
      else if(key!=='s') undo(key==='y'||e.shiftKey)
    }
    if (key==='delete' && selected) setDialog('remove')
    if (key==='escape') {setTime(0);setMode('view')}
  }
  const updateNames=(v:Map<string,NodeInfo[]>)=>{setNames(v);if (changes.current){changes.current=0;fit()}}
  const quiet=mutedProbes(parts).skipped
  const unmatched=config?autoBind(parts,devices).parts.filter(p=>drivable(p)&&!p.device).length:0
  return <section className={plc.page+' '+s.editor} aria-label="3D 场景" onKeyDown={action}>
    <header className={s.header}>
      <div className={plc.toolbar}>
        <KitButton className={plc.button} disabled={busy} onClick={backToProject ?? (()=>requestLeave(()=>close(false)))}>‹ {backToProject?'返回项目':'返回工站'}</KitButton>
        <h1>3D 场景</h1>
        <NativeSelect aria-label="新建或打开场景" value="" disabled={busy} onChange={e=>choose(e.target.value)}>
          <option value="">新建 / 打开</option>
          <option value="empty">新建空场景</option><option value="showroom">工业设备陈列台</option><option value="station">转台与丝杠联动</option>
          <option value="packaging">包装输送与龙门定位</option>
          <option value="checking">称重与视觉检测</option>
          <option value="wrapping">托盘码垛与缠膜转台</option>
          <option value="tending">六轴机器人机床上下料</option>
          <option value="pumping">储罐与离心泵管路</option>
          <option value="robot">四轴水平关节机械手</option>
          <option value="sensors">光电定位工站</option>
          <option value="rigid">夹取落料工站</option>
          <option value="friction">斜面摩擦对照</option>
          {rows.length>0&&<optgroup label="已保存的场景">{rows.map(item=><option key={item.id} value={item.id}>{item.name} · {item.count} 件</option>)}</optgroup>}
        </NativeSelect>
        <KitButton className={plc.button+' '+s.sceneName} aria-label="编辑场景名称" title={doc.name} disabled={busy}
          onClick={()=>{setDraftName(doc.name);setNameError('');setDialog('name')}}>{doc.name}</KitButton>
        <span>{busy?'处理中…':dirty?'未保存':doc.id?'已保存':'新场景'}</span>
      </div>
      <div className={plc.toolbar}>
        {!config&&<KitButton className={plc.button} disabled={busy||locked||!parts.length} onClick={askTarget}>用于工站…</KitButton>}
        <Menu open={menu} onClose={()=>setMenu(false)} align="end" portal
          anchor={<KitButton className={plc.button} aria-label="更多场景操作" aria-haspopup="menu" aria-expanded={menu} disabled={busy}
            onClick={()=>setMenu(v=>!v)}>更多<IconChevronDownOutlineRegular size={14} /></KitButton>}
          items={[
            ...(doc.id?[{id:'copy',label:'另存副本',disabled:locked}]:[]),
            {id:'export',label:'导出 GLB',disabled:locked||!parts.length},
            ...(doc.id?[{id:'delete',label:dirty?'删除场景（请先保存修改）':'删除场景',danger:true,disabled:locked||dirty}]:[]),
          ]}
          onSelect={id=>{
            setMenu(false)
            if(id==='copy') perform(async()=>{await persist(true)})
            else if(id==='export') exportModel()
            else if(id==='delete') setDialog('delete-scene')
          }} />
        <KitButton className={plc.primary} disabled={busy||locked} onClick={save}>保存场景</KitButton>
      </div>
    </header>
    {(error||message||locked)&&<div className={s.notice} role={error?'alert':'status'}>{error||message||'可试用搭建，保存、导入与导出需要 IO 点表授权。'}
      {(error||message)&&<button onClick={()=>{fail('');notify('')}}>关闭</button>}</div>}
    <div className={s.body}>
      <Shelf parts={parts} add={add} addKit={addKit} load={upload} selected={id} pick={pick} focus={()=>fit('focus')} busy={busy} locked={locked}/>
      <main className={s.stage}>
        <div className={s.tools}>
          <div className={s.mode} role="group" aria-label="编辑方式">
            {(['view','translate','rotate'] as const).map((v,i)=><button key={v} aria-pressed={mode===v} onClick={()=>{setTime(0);setMode(v)}}>{['选择','移动','旋转'][i]}</button>)}
          </div>
          <button disabled={!past.length||busy} onClick={()=>undo(false)}>撤销</button><button disabled={!next.length||busy} onClick={()=>undo(true)}>重做</button>
          <button disabled={!selected||busy} onClick={()=>copy(1,[200,0,0])}>复制</button>
          <button disabled={!selected||busy} onClick={()=>{setTime(0);setDialog('array')}}>阵列</button>
          <button disabled={!selected||busy} onClick={()=>setDialog('remove')}>删除</button>
        </div>
        <div className={s.view}>
          <Viewport assets={assets} parts={parts} devices={devices} selected={id} tool={mode} snap={snap} grid={grid} camera={camera}
            physics={doc.physics??earth}
            time={time} playing={playing} blocked={busy} select={pick} edit={patch} drop={add} loaded={updateNames}/>
          <div className={s.cameras}>
            {(['all','top','front','side'] as const).map((v,i)=><button key={v} onClick={()=>fit(v)}>{['全景','俯视','正视','右视'][i]}</button>)}
          </div>
          {!parts.length&&<div className={s.empty}>从设备库点选或拖入模型</div>}
          <div className={s.corner}>
            <button aria-pressed={grid} onClick={()=>setGrid(!grid)}>网格</button>
            <NativeSelect aria-label="网格吸附" value={snap} onChange={e=>setSnap(Number(e.target.value))}>
              {[0,1,5,10,25,50].map(v=><option key={v} value={v}>{v?'吸附 '+v+' mm':'关闭吸附'}</option>)}
            </NativeSelect>
          </div>
        </div>
        <div className={s.transport}>
          <button aria-pressed={playing} disabled={!physical&&!driven.length} onClick={()=>play(!playing)}>{playing?'暂停':physical?'物理试动':'试动'}</button>
          <button onClick={()=>setTime(0)}>归零</button>
          <input type="range" min={0} max={duration} step={physical ? .01 : .001} aria-label="试动时间" value={time} onChange={e=>setTime(Number(e.target.value))} />
          <span>{time.toFixed(2)} / {duration.toFixed(2)} s</span>
          <NativeSelect value={speed} aria-label="播放倍率" onChange={e=>setSpeed(Number(e.target.value))}>
            {[.25,.5,1,2].map(v=><option key={v} value={v}>{v}×</option>)}
          </NativeSelect>
        </div>
        <div className={s.foot}><span title={projectName}>{projectName && projectName+' / '}{config?config.name:'保存后，使用此场景的工站会一起更新'}</span><span>Y 向上 · 网格 50 mm</span></div>
      </main>
      <aside className={s.inspector}>
        {selected?<fieldset disabled={busy}>
          <Inspector key={selected.id} part={selected} parts={parts} devices={devices} variables={sequence?.variables??[]} names={names.get(id)??[]} edit={patch}
            physics={doc.physics??earth} setPhysics={physics=>commit({...doc,physics})}
            split={node=>{
              try {
                const result=splitNode(parts,selected,node)
                commit({...doc,parts:result.parts},result.selected)
              } catch(e) {fail(errorText(e))}
            }}
            align={()=>patch({position:xyz,rotation:xyz})} time={time} setTime={setTime} focus={()=>fit('focus')}/>
        </fieldset>:<small>选择模型或装配树中的部件，设置安装位置、运动关节和传动。</small>}
      </aside>
    </div>
    {dialog==='name'&&<Dialog open title="编辑场景名称" confirmLabel="确定" onConfirm={rename} onOpenChange={o=>{if(!o)setDialog(null)}}>
      <textarea autoFocus aria-label="场景名称" aria-invalid={!!nameError} className={s.sceneNameInput}
        value={draftName} rows={3} maxLength={64} onChange={e=>{setDraftName(e.target.value);setNameError('')}}
        onKeyDown={e=>{
          if (e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing) {e.preventDefault();rename()}
        }}/>
      {nameError&&<p role="alert">{nameError}</p>}
    </Dialog>}
    {dialog==='delete-scene'&&<AlertDialog open title="删除 3D 场景？" confirmLabel="删除场景"
      onConfirm={removeDesign} onOpenChange={o=>{if(!o)setDialog(null)}}>
      <p className={s.confirmName}>「{doc.name}」将移至当前项目的回收目录，GLB 模型文件会保留。请确认删除此场景。</p>
    </AlertDialog>}
    {dialog==='array'&&selected&&<Dialog open title="直线阵列" confirmLabel="生成阵列" onConfirm={()=>copy(copies,step)} onOpenChange={o=>{if(!o)setDialog(null)}}>
      <div className={s.array}><label>新增份数<Numeric label="新增份数" value={copies} set={v=>setCopies(Math.round(v))} min={1} max={32}/></label>
        每份增量 · 父级坐标 mm<VectorInputs label="每份增量" value={step} set={setStep}/>
        <small>一并复制下级部件，清空副本的仿真设备绑定。</small></div>
    </Dialog>}
    {dialog==='remove'&&selected&&<Dialog open title={'删除“'+selected.name+'”？'} confirmLabel="删除" onOpenChange={o=>{if(!o)setDialog(null)}}
      onConfirm={()=>{commit({...doc,parts:removeBranch(parts,id)},'');setDialog(null)}}>
      <p>本次移除含下级在内的 {branch(parts,id).length} 个部件。可撤销。</p>
    </Dialog>}
    {dialog==='apply'&&(config||targets)&&<Dialog open title={config?'更换“'+config.name+'”的 3D 场景？':'用于哪个工站？'} confirmLabel="保存并使用" onConfirm={replace} onOpenChange={o=>{if(!o)setDialog(null)}}>
      {!config&&targets&&<label className={s.target}>工站
        <NativeSelect aria-label="使用此场景的工站" value={target} onChange={e=>setTarget(e.target.value)}>
          {targets.map(v=><option key={v.id} value={v.id}>{v.name}{v.hasScene?'（替换现有场景）':''}</option>)}
        </NativeSelect></label>}
      <p>{config||targets?.find(v=>v.id===target)?.hasScene?'将替换工站现有的 3D 场景、绑定和视角。':''}步序与设备配置保留。编号或名称与设备相同的部件会自动绑定。</p>
      {!!quiet&&<p>{quiet} 个传感器未选检测目标，仅显示外形。</p>}
      {!!unmatched&&<p>{unmatched} 个独立关节没有对应设备，运行时保持不动。</p>}
    </Dialog>}
    {prompt}
  </section>
}
