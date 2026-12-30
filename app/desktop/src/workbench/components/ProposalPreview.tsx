import { useEffect, useMemo, useRef, useState } from 'react'
import { CanvasEditor } from './CanvasEditor.tsx'
import type { Control, Project } from '../domain/model.ts'
import styles from './Workbench.module.css'

const noEdit = (): void => {}

/** Ids of the draft's controls that are new or differ from the original. */
export function changedControlIds(original: Project | null, draft: Project): Set<string> {
  const before = new Map((original?.pages ?? []).flatMap(page => page.controls.map(control => [page.id + '\u0000' + control.id, JSON.stringify(control)] as const)))
  const ids = new Set<string>()
  for (const page of draft.pages) {
    for (const control of page.controls) if (before.get(page.id + '\u0000' + control.id) !== JSON.stringify(control)) ids.add(control.id)
  }
  return ids
}

export function ProposalPreview({ draft, original = null, focusId = '', pageId, close }: {
  draft: Project; original?: Project | null; focusId?: string; pageId: string; close: () => void
}) {
  const [current, setCurrent] = useState(pageId)
  // Follow the change the user locates from the draft list, including one on another page.
  useEffect(() => { setCurrent(pageId) }, [pageId])
  const drag = useRef(false)
  const page = draft.pages.find(p => p.id === current) ?? draft.pages[0]
  const changed = useMemo(() => changedControlIds(original, draft), [original, draft])
  return <section className={styles.proposalPreview} aria-label="草案画布">
    <header><strong>草案预览 · 基于修订 {draft.revision}</strong>
      {changed.size > 0 && <span>虚线框为改动的 {changed.size} 个控件</span>}
      <button type="button" className={styles.btnSecondary} onClick={close}>返回编辑</button></header>
    <CanvasEditor project={draft} page={page} selectedId="" importedNative={true}
      isWeintek={false} fromTemplate={false} preview={true} highlightIds={changed} focusId={focusId} grid={false} snap={false}
      values={Object.fromEntries(draft.variables.map(v => [v.name,v.initial]))} resolution={draft.pages.find(item => item.id === pageId)?.screen ?? draft.screen} dragActiveRef={drag}
      onSelectPage={setCurrent} onSelectControl={noEdit} onAddPage={noEdit} onCopyPage={noEdit} onRemovePage={noEdit}
      onAddControl={noEdit} onMutateControl={noEdit} onMutatePage={noEdit} onSnapshot={noEdit} onToggleGrid={noEdit} onToggleSnap={noEdit}
      onResetValues={noEdit} onTriggerValueChange={noEdit} />
  </section>
}

const fields: Partial<Record<keyof Control, string>> = {
  name:'名称', x:'X', y:'Y', w:'宽', h:'高', text:'文字', fill:'填充', border:'边框', textColor:'字色',
  fontSize:'字号', align:'对齐', binding:'变量', unit:'单位', decimals:'小数位', minimum:'下限', maximum:'上限',
  action:'动作', kind:'类型',
}

export function ProposalInspector({ original, draft }: { original: Project; draft: Project }) {
  const rows: { location: string; field: string; before: string; after: string }[] = []
  const add = (location: string, field: string, before: unknown, after: unknown) => {
    const display = (value: unknown) => value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value)
    if (display(before) !== display(after)) rows.push({ location, field, before: display(before), after: display(after) })
  }
  add('工程', '名称', original.name, draft.name)
  add('工程', '分辨率', original.screen, draft.screen)
  add('工程', '设计', original.design, draft.design)
  for (const id of new Set([...original.variables, ...draft.variables].map(v=>v.id))) {
    const a = original.variables.find(v=>v.id===id), b = draft.variables.find(v=>v.id===id)
    add('变量', b?.name ?? a?.name ?? id, a, b)
  }
  for (const id of new Set([...original.pages,...draft.pages].map(p=>p.id))) {
    const a = original.pages.find(p=>p.id===id), b = draft.pages.find(p=>p.id===id)
    const location = b?.name ?? a?.name ?? id
    add(location, '画面', a?.name, b?.name)
    add(location, '背景', a?.background, b?.background)
    for (const cid of new Set([...(a?.controls ?? []),...(b?.controls ?? [])].map(c=>c.id))) {
      const before = a?.controls.find(c=>c.id===cid), after = b?.controls.find(c=>c.id===cid)
      const name = location + ' / ' + (after?.name ?? before?.name ?? cid)
      if (!before || !after) { add(name,'控件',before?.kind,after?.kind); continue }
      for (const key of Object.keys(fields) as (keyof Control)[]) add(name, fields[key]!, before[key], after[key])
    }
  }
  return <section className={styles.proposalInspector} aria-label="草案变更">
    <h3>草案变更</h3>
    {draft.revision !== original.revision && <p role="alert">基础修订已过期，应用前请重新生成草案。</p>}
    {rows.length === 0 && <p>没有字段变更</p>}
    {rows.map((row,index)=><div key={index}><small>{row.location} · {row.field}</small>
      <del>{row.before}</del><ins>{row.after}</ins></div>)}
  </section>
}
