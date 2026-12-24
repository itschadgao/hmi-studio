import { useEffect, useRef, useState } from 'react'
import type { Management } from './ProjectManagement.tsx'
import { pathKey, projectCall, projectFolder, supportRoot, type ProjectRow } from './projectCatalog.ts'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { hmiFetch, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import styles from './ProjectInventory.module.css'

export type FoundProject = { kind: 'hmi' | 'managed' | 'support'; path: string; name: string; id: string
  /** Another available folder already uses this project number. */
  copyOf: string }
export type FolderIdentity = Omit<FoundProject, 'kind'> & {
  kind: FoundProject['kind'] | 'several' | 'plain'
  projects: FoundProject[]; partial: boolean
  /** The index file in this folder, or ''. */
  index?: string
  /** Its name, or the name a new one would get. Empty where none may be made. */
  indexName?: string
  /** Projects the index names that are no longer in the folder. */
  missing?: string[]
}

const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const kindNames: Record<FoundProject['kind'], string> = { hmi: '自动化项目', managed: '联合或软件项目', support: '技术支持项目' }

export const identifyFolder = (path: string) => hmiFetch<FolderIdentity>('/project-tree/identify', 'POST', { path })
export const indexSuffix = '.hmistudio'
export const parentFolder = (path: string) => path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '')

/** Keeps the index files above a project in step. Opening the folder works without them, so a failure stays quiet. */
export async function updateIndex(folder: string, create = false) {
  try { await hmiFetch('/project-tree/index', 'POST', { path: folder, create }) } catch { /* The next change or opening repairs it. */ }
}

/** A double click on an index file in Explorer reaches the window through the local service. */
export function useIndexRequests(disabled: boolean, open: (path: string) => void) {
  const latest = useRef(open)
  latest.current = open
  useEffect(() => {
    if (disabled) return
    const abort = new AbortController()
    let timer = 0
    async function poll() {
      try {
        const { path } = await hmiFetch<{ path: string }>('/project-tree/open', 'GET', undefined, abort.signal)
        if (path && !abort.signal.aborted) latest.current(path)
      } catch { /* The next poll reconnects after a kernel restart. */ }
      if (!abort.signal.aborted) timer = window.setTimeout(poll, 1500)
    }
    void poll()
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [disabled])
}

export const listedAt = (rows: readonly ProjectRow[], path: string) => rows.find(row => pathKey(projectFolder(row)) === pathKey(path))

export function newProjects(identity: FolderIdentity, rows: readonly ProjectRow[]) {
  const unknown = identity.projects.filter(item => !listedAt(rows, item.path)?.available)
  return { add: unknown.filter(item => !item.copyOf), copies: unknown.filter(item => item.copyOf) }
}

/** Put one project on the list. Its files stay where they are. */
export async function registerFound(item: Pick<FoundProject, 'kind' | 'path'>) {
  if (item.kind === 'managed') await projectCall('Register', item.path)
  else await hmiFetch<HmiWorkspace>(item.kind === 'support' ? supportRoot + '/attach' : '/workspaces/attach', 'POST', { path: item.path })
}

/** Add the projects found in a folder. One project that fails does not stop the others. */
export async function registerProjects(identity: FolderIdentity, rows: readonly ProjectRow[]) {
  const failed: string[] = []
  for (const item of newProjects(identity, rows).add) {
    try { await registerFound(item) } catch (reason) { failed.push(item.name + '：' + errorText(reason)) }
  }
  return failed
}

/** Asks only what the folder itself cannot tell. */
export function OpenFolderDialog({ identity, rows, busy, close, asProject, addAll, asCopy, organize, makeIndex }: {
  identity: FolderIdentity; rows: Management['rows']; busy: boolean
  close(): void; asProject(): void; addAll(): void; asCopy(): void; organize(): void; makeIndex(): void
}) {
  const [more, setMore] = useState(false)
  const dismiss = (open: boolean) => { if (!open && !busy) close() }
  if (identity.kind === 'hmi') return <Dialog open title="这是另一个项目的副本" confirmLabel={busy ? '正在打开…' : '作为新项目打开'}
    onConfirm={() => { if (!busy) asCopy() }} onOpenChange={dismiss}>
    <div className={styles.form}>
      <strong>{identity.name}</strong><span>{identity.path}</span>
      <span>它和已登记的项目编号相同：{identity.copyOf}</span>
      <span>作为新项目打开时，会给这个副本换一个编号，名称后加「（副本）」。原项目不变。</span>
    </div>
  </Dialog>
  if (identity.kind === 'plain') return <Dialog open title="在这个文件夹里建立项目？" confirmLabel={busy ? '正在建立…' : '建立项目'}
    onConfirm={() => { if (!busy) asProject() }} onOpenChange={dismiss}>
    <div className={styles.form}>
      <strong>{identity.name}</strong><span>{identity.path}</span>
      <span>{identity.partial ? '文件夹较大，没有找完，暂未发现项目。' : '里面还没有项目。'}建立后可在其中做画面、PLC 和仿真，已有文件不变。</span>
      <KitButton className="desktop-button" disabled={busy} onClick={organize}>已有软件或脚本源码，先整理成项目…</KitButton>
    </div>
  </Dialog>
  const { add, copies } = newProjects(identity, rows)
  const shown = more ? add : add.slice(0, 8)
  const known = identity.projects.length - add.length - copies.length
  const newIndex = !identity.index && identity.indexName
  const missing = identity.missing ?? []
  return <Dialog open title={add.length ? '添加文件夹里的项目' : '没有新的项目'} cancelLabel={add.length ? '取消' : '关闭'}
    {...(add.length ? { confirmLabel: busy ? '正在添加…' : '添加 ' + add.length + ' 个项目', onConfirm: () => { if (!busy) addAll() } }
      : newIndex ? { confirmLabel: busy ? '正在生成…' : '生成索引文件', onConfirm: () => { if (!busy) makeIndex() } } : {})} onOpenChange={dismiss}>
    <div className={styles.form}>
      <strong>{identity.name}</strong><span>{identity.path}</span>
      {add.length > 0 && <ul className={styles.found} aria-label="找到的项目">{shown.map(item => <li key={item.path}>
        <strong>{item.name}</strong><small>{kindNames[item.kind]} · {item.path.slice(identity.path.replace(/\\+$/, '').length + 1)}</small></li>)}</ul>}
      {shown.length < add.length && <KitButton className="desktop-button" onClick={() => setMore(true)}>显示其余 {add.length - shown.length} 个</KitButton>}
      {!identity.projects.length && <span>里面没有找到项目。</span>}
      {known > 0 && <span>{add.length ? '另有 ' : ''}{known} 个项目已在列表中。</span>}
      {copies.length > 0 && <span>{copies.map(item => item.name).join('、')} 与其他已登记项目编号相同，不会添加。需要时请单独打开它的文件夹。</span>}
      {identity.partial && <span>文件夹较大，没有找完。缺少的项目可单独打开。</span>}
      {missing.length > 0 && <span>索引里的 {missing.slice(0, 5).join('、')}{missing.length > 5 && ' 等 ' + missing.length + ' 个项目'} 不在这个文件夹里了，可能已移走或删除。</span>}
      {add.length > 0 && <span>只加入左侧列表，文件保留在原处。</span>}
      {newIndex && <span>{add.length ? '同时在这个文件夹生成' : '可以在这个文件夹生成'}索引文件 {newIndex}，以后打开它就能列出这些项目。</span>}
    </div>
  </Dialog>
}
