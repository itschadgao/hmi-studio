import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useMemo, useState, type FormEvent } from 'react'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import type { Profile, Signal } from '../linkscope/source.ts'
import { accepts, compatible, external, feeds, matches, newVariable, pointFor, publisher, reference, sourceNames,
  targetNames, typeNames, validateVariable, type Origin, type Target, type Variable } from './model.ts'
import type { VariableStore, View } from './store.ts'
import styles from './VariableCenter.module.css'

export type EditorProps={
  state:View; actions:VariableStore['actions']; profile:Profile|null; close:(id?:string)=>void; locked:boolean
}
type Kind=keyof typeof targetNames
type NumberField='manual'|'min'|'max'|'periodMs'
const matchesTarget=(t:Target,q:string)=>[t.name,t.address,t.scope,t.detail].join(' ').toLowerCase().includes(q.trim().toLowerCase())
const label=(s:Signal)=>s.name+(s.unit?' ('+s.unit+')':'')+(s.key!==s.name?' · '+s.key:'')
const toVariable=(item:Target|Signal,profile:Profile|null,history:boolean)=>{
  const v=newVariable(item.name.slice(0,64),item.type)
  if('stamp' in item) {
    v.targets=[reference(item)]
    if(item.nativeType==='Time')v.unit='ms'
    if(publisher(item))v.source='sequence'
  } else if(profile) {
    v.signal=pointFor(profile,item)
    v.unit=item.unit
    v.source=history?'replay':'linkscope'
  }
  return v
}

export function VariableEditor({state,actions,profile,close,locked,initial}:EditorProps & {initial:Variable}) {
  const [v,set]=useState(initial)
  const [revision]=useState(state.revision)
  const [query,search]=useState('')
  const [kind,choose]=useState<Kind|'all'>('all')
  const [limit,more]=useState(60)
  const [error,report]=useState('')
  const editing=state.variables.some(s=>s.id===initial.id)
  const {busy}=state
  const catalog=useMemo(()=>new Map(state.targets.map(t=>[t.id,t])),[state.targets])
  const allocated=useMemo(()=>new Map(state.variables.filter(s=>s.id!==v.id)
    .flatMap(s=>s.targets.map(t=>[t.id,s.name] as const))),[state.variables,v.id])
  const checked=useMemo(()=>new Map(v.targets.map(r=>[r.id,r])),[v.targets])
  const options=useMemo(()=>profile?.signals.filter(s=>accepts(v.type,s.type) && (v.type!=='bool'||!s.unit))??[],[profile,v.type])
  const rows=useMemo(()=>{
    const needle=v.name.trim().toLowerCase()
    const score=(t:Target)=>checked.has(t.id)?3:t.name.toLowerCase()===needle?2:feeds(v.source,t)?1:0
    return state.targets.filter(t=>(kind==='all' || t.kind===kind) && (compatible(v,t)||checked.has(t.id))
      && matchesTarget(t,query)).sort((a,b)=>score(b)-score(a))
  },[state.targets,checked,kind,v,query])
  const patch=(changes:Partial<Variable>)=>{report('');set({...v,...changes})}
  const remove=(id:string)=>v.targets.filter(r=>r.id!==id)
  const changeSource=(source:Origin)=>patch({source,targets:v.targets.filter(r=>{
    const t=catalog.get(r.id)??r.last
    return !t || !publisher(t) || source==='sequence' || source==='station'
  })})
  const selectPoint=(key:string)=>{
    const s=options.find(s=>s.key===key)
    patch(s&&profile?{signal:pointFor(profile,s),unit:s.unit}:{signal:null})
  }
  const num=(field:NumberField,title:string)=><label>{title}
    <input type="number" aria-label={title} step={field==='periodMs'||v.type==='int'?1:'any'}
      value={Number.isFinite(v[field])?Number(v[field]):''} onChange={e=>patch({[field]:e.target.valueAsNumber})}/></label>
  async function submit(e:FormEvent) {
    e.preventDefault()
    if(busy||locked)return
    const next={...v,name:v.name.trim(),unit:v.signal?v.unit:v.unit.trim()}
    const problem=validateVariable(next,state.variables,catalog)
    if(problem){report(problem);return}
    if(external(next.source)&&!matches(next,profile,profile?.signals??[])){
      report('当前目录中没有这个信号，请重新选择并核对类型和单位。');return
    }
    const variables=editing?state.variables.map(item=>item.id===v.id?next:item):[...state.variables,next]
    const routes=Object.fromEntries(Object.entries(state.routes).filter(([,id])=>id!==v.id||initial.unit===next.unit))
    if(await actions.save(variables,routes,revision))close(v.id)
  }
  const linked=matches(v,profile,profile?.signals??[])
  return <Dialog bare open title={editing?'编辑项目变量':'新建项目变量'} onOpenChange={open=>{if(!busy&&!open)close()}}>
    <form className={styles.editor} onSubmit={e=>void submit(e)} noValidate>
      <header><h2>{editing?'编辑项目变量':'新建项目变量'}</h2><small>选择一个值来源，可同时关联多个工程对象。</small></header>
      <div className={styles.editBody}>
        <section className={styles.form}>
          <label>变量名称<input aria-label="变量名称" autoFocus value={v.name} maxLength={64} placeholder="例如 送料滑台位置"
            onChange={e=>patch({name:e.target.value})}/></label>
          <div className={styles.pair}>
            <label>数据类型<NativeSelect aria-label="数据类型" value={v.type} disabled={editing||!!v.targets.length} onChange={e=>{
              const type=e.target.value as Variable['type']
              patch({type,manual:type==='bool'?false:0,unit:'',min:0,max:100,signal:null})
            }}>{Object.entries(typeNames).map(([key,title])=><option key={key} value={key}>{title}</option>)}</NativeSelect></label>
            <label>工程单位<input aria-label="工程单位" placeholder={v.type==='bool'?'无':'如 mm'} value={v.unit} maxLength={64}
              disabled={v.type==='bool'||external(v.source)} onChange={e=>patch({unit:e.target.value,signal:null})}/></label>
          </div>
          <label>数值来源<NativeSelect aria-label="数值来源" value={v.source} onChange={e=>changeSource(e.target.value as Origin)}>
            {Object.entries(sourceNames).map(([key,title])=><option key={key} value={key}>{title}</option>)}
          </NativeSelect></label>
          {v.source==='manual'&&(v.type==='bool'?<label>初始值<NativeSelect aria-label="初始值" value={v.manual?'1':'0'}
            onChange={e=>patch({manual:e.target.value==='1'})}><option value="0">关 · 0</option><option value="1">开 · 1</option></NativeSelect></label>
            :num('manual','初始值'))}
          {v.source==='simulation'&&<>
            {v.type!=='bool'&&<div className={styles.pair}>{num('min','下限')}{num('max','上限')}</div>}
            {num('periodMs','周期 (ms)')}
            <small>自动生成的测试值，不是工站的运行值。{v.type==='bool'?'方波 · 各半个周期为开和关':'三角波 · 在上下限间往返'}，周期 200 至 3600000 ms。</small>
          </>}
          {external(v.source)&&<>
            <label>来源信号<NativeSelect aria-label="来源信号" value={linked?v.signal?.key:''} onChange={e=>selectPoint(e.target.value)}>
              <option value="">选择已核对的信号</option>{options.map(s=><option key={s.key} value={s.key}>{label(s)}</option>)}
            </NativeSelect></label>
            <small>{profile?profile.info.name+(profile.info.mode==='demo'?' · 演示源':''):'请在「数据源」先配对或打开历史片段。'}
              {v.source==='replay'?' 仅在打开对应 LinkScope 片段后供值。':' 断开时保留绑定，停止供值。'}</small>
            {v.signal&&!linked&&<small className={styles.warn}>上次选择的 {v.signal.key} 与当前来源不匹配。</small>}
            {linked && !v.unit && v.type!=='bool' && <small>原信号没有单位。可先在「数据源」补录后再核对。</small>}
          </>}
          {v.source==='sequence' && <small>在工程对象中选一个逻辑输出或内部变量。仅使用本机逻辑模拟最近发布的值，跨逻辑取值不会启动另一个逻辑。</small>}
          {v.source==='station' && <small>在工程对象中选一个逻辑变量，输入、输出和内部变量均可。用这份逻辑的工站在「运行」页以内部逻辑运行时更新，离开后保留上次的值。</small>}
          {editing && initial.unit!==v.unit && <small className={styles.warn}>改变单位后需重新选择使用它的分析通道和 3D 映射。不会换算数值。</small>}
          {v.source==='manual' && <small>初始值随项目保存。临时改值可在变量详情中设置运行值。</small>}
        </section>
        <section className={styles.bindings}>
          <div className={styles.line}><strong>关联工程对象</strong><small>已选 {checked.size} 项</small></div>
          {checked.size>0 && <div className={styles.tags}>{v.targets.map(ref=>{
            const t=catalog.get(ref.id)
            return <button type="button" key={ref.id} data-invalid={!t||t.stamp!==ref.stamp} title={'移除 '+ref.label}
              onClick={()=>patch({targets:remove(ref.id)})}>{t&&feeds(v.source,t)?'来源 · ':''}{ref.label} ×</button>
          })}</div>}
          <div className={styles.filters}>
            <NativeSelect aria-label="工程对象类型" value={kind} onChange={e=>{choose(e.target.value as Kind|'all');more(60)}}>
              <option value="all">全部工程</option>{Object.entries(targetNames).map(([k,n])=><option key={k} value={k}>{n}</option>)}
            </NativeSelect>
            <input type="search" aria-label="查找工程对象" value={query} onChange={e=>{search(e.target.value);more(60)}} placeholder="按名称、地址或工程筛选"/>
          </div>
          <div className={styles.choices}>
            {rows.slice(0,limit).map(t=>{
              const ref=checked.get(t.id)
              const owner=allocated.get(t.id)
              const stale=!!ref&&ref.stamp!==t.stamp
              return <label className={styles.choice} key={t.id}>
                <input type="checkbox" disabled={!!owner||t.disabled} checked={!!ref&&!stale} onChange={e=>patch({targets:e.target.checked?[...remove(t.id),reference(t)]:remove(t.id)})}/>
                <span><b>{t.name}</b><small>{t.scope} · {t.detail || t.nativeType}</small>
                  {(owner||stale)&&<small className={styles.warn}>{owner?'已由「'+owner+'」使用':'定义已变化，重新勾选可确认'}</small>}</span>
                <small>{feeds(v.source,t)?v.source==='station'?'工站来源':'逻辑来源':targetNames[t.kind]}</small>
              </label>
            })}
            {!rows.length && <p>没有匹配的已保存对象。仅显示兼容类型，逻辑 Time 需要整数和 ms。</p>}
            {limit<rows.length && <KitButton className="desktop-button" onClick={()=>more(limit+60)}>显示更多（{rows.length-limit}）</KitButton>}
          </div>
        </section>
      </div>
      {(error||state.error)&&<p className={styles.warn} role="alert">{error||state.error}</p>}
      <footer><KitButton disabled={busy} onClick={()=>close()}>取消</KitButton>
        <KitButton type="submit" disabled={busy||locked}>{busy?'保存中…':'保存变量'}</KitButton></footer>
    </form>
  </Dialog>
}

export function ImportVariables({state,actions,profile,close,locked,rawReplay}:EditorProps & {rawReplay:boolean}) {
  const [tab,choose]=useState<Kind|'signal'>(profile?'signal':'io')
  const [selected,pick]=useState<Set<string>>(new Set())
  const [reuse,setReuse]=useState(true)
  const [fromStation,readStation]=useState(false)
  const [query,search]=useState('')
  const [max,show]=useState(80)
  const [revision]=useState(state.revision)
  const list=useMemo(()=>{
    const used=new Set(state.variables.flatMap(v=>v.targets.map(t=>t.id)))
    const items:(Target|Signal)[]=tab==='signal' ? (profile?.signals.filter(s=>
      !(s.type==='bool'&&s.unit)&&!state.variables.some(v=>v.signal?.key===s.key&&matches(v,profile,profile.signals)))??[])
      :state.targets.filter(t=>t.kind===tab&&!t.disabled&&!used.has(t.id))
    const names=new Set(state.variables.map(v=>v.name.toLowerCase()))
    return items.map(item=>{
      const v=toVariable(item,profile,rawReplay)
      if(fromStation&&tab==='seq')v.source='station'
      const name=v.name.trim()||'项目变量'
      v.name=name
      let count=1
      while(names.has(v.name.toLowerCase()))v.name=name.slice(0,56)+' '+(++count)
      names.add(v.name.toLowerCase())
      return {v,key:'stamp'in item?item.id:item.key,info:'stamp'in item?item.scope+' · '+item.detail:label(item)}
    })
  },[state.targets,state.variables,profile,rawReplay,tab,fromStation])
  const q=query.trim().toLowerCase()
  const rows=list.filter(r=>(r.v.name+' '+r.info).toLowerCase().includes(q))
  const picked=list.filter(r=>selected.has(r.key)).map(r=>r.v)
  const full=state.variables.length+picked.length>2000
  const byKey=new Map(picked.filter(v=>v.signal).map(v=>[v.signal!.key,v.id]))
  const inherited=Object.entries(profile?.bindings??{}).flatMap(([slot,key])=>{
    const id=byKey.get(key)
    if(!id || state.routes[slot] || !/^(scope:[abcd]|pid:(sp|pv|out)|motion:(position|target|speed)|vsim:[a-f0-9]{12}:[A-Za-z0-9_.:-]+)$/.test(slot))return []
    return [[slot,id] as const]
  })
  return <Dialog bare open title="批量带入变量" onOpenChange={open=>{if(!open&&!state.busy)close()}}>
    <section className={styles.editor}>
      <header><h2>批量带入变量</h2><small>从已保存的工程对象或已核对的信号创建。重名自动加序号，已有映射不变。</small></header>
      <div className={styles.filters}>
        <NativeSelect aria-label="带入来源" value={tab} onChange={e=>{choose(e.target.value as Kind|'signal');pick(new Set());show(80);search('')}}>
          <option value="signal">LinkScope</option>{Object.entries(targetNames).map(([k,n])=><option key={k} value={k}>{n}</option>)}
        </NativeSelect>
        <input type="search" aria-label="筛选带入对象" placeholder="名称、工程或地址" value={query} onChange={e=>search(e.target.value)}/>
        <KitButton className="desktop-button" disabled={!rows.length} onClick={()=>pick(new Set([...selected,...rows.map(r=>r.key)]))}>全选结果</KitButton>
        <KitButton className="desktop-button" disabled={!selected.size} onClick={()=>pick(new Set())}>清空选择</KitButton>
      </div>
      <div className={styles.choices}>
        {!rows.length&&<p>{tab==='signal'&&!profile?'请在「数据源」配对 LinkScope 或打开已存片段。':'没有匹配的未绑定对象。'}</p>}
        {rows.slice(0,max).map(({v,key,info})=><label key={key} className={styles.choice}>
          <input type="checkbox" checked={selected.has(key)} onChange={()=>{const next=new Set(selected);if(!next.delete(key))next.add(key);pick(next)}}/>
          <span><b>{v.name}</b><small>{info}</small></span><small>{typeNames[v.type]} · {sourceNames[v.source]}</small>
        </label>)}
        {rows.length>max&&<KitButton className="desktop-button" onClick={()=>show(max+80)}>显示更多</KitButton>}
      </div>
      {tab==='seq'&&<label className={styles.filters}>
        <input type="checkbox" checked={fromStation} onChange={e=>readStation(e.target.checked)}/>
        使用工站的运行值，包括光电和到位等输入
      </label>}
      <small>已选 {picked.length} 项 · 项目容量 {state.variables.length} / 2000。{tab==='signal'?'沿用信号的键、类型和单位。':tab==='seq'&&fromStation?'工站以内部逻辑运行时更新。':'默认初始值为关或 0，逻辑输出由本地模拟发布。'}</small>
      {inherited.length>0&&<label className={styles.filters}>
        <input type="checkbox" checked={reuse} onChange={e=>setReuse(e.target.checked)}/>
        同时带入 {inherited.length} 个分析和 3D 映射，保留已有项目映射
      </label>}
      {(state.error||full)&&<p className={styles.warn} role="alert">{full?'选择数量超过项目容量。':state.error}</p>}
      <footer><KitButton disabled={state.busy} onClick={()=>close()}>取消</KitButton>
        <KitButton disabled={!picked.length||state.busy||locked||full} onClick={async()=>{
          const routes=reuse?{...Object.fromEntries(inherited),...state.routes}:state.routes
          if(await actions.save([...state.variables,...picked],routes,revision))close(picked[0]!.id)
        }}>确认带入</KitButton></footer>
    </section>
  </Dialog>
}
