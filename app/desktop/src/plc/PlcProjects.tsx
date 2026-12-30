import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWorkbenchFocus } from '../WorkbenchContext.tsx'
import { Dialog, KitButton, Select, TextField } from '../ui-kit/index.tsx'
import {
  IconCheckCircleOutlineRegular, IconChecklistOutlineRegular, IconChevronLeftOutlineRegular, IconGaugeOutlineRegular, IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconPaperclipOutlineRegular,
  IconTrashOutlineRegular, IconWorkspaceTreeOutlineRegular,
} from '../ui-primitives.ts'
import {
  PlcApiContext, createPlcApi, createPlcProjectsApi, errorText, platformText,
  type PlcPlatform, type PlcProject, type PlcProjectInfo,
} from './api.ts'
import { PlcModule, usePlcLicence } from './PlcModule.tsx'
import { IoChecksPanel } from './IoChecks.tsx'
import { ProjectFramework } from './framework/ProjectFramework.tsx'
import { DevicesPanel, DocumentsPanel, PlanPanel } from './plan/PlanPanels.tsx'
import { MonitorPanel } from './monitor/MonitorPanel.tsx'
import styles from './Plc.module.css'
import { useOnReturn } from './useOnReturn.ts'

/** PLC projects sit in a workspace next to its HMI projects; each holds its point tables. */
export function usePlcProjects(workspaceId: string) {
  const api = useMemo(() => createPlcProjectsApi(workspaceId), [workspaceId])
  const [projects, setProjects] = useState<PlcProject[] | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try { setProjects((await api.list()).projects); setError('') } catch (reason) { setError(errorText(reason)); setProjects([]) }
  }, [api])
  useEffect(() => { setProjects(null); void reload() }, [reload])
  useOnReturn(() => void reload())
  return { api, projects, error, reload }
}

export const versionHint: Record<PlcPlatform, string> = { tia: '如 V20', codesys: '如 3.5.18', s7_200_smart: '如 V2.8' }
export const cpuHint: Record<PlcPlatform, string> = { tia: '如 CPU 1515-2 PN', codesys: '如 汇川 AC801', s7_200_smart: '如 CPU ST40' }
export const plcPlatforms: { value: PlcPlatform; label: string }[] = [
  { value: 'tia', label: '博途（TIA Portal）' }, { value: 'codesys', label: 'CODESYS' }, { value: 's7_200_smart', label: 'S7-200 SMART' },
]

/** One line for the project: platform and version, CPU, address. */
export function plcSummary(project: Pick<PlcProject, 'platform' | 'platform_version' | 'cpu' | 'address'>): string {
  return [platformText[project.platform] + (project.platform_version ? ' ' + project.platform_version : ''), project.cpu, project.address]
    .filter(Boolean).join(' · ')
}

const when = (iso: string) => iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''

/** PLC projects in the workspace home's detail pane; `query` filters by name, platform, CPU, address and description. */
export function PlcProjectList({ projects, error, locked, query = '', onOpen, onCreate }: {
  projects: PlcProject[] | null; error: string; locked: string; query?: string; onOpen(id: string): void; onCreate?(): void
}) {
  if (projects === null) return <p className={styles.homeStatus} role="status">正在读取 PLC 工程…</p>
  const needle = query.trim().toLowerCase()
  const shown = needle ? projects.filter(p => [p.name, platformText[p.platform], p.platform_version, p.cpu, p.address, p.description]
    .some(text => text?.toLowerCase().includes(needle))) : projects
  return <div className={styles.homeList}>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {projects.length === 0 ? <div className={styles.empty}>
      <strong>还没有 PLC 工程</strong>
      <span>PLC 工程记录控制器的平台、CPU 和地址，并保存它的 IO 点表。画面工程可以从同一项目的 PLC 工程导入变量。</span>
      {onCreate ? <KitButton className={styles.primary} disabled={!!locked} onClick={onCreate}>新建 PLC 工程</KitButton>
        : <span>从左侧「＋ → 新建项目」添加 PLC 工程。</span>}
      {locked && <small className={styles.muted}>{locked}</small>}
    </div> : !shown.length ? <p className={styles.homeStatus} role="status">没有匹配的 PLC 工程</p>
    : <table className={styles.table} aria-label="PLC 工程">
        <thead><tr><th>工程</th><th>平台</th><th>CPU</th><th>地址</th><th className={styles.num}>点表</th><th className={styles.num}>点数</th><th>命名</th><th>更新时间</th></tr></thead>
        <tbody>{shown.map(p => <tr key={p.id} tabIndex={0} className={styles.clickable}
          onClick={() => onOpen(p.id)} onKeyDown={event => { if (event.key === 'Enter') onOpen(p.id) }}>
          <td><strong>{p.name}</strong>{p.description && <small className={`${styles.sub} ${styles.description}`}>{p.description}</small>}</td>
          <td><span className={styles.platform} data-platform={p.platform}>{platformText[p.platform]}</span>
            {p.platform_version && <span className={styles.muted}> {p.platform_version}</span>}</td>
          <td>{p.cpu}</td>
          <td className={styles.mono}>{p.address}</td>
          <td className={styles.num}>{p.workfiles}</td>
          <td className={styles.num}>{p.points}</td>
          <td>{p.errors ? <span className={styles.bad}>{p.errors} 错误 </span> : null}
            {p.pending ? <span className={styles.warn}>{p.pending} 待命名</span> : p.points ? '全部命名' : <span className={styles.muted}>—</span>}</td>
          <td className={styles.muted}>{when(p.updated_at)}</td>
        </tr>)}</tbody>
      </table>}
  </div>
}

const blank: PlcProjectInfo = { name: '', platform: 'tia', platform_version: '', cpu: '', address: '', station: '', description: '' }

function InfoFields({ value, onChange }: { value: PlcProjectInfo; onChange(next: PlcProjectInfo): void }) {
  const set = (key: keyof PlcProjectInfo) => (v: string) => onChange({ ...value, [key]: v })
  return <div className={styles.form}>
    <label>名称<TextField label="名称" value={value.name} maxLength={64} onChange={set('name')} placeholder="如 1 号线主站" /></label>
    <label>平台<Select label="平台" value={value.platform} onChange={v => onChange({ ...value, platform: v as PlcPlatform })}
      options={plcPlatforms} /></label>
    <label>版本<TextField label="版本" value={value.platform_version} maxLength={32} onChange={set('platform_version')} placeholder={versionHint[value.platform]} /></label>
    <label>CPU<TextField label="CPU" value={value.cpu} maxLength={64} onChange={set('cpu')} placeholder={cpuHint[value.platform]} /></label>
    <label>IP 地址<TextField label="IP 地址" value={value.address} maxLength={64} onChange={set('address')} placeholder="如 192.168.0.1" /></label>
    <label>站名<TextField label="站名" value={value.station} maxLength={64} onChange={set('station')} placeholder="如 PLC_1" /></label>
    <label className={styles.wideField}>说明<TextField label="说明" value={value.description} maxLength={500} onChange={set('description')} /></label>
  </div>
}

/** S7-200 SMART has no SCL or ST, so a program framework cannot be generated for it. */
function SmartNoFramework() {
  return <section className={styles.detailPane} aria-labelledby="plc-framework-title">
    <header className={styles.inspectorHead}><div className={styles.inspectorTitle}><h2 id="plc-framework-title">程序框架</h2></div></header>
    <div className={styles.empty}>
      <strong>S7-200 SMART 不能生成程序框架</strong>
      <span>它不支持 SCL 和 ST。点表可以导出为符号表，程序在 STEP 7-Micro/WIN SMART 中编写。逻辑和工站仿真可以照常使用。</span>
    </div>
  </section>
}

export function NewPlcProjectDialog({ workspaceId, workspaceName, close, created }: {
  workspaceId: string; workspaceName: string; close(): void; created(project: PlcProject): void
}) {
  const [info, setInfo] = useState(blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async () => {
    setBusy(true)
    setError('')
    try { created(await createPlcProjectsApi(workspaceId).create({ ...info, name: info.name.trim() })) }
    catch (reason) { setError(errorText(reason)); setBusy(false) }
  }
  return <Dialog open title="新建 PLC 工程" confirmLabel={busy ? '正在创建…' : '创建'} onOpenChange={value => { if (!value) close() }}
    {...(info.name.trim() && !busy ? { onConfirm: () => void run() } : {})}>
    <div className={styles.formDialog}>
      <p className={styles.muted}>所属项目：{workspaceName}。平台和 CPU 之后可以修改。</p>
      <InfoFields value={info} onChange={setInfo} />
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  </Dialog>
}

export function PlcProjectPage({ workspaceId, workspaceName, projectId, place, back, changed, onOpenHmi }: {
  workspaceId: string
  workspaceName: string
  projectId: string
  /** Where an agent asked the window to go. A new object repeats the request. */
  place?: { key: string } | undefined
  back(): void
  /** The project list should be read again (renamed, deleted, point tables changed). */
  changed(): void
  onOpenHmi?(projectId: string): void
}) {
  const projectsApi = useMemo(() => createPlcProjectsApi(workspaceId), [workspaceId])
  const pointsApi = useMemo(() => createPlcApi(workspaceId, projectId), [workspaceId, projectId])
  const locked = usePlcLicence()
  const [project, setProject] = useState<PlcProject | null>(null)
  const [draft, setDraft] = useState<PlcProjectInfo>(blank)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [removing, setRemoving] = useState(false)

  const shown = useRef<{ project: PlcProject | null; draft: PlcProjectInfo }>({ project: null, draft: blank })
  shown.current = { project, draft }
  const load = useCallback(async (keepEdits = false) => {
    try {
      const data = await projectsApi.get(projectId)
      const { project: before, draft: typed } = shown.current
      // Coming back to the window refreshes what an agent changed, but never what the engineer is typing.
      const editing = keepEdits && before && (Object.keys(typed) as (keyof PlcProjectInfo)[]).some(key => typed[key] !== before[key])
      setProject(data)
      if (!editing) setDraft({ name: data.name, platform: data.platform, platform_version: data.platform_version, cpu: data.cpu,
        address: data.address, station: data.station, description: data.description })
    } catch (reason) { setError(errorText(reason)) }
  }, [projectsApi, projectId])
  useEffect(() => { void load() }, [load])
  useOnReturn(() => void load(true))
  const dirty = !!project && (Object.keys(draft) as (keyof PlcProjectInfo)[]).some(key => draft[key] !== project[key])
  useWorkbenchFocus(project?.id === projectId ? { plcProjectId: projectId, dirty } : undefined)

  if (!project) return <section className={styles.page}>
    <KitButton className={styles.back} onClick={back}><IconChevronLeftOutlineRegular size={14} />{workspaceName}</KitButton>
    {error ? <p className={styles.error} role="alert">{error}</p> : <p className={styles.muted} role="status">正在读取 PLC 工程…</p>}
  </section>

  const save = async () => {
    setError('')
    try { await projectsApi.update(projectId, { ...draft, name: draft.name.trim() }); await load(); changed(); setNotice('已保存。') }
    catch (reason) { setError(errorText(reason)) }
  }

  const header = <div className={styles.heading}>
    <KitButton className={styles.back} onClick={back}><IconChevronLeftOutlineRegular size={14} />{workspaceName}</KitButton>
    <h1 id="plc-project-title">{project.name}</h1>
    <span>PLC 工程 · {plcSummary(project)}</span>
  </div>

  const overview = <section className={styles.detailPane} aria-labelledby="plc-info-title">
    <header className={styles.inspectorHead}>
      <div className={styles.inspectorTitle}>
        <h2 id="plc-info-title">工程信息</h2>
        <span>{project.workfiles} 个点表 · {project.points} 个点{project.pending ? ` · ${project.pending} 待命名` : ''}{project.errors ? ` · ${project.errors} 错误` : ''}</span>
      </div>
    </header>
    <div className={styles.detailScroll}>
      <div className={styles.infoPane}>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <InfoFields value={draft} onChange={next => { setDraft(next); setNotice('') }} />
        <div className={styles.toolbar}>
          <KitButton className={styles.primary} disabled={!dirty || !draft.name.trim() || !!locked} onClick={() => void save()}>保存</KitButton>
          {dirty && <KitButton className={styles.button} onClick={() => void load()}>还原</KitButton>}
          {notice && !dirty && <span className={styles.notice} role="status">{notice}</span>}
        </div>
        <section className={styles.links} aria-labelledby="plc-links">
          <h3 id="plc-links">使用此工程变量的画面工程</h3>
          {project.hmi_projects?.length ? <ul>{project.hmi_projects.map(p => <li key={p.id}>
            {onOpenHmi ? <button type="button" className={styles.link} onClick={() => onOpenHmi(p.id)}>{p.name}</button> : p.name}
          </li>)}</ul>
            : <p className={styles.muted}>还没有。打开画面工程的变量表，用“导入 PLC 点表”选择本工程的点表后，这里会列出该画面工程。</p>}
        </section>
        <section className={styles.danger} aria-labelledby="plc-remove">
          <div>
            <h3 id="plc-remove">删除工程</h3>
            <p className={styles.muted}>工程和它的点表会移到项目的回收文件夹，画面工程中已导入的变量保留。</p>
          </div>
          <KitButton className={styles.button} disabled={!!locked} onClick={() => setRemoving(true)}>
            <IconTrashOutlineRegular size={14} />删除工程…
          </KitButton>
        </section>
      </div>
    </div>
  </section>

  return <PlcApiContext.Provider value={pointsApi}>
    <PlcModule key={projectId} projectId={projectId} title={project.name} platform={project.platform} header={header} overview={overview} place={place}
      sections={[
        { key: '#plan', label: '文字方案', icon: <IconListPenOutlineRegular size={14} />,
          content: <PlanPanel workspaceId={workspaceId} projectId={projectId} /> },
        { key: '#devices', label: '设备清单', icon: <IconChecklistOutlineRegular size={14} />,
          content: <DevicesPanel workspaceId={workspaceId} projectId={projectId} locked={locked} /> },
        { key: '#documents', label: '工程资料', icon: <IconPaperclipOutlineRegular size={14} />,
          content: <DocumentsPanel workspaceId={workspaceId} projectId={projectId} /> },
        { key: '#checks', label: 'IO 打点', icon: <IconCheckCircleOutlineRegular size={14} />,
          content: <IoChecksPanel workspaceId={workspaceId} projectId={projectId} locked={locked} /> },
        { key: '#monitor', label: 'IO 监控画面', icon: <IconGaugeOutlineRegular size={14} />,
          content: <MonitorPanel workspaceId={workspaceId} projectId={projectId} {...(onOpenHmi ? { onOpenHmi } : {})} /> },
        { key: '#framework', label: '程序框架', icon: <IconWorkspaceTreeOutlineRegular size={14} />,
          content: project.platform === 's7_200_smart' ? <SmartNoFramework /> : <ProjectFramework workspaceId={workspaceId} projectId={projectId} platform={project.platform} locked={locked} changed={() => void load()} /> },
      ]}
      actions={<KitButton className={styles.button} onClick={() => void projectsApi.reveal(projectId).catch(reason => setError(errorText(reason)))}>
        <IconFolderOpenOutlineRegular size={14} />打开工程文件夹
      </KitButton>}
      changed={() => { void load(); changed() }} />
    {removing && <Dialog open title={`删除“${project.name}”？`} confirmLabel="删除"
      onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        void projectsApi.remove(projectId).then(() => { changed(); back() }).catch(reason => setError(errorText(reason)))
      }}>
      <p>工程和它的 {project.workfiles} 个点表会移到回收文件夹。“工程”文件夹里已生成的程序、变量表和原厂工程会保留。
        {project.hmi_projects?.length ? ` ${project.hmi_projects.map(p => '“' + p.name + '”').join('、')} 已导入的变量会保留。` : ''}</p>
    </Dialog>}
  </PlcApiContext.Provider>
}
