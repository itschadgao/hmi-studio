import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconChecklistOutlineRegular, IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconPaperclipOutlineRegular,
  IconRefreshOutlineRegular, IconSaveOutlineRegular, IconSparkleRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { useWorkbenchFocus } from '../../WorkbenchContext.tsx'
import plc from '../Plc.module.css'
import { Markdown } from './Markdown.tsx'
import { createPlanApi, fromDetected, type Device, type DeviceList, type DocumentFile, type Plan, type PlanApi } from './planApi.ts'
import styles from './Plan.module.css'

/** How often an open panel looks for changes an agent made through MCP. */
export const POLL_MS = 4000

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1048576).toFixed(1)} MB`

/** Load once, then again every few seconds while the window is visible. */
function usePolled<T>(load: () => Promise<T>, apply: (data: T) => void, fail: (reason: unknown) => void) {
  const latest = useRef({ load, apply, fail })
  latest.current = { load, apply, fail }
  const refresh = useCallback(async () => {
    try { latest.current.apply(await latest.current.load()) } catch (reason) { latest.current.fail(reason) }
  }, [])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [refresh])
  return refresh
}

function usePlanApi(workspaceId: string, projectId: string): PlanApi {
  return useMemo(() => createPlanApi(workspaceId, projectId), [workspaceId, projectId])
}

function Head({ title, note, children }: { title: string; note: string; children?: ReactNode }) {
  return <header className={plc.inspectorHead}>
    <div className={plc.inspectorTitle}><h2>{title}</h2><span>{note}</span></div>
    {children && <div className={plc.toolbar}>{children}</div>}
  </header>
}

// ---------------------------------------------------------------- implementation plan

export function PlanPanel({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const api = usePlanApi(workspaceId, projectId)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [error, setError] = useState('')
  const refresh = usePolled(api.plan, data => { setPlan(data); setError('') }, reason => setError(errorText(reason)))
  const reveal = () => void api.revealPlan().catch(reason => setError(errorText(reason)))
  return <section className={plc.detailPane} aria-labelledby="plc-plan-title">
    <header className={plc.inspectorHead}>
      <div className={plc.inspectorTitle}>
        <h2 id="plc-plan-title">文字方案</h2>
        <span>{plan?.exists ? `更新于 ${when(plan.updated_at)}${plan.history ? ` · 保留 ${plan.history} 个旧版本` : ''}` : '由 Agent 通过 MCP 分析工程后写入'}</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.iconAction} aria-label="刷新" onClick={() => void refresh()}><IconRefreshOutlineRegular size={15} /></KitButton>
        <KitButton className={plc.button} onClick={reveal}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton>
      </div>
    </header>
    {error && <p className={plc.error} role="alert">{error}</p>}
    <div className={plc.detailScroll}>
      {plan === null ? <p className={plc.muted}>正在读取…</p>
        : plan.exists && plan.text.trim() ? <article className={styles.planBody} aria-label="文字方案内容"><Markdown source={plan.text} /></article>
          : <AgentHint icon={<IconListPenOutlineRegular size={26} />} title="还没有文字方案">
            需要你确认的动作和问题在项目页的“实施方案”中。这里存放 Agent 写的长篇说明，例如 IO 余量和功能块选型。
            方案是内部文件，不进入交付客户的工程文件夹。点“打开文件夹”可以直接编辑 实施方案.md。
          </AgentHint>}
    </div>
  </section>
}

function AgentHint({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <div className={styles.hint}>
    <span className={styles.hintIcon}>{icon}</span>
    <strong>{title}</strong>
    <p>{children}</p>
  </div>
}

// ---------------------------------------------------------------- device list

export function DevicesPanel({ workspaceId, projectId, locked }: { workspaceId: string; projectId: string; locked: string }) {
  const api = usePlanApi(workspaceId, projectId)
  const [list, setList] = useState<DeviceList | null>(null)
  const [draft, setDraft] = useState<Device[] | null>(null)
  const [base, setBase] = useState('')
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const dirty = draft !== null
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  useWorkbenchFocus(dirty ? { dirty } : undefined)
  const refresh = usePolled(api.devices, data => {
    setList(current => {
      if (dirtyRef.current && current && data.updated_at !== base) setStale(true)
      return dirtyRef.current ? current : data
    })
    if (!dirtyRef.current) { setBase(data.updated_at); setStale(false) }
    setError('')
  }, reason => setError(errorText(reason)))

  const devices = draft ?? list?.devices ?? []
  const types = list?.types ?? {}
  const edit = (i: number, patch: Partial<Device>) => setDraft(devices.map((d, j) => j === i ? { ...d, ...patch } : d))
  const save = async () => {
    if (!draft) return
    setBusy(true); setError(''); setNotice('')
    try {
      const saved = await api.saveDevices(draft, base)
      setList(saved); setBase(saved.updated_at); setDraft(null); setStale(false); setNotice('已保存')
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  const discard = () => { setDraft(null); setStale(false); void refresh() }
  const detect = async () => {
    setBusy(true); setError('')
    try {
      const found = (await api.detected()).devices.map(fromDetected)
      setDraft(found)
      setNotice(found.length ? `按点表识别出 ${found.length} 台设备，核对后保存` : '点表中没有识别出设备')
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  const confirmed = devices.filter(d => d.confirmed).length
  const source = list?.author === 'agent' ? 'Agent 生成' : list?.author === 'engineer' ? '工程师修改' : ''

  return <section className={plc.detailPane} aria-labelledby="plc-devices-title">
    <header className={plc.inspectorHead}>
      <div className={plc.inspectorTitle}>
        <h2 id="plc-devices-title">设备清单</h2>
        <span>{list?.exists ? `${devices.length} 台设备，已确认 ${confirmed} 台 · ${source} · ${when(list.updated_at)}` : '每台设备包含的点和选用的功能块；Agent 提出，工程师确认'}</span>
      </div>
      <div className={plc.toolbar}>
        {dirty ? <>
          <KitButton className={plc.button} disabled={busy} onClick={discard}>放弃修改</KitButton>
          <KitButton className={plc.primary} disabled={busy || !!locked} onClick={() => void save()}><IconSaveOutlineRegular size={14} />保存</KitButton>
        </> : <>
          <KitButton className={plc.iconAction} aria-label="刷新" onClick={() => void refresh()}><IconRefreshOutlineRegular size={15} /></KitButton>
          <KitButton className={plc.button} disabled={busy || !!locked} onClick={() => void detect()}><IconSparkleRegular size={14} />{devices.length ? '重新识别' : '按点表识别'}</KitButton>
        </>}
      </div>
    </header>
    {locked && <p className={`${plc.licence} ${styles.inset}`} role="status">{locked}。设备清单可以查看，修改需要含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {stale && <p className={styles.stale} role="status">设备清单在你修改期间被 Agent 更新了。保存会被拒绝，请放弃修改后重新编辑。</p>}
    {notice && !error && !stale && <p className={styles.saved} role="status">{notice}</p>}
    <div className={plc.detailScroll}>
      {list === null ? <p className={plc.muted}>正在读取…</p> : devices.length === 0
        ? <AgentHint icon={<IconChecklistOutlineRegular size={26} />} title="还没有设备清单">
          让 Agent 用“PLC 工程实施评估”分析后保存，或点“按点表识别”，按描述里的设备词条自动归类，核对后保存。
        </AgentHint>
        : <table className={`${plc.table} ${styles.devices}`} aria-label="设备清单">
          <thead><tr><th>设备</th><th>类型</th><th className={plc.num}>点</th><th>功能块</th><th>柜号</th><th>备注</th><th>确认</th></tr></thead>
          <tbody>{devices.map((d, i) => <tr key={d.name + i} data-confirmed={d.confirmed || undefined}>
            <td><strong>{d.name}</strong>{d.description && <small>{d.description}</small>}</td>
            <td><Select label={`${d.name} 类型`} value={d.type} disabled={!!locked}
              options={[...new Set([d.type, ...Object.keys(types)])].map(t => ({ value: t, label: types[t] ?? t }))}
              onChange={type => edit(i, { type })} /></td>
            <td className={plc.num} title={d.points.join('、')}>{d.points.length}</td>
            <td><TextField label={`${d.name} 功能块`} value={d.block} disabled={!!locked} maxLength={128} placeholder="—" onChange={block => edit(i, { block })} /></td>
            <td>{d.cabinet}</td>
            <td><TextField label={`${d.name} 备注`} value={d.comment} disabled={!!locked} maxLength={500} placeholder="—" onChange={comment => edit(i, { comment })} /></td>
            <td><input type="checkbox" aria-label={`确认 ${d.name}`} checked={d.confirmed} disabled={!!locked}
              onChange={event => edit(i, { confirmed: event.currentTarget.checked })} /></td>
          </tr>)}</tbody>
        </table>}
    </div>
  </section>
}

// ---------------------------------------------------------------- documents

const READABLE_NOTE = '可读取：文本、Markdown、CSV、Word（.docx）、Excel'

export function DocumentsPanel({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const api = usePlanApi(workspaceId, projectId)
  const [files, setFiles] = useState<DocumentFile[] | null>(null)
  const [error, setError] = useState('')
  const refresh = usePolled(api.documents, data => { setFiles(data.documents); setError('') }, reason => setError(errorText(reason)))
  const reveal = () => void api.revealDocuments().then(() => window.setTimeout(() => void refresh(), 1500)).catch(reason => setError(errorText(reason)))
  return <section className={plc.detailPane} aria-labelledby="plc-docs-title">
    <Head title="工程资料" note={`工艺说明、控制要求、技术条款等，供 Agent 读取 · ${READABLE_NOTE}`}>
      <KitButton className={plc.iconAction} aria-label="刷新" onClick={() => void refresh()}><IconRefreshOutlineRegular size={15} /></KitButton>
      <KitButton className={plc.primary} onClick={reveal}><IconFolderOpenOutlineRegular size={14} />打开资料文件夹</KitButton>
    </Head>
    {error && <p className={plc.error} role="alert">{error}</p>}
    <div className={plc.detailScroll}>
      {files === null ? <p className={plc.muted}>正在读取…</p> : files.length === 0
        ? <AgentHint icon={<IconPaperclipOutlineRegular size={26} />} title="资料文件夹是空的">
          点“打开资料文件夹”，把工艺说明、控制要求、设备清单等文件放进去。Agent 可以读取文本、Word 和 Excel；PDF 暂不支持，请另存为 Word。
        </AgentHint>
        : <table className={plc.table} aria-label="工程资料">
          <thead><tr><th>文件</th><th>类型</th><th className={plc.num}>大小</th><th>修改时间</th><th>Agent 可读</th></tr></thead>
          <tbody>{files.map(f => <tr key={f.name}>
            <td><strong>{f.name}</strong></td><td className={plc.muted}>{f.type.toUpperCase()}</td>
            <td className={plc.num}>{size(f.size)}</td><td>{when(f.modified)}</td>
            <td>{f.readable ? '可读' : <span className={plc.muted}>{f.type === 'pdf' ? '暂不支持 PDF' : '不支持'}</span>}</td>
          </tr>)}</tbody>
        </table>}
    </div>
  </section>
}
