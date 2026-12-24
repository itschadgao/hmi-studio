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
  kind: FoundProject['kind'] | 'several'
  projects: FoundProject[]; partial: boolean
  /** Projects the index names that are no longer in the folder. */
  missing?: string[]
}

const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const kindNames: Record<FoundProject['kind'], string> = { hmi: '自动化项目', managed: '联合或软件项目', support: '技术支持项目' }

export const identifyIndex = (path: string) => hmiFetch<FolderIdentity>('/project-tree/identify', 'POST', { path })
export const indexSuffix = '.hmistudio'
export const parentFolder = (path: string) => path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '')

/** Keeps a project's own index and those above it in step. A failure stays quiet, because the project itself is fine.
 *  create: the folder around it gets an index too. own: only the project's own. */
export async function updateIndex(folder: string, options: { create?: boolean; own?: boolean } = {}) {
  try { await hmiFetch('/project-tree/index', 'POST', { path: folder, ...options }) } catch { /* The next change or opening repairs it. */ }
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

/** Add the projects of an index. One project that fails does not stop the others. */
export async function registerProjects(identity: FolderIdentity, rows: readonly ProjectRow[]) {
  const failed: string[] = []
  for (const item of newProjects(identity, rows).add) {
    try { await registerFound(item) } catch (reason) { failed.push(item.name + '：' + errorText(reason)) }
  }
  return failed
}

/** Asks only what the index cannot tell. */
export function OpenIndexDialog({ identity, rows, busy, close, addAll, asCopy }: {
  identity: FolderIdentity; rows: Management['rows']; busy: boolean
  close(): void; addAll(): void; asCopy(): void
}) {
  const [more, setMore] = useState(false)
  const dismiss = (open: boolean) => { if (!open && !busy) close() }
  if (identity.copyOf) return <Dialog open title="这是另一个项目的副本" confirmLabel={busy ? '正在打开…' : '作为新项目打开'}
    onConfirm={() => { if (!busy) asCopy() }} onOpenChange={dismiss}>
    <div className={styles.form}>
      <strong>{identity.name}</strong><span>{identity.path}</span>
      <span>它和已登记的项目编号相同：{identity.copyOf}</span>
      <span>作为新项目打开时，会给这个副本换一个编号，名称后加「（副本）」。原项目不变。</span>
    </div>
  </Dialog>
  const { add, copies } = newProjects(identity, rows)
  const shown = more ? add : add.slice(0, 8)
  const known = identity.projects.length - add.length - copies.length
  const missing = identity.missing ?? []
  return <Dialog open title={add.length ? '添加项目' : '没有新的项目'} cancelLabel={add.length ? '取消' : '关闭'}
    {...(add.length ? { confirmLabel: busy ? '正在添加…' : '添加 ' + add.length + ' 个项目', onConfirm: () => { if (!busy) addAll() } } : {})} onOpenChange={dismiss}>
    <div className={styles.form}>
      <strong>{identity.name}</strong><span>{identity.path}</span>
      {add.length > 0 && <ul className={styles.found} aria-label="找到的项目">{shown.map(item => <li key={item.path}>
        <strong>{item.name}</strong><small>{[kindNames[item.kind], item.path.slice(identity.path.length + 1)].filter(Boolean).join(' · ')}</small></li>)}</ul>}
      {shown.length < add.length && <KitButton className="desktop-button" onClick={() => setMore(true)}>显示其余 {add.length - shown.length} 个</KitButton>}
      {!identity.projects.length && <span>里面没有找到项目。</span>}
      {known > 0 && <span>{add.length ? '另有 ' : ''}{known} 个项目已在列表中。</span>}
      {copies.length > 0 && <span>{copies.map(item => item.name).join('、')} 与其他已登记项目编号相同，不会添加。需要时请打开它自己文件夹里的索引文件。</span>}
      {identity.partial && <span>文件夹较大，没有找完。缺少的项目请打开它自己文件夹里的索引文件。</span>}
      {missing.length > 0 && <span>索引里的 {missing.slice(0, 5).join('、')}{missing.length > 5 && ' 等 ' + missing.length + ' 个项目'} 不在这个文件夹里了，可能已移走或删除。</span>}
      {add.length > 0 && <span>只加入左侧列表，文件保留在原处。</span>}
    </div>
  </Dialog>
}
