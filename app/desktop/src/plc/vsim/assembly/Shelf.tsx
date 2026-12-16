import { NativeSelect } from '../../../ui-kit/NativeSelect.tsx'
import { useRef, useState } from 'react'
import { catalogGroups, catalogMatches, library, type Kind, type Part } from './engine.ts'
import { imageUrl } from './files.ts'
import s from './Assembly.module.css'

const shapes: Kind[] = ['box','round','profile']
export const catalogKinds = catalogGroups.flatMap(g=>g.kinds)
export function Shelf({ parts, add, load, selected, focus, pick, busy, locked }: {
  parts: Part[]; add(kind: Kind): void; load(file: File): void; selected: string; focus(): void
  pick(id: string): void; busy: boolean; locked: boolean
}) {
  const file = useRef<HTMLInputElement>(null)
  const [category, choose] = useState('')
  const [query, search] = useState('')
  const key = query.trim().toLowerCase()
  const matches = (k: Kind) => catalogMatches(k, query)
  const visible = catalogGroups.filter(g=>!category || category===g.title)
    .map(g=>({...g,kinds:g.kinds.filter(matches)})).filter(g=>g.kinds.length)
  const primitives = category ? [] : shapes.filter(matches)
  const count = visible.reduce((sum,g)=>sum+g.kinds.length,0)
  const reset = () => { choose(''); search('') }
  const tree = (parent: string, depth: number): React.ReactNode => parts.filter(r=>r.parent===parent).map(row=>
    <li key={row.id}>
      <button type="button" aria-pressed={selected===row.id} title={row.name} style={{ paddingLeft: `min(${6+Math.min(depth,6)*12}px, 34%)` }}
        onClick={()=>pick(row.id)} onDoubleClick={focus}>
        <span aria-hidden="true">{row.joint==='translate'?'↔':row.joint==='rotate'?'↻':'◇'}</span>
        <span>{row.name}</span>{row.device && <small title={row.device}>{row.device}</small>}
      </button>
      {tree(row.id,depth+1)}
    </li>)
  return <aside className={s.shelf}>
    <section className={s.catalog} aria-label="设备库">
      <div className={s.headline}><strong>设备库 <small>{count}</small></strong><button disabled={busy || locked} onClick={()=>file.current?.click()}>导入 GLB</button>
        <input type="file" hidden accept=".glb,model/gltf-binary" ref={file} aria-label="导入自制 GLB" onChange={e=>{
          const f=e.currentTarget.files?.[0]; e.currentTarget.value=''
          if (f) load(f)
        }}/></div>
      <div className={s.catalogTools}>
        <input type="search" aria-label="搜索设备" placeholder="输入设备名称或用途" value={query}
          onChange={event=>search(event.target.value)} />
        <NativeSelect aria-label="设备分类" value={category} onChange={event=>choose(event.target.value)}>
          <option value="">全部设备 · {catalogKinds.length}</option>
          {catalogGroups.map(g=><option key={g.title} value={g.title}>{g.title} · {g.kinds.length}</option>)}
        </NativeSelect>
      </div>
      <div className={s.catalogScroll} key={category+'-'+key}>
        {visible.map(g=><div key={g.title}>
          {!category && <h4>{g.title}</h4>}
          <div className={s.models}>{g.kinds.map(k=>{
            const m=library[k]
            const info = m.joint==='rotate' ? m.stroke+'°' : m.joint==='translate' ? m.stroke+' mm' : m.detection ? '空间检测' : '固定'
            return <button key={k} type="button" aria-label={'添加'+m.title} draggable={!busy} disabled={busy}
              title={m.title+' · '+m.size.join(' × ')+' mm · '+info}
              onDragStart={e=>e.dataTransfer.setData('application/x-hmi-part',k)} onClick={()=>add(k)}>
              <img alt="" src={imageUrl(k)} draggable={false}/><span>{m.title}</span>
            </button>
          })}</div>
        </div>)}
        {!count && !primitives.length && <div role="status" className={s.noModels}>未找到匹配设备<button onClick={reset}>清除筛选</button></div>}
      </div>
      {primitives.length>0&&<div className={s.shapes}>{primitives.map(k=><button type="button" key={k} disabled={busy} onClick={()=>add(k)}
        draggable={!busy} onDragStart={e=>e.dataTransfer.setData('application/x-hmi-part',k)}>{library[k].title}</button>)}</div>}
    </section>
    <section>
      <div className={s.headline}><strong>装配树</strong><span>{parts.length} 件</span></div>
      {parts.length?<ul className={s.tree} aria-label="装配树">{tree('',0)}</ul>:<small>点击模型添加，或拖到网格上。</small>}
    </section>
  </aside>
}
