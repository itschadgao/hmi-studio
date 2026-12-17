import { rowLabel } from '../../projectTree.ts'
import { ProjectContext } from '../../ProjectManagement.tsx'
import { ProjectSection, SectionIcon, pageGroup, pageGroups, sectionNames } from '../../ProjectSections.tsx'
import { globalPage, directoryPage, type ProjectPage } from '../../projectCatalog.ts'
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { GridList, GridListItem } from 'react-aria-components'
import {
  IconChecklistOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, IconLayersOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, Menu,
} from '../../ui-primitives.ts'
import { TextSearchIndex } from '../../ui/text-search.ts'
import { DataTable, KitButton, TextField } from '../../ui-kit/index.tsx'
import { IconMotionPath } from '../../plc/motion/MotionModule.tsx'
import { NavGroup, useNavGroups } from './NavGroup.tsx'
import type { Project } from '../domain/model.ts'
import { hmiText } from '../locale.ts'
import { TemplateThumbnail } from './TemplateThumbnail.tsx'
import styles from './ProjectHome.module.css'

export interface HomeProject { id: string; workspaceId: string; name: string; platform: string; pageCount: number; modifiedAt: number; platformMark?: string; exportable?: boolean }
export interface ProjectHomeProps {
  workspaceName: string
  projects: readonly HomeProject[]
  loading: boolean
  onOpen(project: HomeProject): void
  onDelete(project: HomeProject): void
  onRename(project: HomeProject): void
  onClone(project: HomeProject): void
  onRevealProject(project: HomeProject): void
  /** Opens the project and starts its export; omitted hides the menu item. */
  onExport?(project: HomeProject): void
  /** Starts the new-project flow; omitted hides the header action. */
  onCreate?(): void
  /** Starts the vendor import flow; omitted hides the header action. */
  onImport?(): void
  /** Loads a full project for its first-screen thumbnail; omitted shows the platform mark instead. */
  loadPreview?(project: HomeProject): Promise<Project>
  /** Adds PLC projects to the source list; omitted shows HMI projects only. */
  kinds?: { active: HomeKind; plcProjects: readonly { id: string; name: string }[] | null
    onOpenPlc(id: string): void; onChange(kind: HomeKind): void }
  /** Header actions while PLC projects are shown. */
  plcToolbar?: ReactNode
  /** PLC project list, shown in place of the HMI projects; a function receives the search text. */
  children?: ReactNode | ((query: string) => ReactNode)
}
export type HomeKind = 'hmi' | 'plc'

type HomeView = 'grid' | 'list'
const viewKey = 'hmi-studio:home-view'
const t = hmiText.home

type Row = { id: string; name: string; project: HomeProject }

function readView(): HomeView {
  try { return localStorage.getItem(viewKey) === 'list' ? 'list' : 'grid' } catch { return 'grid' }
}

/** "今天 16:51", "昨天 09:02", "12月3日", or a full date in another year. */
export function friendlyTime(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000)
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (days === 0) return '今天 ' + time
  if (days === 1) return '昨天 ' + time
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function ProjectPreview({ project, load }: { project: HomeProject; load: ProjectHomeProps['loadPreview'] }) {
  const [full, setFull] = useState<Project | null>(null)
  useEffect(() => {
    if (!load) return
    let current = true
    load(project).then(value => { if (current) setFull(value) }).catch(() => {})
    return () => { current = false }
  }, [load, project.workspaceId, project.id, project.modifiedAt])
  return <div className={styles.preview} aria-hidden="true">
    {full?.pages.length ? <div className={styles.screen}><TemplateThumbnail project={full} /></div>
      : <span className={styles.previewMark}>{project.platformMark || project.platform.slice(0, 1)}</span>}
  </div>
}

const markOf = (project: HomeProject) => project.platformMark || project.platform.slice(0, 1)

export function ProjectHome(props: ProjectHomeProps) {
  const hub = useContext(ProjectContext)
  const project = hub?.project
  const global = hub?.page && globalPage(hub.page)
  const simulation = !!hub?.row?.available && !hub.projectOnly && !hub.row.projectOnly && !hub.tree?.browsing
  const page = hub?.page && (hub.page === 'simulation' || hub.page === 'sources' || hub.page === 'variables' || hub.page === 'loop' || hub.page === 'trends' ? simulation
    : global || project || directoryPage(hub.page) || hub.page === 'assistant' || hub.page === 'devices' || hub.page === 'connections' || hub.page === 'overview' || hub.page === 'prompts')
    ? hub.page : hub?.projectOnly ? 'overview' : null
  const [query, setQuery] = useState('')
  const [view, setView] = useState<HomeView>(readView)
  const [sort, setSort] = useState<{ column: string | number; direction: 'ascending' | 'descending' }>()
  const [menu, setMenu] = useState<{ project: HomeProject; x: number; y: number } | null>(null)
  const rows = useMemo(() => {
    const matches = [...new TextSearchIndex(props.projects, project => ({ fuzzy: [project.name, project.platform, project.id] })).search(query)]
    if (view === 'grid' && !query.trim()) matches.sort((a, b) => b.modifiedAt - a.modifiedAt)
    else if (sort) {
      const key = String(sort.column) as keyof HomeProject
      const direction = sort.direction === 'ascending' ? 1 : -1
      matches.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }) * direction)
    }
    return matches.map<Row>(project => ({ id: project.workspaceId + ':' + project.id, name: project.name, project }))
  }, [props.projects, query, sort, view])

  function chooseView(next: HomeView) {
    setView(next)
    try { localStorage.setItem(viewKey, next) } catch { /* preference only */ }
  }
  const withProject = (key: string, callback: (project: HomeProject) => void): void => {
    const project = rows.find(row => row.id === key)?.project
    if (project) callback(project)
  }
  const moreButton = (project: HomeProject, className?: string) =>
    <KitButton className={className} aria-label={project.name + ' ' + t.more} aria-expanded={menu?.project.id === project.id}
      onPress={event => {
        const point = event.target.getBoundingClientRect()
        setMenu({ project, x: point.right, y: point.bottom })
      }}>
      <IconEllipsisOutlineRegular size={16} />
    </KitButton>

  const plcShown = props.kinds?.active === 'plc'
  const hmiTotal = props.loading ? null : props.projects.length
  const plcTotal = props.kinds?.plcProjects?.length ?? null
  const simTotal = simulation && hub?.inventory && !hub.inventory.loading && !hub.inventory.simulationError
    ? hub.inventory.items.filter(item => item.kind === 'sim').length : null
  const choose = (kind: HomeKind) => {
    if (hub?.busy) return
    hub?.setPage(null)
    if (props.kinds && kind !== props.kinds.active) props.kinds.onChange(kind)
  }
  const navItem = (key: string, label: string, count: number | null, current: boolean, onPress: () => void, icon: ReactNode) =>
    <li key={key}><button type="button" aria-current={current || undefined} disabled={hub?.busy} onClick={onPress}>
      {icon}<span>{label}</span>{count !== null && <small>{count}</small>}
    </button></li>
  // Every project of a kind sits under its "all" entry. The tree row and this one share the same guarded opening.
  const openChild = (kind: HomeKind, id: string, fallback: () => void) => {
    const item = hub?.inventory?.items.find(item => item.kind === kind && item.id === id)
    if (item) hub!.onItem(item)
    else fallback()
  }
  const projectGroup = (kind: HomeKind, label: string, count: number | null, icon: ReactNode,
    children: readonly { id: string; name: string; hint?: string; open(): void }[]) => {
    const open = groups.isOpen(kind)
    const current = !page && (kind === 'plc') === plcShown
    return <li key={kind}>
      <div className={styles.navParent}>
        <button type="button" aria-current={current || undefined} disabled={hub?.busy} onClick={() => choose(kind)}>
          {icon}<span>{label}</span>{count !== null && <small>{count}</small>}
        </button>
        {children.length > 0 && <button type="button" className={styles.navToggle} aria-expanded={open}
          aria-label={(open ? '收起' : '展开') + (kind === 'plc' ? ' PLC ' : '画面') + '列表'} onClick={() => groups.toggle(kind)}>
          <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
        </button>}
      </div>
      {children.length > 0 && <ul className={styles.navChildren} aria-label={label + '列表'} hidden={!open}>
        {children.map(child => <li key={child.id}><button type="button" title={[child.name, child.hint].filter(Boolean).join(' · ')}
          disabled={hub?.busy} onClick={() => openChild(kind, child.id, child.open)}><span>{child.name}</span></button></li>)}
      </ul>}
    </li>
  }
  const paneTitle = plcShown ? 'PLC 工程' : '画面工程'
  const paneCount = plcShown ? plcTotal : hmiTotal
  const summary = [
    hmiTotal === null ? '' : `${hmiTotal} 个画面工程`,
    plcTotal === null ? '' : `${plcTotal} 个 PLC 工程`,
    simTotal === null ? '' : `${simTotal} 个仿真`,
  ]
    .filter(Boolean).join(' · ')

  const projectItem = (name: ProjectPage) => navItem(name, sectionNames[name],
    name === 'handoffs' ? project?.handoff_count ?? null : null, page === name,
    () => hub?.setPage(name), <SectionIcon page={name} />)
  const sharedItem = (group: typeof pageGroups[keyof typeof pageGroups]) => navItem(group.label, group.label, null, pageGroup(page) === group,
    () => hub?.setPage(group.pages[0]!), <SectionIcon page={group.pages[0]!} />)
  // A simulation page appears once the project holds something for it. Read errors keep it reachable.
  const inventory = hub?.inventory
  const has = (...kinds: string[]) => !!inventory?.items.some(item => kinds.includes(item.kind))
  const motionShown = has('motion')
  const simulationShown = page === 'simulation' || has('sim', 'design') || !!inventory?.pending?.length || !!inventory?.simulationError
  // File and collaboration tools are the main content of software and document projects only.
  const automation = !hub?.projectOnly
  const groups = useNavGroups(automation ? 'automation' : 'software', page, {
    hmi: true, plc: true, motion: true, files: !automation, team: !automation,
  })
  const fullPage = global || hub?.tree?.localInactive
  const heading = hub?.row ? rowLabel(hub.row) : props.workspaceName
  return <main className={styles.content}>
    {!hub && <header className={styles.heading}><h2>{heading}</h2><p>{summary}</p></header>}
    <div className={styles.shell} data-group={fullPage || undefined}>
      {!fullPage && <nav className={styles.nav} aria-label="工作区内容">
        {hub && <h2 className={styles.projectHeading} title={project?.path || summary}>{heading}</h2>}
        {hub && <ul aria-label="当前项目">{hub.row?.supportId ? navItem('overview', '返回技术支持', null, false, () => hub.setPage('overview'), <SectionIcon page="overview" />) : projectItem('overview')}{!hub.projectOnly && hub.row?.available && <>
          {simulation && sharedItem(pageGroups.data)}{sharedItem(pageGroups.checks)}
        </>}</ul>}
        {!hub?.projectOnly && <>
        <ul aria-label="画面工程">
          {projectGroup('hmi', '全部画面工程', hmiTotal, <IconLayersOutlineRegular size={16} />,
            props.projects.map(item => ({ id: item.id, name: item.name, hint: item.platform, open: () => props.onOpen(item) })))}
        </ul>
        {props.kinds && <>
          <ul aria-label="PLC 工程">
            {projectGroup('plc', '全部 PLC 工程', plcTotal, <IconChecklistOutlineRegular size={16} />,
              (props.kinds.plcProjects ?? []).map(item => ({ id: item.id, name: item.name, open: () => props.kinds!.onOpenPlc(item.id) })))}
          </ul>
        </>}
        {simulation && (motionShown || simulationShown) && <>
          <NavGroup id="motion" label="运动与仿真" groups={groups}>
            {motionShown && navItem('motion', '运动规划', null, false, () => hub?.openMotion(), <IconMotionPath />)}
            {simulationShown && navItem('simulation', sectionNames.simulation, simTotal, page === 'simulation',
              () => hub?.setPage('simulation'), <SectionIcon page="simulation" />)}
          </NavGroup>
        </>}
        </>}
        {hub && !hub.row?.supportId && <>
          <NavGroup id="files" label="文件与版本" groups={groups}>
            {projectItem('folders')}{projectItem('analysis')}{projectItem('git')}
            {project && <>{projectItem('health')}{projectItem('snapshots')}</>}
            {project?.config?.components?.includes('plc') && projectItem('plc')}
          </NavGroup>
          <NavGroup id="team" label="Agent 与协作" groups={groups}>
            {projectItem('prompts')}
            {project && <>{projectItem('rules')}{projectItem('collaboration')}{projectItem('handoffs')}</>}
          </NavGroup>
        </>}
      </nav>}
      {hub && page ? <ProjectSection key={(pageGroup(page)?.label ?? page) + (global ? '' : project?.path ?? hub.row?.id)} hub={hub} page={page}
        counts={[hmiTotal, plcTotal]} /> :
      <section className={styles.detail} aria-labelledby="home-pane-title">
        <div className={styles.detailHead}>
          <div className={styles.detailTitle}>
            <h3 id="home-pane-title">{paneTitle}</h3>
            <span>{paneCount === null ? '正在读取…' : `${paneCount} 个工程`}</span>
          </div>
          <div className={styles.toolbar}>
            {plcShown ? props.plcToolbar : <>
              {!hub && props.onImport && <KitButton className={styles.secondaryAction} onClick={props.onImport}>{t.import}</KitButton>}
              {!hub && props.onCreate && <KitButton className={styles.createButton} onClick={props.onCreate}>
                <IconPlusOutlineRegular size={14} />{t.create}
              </KitButton>}
            </>}
          </div>
        </div>
        <div className={styles.detailTools}>
          <div className={styles.search}>
            <IconSearchOutlineRegular size={14} />
            <TextField label={t.search} placeholder={t.search} value={query} onChange={setQuery} />
          </div>
          {!plcShown && <div className={styles.viewSwitch} role="radiogroup" aria-label="显示方式">
            {(['grid', 'list'] as const).map(id => <button key={id} type="button" role="radio" aria-checked={view === id}
              onClick={() => chooseView(id)}>{id === 'grid' ? '网格' : '列表'}</button>)}
          </div>}
          {!plcShown && query.trim() && paneCount !== null && <span className={styles.shown}>{rows.length} / {paneCount}</span>}
        </div>
        <div className={styles.detailScroll} data-flush={plcShown || view === 'list' || undefined}>
          {plcShown ? (typeof props.children === 'function' ? props.children(query) : props.children)
            : props.loading ? <p className={styles.status} role="status">{t.loading}</p>
            : !rows.length ? (query.trim() ? <p className={styles.status} role="status">{t.noResults}</p>
              : <div className={styles.empty}>
                <div className={styles.emptyArt} aria-hidden="true"><span /></div>
                <strong>{t.empty}</strong><p>{t.hint}</p>
                {!hub && props.onCreate && <KitButton className={styles.createButton} onClick={props.onCreate}>
                  <IconPlusOutlineRegular size={14} />{t.create}
                </KitButton>}
              </div>)
            : view === 'grid' ? <GridList aria-label={t.name} layout="grid" items={rows} className={styles.gallery ?? ''}
                onAction={key => withProject(String(key), props.onOpen)}>
                {row => <GridListItem id={row.id} textValue={row.name} className={styles.card ?? ''}>
                  <ProjectPreview project={row.project} load={props.loadPreview} />
                  <div className={styles.cardBody}>
                    <strong title={row.name}>{row.name}</strong>
                    <span>{row.project.platform} · {row.project.pageCount} 个画面</span>
                    <time dateTime={new Date(row.project.modifiedAt * 1000).toISOString()}>{friendlyTime(row.project.modifiedAt)}</time>
                  </div>
                  {moreButton(row.project, styles.cardMore)}
                </GridListItem>}
              </GridList>
            : <DataTable ariaLabel={t.name} rows={rows} onRowAction={key => withProject(key, props.onOpen)}
                {...(sort ? { sortDescriptor: sort } : {})} onSortChange={setSort} columns={[
                  { key: 'name', label: t.name, allowsSorting: true, render: ({ project }) => <span className={styles.projectName}>
                    <span className={styles.platformMark} aria-hidden="true">{markOf(project)}</span>
                    <span title={project.name}>{project.name}</span>
                  </span> },
                  { key: 'platform', label: t.platform, allowsSorting: true, render: ({ project }) => project.platform },
                  { key: 'pageCount', label: t.pages, allowsSorting: true, render: ({ project }) => project.pageCount },
                  { key: 'modifiedAt', label: t.modified, allowsSorting: true, render: ({ project }) => friendlyTime(project.modifiedAt) },
                  { key: 'actions', label: t.actions, render: ({ project }) => <span className={styles.actions}>
                    <KitButton onClick={() => props.onOpen(project)}>{t.open}</KitButton>
                    {moreButton(project)}
                  </span> },
                ]} />}
        </div>
      </section>}
    </div>
    {menu && <Menu open portal contextual autoFocus anchor={null} anchorPoint={{ x: menu.x, y: menu.y }}
      onClose={() => setMenu(null)} items={[
        { id: 'open', label: t.open },
        { type: 'separator', id: 'open-separator' },
        { id: 'rename', label: t.rename }, { id: 'clone', label: t.clone }, { id: 'reveal', label: t.reveal },
        ...(props.onExport && menu.project.exportable ? [{ id: 'export', label: '导出…' }] : []),
        { type: 'separator', id: 'danger-separator' },
        { id: 'delete', label: hmiText.shell.deleteProject, danger: true },
      ]} onSelect={action => {
        const { project } = menu
        setMenu(null)
        if (action === 'open') props.onOpen(project)
        if (action === 'export') props.onExport?.(project)
        if (action === 'rename') props.onRename(project)
        if (action === 'clone') props.onClone(project)
        if (action === 'reveal') props.onRevealProject(project)
        if (action === 'delete') props.onDelete(project)
      }} />}
  </main>
}
