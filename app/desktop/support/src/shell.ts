import './styles/shell-d15.css'
import { createNativeSelect, replaceSelectOptions } from './nativeSelect'
import { BookOpen, ChartNoAxesColumn, FileText, Folder, Inbox, Info, Plus, Search, Wrench, type IconNode } from './lucide'
import { icon } from './icons'
import { listProjects } from './api'
import type { PackFilter, PackInfoDto, Project } from './types'
import { lineLabel, packSummary } from './packSource'

const views = [
  ['tickets', '支持工单', Inbox],
  ['project', '现场档案', Folder],
  ['library', '知识与速查', BookOpen],
  ['docs', '文档输出', FileText],
  ['analytics', '成果复盘', ChartNoAxesColumn],
] as const
const library = [
  ['library', '手册资料'], ['quick', '故障码与参数'], ['cases', '案例库'],
] as const
/** Pages that search nothing: the product range has no effect there. */
const unscoped = new Set<ViewKey>(['project', 'docs', 'analytics', 'help'])
export type ViewKey = typeof views[number][0] | typeof library[number][0] | 'session' | 'help' | 'intake' | 'device'

interface ShellOptions {
  device: boolean
  onView(view: ViewKey): void
  onFilter(line: PackFilter): Promise<boolean>
  onNewTicket(): void
  onNewProject(): void
  onProject(id: number): void
}

function block(cls: string, text?: string) {
  const el = document.createElement('div')
  el.className = cls
  if (text) el.textContent = text
  return el
}

function button(cls: string, label: string, run: () => void, glyph?: IconNode) {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = cls
  if (glyph) el.append(icon(glyph, 16))
  el.append(label)
  el.addEventListener('click', run)
  return el
}

function markCurrent(el: HTMLElement, on: boolean) {
  el.classList.toggle('active', on)
  if (on) el.setAttribute('aria-current', 'page')
  else el.removeAttribute('aria-current')
}

function siteDirectory(options: ShellOptions) {
  let rows: Project[] = []
  let selected: number | undefined
  let revision = 0
  const aside = document.createElement('aside')
  aside.className = 'site-directory'
  const add = button('btn nav-add', '新建现场档案', options.onNewProject, Plus)
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = '搜索现场、客户或型号'
  search.setAttribute('aria-label', '搜索现场档案')
  const field = block('support-filter')
  field.append(icon(Search, 15), search)
  const list = block('site-directory-list')
  aside.append(add, field, list)
  const empty = block('site-start')
  const title = document.createElement('h2')
  title.textContent = '还没有现场档案'
  empty.append(icon(Folder, 30), title, block('', '建档后，可在同一处查看设备、工单和现场备注。'),
    button('btn btn-primary', '新建现场档案', options.onNewProject, Plus))

  function render() {
    const term = search.value.trim().toLowerCase()
    list.replaceChildren()
    for (const site of rows) {
      if (term && ![site.name, site.site, site.model].some(value => value?.toLowerCase().includes(term))) continue
      const item = button('site-row', '', () => options.onProject(site.id))
      const name = block('site-name', site.name)
      const details = [site.site, site.model, site.session_count + ' 个会话'].filter(Boolean).join(' · ')
      item.append(name, block('site-meta', details))
      item.title = site.name + ' · ' + details
      markCurrent(item, site.id === selected)
      list.append(item)
    }
    if (!list.childElementCount) list.append(block('ticket-queue-note', '没有匹配的现场'))
  }
  search.addEventListener('input', render)
  async function refresh() {
    const request = ++revision
    try {
      const current = await listProjects()
      if (request !== revision) return
      rows = current
      if (!rows.some(site => site.id === selected)) selected = rows[0]?.id
      empty.hidden = !!rows.length
      aside.hidden = !rows.length
      render()
    } catch (reason) {
      if (request !== revision) return
      list.replaceChildren(block('ticket-queue-note', '读取现场失败，请重新打开现场档案。'))
      console.error(reason)
    }
  }
  return {
    aside, empty, refresh,
    async select(id?: number) {
      await refresh()
      if (id !== undefined && rows.some(site => site.id === id)) {
        selected = id
      }
      render()
      return selected
    },
  }
}

export function initShell(root: HTMLElement, opts: ShellOptions) {
  const layout = block('platform-layout')
  const bar = document.createElement('nav')
  bar.className = 'support-tabs'
  bar.setAttribute('aria-label', '技术支持导航')
  const primary = block('support-pages')
  const items = opts.device ? [['device', '设备排查', Wrench] as const, ...views] : views
  const tabs = new Map<ViewKey, HTMLButtonElement>()
  for (const [view, label, glyph] of items) {
    const tab = button('support-tab', label, () => opts.onView(view), glyph)
    tab.dataset.navView = view
    tabs.set(view, tab)
    primary.append(tab)
  }
  const count = block('support-count')
  count.hidden = true
  tabs.get('tickets')!.append(count)
  const help = button('support-guide', '', () => opts.onView('help'), Info)
  help.title = '使用指南与快捷键（F1）'
  help.setAttribute('aria-label', '使用指南')
  const newTicket = button('btn btn-primary nav-new-ticket', '受理新工单', opts.onNewTicket, Plus)
  newTicket.title = '受理新工单（Ctrl+N）'
  const demo = block('support-demo', '仅供演示')
  demo.hidden = true
  const scope = createNativeSelect('support-scope select')
  scope.setAttribute('aria-label', '检索产品线')
  scope.hidden = true
  let previous: PackFilter = 'all'
  scope.addEventListener('change', async () => {
    const selection = scope.value as PackFilter
    scope.disabled = true
    try {
      if (!await opts.onFilter(selection)) scope.value = previous
    } finally {
      scope.disabled = false
    }
  })
  bar.append(primary, demo, scope, help, newTicket)
  const content = document.createElement('main')
  content.className = 'content-area'
  const libraryBar = document.createElement('nav')
  libraryBar.className = 'knowledge-bar'
  libraryBar.setAttribute('aria-label', '知识与速查')
  const libraryTabs = new Map<ViewKey, HTMLButtonElement>()
  for (const [view, label] of library) {
    const tab = button('knowledge-tab', label, () => opts.onView(view))
    libraryTabs.set(view, tab)
    libraryBar.append(tab)
  }
  const wrapper = block('views-wrapper')
  const containers = new Map<ViewKey, HTMLElement>()
  const sites = siteDirectory(opts)
  const all: ViewKey[] = [...tabs.keys(), 'intake', 'session', 'quick', 'cases', 'help']
  for (const key of all) {
    const panel = block('view-container d15-view')
    panel.dataset.view = key
    panel.hidden = true
    if (key === 'project') panel.append(sites.aside, sites.empty)
    containers.set(key, panel)
    wrapper.append(panel)
  }
  content.append(libraryBar, wrapper)
  layout.append(bar, content)
  root.replaceChildren(layout)

  let current: ViewKey = 'tickets'
  function setView(view: ViewKey) {
    const section = libraryTabs.has(view) ? 'library' : view === 'session' || view === 'intake' ? 'tickets' : view
    for (const [key, el] of tabs) markCurrent(el, key === section)
    for (const [key, el] of libraryTabs) markCurrent(el, key === view)
    for (const [key, panel] of containers) panel.hidden = key !== view
    markCurrent(help, view === 'help')
    libraryBar.hidden = !libraryTabs.has(view)
    current = view
    scope.hidden = scope.options.length < 3 || unscoped.has(view)
    // Pages with their own intake action, and pages about finished work, leave the bar to navigation.
    newTicket.hidden = view === 'intake' || view === 'device' || unscoped.has(view)
    const tab = tabs.get(section)
    if (tab && primary.scrollWidth > primary.clientWidth) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  setView('tickets')
  return {
    setView, sites,
    container: (key: ViewKey) => containers.get(key)!,
    setPending(value: number) {
      count.hidden = !value
      count.textContent = String(value)
      count.setAttribute('aria-label', value + ' 个待反馈')
      tabs.get('tickets')!.title = '支持工单 · ' + value + ' 个待反馈'
    },
    setDraft(value: boolean) {
      newTicket.lastChild!.textContent = value ? '继续受理' : '受理新工单'
    },
    updatePackStatus(pack: PackInfoDto | null) {
      demo.hidden = !pack?.demo
      const members = pack?.members ?? []
      scope.hidden = members.length < 2 || unscoped.has(current)
      previous = pack?.filter ?? 'all'
      replaceSelectOptions(scope, new Option('全部产品（' + members.length + '）', 'all'),
        ...members.map(member => new Option(lineLabel(member.line), member.line)))
      scope.value = previous
      scope.title = pack ? '检索范围 · ' + packSummary(pack) : ''
    },
  }
}
