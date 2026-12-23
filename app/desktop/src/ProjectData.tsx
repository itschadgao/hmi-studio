import { useEffect, useState } from 'react'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { hmiFetch, workspacePath, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import { projectCall, verifyProject, type ProjectRow } from './projectCatalog.ts'
import { rowLabel } from './projectTree.ts'
import type { Management } from './ProjectManagement.tsx'
import styles from './ProjectInventory.module.css'

const kinds = { cams: '凸轮曲线', vsims: '工站', sequences: '步序', assemblies: '3D 场景', motions: '运动规划',
  timings: '时序图', sizings: '伺服选型', 'pid-loops': 'PID 回路' }
type Entry = { id: string; name: string; kind: keyof typeof kinds; exists?: boolean; copy?: boolean }
type Review = { review: string; items: Entry[]; files: number; size: number; notes: string[] }
type Copy = { review: string; path: string; files: number; size: number; omitted: string[]; skipped: number; workspace?: HmiWorkspace }
type Props = { hub: Management; row: ProjectRow; close(): void }
const entryKey = (entry: Entry) => entry.kind + '/' + entry.id
const sizeText = (data: { size: number; files: number }) => data.files + ' 个文件 · 约 ' +
  (data.size < 1048576 ? Math.ceil(data.size / 1024) + ' KiB' : (data.size / 1048576).toFixed(1) + ' MiB')

export function ImportLocal({ hub, row, close }: Props) {
  const pending = hub.inventory.pending
  const [items, setItems] = useState<Entry[]>()
  const [selected, select] = useState<string[]>(() => pending.map(id => 'vsims/' + id))
  const [query, setQuery] = useState('')
  const [review, setReview] = useState<Review>()
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void hmiFetch<{ items: Entry[] }>(workspacePath('/plc/project-data/sources', row.id), 'GET', undefined, abort.signal)
      .then(value => { if (!abort.signal.aborted) setItems(value.items) })
      .catch(reason => { if (!abort.signal.aborted) setError(String(reason)) })
    return () => abort.abort()
  }, [row.id])
  const chosen = items?.filter(item => selected.includes(entryKey(item))) ?? []
  const missing = pending.filter(id => !items?.some(item => item.kind === 'vsims' && item.id === id))
  async function submit() {
    if (hub.busy || !chosen.length) return
    hub.setBusy(true)
    setError('')
    try {
      const result = await hmiFetch<Review>(workspacePath('/plc/project-data/transfer', row.id), 'POST', {
        selected: chosen.map(({ kind, id }) => ({ kind, id })), review: review?.review,
      })
      if (review) { hub.inventory.refresh(); close() }
      else setReview(result)
    } catch (reason) { setError(String(reason)); setReview(undefined) }
    finally { hub.setBusy(false) }
  }
  const listed = items?.filter(i => (kinds[i.kind] + i.name + i.id).toLowerCase().includes(query.trim().toLowerCase()))
  return <Dialog open title={review ? '核对导入内容' : '从本机项目导入'} confirmLabel={review ? '确认导入' : '检查依赖'}
    {...(chosen.length && !hub.busy ? { onConfirm: () => void submit() } : {})}
    onOpenChange={open => { if (!open && !hub.busy) close() }}>
    <div className={styles.form}>
      <strong>导入到「{rowLabel(row)}」</strong>
      <small>{row.path}</small>
      {review ? <>
        <span>{sizeText(review)}。步序、模型、场景和最近的报告会随仿真一起复制。同编号对象另存为副本。</span>
        <div className={styles.choices}>
          {review.items.map(i => <div key={entryKey(i)}>{kinds[i.kind]} · {i.name} <small>{i.id}{i.copy ? ' · 另存副本' : ''}</small></div>)}
          {review.notes.map((note, i) => <p key={i}>{note}</p>)}
        </div>
        <KitButton className="desktop-button" disabled={hub.busy} onClick={() => setReview(undefined)}>返回选择</KitButton>
      </> : items ? <>
        <span>已选 {chosen.length} 项。旧版关联的仿真已预选，依赖自动带入。本机原件保留。</span>
        {missing.length > 0 && <small>本机库找不到 {missing.length} 份原仿真。若已换机，请从原项目或调试包恢复。</small>}
        <input type="search" aria-label="筛选本机数据" placeholder="搜索名称、类型或编号" value={query} onChange={e => setQuery(e.target.value)} />
        <div className={styles.choices}>{listed?.map(item => {
          const key = entryKey(item)
          return <label key={key}>
            <input type="checkbox" checked={selected.includes(key)} disabled={hub.busy}
              onChange={e => select(e.target.checked ? [...selected, key] : selected.filter(k => k !== key))} />
            <span>{item.name} <small>{kinds[item.kind]} · {item.id}{item.exists ? ' · 已有同编号' :
              item.kind === 'vsims' && pending.includes(item.id) ? ' · 旧版关联' : ''}</small></span>
          </label>
        })}{!listed?.length && <span>{items.length ? '没有匹配的数据' : '本机项目暂无可导入的数据'}</span>}</div>
      </> : !error && <span>正在读取本机项目…</span>}
      {hub.busy && <span role="status">{review ? '正在导入…' : '正在检查依赖…'}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  </Dialog>
}

export function CopyProject({ hub, row, close }: Props) {
  const [name, setName] = useState((row.project?.config?.name ?? row.name).slice(0, 57) + ' 副本')
  const source = row.project?.path ?? row.path
  const [result, setResult] = useState<Copy>()
  const [error, setError] = useState('')
  const copied = result?.workspace
  async function submit() {
    if (hub.busy || !name.trim()) return
    if (copied) {
      const next = hub.rows.find(item => item.id === copied.id)
      if (!next || (row.project && !next.project)) { setError('副本已保存，请刷新项目列表后打开。'); return }
      close()
      hub.onSelect(next, 'overview')
      return
    }
    hub.setBusy(true)
    setError('')
    let created = ''
    try {
      const projectId = row.project ? (await verifyProject(row)).projectId : undefined
      const value = await hmiFetch<Copy>(workspacePath('/plc/project-data/copy', row.id), 'POST', {
        name: name.trim(), source, projectId, review: result?.review,
      })
      setResult(value)
      if (value.workspace) {
        created = value.path
        await hub.refreshWorkspaces()
        if (row.project) {
          await projectCall('Register', value.path)
          await hub.reload()
          if (hub.tree.assignment) await hub.assignRegistered(value.path, hub.tree.assignment)
        } else if (hub.tree.assignment) await hub.tree.assign(value.workspace, hub.tree.assignment)
      }
    } catch (reason) {
      setError(created ? '副本已保存到 ' + created + '，请手动登记。' + String(reason) : String(reason))
      if (!created) setResult(undefined)
    } finally { hub.setBusy(false) }
  }
  return <Dialog open title={copied ? '项目副本已保存' : '复制项目'} cancelLabel={copied ? '关闭' : '取消'}
    confirmLabel={copied ? '打开副本' : result ? '确认复制' : '检查目录'}
    {...(!hub.busy && name.trim() && !(copied && error) ? { onConfirm: () => void submit() } : {})}
    onOpenChange={open => { if (!open && !hub.busy) close() }}>
    <div className={styles.form}>
      {!copied && <><small>来源 · {source}</small>
        <input aria-label="副本名称" value={name} maxLength={64} disabled={hub.busy}
          onChange={e => { setName(e.target.value); setResult(undefined); setError('') }} />
        <span>在同级目录创建独立项目，保留已保存的工程与资料。备份、依赖缓存、版本库、密钥目录、旧摘要和调试包不随副本复制。</span>
        {!!hub.inventory.pending.length && <strong>仍有旧版仿真关联。需要一起复制时，请先取消并从本机项目导入。</strong>}
      </>}
      {result && <>
        <strong>{result.path}</strong><span>{sizeText(result)}</span>
        {!!result.skipped && <details><summary>跳过 {result.skipped} 个文件或目录</summary>
          <div className={styles.choices}>{result.omitted.map(p => <div key={p}>{p}</div>)}{result.skipped > result.omitted.length && '…'}</div></details>}
      </>}
      {hub.busy && <span role="status">{result ? '正在复制并校验文件…' : '正在检查目录…'}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  </Dialog>
}
