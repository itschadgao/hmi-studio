import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import {memo, useEffect, useMemo, useRef, useState, type FormEvent} from 'react'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import { usePlcLicence } from '../plc/PlcModule.tsx'
import { createVSimApi, type VSimSummary } from '../plc/vsim/vsimApi.ts'
import { createSequenceApi } from '../plc/sequence/sequenceApi.ts'
import { hmiFetch } from '../workbench/api/hmiApi.ts'
import { useVariables } from '../projectVariables/useVariables.ts'
import { useDataSource } from '../linkscope/source.ts'
import { apiPath, emptySetup, metadata, type Directory, type Setup, type Model, type Result, type Trial } from './types.ts'
import {checkSetup,counts,portsFor,propose,reportFor} from './setup.ts'
import {useLoop} from './controller.ts'
import MappingEditor from './Mapping.tsx'
import Monitor from './Monitor.tsx'
import styles from './ClosedLoop.module.css'

const Mapping=memo(MappingEditor)
const phases={idle:'未连接',pairing:'核对目录中',published:'已发布',starting:'启动中',running:'运行中',stopping:'正在停止',halted:'已停止'}
const date=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'})
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e)
type Props={workspaceId:string;projectName:string;refresh:number;openSimulation():void}
type Popup='fill'|'publish'|'clear'|'replace'|null
type Tab='mapping'|'monitor'|'reports'
export default function ClosedLoop({workspaceId,projectName,refresh,openSimulation}:Props) {
  const {state:vars,actions:table}=useVariables(workspaceId)
  const {state:raw}=useDataSource(workspaceId)
  const {state:live,actions}=useLoop(workspaceId)
  const locked=usePlcLicence()
  const [doc,assign]=useState<Directory|null>(null)
  const [list,setList]=useState<VSimSummary[]>([])
  const [model,setModel]=useState<Model|null>(null)
  const [setup,set]=useState<Setup>(emptySetup())
  const [fault,inject]=useState('')
  const [tab,show]=useState<Tab>(live.phase==='idle'?'mapping':'monitor')
  const [busy,wait]=useState(false)
  const [error,fail]=useState('')
  const [note,tell]=useState('')
  const [popup,open]=useState<Popup>(null)
  const [report,view]=useState<(Result & {detail:string})|null>(null)
  const [trial,inspect]=useState<Trial|null>(null)
  const [pending,setPending]=useState<string|null>(null)
  const initial=useRef(true)
  const active=live.phase!=='idle'
  const current=live.setup??setup
  const scene=live.model??model
  const vsims=useMemo(()=>createVSimApi(workspaceId),[workspaceId])
  const sequences=useMemo(()=>createSequenceApi(workspaceId),[workspaceId])
  const path=(suffix='')=>apiPath(workspaceId,suffix)
  const dirty=!!doc&&JSON.stringify(setup)!==JSON.stringify(doc.setup??emptySetup())
  const catalog=useMemo(()=>portsFor(model),[model])
  const proposal=useMemo(()=>propose(catalog.ports,vars?.variables??[],setup.signals),[catalog,vars?.variables,setup.signals])
  const problem=useMemo(()=>catalog.problem||checkSetup(setup,model,vars?.variables??[]),[setup,model,catalog,vars?.variables])
  const stage=live.phase
  const updating=busy||!!vars?.busy||live.busy
  const editable=!locked&&!active&&!updating&&vars?.ready&&!vars.history
  const conflict=!!(raw.replay||raw.status==='live'||raw.candidate||raw.busy||vars?.history)
  const canRun=!!doc?.setup&&!dirty&&!problem&&editable&&!conflict
  const selectedFault=active?live.faultId:fault
  const confirmation=useRef<HTMLInputElement>(null)
  async function getModel(id:string,signal?:AbortSignal) {
    const config=await vsims.get(id,signal)
    const sequence=await sequences.get(config.sequenceId,signal)
    return {config,sequence}
  }
  useEffect(()=>{
    if(!initial.current&&(busy||active||dirty)){
      tell('请先完成当前操作或保存配置，再刷新。')
      return
    }
    initial.current=false
    const ac=new AbortController()
    wait(true);fail('');tell('')
    if(vars?.ready&&!active)void table?.refresh()
    void Promise.all([hmiFetch<Directory>(path(),'GET',undefined,ac.signal),vsims.list()]).then(async([d,results])=>{
      if(ac.signal.aborted)return
      if(d.workspaceId!==workspaceId)throw Error('工程不一致，请重新打开。')
      assign(d);setList(results.vsims);set(d.setup??emptySetup());setModel(null)
      inject(live.faultId);inspect(null)
      if(d.setup?.vsimId) {
        const m=live.model??await getModel(d.setup.vsimId,ac.signal)
        if(!ac.signal.aborted)setModel(m)
      }
    }).catch(e=>{if(!ac.signal.aborted)fail(errorText(e))}).finally(()=>{if(!ac.signal.aborted)wait(false)})
    return ()=>ac.abort()
  },[workspaceId,refresh])
  const guard=async (task:()=>Promise<void>)=>{
    if(busy)return
    wait(true);fail('');tell('')
    try{await task()}catch(e){fail(errorText(e))}finally{wait(false)}
  }
  function choose(id:string) {
    open(null);setPending(null)
    void guard(async()=>{
      const next=id?await getModel(id):null
      const keep=id===setup.vsimId
      setModel(next);inject('');inspect(null)
      set({...emptySetup(setup.periodMs),...(next?metadata(next.config,next.sequence):{}),signals:keep?setup.signals:[]})
    })
  }
  function selectScene(id:string) {
    if(setup.signals.length && id!==setup.vsimId){setPending(id);open('replace')}
    else choose(id)
  }
  async function fill(){
    if(!table||!vars||!editable)return
    await guard(async()=>{
      if(proposal.add.length){
        if(vars.variables.length+proposal.add.length>2000)throw Error('新增后超过项目变量表容量，请手动匹配已有变量。')
        const ok=await table.save([...vars.variables,...proposal.add],vars.routes,vars.revision)
        if(!ok)return
      }
      set({...setup,signals:proposal.signals})
      open(null)
      tell('已匹配 '+proposal.signals.length+' 个端口，请核对方向并保存共享配置。')
    })
  }
  function save(clear=false){
    if(!doc||!editable)return
    void guard(async()=>{
      if(!clear&&problem)throw Error(problem)
      const saved=await hmiFetch<Directory>(path(),'POST',{revision:doc.revision,setup:clear?null:setup})
      if(saved.workspaceId!==workspaceId)throw Error('项目不一致。')
      assign(saved);set(saved.setup??emptySetup())
      if(clear){setModel(null);inject('')}
      inspect(null);open(null)
      tell(clear?'已清除共享配置，保留项目变量。':'配置已保存。发布目录前不会建立连接。')
    })
  }
  async function archive(input:Omit<Result,'id'|'createdAt'> & {detail:string}) {
    const summary=await hmiFetch<Result>(path('/reports'),'POST',input)
    assign(prev=>prev?{...prev,reports:[summary,...prev.reports]}:prev)
    view({...summary,detail:input.detail})
    tell('已在本项目保存联调报告。')
  }
  function runTrial() {
    if(!doc||!vars||!canRun||!model)return
    void guard(async()=>{
      inspect(null)
      const test=await hmiFetch<Trial & {workspaceId:string}>(path('/runtime/trial'),'POST',
        {revision:doc.revision,variablesRevision:vars.revision,faultId:fault})
      if(test.workspaceId!==workspaceId)throw Error('测试结果与项目不一致。')
      inspect(test)
      const name=('本机测试 · '+model.config.name+(fault?' · '+fault:'')).slice(0,100)
      const detail=[name,counts(setup)+' · '+setup.periodMs+' ms',test.message,
        ...test.checks.map(c=>(c.passed?'通过':'未通过')+' · '+c.name+' · '+c.detail)].join('\n')
      await archive({name,cycles:test.cycles,elapsedMs:test.elapsedMs,passed:test.passed,detail})
    })
  }
  function submit(e:FormEvent) {
    e.preventDefault()
    if(!doc?.setup||!canRun||!actions)return
    const input=confirmation.current!
    const code=input.value.trim()
    if(!/^LS3-[a-f0-9]{32}$/.test(code)){fail('请输入完整的 LS3 仿真配对码。');return}
    input.value='';fail('');tell('');open(null)
    void actions.publish({revision:doc.revision,model,setup:doc.setup,faultId:fault,name:projectName.slice(0,120)},code)
      .then(ok=>{if(ok)show('monitor')})
  }
  if(!vars||!table||!actions)return <p>请选择已启用自动化的项目。</p>
  const message=error||live.error||vars.error
  return <div className={styles.page}>
    <div className={styles.top}>
      <div className={styles.identity}>
        <span className={styles.badge} data-phase={stage}>{phases[stage]}</span>
        <strong>{live.name||'LinkScope · 隔离软 PLC'}</strong>
        <small>{counts(current)} · {current.periodMs} ms{dirty&&!active?' · 尚未保存':''}</small>
      </div>
      <div className={styles.buttons}>
        {stage==='idle'&&<>
          <KitButton className="desktop-button" disabled={!editable||!doc||!!problem||!dirty} onClick={()=>save()}>保存共享配置</KitButton>
          <KitButton className="desktop-button desktop-primary" disabled={!canRun} onClick={()=>{fail('');open('publish')}}>发布目录</KitButton>
        </>}
        {stage==='published'&&<>
          <KitButton className="desktop-button" disabled={live.busy} onClick={()=>void actions.status()}>检查映射</KitButton>
          <KitButton className="desktop-button desktop-primary" disabled={live.busy||!live.ready||!!locked} onClick={()=>void actions.start()}>启动闭环</KitButton>
        </>}
        {(stage==='published'||stage==='running')&&<KitButton className="desktop-button" disabled={live.busy}
          onClick={()=>void actions.stop()}>{stage==='running'?'停止联调':'撤回目录'}</KitButton>}
        {stage==='halted'&&<>
          {live.meter && live.meter.ticks>0 && <KitButton className="desktop-button" disabled={busy||!!locked}
            onClick={()=>void guard(async()=>{await archive(reportFor(live));show('reports')})}>保存联调报告</KitButton>}
          <KitButton className="desktop-button" disabled={busy} onClick={()=>{actions.leave();show('mapping');tell('已解除接管，变量恢复原来源。')}}>解除接管</KitButton>
        </>}
      </div>
    </div>
    <div className={styles.navi}>
      <div role="group" aria-label="闭环工作区" className={styles.tabs}>
        {(['mapping','monitor','reports'] as const).map((t,i)=><button type="button" key={t} aria-pressed={tab===t} onClick={()=>show(t)}>
          {['共享映射','运行监视','测试与报告'][i]}{t==='reports'&&doc?.reports.length?' · '+doc.reports.length:''}</button>)}
      </div>
      <small>仅限独立仿真 · 不写现场设备</small>
    </div>
    {!!locked&&<p className={styles.notice}>{locked}</p>}
    {message&&!popup&&<p className={styles.alert} role="alert">{message}</p>}
    {note&&!popup&&<p className={styles.notice} role="status">{note}</p>}
    {stage==='idle'&&conflict&&<p className={styles.alert}>请先在变量中心退出回放，或在数据源结束 V2 只读接收后再启动。</p>}
    {selectedFault&&active&&<p className={styles.alert}>故障注入 · {scene?.config.faults.find(f=>f.id===selectedFault)?.name??selectedFault}。空间测量显示几何检测结果，端口读数显示注入后的反馈。</p>}
    {stage==='published'&&<p className={styles.notice}>{live.ready?'映射已确认。':'请先在 LinkScope 核对并确认映射，再点击「检查映射」。'} {live.mapping}</p>}
    {stage==='halted'&&<p className={styles.notice}>监视停在最后一帧。项目变量已标记无效，解除接管后恢复原来源。</p>}
    {live.gaps>0&&<p className={styles.alert}>监视缓存覆盖 {live.gaps} 次，曲线仅保留最近的连续窗口。</p>}
    {tab==='mapping'&&<>
      <section className={styles.controls}>
        <label>仿真工程<NativeSelect aria-label="仿真工程" value={current.vsimId} disabled={!editable||!doc}
          onChange={e=>selectScene(e.target.value)}>
          <option value="">通用变量交换</option>
          {current.vsimId&&!list.some(v=>v.id===current.vsimId)&&<option value={current.vsimId}>原仿真不可用</option>}
          {list.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
        </NativeSelect></label>
        <label>目标周期<NativeSelect aria-label="目标周期" value={current.periodMs} disabled={!editable} onChange={e=>{set({...setup,periodMs:Number(e.target.value)});tell('');inspect(null)}}>
          {[10,20,50,100].map(v=><option key={v} value={v}>{v} ms</option>)}
        </NativeSelect></label>
        {scene&&<label>故障注入<NativeSelect aria-label="故障注入" value={selectedFault} disabled={!editable} onChange={e=>{inject(e.target.value);inspect(null);tell('')}}>
          <option value="">正常运行</option>
          {scene.config.faults.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
        </NativeSelect></label>}
        {current.vsimId && <KitButton className="desktop-button" disabled={!editable} onClick={()=>choose(current.vsimId)}>重新核对</KitButton>}
        {scene&&<KitButton className="desktop-button" disabled={!editable||!!catalog.problem||!catalog.ports.length} onClick={()=>open('fill')}>补齐场景变量</KitButton>}
        {!scene&&<KitButton className="desktop-button" disabled={active} onClick={openSimulation}>打开虚拟调试</KitButton>}
      </section>
      <div className={styles.explain}>
        {scene?<span>外部命令驱动设备，模型计算反馈。只使用已保存的配置，内置步序不参与控制。</span>:
          <span>可直接共享选中的变量。使用模型反馈时，请选择仿真工程。首次体验可新建「称重与视觉检测」。</span>}
        {doc?.setup&&!active&&<button type="button" onClick={()=>open('clear')} disabled={!editable}>清除配置</button>}
      </div>
      {!active&&problem&&<small className={styles.guide}>{problem}</small>}
      {!!doc?.warnings.length&&<details><summary>需要核对 · {doc.warnings.length} 项</summary>
        {doc.warnings.slice(0,20).map((w,i)=><p key={i}>{w}</p>)}</details>}
      {doc&&(!current.vsimId||scene)&&!catalog.problem&&<Mapping setup={current} config={scene?.config??null}
        sequence={scene?.sequence??null} variables={vars.variables} disabled={!editable}
        onChange={signals=>{set({...setup,signals});fail('');tell('');inspect(null)}}/>}
      {scene&&<div className={styles.bottom}>
        <small>可先用内置送料测试检查原位、到位和检测信号，再发布至 LinkScope。</small>
        <KitButton className="desktop-button" disabled={!canRun} onClick={runTrial}>本机自动测试</KitButton>
      </div>}
      {trial&&<section className={styles.trial}><strong>{trial.passed?'测试通过':'测试未通过'} · {trial.message}</strong>
        {trial.checks.map((c,i)=><p key={i}>{c.passed?'✓':'×'} {c.name} · {c.detail}</p>)}</section>}
    </>}
    {tab==='monitor'&&(live.meter ? <Monitor setup={current} config={scene?.config??null} meter={live.meter} latest={live.latest} stopped={stage==='halted'}/>
      :<div className={styles.empty}><strong>{stage==='published'?'共享目录已发送，尚未启动':'暂无联调采样'}</strong>
        <p>{stage==='published'?counts(current)+'。确认 LinkScope 端的映射后点击「启动闭环」。':'在「共享映射」保存并发布目录，启动后这里会显示实际的仿真姿态和每拍读数。'}</p></div>)}
    {tab==='reports'&&<div className={styles.reports}>
      <div className={styles.entries}>{doc?.reports.length?doc.reports.map(r=><button type="button" key={r.id}
        aria-pressed={report?.id===r.id} disabled={busy} onClick={()=>void guard(async()=>{
          const data=await hmiFetch<Result&{detail:string;workspaceId:string}>(path('/reports/'+r.id))
          if(data.id!==r.id||data.workspaceId!==workspaceId)throw Error('报告不属于当前项目。')
          view(data)
        })}><strong>{r.name}</strong><small>{r.passed?'通过':'需复核'} · {date.format(new Date(r.createdAt))}</small></button>):
        <p>尚无报告。完成本机自动测试或在停止联调后保存报告。</p>}</div>
      <article>{report?<><strong>{report.name}</strong>
        <p>{report.passed?'通过':'需复核'} · {report.cycles} 次往返 · {report.elapsedMs/1000} s</p>
        <pre>{report.detail}</pre></>:<p>选取左侧的一份报告查看详情。</p>}</article>
    </div>}
    {popup==='fill'&&<Dialog open title="补齐场景变量" onOpenChange={v=>{if(!v&&!busy)open(null)}} confirmLabel="确认匹配"
      {...(editable?{onConfirm:()=>void fill()}:{})}>
      <p>按端口名或已选信号匹配。确认后在本项目新建 {proposal.add.length} 个缺少的变量，默认值为关或 0。原工程不变，取消发布会保留变量。</p>
      <div className={styles.preview}>{proposal.signals.map(s=><p key={s.port}>{s.port} → {s.name} · {s.direction==='command'?'命令':'反馈'}{proposal.add.some(v=>v.id===s.id)?' · 新建':''}</p>)}</div>
      {message&&<p role="alert">{message}</p>}
    </Dialog>}
    {popup==='replace'&&<Dialog open title="切换仿真工程？" onOpenChange={v=>{if(!v)open(null)}} confirmLabel="切换"
      onConfirm={()=>choose(pending??'')}><p>将重置此页的端口选择。已保存的配置会保留到下一次保存。</p></Dialog>}
    {popup==='clear'&&<Dialog open title="清除已保存的共享配置？" onOpenChange={v=>{if(!v)open(null)}} confirmLabel="清除配置"
      onConfirm={()=>save(true)}><p>已有项目变量、工程、报告和采样均保留。</p>{message&&<p role="alert">{message}</p>}</Dialog>}
    {popup==='publish'&&<Dialog bare open title="发布仿真目录" onOpenChange={v=>{if(!v)open(null)}}>
      <form className={styles.dialog} onSubmit={submit}>
        <h2>发布仿真目录</h2>
        <p>{projectName} · {scene?.config.name??'通用变量交换'} · {counts(setup)} · {setup.periodMs} ms</p>
        <p>只共享本页选定的变量和端口。请在本机 LinkScope 开启隔离仿真，核对项目和方向后输入临时配对码。</p>
        <label>LS3 配对码<input type="password" ref={confirmation} maxLength={80} autoComplete="off" spellCheck={false} autoFocus required/></label>
        {error&&<p role="alert">{error}</p>}
        <footer><KitButton onClick={()=>open(null)}>取消</KitButton><KitButton disabled={!canRun} type="submit">确认发布</KitButton></footer>
      </form>
    </Dialog>}
  </div>
}
