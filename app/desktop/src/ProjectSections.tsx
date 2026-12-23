import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { lazy, Suspense, useContext, useEffect, useState } from 'react'
import type { Management } from './ProjectManagement.tsx'
import { componentName, directoryPage, globalPage, plcSelection, projectCall, workspaceDirectory, type Customer, type Handoff, type ProjectFile, type ProjectPage } from './projectCatalog.ts'
import { AlertDialog, KitButton } from './ui-kit/index.tsx'
import { IconChevronRightOutlineRegular, IconSearchOutlineRegular } from './ui-primitives.ts'
import { usePlcLicence } from './plc/PlcModule.tsx'
import { hasLine } from './projectTree.ts'
import { deleteDesign, listDesigns, type DesignRow } from './plc/vsim/assembly/files.ts'
import styles from './ProjectSections.module.css'
import { CreateChoices, KindMark, ProjectInventory, GroupProjects } from './ProjectInventory.tsx'
import { NextSteps } from './NextSteps.tsx'
import { useProjectToolsTheme } from './projectToolsTheme.ts'
import { ProjectFiles } from './ProjectFiles.tsx'
import { ProjectCategory, BlankProject, SupportForm } from './SupportProject.tsx'

import { VariableContext } from './projectVariables/useVariables.ts'
import { SourceContext } from './linkscope/source.ts'

const LegacyReports = lazy(() => import('./closedLoop/LegacyReports.tsx'))
const LineStudio = lazy(() => import('./line/LineStudio.tsx'))
const VariableCenter = lazy(() => import('./projectVariables/VariableCenter.tsx'))
const SignalAnalysis = lazy(() => import('./linkscope/SignalAnalysis.tsx'))
const DataSources = lazy(() => import('./linkscope/DataSources.tsx'))
const EngineeringAssistant = lazy(() => import('./EngineeringAssistant.tsx'))
const DeviceRegistry = lazy(() => import('./DeviceRegistry.tsx'))
const Connections = lazy(() => import('./Connections.tsx'))
const ProjectTools = lazy(async () => {
  await import('../pm-module/components/project-tools.css')
  return import('../pm-module/components/project-tools.js')
})

export const sectionNames: Record<ProjectPage, string> = {
  overview: '项目概览', assistant: '工程检查', devices: '设备台账', connections: '关联追溯', folders: '项目资料', rules: '规范中心', plc: 'PLC 资料', collaboration: '协作',
  handoffs: '交接记录', health: '文件体检', snapshots: '项目快照',
  git: 'Git 版本管理', templates: '新建项目', group: '工作区项目', register: '登记已有项目',
  analysis: '文件分析', prompts: '提示词管理',
  simulation: '工站', sources: '数据源', loop:'闭环联调', variables: '变量中心', trends: '信号分析',
}

/** Pages that share one navigation entry. The tab strip in the page header switches between them. */
export const pageGroups = {
  data: { label: '变量与数据', pages: ['variables', 'sources', 'trends'] },
  checks: { label: '设备与检查', pages: ['assistant', 'devices', 'connections'] },
} satisfies Record<string, { label: string; pages: ProjectPage[] }>
export const pageGroup = (page: ProjectPage | null) =>
  Object.values(pageGroups).find(group => (group.pages as ProjectPage[]).includes(page === 'loop' ? 'variables' : page!))

const glyphs = {
  loop: 'M2 5h12l-3-3 M14 11H2l3 3 M14 5v3M2 11V8',
  variables: 'M2 3h12v10H2z M2 6h12M2 9.5h12M6 6v7',
  trends: 'M1 8h3l2-6 4 12 2-6h3',
  sources: 'M2 4C2 1 14 1 14 4S2 7 2 4V12C2 15 14 15 14 12V4 M2 8C2 11 14 11 14 8',
  assistant: 'M7 1.5h-4v13h10v-5M5.5 6.5h2M5.5 9h4M5.5 11.5h3M12 1l.9 2.6L15 4.5l-2.1.9L12 8l-.9-2.6L9 4.5l2.1-.9z',
  simulation: 'M8 1.5 14 5v6l-6 3.5L2 11V5z M2 5l6 3.5L14 5 M8 8.5v6m-3-8L11 3',
  devices: 'M1.5 2.5h5v11h-5z M9.5 2.5h5v11h-5z M3.4 5h1.2 M11.4 5h1.2 M3.4 10.5h1.2 M11.4 10.5h1.2',
  connections: 'M6.5 10.5l-1 1a3 3 0 0 1-4-4l3-3a3 3 0 0 1 4 0M9.5 5.5l1-1a3 3 0 0 1 4 4l-3 3a3 3 0 0 1-4 0M5.5 8h5',
  analysis: 'M2 2v12h12 M5 11V8m4 3V4m4 7V6',
  health: 'M1 8h3l2-5 3 10 2-5h4',
  software: 'M1.5 2.5h13v11h-13z M1.5 5.5h13 M6 8l-2 2 2 2 M10 8l2 2-2 2',
  templates: 'M2 3h4l1.5 2H14v8H2z M6 9h4M8 7v4',
  register: 'M2 3h4l1.5 2H14v8H2z M5 9h6M9 7l2 2-2 2',
  prompts: 'M2 2.5h12v9H8l-4.5 3v-3H2z M5 5.5l2 1.5-2 1.5 M9 8.5h2',
  overview: 'M2 2h5v5H2z M10 2h4v5h-4z M2 10h5v4H2z M10 10h4v4h-4z',
  folders: 'M1.5 4V3h5L8 5h6.5v8.5h-13z M2 7h12',
  rules: 'M8 1.5 14 4v4c0 3.3-4.5 6-6 6.5C6.5 14 2 11.3 2 8V4z M5.5 7.6 7.4 9.5 11 6',
  plc: 'M3 3h10v10H3z M6 6h4v4H6z M5 1v2m3-2v2m3-2v2M5 13v2m3-2v2m3-2v2M1 5h2m-2 3h2m-2 3h2m10-6h2m-2 3h2m-2 3h2',
  collaboration: 'M2 6a2.6 2.6 0 1 0 5.2 0A2.6 2.6 0 1 0 2 6M1 14v-1a3.6 3.6 0 0 1 7.2 0v1 M10 3.5a2.6 2.6 0 1 1 0 5.2 M10 10h1a3.6 3.6 0 0 1 3.6 3.6',
  handoffs: 'M3 1.5h7l3 3v10H3z M10 2v3h3 M5.5 8h5m-5 3h4',
  snapshots: 'M1.5 5h3l1.5-2h4l1.5 2h3v8.5h-13z M5.5 9a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  git: 'M3 3a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M3 13a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M10 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M4.5 5v6 M11.5 6C11.5 10 4.5 7 4.5 11',
}

export function SectionIcon({ page }: { page: ProjectPage }) {
  return <svg width="16" height="16" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[page as keyof typeof glyphs] ?? glyphs.handoffs} /></svg>
}

function ProjectProfile({ hub }: { hub: Management }) {
  const config = hub.project?.config
  if (!config) return null
  const agents = config.agents
  const software = (['desktop_app', 'web_app', 'script'] as const).filter(k => config.components?.includes(k) && config[k])
  const review = agents?.reviewer === 'planner' ? agents.planner : agents?.reviewer === 'user' ? '用户' : agents?.reviewer
  return <div className={styles.profile}>
    {software.map(key => <div key={key}><span>{componentName(key)}</span>
      <strong>{[config[key]?.stack, config[key]?.os, config[key]?.ui_language].filter(Boolean).join(' · ') || '待配置'}</strong>
    </div>)}
    {agents?.planner && <div><span>规划</span><strong>{agents.planner}</strong></div>}
    {!!agents?.executors?.length && <div><span>执行</span><strong>{agents.executors.join('、')}</strong></div>}
    {review && <div><span>审核</span><strong>{review}</strong></div>}
    {config.created && <div><span>创建日期</span><strong>{config.created}</strong></div>}
    {typeof config.rules?.use_git === 'boolean' && <div><span>项目约定</span>
      <strong>{config.rules.use_git ? '使用本地 Git' : '不使用 Git'}</strong></div>}
  </div>
}

function ChooseDirectory({ hub, page }: { hub: Management; page: ProjectPage }) {
  const [query, setQuery] = useState('')
  const choices = hub.rows.filter(item => workspaceDirectory(item) &&
    (item.name + ' ' + workspaceDirectory(item)).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className={styles.directoryPicker}>
    <strong>选择具体项目</strong>
    <p className={styles.muted}>{hub.row?.id === 'local' ? '本机项目与应用共用存储目录。' : '当前项目目录不可用。'}
      选中项目后将打开「{sectionNames[page]}」。</p>
    <div className={styles.connect}>
      <input type="search" placeholder="搜索项目或路径" aria-label="搜索项目或路径" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {choices.map(item => <button key={item.id} disabled={hub.busy} onClick={() => hub.onSelect(item, page)}>
      <SectionIcon page="folders" /><span><strong>{item.name}</strong><small>{workspaceDirectory(item)}</small></span>
      <span aria-hidden="true">›</span></button>)}
    {!choices.length && <p className={styles.muted}>{query ? '没有匹配的项目。' : '也可以在左侧工作区的加号菜单中打开 HMI 项目文件夹。'}</p>}
  </div>
}

function Handoffs({ project }: { project: Customer }) {
  const [files, setFiles] = useState<ProjectFile[]>()
  const [file, setFile] = useState('')
  const [report, setReport] = useState<Handoff>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void projectCall<{ reports: ProjectFile[]; summaries: ProjectFile[] }>('GetProjectDetails', project.path)
      .then(d => {
        if (!live) return
        const list = [...(d.reports ?? []), ...(d.summaries ?? [])]
        setFiles(list)
        setFile(list[0]?.file ?? '')
      }).catch(e => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [project.path])
  useEffect(() => {
    if (!file) return
    let live = true
    setError('')
    void projectCall<Handoff>('ReadHandoff', project.path, file).then(r => {
      if (live) { setReport(r); setError(r.error) }
    }).catch(e => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [project.path, file])
  if (!files?.length) return <p className={styles.muted}>{error || (files ? '这个项目还没有交接记录。' : '正在读取交接记录…')}</p>
  const selected = report?.entry.file === file ? report : undefined
  const entries = Object.entries(selected?.sections ?? {}).filter(([,text]) => text)
  return <div className={styles.reports}>
    <label>交接文件
      <NativeSelect value={file} onChange={e => setFile(e.target.value)}>
        {files.map(item => <option key={item.file} value={item.file}>{item.kind === 'summary' ? '阶段汇总 · ' : ''}{item.file}</option>)}
      </NativeSelect>
    </label>
    {error ? <p role="alert">{error}</p> : !selected ? <p>正在读取…</p> : <>
      {['任务', '做了什么', '改动的文件', '遗留问题', '请用户测试', '下一步建议'].map(label =>
        selected.sections?.[label] && <article key={label}><strong>{label}</strong><p>{selected.sections[label]}</p></article>)}
      <details open={!entries.length}><summary>查看原文</summary><pre>{selected.raw}</pre></details>
    </>}
  </div>
}

function ProjectSimulation({ hub, workspaceId, refresh }: { hub: Management; workspaceId: string; refresh: number }) {
  const [query, setQuery] = useState('')
  const [designs, setDesigns] = useState<DesignRow[]>()
  const [designError, setDesignError] = useState('')
  const [designRefresh, setDesignRefresh] = useState(0)
  const [toDelete, setToDelete] = useState<DesignRow | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleteMessage, setDeleteMessage] = useState('')
  const locked = usePlcLicence()
  const { inventory } = hub
  useEffect(() => {
    const request = new AbortController()
    setDesigns(undefined)
    setDesignError('')
    void listDesigns(workspaceId, request.signal).then(result => {
      if (!request.signal.aborted) setDesigns(result.items)
    }).catch(reason => {
      if (!request.signal.aborted) setDesignError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => request.abort()
  }, [workspaceId, hub.refreshKey, hub.visit, refresh, designRefresh])

  const remove = async () => {
    if (!toDelete || deleting || locked || hub.busy) return
    setToDelete(null)
    setDeleting(true)
    setDeleteMessage('')
    setDeleteError('')
    try {
      await deleteDesign(toDelete, workspaceId)
      setDesigns(list => list?.filter(item => item.id !== toDelete.id))
      inventory.refresh()
      setDeleteMessage(`已将「${toDelete.name}」移至回收目录。`)
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setDeleting(false)
      setDesignRefresh(value => value + 1)
    }
  }

  const term = query.trim().toLocaleLowerCase()
  const simulations = inventory.items.filter(item => item.kind === 'sim')
  const visibleSimulations = simulations.filter(item => (item.name + ' ' + item.detail).toLocaleLowerCase().includes(term))
  const visibleDesigns = designs?.filter(item => item.name.toLocaleLowerCase().includes(term))
  const entry = (name: string, detail: string, open: () => void, assembly = false) => <button type="button"
    className={styles.simEntry} aria-label={name} disabled={hub.busy || assembly && deleting} onClick={open}>
    <KindMark kind={assembly ? 'design' : 'sim'} />
    <span><strong>{name}</strong><small>{detail}</small></span>
    <IconChevronRightOutlineRegular size={16} aria-hidden="true" />
  </button>

  return <div className={styles.simulation}>
    <div className={styles.simToolbar}>
      <div className={styles.simSearch}>
        <IconSearchOutlineRegular size={16} aria-hidden="true" />
        <input type="search" aria-label="搜索工站与 3D 场景" placeholder="搜索工站与 3D 场景" value={query}
          onChange={event => setQuery(event.target.value)} />
      </div>
      <div className={styles.simActions}>
        {hasLine(inventory.items) && <KitButton className="desktop-button" disabled={hub.busy} onClick={()=>hub.openLine()}>产线仿真</KitButton>}
        <KitButton className="desktop-button" disabled={hub.busy} onClick={() => hub.setPage('variables')}>变量中心</KitButton>
      </div>
    </div>
    {locked && <p className={styles.muted} role="status">{locked}。可打开已有工站与 3D 场景。新建、保存和删除需要 IO 点表授权。</p>}
    {(inventory.pending?.length ?? 0) > 0 && <div className={styles.simLegacy}>
      <span>{inventory.pending.length} 个旧版关联的仿真尚未导入当前项目。</span>
      <KitButton className="desktop-button" disabled={hub.busy} onClick={() => { hub.setPage('overview'); hub.setPicker({ kind: 'import', row: workspaceId }) }}>从本机导入</KitButton>
    </div>}
    <div className={styles.simLists}>
      <section aria-label="工站列表" className={styles.simGroup}>
        <div className={styles.simGroupTitle}><h4>工站</h4>{!inventory.loading && !inventory.simulationError && <small>{simulations.length} 个</small>}</div>
        {inventory.loading ? <p className={styles.muted} role="status">正在读取工站…</p>
          : inventory.simulationError ? <p className={styles.error} role="alert">无法读取当前项目的工站。{inventory.simulationError}</p>
          : visibleSimulations.length ? <ul>{visibleSimulations.map(item => <li key={item.id}>
            {entry(item.name, item.detail, () => hub.onItem(item))}
          </li>)}</ul>
          : <p className={styles.muted}>{term ? '没有匹配的工站。' : '工站包含设备、3D 场景和步序。在左侧项目上点右键，选择「添加工程 → 工站」。'}</p>}
      </section>
      <section aria-label="3D 场景列表" className={styles.simGroup}>
        <div className={styles.simGroupTitle}><h4>3D 场景</h4>{designs && <small>{designs.length} 个</small>}</div>
        {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
        {deleteMessage && <p className={styles.simDesignText} role="status">{deleteMessage}</p>}
        {designError ? <p className={styles.error} role="alert">无法读取当前项目的 3D 场景。{designError}</p>
          : !designs ? <p className={styles.muted} role="status">正在读取 3D 场景…</p>
          : visibleDesigns?.length ? <ul>{visibleDesigns.map(item => {
            const users = simulations.filter(sim => sim.parts?.design === item.id).map(sim => sim.name)
            return <li className={styles.simDesignRow} key={item.id}>
              {entry(item.name, users.length ? '用于 ' + users.join('、') : item.count + ' 个部件 · 未归入工站', () => hub.openLinked(workspaceId, 'part', item.id), true)}
              <KitButton className={'desktop-button ' + styles.simRemove} aria-label={'删除场景 ' + item.name} title={users.length ? '工站正在使用此场景' : undefined}
                disabled={hub.busy || !!locked || deleting || !!users.length} onClick={() => setToDelete(item)}>删除</KitButton>
            </li>
          })}</ul>
          : <p className={styles.muted}>{term ? '没有匹配的 3D 场景。' : '当前项目暂无 3D 场景。'}</p>}
      </section>
    </div>
    {toDelete && <AlertDialog open title="删除 3D 场景？" confirmLabel="删除场景"
      onConfirm={() => { void remove() }} onOpenChange={open => { if (!open) setToDelete(null) }}>
      <p className={styles.simDesignText}>「{toDelete.name}」将移至当前项目的回收目录，GLB 模型文件会保留。请确认删除此场景。</p>
    </AlertDialog>}
    <Suspense fallback={null}><LegacyReports workspaceId={workspaceId} refresh={refresh} /></Suspense>
  </div>
}

export function ProjectSection({ hub, page, counts }: {
  hub: Management; page: ProjectPage; counts: [number | null, number | null]
}) {
  const theme = useProjectToolsTheme()
  const { project, row } = hub
  const cfg = project?.config
  const global = globalPage(page)
  const path = global ? '' : workspaceDirectory(row)
  const needsFolder = directoryPage(page)
  const line=page==='simulation' && hub.lineTarget!=null
  const title = line?'产线仿真':sectionNames[page]
  const group = pageGroup(page)
  const [inspection, inspect] = useState(0)
  const [category, setCategory] = useState<'blank' | 'support' | 'projects'>('projects')
  const support = category === 'support'
  const blank = category === 'blank'
  const chooseSupport = (value: boolean) => setCategory(value ? 'support' : 'projects')
  const hmi = !hub.projectOnly && row && !row.projectOnly
  const controls = page === 'overview'
  const source = useContext(SourceContext)
  const variables = useContext(VariableContext)
  const latest = project?.latest_handoff
  // The summary feeds the handoff. Workspaces without a project file have no handoff page.
  const summaryPage = page === (project ? 'handoffs' : 'folders')
  if (page === 'group') return <GroupProjects key={hub.tree.selected.id} hub={hub} />
  return <section className={styles.section} aria-label={title}>
    <div className={styles.head}>
      <h3>{group ? group.label : title}</h3>
      {group && <div className={styles.tabs} role="group" aria-label={group.label}>
        {group.pages.map(item => <button type="button" key={item} aria-pressed={item === page || (page === 'loop' && item === 'variables')}
          disabled={hub.busy || hub.deviceEditing} onClick={() => { if (item !== page) hub.setPage(item) }}>{sectionNames[item]}</button>)}
      </div>}
      {line && <KitButton className="desktop-button" onClick={()=>hub.setPage('simulation')}>返回工站</KitButton>}
      {page==='variables' && hasLine(hub.inventory.items) && <KitButton className="desktop-button" onClick={()=>hub.openLine()}>产线仿真</KitButton>}
      {needsFolder && path && <span className={styles.scope} title={path}>{path}</span>}
      {needsFolder && path && <KitButton className="desktop-button" disabled={hub.busy}
        onClick={() => hub.setPage(page === 'folders' ? 'analysis' : 'folders')}>
        {page === 'folders' ? '文件分析' : '浏览资料'}</KitButton>}
      {summaryPage && hmi && row.id !== 'local' && <KitButton className="desktop-button" disabled={hub.busy} onClick={hub.publish}>
        {project ? '更新调试摘要…' : '更新 PM 工程摘要…'}</KitButton>}
      {page !== 'templates' && page !== 'register' && <KitButton className="desktop-button" disabled={hub.busy} onClick={() => {
        if ((page === 'variables' || page === 'trends') && variables?.workspaceId===row?.id) void variables?.actions.refresh()
        if (page === 'sources' || page === 'trends' || page === 'variables') { if(source?.workspaceId===row?.id)void source?.actions.refresh(); return }
        if (page === 'assistant' || page === 'simulation') {
          if (page === 'simulation') hub.inventory.refresh()
          inspect(n => n + 1)
          return
        }
        void hub.reload()
        void hub.tree?.reload().catch(reason => hub.setError(String(reason)))
      }}>{page === 'assistant' ? '重新检查' : '刷新'}</KitButton>}
    </div>
    <div className={styles.content} data-fill={line || page === 'loop' || page === 'variables' || page === 'trends' || page === 'sources' || page === 'assistant' || page === 'devices' || page === 'connections' || page === 'templates' || undefined}>
      {controls && <>
        {project?.error && <p className={styles.error} role="alert">{project.error}</p>}
        {project && <div className={styles.data}>
          {cfg?.goal && <p>{cfg.goal}</p>}
          <div className={styles.meta}>
            {cfg?.components?.includes('plc') && cfg.plc && <span>{plcSelection(cfg.plc)}</span>}
            {cfg?.components?.includes('hmi') && cfg.hmi?.platform && <span>{cfg.hmi.platform}</span>}
            <span title={project.path}>{project.path}</span>
          </div>
        </div>}
        {hub.projectOnly && row && cfg?.components?.includes('hmi') && <div className={styles.connect}>
            <span>在当前项目启用画面和 PLC 后，即可添加触摸屏、PLC 和工站。</span>
            <KitButton className="desktop-button desktop-primary" disabled={hub.busy} onClick={() => hub.onSelect(row, null)}>启用画面与 PLC</KitButton>
        </div>}
        {hmi && row.available && <NextSteps key={row.id} hub={hub} workspaceId={row.id} />}
        <ProjectInventory hub={hub} />
        {hub.projectOnly && <ProjectProfile hub={hub} />}
        {latest?.sections?.['遗留问题'] && <button className={styles.latest} onClick={() => hub.setPage('handoffs')}>
          <strong>上次交接 · 遗留问题</strong><span>{latest.sections['遗留问题']}</span>
        </button>}
      </>}
      {page === 'register' && <>
        <ProjectCategory selected={support} choose={chooseSupport} disabled={hub.busy || hub.draftOpen} />
        {!support && <p className={styles.muted}>选择已有项目的根目录。{hub.tree?.selected.path ? '登记后归入「' + hub.tree.selected.name + '」，文件保留原位。' : '登记后按项目所在目录归组。'}没有项目配置时可先生成规范化提示词。</p>}
      </>}
      {page === 'templates' && hub.tree && <CreateChoices hub={hub} support={support} choose={chooseSupport}
        blank={blank} onBlank={() => setCategory('blank')} />}
      {blank && page === 'templates' ? <BlankProject key={hub.tree.selected.id} hub={hub} />
      : support && (page === 'templates' || page === 'register') ? <SupportForm hub={hub} attach={page === 'register'} />
      : (page === 'loop' || page === 'variables') ? hmi && row.available && <Suspense fallback={<p>正在读取项目变量…</p>}>
        <VariableCenter key={row.id} workspaceId={row.id} />
      </Suspense> : page === 'trends' ? hmi && row.available && <Suspense fallback={<p>正在打开信号分析…</p>}>
        <SignalAnalysis key={row.id} workspaceId={row.id}/>
      </Suspense> : page === 'sources' ? hmi && row.available && <Suspense fallback={<p>正在读取项目数据源…</p>}>
        <DataSources key={row.id} workspaceId={row.id}/>
      </Suspense> : line ? hmi && row.available && <Suspense fallback={<p>正在读取产线…</p>}>
        <LineStudio key={row.id} preferredId={hub.lineTarget??''} workspaceId={row.id} refresh={inspection} openVariables={()=>hub.setPage('variables')} openScene={id=>hub.openLinked(row.id,'probe',id)}/>
      </Suspense> : page === 'simulation' ? hmi && row.available && <ProjectSimulation key={row.id} hub={hub} workspaceId={row.id} refresh={inspection} />
      : page === 'assistant' ? hmi && row.available && <Suspense fallback={<p>正在读取工程检查…</p>}>
        <EngineeringAssistant key={row.id} hub={{ ...hub, refreshKey: inspection }} workspaceId={row.id} />
      </Suspense> : page === 'devices' ? hmi && row.available && <Suspense fallback={<p>正在读取项目设备…</p>}>
        <DeviceRegistry key={row.id} hub={hub} workspaceId={row.id} />
      </Suspense> : page === 'connections' ? hmi && row.available && <Suspense fallback={<p>正在读取工程关联…</p>}>
        <Connections key={row.id} hub={hub} workspaceId={row.id} />
      </Suspense> : needsFolder && !path ? <ChooseDirectory hub={hub} page={page} />
        : page === 'folders' ? <ProjectFiles key={path + hub.refreshKey + hub.directory} project={path} start={hub.directory} />
        : page === 'handoffs' && project
        ? <Handoffs key={project.path + hub.refreshKey} project={project} />
        : hub.data && (global || project || needsFolder || page === 'prompts') ? <Suspense fallback={<p>正在读取项目功能…</p>}>
          <ProjectTools key={page + path} data={hub.data} page={page} path={global ? '' : project?.path ?? path}
            assignRegistered={hub.assignRegistered} groupPath={hub.tree?.selected.path} workspaceName={row?.name ?? ''} counts={hmi ? counts : [null, null]}
            workspaceId={hmi && !global ? row.id : undefined} refreshKey={hub.refreshKey} {...theme}
            busy={hub.busy} setBusy={hub.setBusy} draft={hub.setDraft} reload={hub.reload} publish={hub.publish} navigate={hub.navigate} />
        </Suspense> : !controls && <p className={styles.muted}>{hub.error || '正在读取项目…'}</p>}
    </div>
  </section>
}
