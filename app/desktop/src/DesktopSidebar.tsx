import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { ProjectContext } from './ProjectManagement.tsx'
import { canAddEngineering, canDeleteItem, engineeringKinds, hasDeliverables, itemTypes, ownerOf, plcOf, rowLabel, stationTree, type AddKind, type Group, type Item } from './projectTree.ts'
import { KindMark } from './ProjectInventory.tsx'
import { SupportIcon } from './SupportProject.tsx'
import type { ProjectPage, ProjectRow } from './projectCatalog.ts'
import { HmiBrandMark } from './brand/Brand.tsx'
import {
  IconArchiveOutlineRegular, IconEllipsisOutlineRegular, IconFolderCloseRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, IconSettingsOutlineRegular, IconWorkspaceTreeOutlineRegular, Menu, Tooltip, type MenuEntry,
} from './ui-primitives.ts'
import { IconServo } from './plc/sizing/SizingModule.tsx'
import { IconTools } from './tools/ToolsModule.tsx'
import { errorText } from './plc/api.ts'
import { createSequenceApi } from './plc/sequence/sequenceApi.ts'
import type { HmiWorkspace } from './workbench/api/hmiApi.ts'
import { CanvasIcon } from './workbench/components/icons.tsx'

const modules = [
  ['plc-library', '功能块库', IconArchiveOutlineRegular], ['plc-template', '程序模板', IconWorkspaceTreeOutlineRegular],
  ['plc-sizing', '伺服选型', IconServo], ['tools', '常用工具', IconTools],
] as const
type Module = typeof modules[number][0]
export type DesktopView = 'projects' | 'settings' | 'plc-vsim' | 'plc-pid' | 'plc-timing' | 'plc-sequence' | 'plc-motion' | 'plc-cam' | Module

const sidebarKey = 'hmi-studio:desktop-sidebar-collapsed'
const narrowWindow = () => window.innerWidth < 1100
function subscribeWidth(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}
export const sidebarShortcut = 'Ctrl+\\'
export const homeShortcut = 'Alt+Home'

export function useDesktopSidebar() {
  const [preferred, setPreferred] = useState(() => {
    try { return localStorage.getItem(sidebarKey) === 'true' } catch { return false }
  })
  const narrow = useSyncExternalStore(subscribeWidth, narrowWindow)
  const canToggle = !narrow
  const collapsed = !canToggle || preferred
  return {
    collapsed, canToggle, toggleLabel: collapsed ? '展开侧栏' : '收起侧栏',
    toggle() {
      if (!canToggle) return
      const next = !preferred
      setPreferred(next)
      try { localStorage.setItem(sidebarKey, String(next)) } catch { /* Keep the in-window preference. */ }
    },
  }
}

const addActions: readonly MenuEntry[] = [
  { id: 'templates', label: '新建项目…', icon: <IconPlusOutlineRegular size={16} /> },
  { id: 'register', label: '登记已有项目…', icon: <IconFolderCloseRegular size={16} /> },
  { type: 'separator', id: 'project-separator' },
  { id: 'new', label: '新建工作区…', icon: <IconPlusOutlineRegular size={16} /> },
  { id: 'group', label: '打开工作区文件夹…', icon: <IconFolderCloseRegular size={16} /> },
  { id: 'open', label: '打开 HMI 项目文件夹…', icon: <IconFolderCloseRegular size={16} /> },
  { id: 'starter', label: '添加示例项目', icon: <IconWorkspaceTreeOutlineRegular size={16} /> },
]
export function workspaceLabel(item: HmiWorkspace) {
  // The shared customer layout names every workspace folder "hmi".
  if (item.name.toLowerCase() !== 'hmi') return item.name
  return item.path.split(/[\\/]+/).filter(Boolean).slice(-3, -1).join(' / ') || item.name
}

const shortcuts = [
  ['analysis', '文件分析'], ['git', 'Git 版本管理'], ['prompts', '提示词管理'],
] as const
/** The rows under a project. The project gives the context, so they only name the kind of work. */
const categoryOf: Partial<Record<Item['kind'], string>> = { hmi: 'HMI', plc: 'PLC', sequence: 'PLC', sim: '仿真' }
type WorkspaceAction = 'assign' | 'open' | 'reveal' | 'deliverables' | 'detach' | 'folders' | 'import' | 'copy'

const addEntries: readonly MenuEntry[] = [
  { id: 'add:hmi', label: '触摸屏工程' }, { id: 'add:plc', label: 'PLC 工程' }, { id: 'add:import', label: '导入原厂画面' },
  { type: 'separator', id: 'add-separator' },
  ...engineeringKinds.map(kind => ({ id: 'add:' + kind, label: itemTypes[kind] })),
]

export function DesktopSidebar({ sidebar, view, editing, workspaces, current, busy, dragWindow, goHome, selectModule, settings,
  selectWorkspace, addWorkspace, workspaceAction, addToProject, projectPage, openLine, activePage }: {
  sidebar: ReturnType<typeof useDesktopSidebar>; view: DesktopView; editing: boolean; workspaces: readonly ProjectRow[]
  current: HmiWorkspace | undefined; busy: boolean; dragWindow(event: MouseEvent): void; goHome(): void
  selectModule(module: Module): void; settings(): void; selectWorkspace(workspace: ProjectRow): void
  activePage?: ProjectPage | null | undefined
  projectPage?(page: ProjectPage, group?: string): void
  openLine?(): void
  addWorkspace(action: 'new' | 'open' | 'group' | 'starter'): void; workspaceAction(action: WorkspaceAction, workspace: ProjectRow, item?: Item): void
  addToProject(kind: AddKind, workspace: ProjectRow, plcId?: string): void
}) {
  const { collapsed, canToggle, toggleLabel, toggle } = sidebar
  const hub = useContext(ProjectContext)
  const [folded, setFolded] = useState<string[]>([])
  const [hideChildren, setHideChildren] = useState(false)
  const [closed, setClosed] = useState<readonly string[]>([])
  const [opened, setOpened] = useState<readonly string[]>([])
  const chosenGroup = hub?.tree.selected.id
  const hidden = hub?.tree.localHidden
  const actions: readonly MenuEntry[] = hidden ? [
    ...addActions, { id: 'restore-local', label: '恢复本机工作区', icon: <IconFolderCloseRegular size={16} /> },
  ] : addActions
  const treeList = useRef<HTMLUListElement>(null)
  const itemCount = hub?.inventory.items.length
  const activeItemId = hub?.activeItem?.id
  const activeItemKind = hub?.activeItem?.kind
  useEffect(() => {
    const list = treeList.current
    const project = list?.querySelector<HTMLElement>('[data-expanded-project]')
    if (!list || !project) return
    const target = project.offsetHeight <= list.clientHeight ? project
      : project.querySelector('.desktop-tree-children [aria-current="page"]') ?? project.firstElementChild
    if (!target) return
    const viewport = list.getBoundingClientRect()
    const row = target.getBoundingClientRect()
    if (row.top < viewport.top || row.height >= list.clientHeight) list.scrollTop += row.top - viewport.top
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom
  }, [chosenGroup, current?.id, itemCount, activeItemId, activeItemKind, activePage, collapsed, hideChildren])
  useEffect(() => {
    setHideChildren(false)
    const shown = activeItemKind && categoryOf[activeItemKind]
    if (shown) setClosed(old => old.filter(name => name !== shown))
    setFolded(previous => previous.filter(g => g !== chosenGroup))
  }, [current?.id, chosenGroup, activeItemId])
  const [filter, setFilter] = useState('')
  const term = filter.trim().toLocaleLowerCase()
  const visible = workspaces.filter(row =>
    ((hub ? rowLabel(row) : workspaceLabel(row)) + ' ' + (row.project?.path || row.path)).toLocaleLowerCase().includes(term)
    || (row.id === current?.id && hub?.inventory.items.some(item => item.name.toLowerCase().includes(term))))
  useEffect(() => { setFilter('') }, [current?.id, collapsed])
  const [workspaceMenu, setWorkspaceMenu] = useState(false)
  const [adding, setAdding] = useState(false)
  const [rowMenu, setRowMenu] = useState<{ workspace: ProjectRow; x: number; y: number } | null>(null)
  const [itemMenu, setItemMenu] = useState<{ row: ProjectRow; item: Item; x: number; y: number } | null>(null)
  const pendingImports = rowMenu && rowMenu.workspace.id === current?.id ? hub?.inventory.pending?.length : 0
  const [groupMenu, setGroupMenu] = useState<{ group: Group; x: number; y: number } | null>(null)
  useEffect(() => { setWorkspaceMenu(false); setAdding(false); setRowMenu(null); setItemMenu(null); setGroupMenu(null) }, [collapsed, editing])
  const choose = (id: string) => {
    setWorkspaceMenu(false)
    setAdding(false)
    if (id === 'remove-local' && hub) {
      const group = hub.tree.groups.find(group => group.id === 'local')
      if (group) hub.setRemoval({ kind: 'group', group })
      return
    }
    if (id.startsWith('add:')) { if (hub?.row) addToProject(id.slice(4) as AddKind, hub.row); return }
    if (id === 'restore-local') { setFilter(''); hub?.tree.restoreLocal(); return }
    if (id === 'line') openLine?.()
    else if (id.startsWith('item:')) {
      const child = hub?.inventory.items.find(x => id === 'item:' + x.kind + ':' + x.id)
      if (child) hub?.onItem(child)
    } else if (id.startsWith('group:')) projectPage?.('group', id.slice(6))
    else if (id === 'templates' || id === 'register' || id === 'prompts' || id === 'analysis' || id === 'git') projectPage?.(id)
    else if (id === 'new' || id === 'open' || id === 'group' || id === 'starter') addWorkspace(id)
    else {
      const item = workspaces.find(workspace => 'workspace:' + workspace.id === id)
      if (item) selectWorkspace(item)
    }
  }

  const plus = <Menu portal compact {...(collapsed ? { side: 'right' as const } : {})}
    open={adding} onClose={() => setAdding(false)}
    anchor={<button type="button" className={collapsed ? 'desktop-nav-item' : 'desktop-icon-button'} aria-label="添加工作区" title="新建项目、工作区或登记已有项目"
      aria-haspopup="menu" aria-expanded={adding} disabled={busy} onClick={() => setAdding(open => !open)}>
      <IconPlusOutlineRegular size={16} />
    </button>} items={actions} onSelect={choose} />

  const tree = useMemo(() => stationTree(hub?.inventory.items ?? []), [hub?.inventory.items])
  const nested = !!(tree.hmi.length || tree.plc.length || tree.logic.length || tree.stations.length || tree.tools.length)
  // A scene opened from the project page has no row of its own, so its station is marked.
  const shownItem = hub?.activeItem && (ownerOf(hub.inventory.items, hub.activeItem) ?? hub.activeItem)
  const isActive = (child: Item) => shownItem?.id === child.id && shownItem.kind === child.kind
  // A tool or the settings cover the open item, so only their own row is marked.
  const covered = view === 'settings' || modules.some(([id]) => id === view)
  const treeEntry = (row: ProjectRow, child: Item, place: number | null = 0) => <>
    <button type="button" className="desktop-nav-item" disabled={busy || child.missing} aria-current={isActive(child) && !covered ? 'page' : undefined}
      title={itemTypes[child.kind] + ' · ' + child.name + ' · ' + child.detail}
      onClick={() => hub?.onItem(child)}
      onContextMenu={event => { event.preventDefault(); setItemMenu({ row, item: child, x: event.clientX, y: event.clientY }) }}>
      {place ? <span className="desktop-tree-order" aria-hidden="true">{place}</span> : place === 0 && <KindMark kind={child.kind} />}<span className="desktop-tree-label">{child.name}</span>
    </button>
    {canDeleteItem(child) && <button type="button" className="desktop-icon-button desktop-nav-more"
      aria-label={itemTypes[child.kind] + ' ' + child.name + ' 更多操作'} aria-haspopup="menu" disabled={busy}
      aria-expanded={itemMenu?.item.id === child.id && itemMenu.item.kind === child.kind} onClick={event => {
        const box = event.currentTarget.getBoundingClientRect()
        setItemMenu({ row, item: child, x: box.right, y: box.bottom })
      }}><IconEllipsisOutlineRegular size={16} /></button>}
  </>
  /** HMI, PLC and the simulation stand side by side. Only the simulation has a page of its own, for all stations together. */
  const category = (row: ProjectRow, name: string, items: readonly Item[], page?: { title: string; current: boolean; open?: (() => void) | undefined },
    logic: readonly Item[] = []) => {
    if (!items.length && !logic.length) return null
    const logicRow = (child: Item, own = false) => <li key={child.id} className="desktop-tree-item">{treeEntry(row, child, own ? null : 0)}</li>
    const open = !closed.includes(name) || !!term && [...items, ...logic].some(item => item.name.toLocaleLowerCase().includes(term))
    const toggle = () => setClosed(old => open ? [...old, name] : old.filter(item => item !== name))
    const List = page ? 'ol' : 'ul'
    return <li>
      <div className="desktop-tree-item">
        <button type="button" className="desktop-tree-expand" disabled={busy} aria-expanded={open}
          aria-label={(open ? '收起 ' : '展开 ') + name} onClick={toggle}>{open ? '⌄' : '›'}</button>
        <button type="button" className="desktop-nav-item desktop-tree-category" disabled={busy} title={page?.title}
          aria-current={page?.current ? 'page' : undefined}
          onClick={page ? () => { setClosed(old => old.filter(item => item !== name)); page.open?.() } : toggle}>
          <span className="desktop-tree-label">{name}</span></button>
      </div>
      {open && <List className="desktop-tree-parts" aria-label={name + (page ? '工站' : '工程')}>
        {items.map((child, index) => {
          const own = logic.filter(file => plcOf(items, file.plc) === child)
          return own.length ? <li key={child.id}>
            <div className="desktop-tree-item">{treeEntry(row, child, null)}</div>
            <ul className="desktop-tree-parts" aria-label={child.name + ' 的逻辑'}>{own.map(file => logicRow(file, true))}</ul>
          </li> : <li key={child.id} className="desktop-tree-item">{treeEntry(row, child, page ? index + 1 : null)}</li>
        })}
        {logic.filter(file => !plcOf(items, file.plc)).map(file => logicRow(file))}
      </List>}
    </li>
  }
  /** Files that are opened less often stay behind one row. The open file and search matches unfold it. */
  const collected = (row: ProjectRow, name: string, title: string, items: readonly Item[]) => {
    if (!items.length) return null
    const open = opened.includes(name) || items.some(item => isActive(item) || !!term && item.name.toLocaleLowerCase().includes(term))
    const toggle = () => setOpened(old => open ? old.filter(item => item !== name) : [...old, name])
    return <li>
      <div className="desktop-tree-item">
        <button type="button" className="desktop-tree-expand" disabled={busy} aria-expanded={open}
          aria-label={(open ? '收起' : '展开') + name} onClick={toggle}>{open ? '⌄' : '›'}</button>
        <button type="button" className="desktop-nav-item desktop-tree-loose" disabled={busy} title={title}
          onClick={toggle}><span className="desktop-tree-label">{name}（{items.length}）</span></button>
      </div>
      {open && <ul className="desktop-tree-parts" aria-label={name}>
        {items.map(part => <li key={part.kind + part.id} className="desktop-tree-item">{treeEntry(row, part)}</li>)}
      </ul>}
    </li>
  }

  return <aside id="desktop-sidebar" className="desktop-sidebar" aria-label="导航" data-collapsed={collapsed || undefined}>
    <div className="desktop-sidebar-top" onMouseDown={dragWindow}>
      <Tooltip label="返回工程主页" shortcutKeys={['Alt', 'Home']} portal delayMs={350}>
        <button type="button" className="desktop-brand-home" onClick={goHome} aria-label="画面工坊 · 工程主页">
          <HmiBrandMark size={28} />
          <span className="desktop-wordmark"><strong>画面工坊</strong><span>HMI Studio</span></span>
        </button>
      </Tooltip>
      {canToggle && <Tooltip label={toggleLabel} shortcutKeys={['Ctrl', '\\']} portal delayMs={350}>
        <button type="button" className="desktop-icon-button desktop-sidebar-toggle" aria-label={toggleLabel}
          aria-controls="desktop-sidebar" aria-expanded={!collapsed} onClick={toggle}>
          <CanvasIcon name={collapsed ? 'project-pane-expand' : 'project-pane-collapse'} width={18} height={18} />
        </button>
      </Tooltip>}
    </div>
    {collapsed ? <nav className="desktop-nav desktop-nav-compact" aria-label="导航目录">
      <Menu portal side="right" compact autoFocus className="desktop-workspace-picker" open={workspaceMenu} onClose={() => setWorkspaceMenu(false)}
        anchor={<Tooltip label={hub?.tree.browsing ? hub.tree.selected.name : current?.name ?? '工作区'} disabled={workspaceMenu} portal delayMs={350}>
          <button type="button" className="desktop-nav-item" aria-label="工作区列表" aria-haspopup="menu" aria-expanded={workspaceMenu}
            disabled={busy} onClick={() => setWorkspaceMenu(open => !open)}><IconFolderCloseRegular size={16} /></button>
        </Tooltip>}
        items={[
          ...(hub?.row?.supportId || hub?.tree.localInactive ? [] : shortcuts.map(([id, label]) => ({ id, label }))),
          { type: 'separator', id: 'tool-separator' },
          ...(hub?.row && !hub.tree.browsing && canAddEngineering(hub.row) ? [
            { id: 'add', label: '添加工程到「' + rowLabel(hub.row) + '」', submenu: addEntries },
          ] : []),
          ...(!hub?.tree.browsing && hub && tree.stations.length ? [{ id: 'line', label: '仿真' }] : []),
          ...(!hub?.tree.browsing && hub ? [...tree.hmi, ...tree.plc, ...tree.logic, ...tree.stations, ...tree.nodes, ...tree.tools].map(item => ({
            id: 'item:' + item.kind + ':' + item.id, label: itemTypes[item.kind] + ' · ' + item.name, disabled: !!item.missing,
          })) : []),
          ...(hub ? hub.tree.groups.flatMap(group => [
            { id: 'group:' + group.id, label: group.name, icon: <IconFolderCloseRegular size={16} /> },
            ...group.projects.map(item => ({
              id: 'workspace:' + item.id, label: rowLabel(item), disabled: !item.available,
              icon: item.supportId ? <SupportIcon /> : <IconWorkspaceTreeOutlineRegular size={16} />,
            })),
          ]) : workspaces.map(item => ({
            id: 'workspace:' + item.id, label: workspaceLabel(item), disabled: !item.available,
            icon: <IconFolderCloseRegular size={16} />,
          }))),
          ...(hidden ? [{ id: 'restore-local', label: '恢复本机工作区' }] : []),
          ...(hub && !hidden ? [{ id: 'remove-local', label: '移除本机工作区…' }] : []),
        ]} selectedId={current ? 'workspace:' + current.id : undefined} onSelect={choose} />
      {plus}
    </nav> : <nav className="desktop-nav" aria-label="导航目录">
      <div className="desktop-nav-heading">
        <span id="workspace-heading">工作区</span>
        {plus}
      </div>
      <label className="desktop-workspace-search"><IconSearchOutlineRegular size={14} />
        <input aria-label="搜索工作区" type="search" value={filter} onChange={e => setFilter(e.target.value)}
          placeholder="搜索项目或目录" onKeyDown={e => { if (e.key === 'Escape') setFilter('') }} />
      </label>
      <ul ref={treeList} aria-labelledby="workspace-heading" className="desktop-tree">
        {(hub?.tree.groups ?? [{ id: '', name: '', path: '', projects: workspaces }]).map(group => {
          const search = filter.trim().toLowerCase()
          const matchesGroup = !!search && group.name.toLowerCase().includes(search)
          const projects = group.projects.filter(item => matchesGroup || visible.includes(item))
          if (!projects.length && search && !matchesGroup) return null
          const open = !!search || !folded.includes(group.id)
          return <li key={group.id}>
            {hub && <div className="desktop-tree-group" onContextMenu={event => {
              if (busy || (!group.path && hidden)) return
              event.preventDefault()
              setGroupMenu({ group, x: event.clientX, y: event.clientY })
            }}>
              <button className="desktop-tree-expand" aria-label={(open ? '收起' : '展开') + group.name} aria-expanded={open} type="button"
                onClick={() => setFolded(old => open ? [...old, group.id] : old.filter(id => id !== group.id))}>{open ? '⌄' : '›'}</button>
              <button type="button" className="desktop-group-name" title={group.path || group.name} disabled={busy}
                aria-current={activePage === 'group' && chosenGroup === group.id ? 'page' : undefined}
                onClick={() => { setFilter(''); projectPage?.('group', group.id) }}>
                <IconFolderCloseRegular size={16} /><span className="desktop-tree-label">{group.name}</span><small>{group.projects.length}</small></button>
              {(group.path || !hidden) && <button type="button" className="desktop-icon-button desktop-group-more" aria-label={group.name + ' 工作区操作'}
                aria-haspopup="menu" aria-expanded={groupMenu?.group.id === group.id} disabled={busy} onClick={event => {
                  const box = event.currentTarget.getBoundingClientRect()
                  setGroupMenu({ group, x: box.right, y: box.bottom })
                }}><IconEllipsisOutlineRegular size={16} /></button>}
            </div>}
            {open && <ul>{projects.map(item => {
              const active = item.id === current?.id && !(hub?.tree.browsing && ['group', 'register', 'templates'].includes(activePage ?? '')) && chosenGroup === group.id
              const label = hub ? rowLabel(item) : workspaceLabel(item)
              return <li key={item.id} data-expanded-project={active || undefined}>
                <div className="desktop-tree-project">
                  {hub && !item.supportId && <button type="button" className="desktop-tree-expand" aria-label={(active && !hideChildren ? '收起工程 ' : '展开工程 ') + label}
                    aria-expanded={active && !hideChildren} disabled={busy || !item.available}
                    onClick={() => active ? setHideChildren(v => !v) : selectWorkspace(item)}>{active && !hideChildren ? '⌄' : '›'}</button>}
                  <button type="button" className="desktop-nav-item" aria-current={active && view === 'projects' && activePage !== 'simulation' && !(shownItem && categoryOf[shownItem.kind]) ? 'page' : undefined}
                    disabled={busy || !item.available} title={item.supportId ? '技术支持 · ' + item.path : item.project?.path || item.path}
                    style={item.supportId ? { paddingInlineStart: 24 } : undefined}
                    onClick={() => { setHideChildren(false); selectWorkspace(item) }}
                    onContextMenu={event => { event.preventDefault(); setRowMenu({ workspace: item, x: event.clientX, y: event.clientY }) }}>
                    {item.supportId ? <SupportIcon /> : <IconWorkspaceTreeOutlineRegular size={16} />}<span className="desktop-tree-label">{label}</span>{!item.available && <small>不可用</small>}
                  </button>
                  <button type="button" className="desktop-icon-button desktop-nav-more" aria-label={label + ' 更多操作'}
                    aria-haspopup="menu" aria-expanded={rowMenu?.workspace.id === item.id} disabled={busy}
                    onClick={event => {
                      const box = event.currentTarget.getBoundingClientRect()
                      setRowMenu({ workspace: item, x: box.right, y: box.bottom })
                    }}><IconEllipsisOutlineRegular size={16} /></button>
                </div>
                {active && !hideChildren && hub && !item.supportId && <ul className="desktop-tree-children" aria-label={label + ' 的工程'}>
                  {category(item, 'HMI', tree.hmi)}
                  {category(item, 'PLC', tree.plc, undefined, tree.logic)}
                  {category(item, '仿真', tree.stations, { title: '查看工站流程，联合运行', open: openLine,
                    current: view === 'projects' && activePage === 'simulation' })}
                  {tree.nodes.map(child => <li key={child.kind + child.id} className="desktop-tree-item">
                    {nested && <span className="desktop-tree-gap" />}{treeEntry(item, child)}
                  </li>)}
                  {collected(item, '计算工具', 'PID 调参、凸轮曲线、时序图和运动规划', tree.tools)}
                  {!hub.inventory.items.length && <li className="desktop-tree-note">{hub.inventory.loading ? '正在读取…' : '暂无工程'}</li>}
                </ul>}
              </li>
            })}</ul>}
          </li>
        })}
      </ul>
      {hidden && !hub.tree.groups.length && <p className="desktop-workspace-empty">点「+」添加工作区或恢复本机工作区</p>}
      {!!term && !visible.some(item => !hidden || item.id !== 'local') && !hub?.tree.groups.some(g => g.name.toLowerCase().includes(term)) && <p className="desktop-workspace-empty">没有匹配的工作区</p>}
    </nav>}
    <nav className="desktop-tools" aria-label="功能">
      {!collapsed && <div className="desktop-nav-heading">工程工具</div>}
      <ul>{modules.map(([id, label, Icon]) => <li key={id}>
        <Tooltip label={label} disabled={!collapsed} portal delayMs={350}>
          <button type="button" className="desktop-nav-item" aria-label={label} aria-current={view === id ? 'page' : undefined}
            onClick={() => selectModule(id)}><Icon size={16} /><span>{label}</span></button>
        </Tooltip>
      </li>)}</ul>
    </nav>
    <div className="desktop-sidebar-foot">
      <Tooltip label="设置" disabled={!collapsed} portal delayMs={350}>
        <button type="button" className="desktop-nav-item" aria-label="设置" aria-current={view === 'settings' ? 'page' : undefined}
          onClick={settings}><IconSettingsOutlineRegular size={16} /><span>设置</span></button>
      </Tooltip>
    </div>
    {groupMenu && hub && <Menu open portal contextual autoFocus anchor={null} anchorPoint={{ x: groupMenu.x, y: groupMenu.y }}
      onClose={() => setGroupMenu(null)} items={[
        { id: 'open', label: '查看工作区项目' },
        { id: 'detach', label: '移除工作区…' },
      ]} onSelect={action => {
        const { group } = groupMenu
        setGroupMenu(null)
        if (action === 'open') projectPage?.('group', group.id)
        if (action === 'detach') hub.setRemoval({ kind: 'group', group })
      }} />}
    {itemMenu && hub && <Menu open portal contextual autoFocus anchor={null} anchorPoint={{ x: itemMenu.x, y: itemMenu.y }}
      onClose={() => setItemMenu(null)} items={[
        { id: 'open', label: '打开' },
        ...(itemMenu.item.kind === 'plc' && canDeleteItem(itemMenu.item) ? [{ id: 'logic', label: '新建逻辑…' }] : []),
        ...(itemMenu.item.kind === 'sequence' && tree.plc.length > 1 ? [{ id: 'move', label: '归入 PLC 工程', submenu: tree.plc.map(project =>
          ({ id: 'plc:' + project.id, label: project.name, disabled: plcOf(tree.plc, itemMenu.item.plc) === project })) }] : []),
        ...(hasDeliverables(itemMenu.item) ? [{ id: 'deliverables', label: '打开工程文件夹' }] : []),
        ...(canDeleteItem(itemMenu.item) ? [{ type: 'separator' as const, id: 'item-separator' },
          { id: 'delete', label: '删除…', danger: true }] : []),
      ]} onSelect={action => {
        const { row, item } = itemMenu
        setItemMenu(null)
        if (action === 'open') hub.onItem(item)
        if (action === 'logic') addToProject('sequence', row, item.id)
        if (action.startsWith('plc:')) void createSequenceApi(row.id).assign(item.id, action.slice(4))
          .then(hub.inventory.refresh, reason => hub.setError(errorText(reason)))
        if (action === 'deliverables') workspaceAction(action, row, item)
        if (action === 'delete') hub.setRemoval({ kind: 'item', row, item })
      }} />}
    {rowMenu && <Menu open portal contextual autoFocus anchor={null} anchorPoint={{ x: rowMenu.x, y: rowMenu.y }}
      onClose={() => setRowMenu(null)} items={[
        { id: 'open', label: '打开', disabled: !rowMenu.workspace.available },
        { id: 'reveal', label: '在资源管理器中显示', disabled: !rowMenu.workspace.available },
        ...(rowMenu.workspace.supportId ? [] : [
          { id: 'deliverables', label: '打开工程文件夹', disabled: !canAddEngineering(rowMenu.workspace) },
          { id: 'folders', label: '项目资料', disabled: !rowMenu.workspace.available },
          { type: 'separator' as const, id: 'add-separator' },
          { id: 'add', label: '添加工程', disabled: !canAddEngineering(rowMenu.workspace), submenu: addEntries },
        ]),
        ...(rowMenu.workspace.supportId || rowMenu.workspace.id === 'local' ? [] : [
          { id: 'import', label: '从本机导入' + (pendingImports ? ' (' + pendingImports + ')' : '') + '…', disabled: !canAddEngineering(rowMenu.workspace) },
          { id: 'copy', label: '复制项目…', disabled: !canAddEngineering(rowMenu.workspace) },
        ]),
        ...(rowMenu.workspace.id !== 'local' ? [{ type: 'separator' as const, id: 'assign-separator' }, { id: 'assign', label: '调整所属工作区…' }] : []),
        { type: 'separator' as const, id: 'row-separator' },
        { id: 'detach', label: rowMenu.workspace.id === 'local' ? '隐藏本机工作区…' : '移除项目…' },
      ]} onSelect={action => {
        const { workspace } = rowMenu
        setRowMenu(null)
        const local = hub?.tree.groups.find(group => group.id === 'local')
        if (action === 'detach' && workspace.id === 'local') {
          if (local) hub!.setRemoval({ kind: 'group', group: local })
          return
        }
        if (action.startsWith('add:')) addToProject(action.slice(4) as AddKind, workspace)
        else if (action !== 'add') workspaceAction(action as WorkspaceAction, workspace)
      }} />}
  </aside>
}
