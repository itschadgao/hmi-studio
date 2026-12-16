import { useEffect, useMemo, useState } from 'react'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { IconSparkleRegular } from '../../ui-primitives.ts'
import { hmiFetch, workspacePath } from '../../workbench/api/hmiApi.ts'
import type { ProjectSummary } from '../../workbench/domain/platforms.ts'
import { createPlcApi, errorText, signals, type Signal, type WorkfileSummary } from '../api.ts'
import plc from '../Plc.module.css'
import styles from './Monitor.module.css'

/** IO monitor pages for an HMI project, laid out from this project's point tables (hmi/backend/io_monitor.py).
 *  The result is staged as a draft of the HMI project; the engineer reviews and applies it in the workbench. */

type GroupBy = 'auto' | 'module' | 'cabinet' | 'signal'
export interface MonitorSummary {
  hmi_project: { id: string; name: string; platform: string; screen: string }
  group_by: Exclude<GroupBy, 'auto'>; per_page: number; capacity: number; points: number
  skipped: { point: string; workfile: string; reason: string }[]; skipped_count: number; pages_replaced: number
  variables_added: number; variables_updated: number; notes: string[]
  pages: { id: string; name: string; group: string; points: number; signals?: Partial<Record<Signal, number>> }[]
}
interface Built { summary: MonitorSummary; project: unknown }

const TARGET_KEY = 'hmi-studio.io-monitor.target.'
const GROUPS: [GroupBy, string][] = [['auto', '自动'], ['module', '按模块'], ['cabinet', '按柜号'], ['signal', '按信号']]
const PER_PAGE = [0, 12, 16, 24, 32]
const GROUP_TEXT = { module: '按模块', cabinet: '按柜号', signal: '按信号类型' }

export function MonitorPanel({ workspaceId, projectId, onOpenHmi }: { workspaceId: string; projectId: string; onOpenHmi?(id: string): void }) {
  const plcApi = useMemo(() => createPlcApi(workspaceId, projectId), [workspaceId, projectId])
  const [hmiProjects, setHmiProjects] = useState<ProjectSummary[] | null>(null)
  const [tables, setTables] = useState<WorkfileSummary[]>([])
  const [target, setTarget] = useState('')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [groupBy, setGroupBy] = useState<GroupBy>('auto')
  const [perPage, setPerPage] = useState(0)
  const [wanted, setWanted] = useState<Set<Signal>>(new Set(signals))
  const [built, setBuilt] = useState<Built | null>(null)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ id: string; name: string; pages: number; points: number } | null>(null)

  useEffect(() => {
    void Promise.all([hmiFetch<ProjectSummary[]>(workspacePath('/projects', workspaceId)), plcApi.list()]).then(([projects, files]) => {
      setHmiProjects(projects)
      // Keep the HMI project chosen last time for this PLC project, if it still exists.
      const remembered = sessionStorage.getItem(TARGET_KEY + projectId)
      setTarget(current => current || (projects.some(p => p.id === remembered) ? remembered! : projects[0]?.id || ''))
      setTables(files.workfiles)
      setChosen(new Set(files.workfiles.map(f => f.filename)))
    }).catch(reason => setError(errorText(reason)))
  }, [workspaceId, plcApi])

  const query = useMemo(() => new URLSearchParams({
    plc_project: projectId, group_by: groupBy, per_page: String(perPage),
    workfiles: [...chosen].join(','), signals: [...wanted].join(','),
  }).toString(), [projectId, groupBy, perPage, chosen, wanted])

  // Preview whenever the choice changes; a stale answer never replaces a newer one.
  useEffect(() => {
    if (!target || !chosen.size || !wanted.size) { setBuilt(null); return }
    let live = true
    setError(''); setDone(null)
    void Promise.all([
      hmiFetch<Built>(workspacePath(`/projects/${target}/io-monitor?${query}`, workspaceId)),
      hmiFetch<{ draft: { proposalId: string } | null }>(workspacePath(`/projects/${target}/ai-edit`, workspaceId)),
    ]).then(([result, edit]) => { if (live) { setBuilt(result); setDraftId(edit.draft?.proposalId ?? null) } })
      .catch(reason => { if (live) { setBuilt(null); setError(errorText(reason)) } })
    return () => { live = false }
  }, [target, query, workspaceId])

  const generate = async () => {
    if (!built) return
    setBusy(true); setError('')
    try {
      await hmiFetch(workspacePath(`/projects/${target}/ai-edit/draft`, workspaceId), 'PUT', { project: built.project, proposalId: draftId })
      const s = built.summary
      setDone({ id: target, name: s.hmi_project.name, pages: s.pages.length, points: s.points })
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  const toggle = <T,>(set: Set<T>, value: T, apply: (next: Set<T>) => void) => {
    const next = new Set(set)
    if (next.has(value)) next.delete(value); else next.add(value)
    apply(next)
  }
  const s = built?.summary

  return <section className={plc.detailPane} aria-labelledby="plc-monitor-title">
    <header className={plc.inspectorHead}>
      <div className={plc.inspectorTitle}>
        <h2 id="plc-monitor-title">IO 监控画面</h2>
        <span>用点表为画面工程生成调试用的 IO 监控页，生成为草案，在工作台查看后应用</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.primary} disabled={!built || busy} onClick={() => void generate()}>
          <IconSparkleRegular size={14} />{busy ? '正在生成…' : draftId ? '替换草案' : '生成草案'}
        </KitButton>
      </div>
    </header>
    {error && <p className={`${plc.error} ${styles.inset}`} role="alert">{error}</p>}
    {done && <p className={`${plc.notice} ${styles.inset} ${styles.done}`} role="status">
      已为“{done.name}”生成草案：{done.pages} 页、{done.points} 个点。
      {onOpenHmi && <KitButton className={plc.button} onClick={() => onOpenHmi(done.id)}>打开画面工程查看</KitButton>}
    </p>}
    <div className={plc.detailScroll}>
      {hmiProjects === null ? <p className={`${plc.muted} ${styles.inset}`}>正在读取…</p> : hmiProjects.length === 0
        ? <p className={`${plc.muted} ${styles.inset}`}>工作区里还没有画面工程。先在工作区首页新建画面工程，再回来生成。</p>
        : <div className={styles.body}>
          <div className={styles.form} role="group" aria-label="生成选项">
            <label>画面工程<Select label="画面工程" value={target} onChange={id => { setTarget(id); sessionStorage.setItem(TARGET_KEY + projectId, id) }}
              options={hmiProjects.map(p => ({ value: p.id, label: p.name + (p.targetPlatform ? ` · ${p.targetPlatform}` : '') }))} /></label>
            <fieldset><legend>点表</legend>
              {tables.map(t => <label key={t.filename} className={plc.check}>
                <input type="checkbox" checked={chosen.has(t.filename)} onChange={() => toggle(chosen, t.filename, setChosen)} />
                {t.filename.replace(/\.points\.json$/, '')}<small>{t.points_count} 点</small>
              </label>)}
            </fieldset>
            <fieldset><legend>信号</legend>
              {signals.map(sig => <label key={sig} className={plc.check}>
                <input type="checkbox" checked={wanted.has(sig)} onChange={() => toggle(wanted, sig, setWanted)} />{sig}
              </label>)}
            </fieldset>
            <div className={styles.row}>
              <div className={plc.segmented} role="group" aria-label="分页方式">
                {GROUPS.map(([key, text]) => <button key={key} type="button" aria-pressed={groupBy === key} onClick={() => setGroupBy(key)}>{text}</button>)}
              </div>
              <label className={plc.inline}>每页<Select label="每页点数" value={String(perPage)} onChange={v => setPerPage(Number(v))}
                options={PER_PAGE.map(n => ({ value: String(n), label: n ? `${n} 点` : '按画面自动' }))} /></label>
            </div>
          </div>
          {s && <div className={styles.result} aria-label="生成预览">
            <p className={styles.lead}><strong>{s.pages.length - 1} 页监控画面 + 1 页总览</strong>，{s.points} 个点，{GROUP_TEXT[s.group_by]}分页，
              每页最多 {s.per_page} 点（画面 {s.hmi_project.screen}）。新增变量 {s.variables_added} 个，更新 {s.variables_updated} 个
              {s.pages_replaced ? `，替换之前生成的 ${s.pages_replaced} 页` : ''}。</p>
            {draftId && <p className={styles.warn}>这个画面工程已有待审草案，生成会替换它。</p>}
            <table className={plc.table} aria-label="监控画面">
              <thead><tr><th>画面</th><th>内容</th><th className={plc.num}>点数</th><th>信号</th></tr></thead>
              <tbody>{s.pages.map(p => <tr key={p.id}><td className={plc.mono}>{p.name}</td><td>{p.group}</td>
                <td className={plc.num}>{p.points || ''}</td>
                <td className={plc.muted}>{Object.entries(p.signals ?? {}).map(([k, n]) => `${k} ${n}`).join(' · ')}</td></tr>)}</tbody>
            </table>
            {s.skipped_count > 0 && <details className={styles.skipped}>
              <summary>{s.skipped_count} 个点未生成</summary>
              <ul>{s.skipped.map((item, i) => <li key={i}>{item.point}：{item.reason}</li>)}</ul>
            </details>}
            {s.notes.length > 0 && <ul className={styles.notes}>{s.notes.map(n => <li key={n}>{n}</li>)}</ul>}
          </div>}
        </div>}
    </div>
  </section>
}
