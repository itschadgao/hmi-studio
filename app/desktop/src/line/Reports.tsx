import {useEffect,useState} from 'react'
import {KitButton} from '../ui-kit/index.tsx'
import type {Result} from '../closedLoop/types.ts'
import {hmiFetch} from '../workbench/api/hmiApi.ts'
import {pathFor,type LiveView,type Plan,type Model} from './types.ts'
import {lineReport} from './diagnostics.ts'
import styles from './LineStudio.module.css'

type Detail=Result & {detail:string}
const date=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'})
const message=(e:unknown)=>e instanceof Error?e.message:'无法读取诊断报告。'
export default function Reports({workspaceId,live,plan,models,locked,error}:{
  workspaceId:string;live:LiveView|null;plan:Plan|null;models:Model[];locked:boolean;error:string
}){
  const [list,show]=useState<Result[]>([])
  const [selected,select]=useState<Detail|null>(null)
  const [busy,wait]=useState(true)
  const [info,tell]=useState('')
  const [failure,fail]=useState('')
  const url=(tail='')=>pathFor(workspaceId,'/reports'+tail)
  useEffect(()=>{
    const ac=new AbortController()
    void hmiFetch<{workspaceId:string;reports:Result[];warnings:string[]}>(url(),'GET',undefined,ac.signal).then(doc=>{
      if(doc.workspaceId!==workspaceId)throw Error('诊断记录不属于本项目。')
      if(!ac.signal.aborted){show(doc.reports);tell(doc.warnings.join(' '))}
    }).catch(e=>{if(!ac.signal.aborted)fail(message(e))}).finally(()=>{if(!ac.signal.aborted)wait(false)})
    return ()=>ac.abort()
  },[workspaceId])
  async function get(id:string){
    wait(true);fail('');tell('')
    try{
      const data=await hmiFetch<Detail & {workspaceId:string}>(url('/'+id))
      if(data.workspaceId!==workspaceId||data.id!==id)throw Error('报告编号或项目不匹配。')
      select(data)
    }catch(e){fail(message(e))}finally{wait(false)}
  }
  async function save(){
    if(!live||!plan||locked||busy)return
    wait(true);fail('');tell('')
    try{
      const record=lineReport(live,models,plan,error)
      const data=await hmiFetch<Result>(url(),'POST',record)
      show(items=>[data,...items]);select({...data,detail:record.detail})
      tell('诊断报告已保存到本项目。')
    }catch(e){fail(message(e))}finally{wait(false)}
  }
  return <>
    <div className={styles.toolbar}>
      <strong>已存报告 · {list.length}</strong>
      <span className={styles.badge}>保存当前读数、工位节拍和近期事件</span>
      <span className={styles.rest}/>
      <KitButton className="desktop-button" disabled={locked||busy||!live||!plan} onClick={()=>void save()}>保存诊断报告</KitButton>
    </div>
    {info&&<p role="status">{info}</p>}{failure&&<p role="alert">{failure}</p>}
    <div className={styles.reports}>
      <div>{list.map(item=><button key={item.id} type="button" aria-pressed={item.id===selected?.id} disabled={busy} onClick={()=>void get(item.id)}>
        <strong>{item.name}</strong><small>{date.format(new Date(item.createdAt))} · {item.passed?'未见异常':'需复核'}</small></button>)}
        {!list.length&&!busy&&<p>尚未保存诊断报告。</p>}</div>
      {selected?<article><strong>{selected.name}</strong><pre>{selected.detail}</pre></article>:
        <article>选择报告查看详情。仿真运行和停止后均可保存。</article>}
    </div>
  </>
}
