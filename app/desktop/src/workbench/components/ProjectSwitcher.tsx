import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronDownOutlineRegular, IconSearchOutlineRegular } from '../../ui-primitives.ts'
import { TextField } from '../../ui-kit/index.tsx'
import { TextSearchIndex } from '../../ui/text-search.ts'
import type { HmiWorkspace } from '../api/hmiApi.ts'
import type { HomeProject } from './ProjectHome.tsx'
import { hmiText } from '../locale.ts'
import css from './ProjectSwitcher.module.css'

const t = hmiText.switcher

export interface ProjectSwitcherProps {
  readonly workspace: HmiWorkspace
  /** Every registered workspace; when absent only the current one is offered. */
  readonly workspaces?: readonly HmiWorkspace[] | undefined
  readonly projectId: string
  readonly projectName: string
  /** Projects of the current workspace, already loaded by the workbench. */
  readonly projects: readonly HomeProject[]
  loadProjects(workspaceId: string): Promise<readonly HomeProject[]>
  open(workspace: HmiWorkspace, projectId: string): void
  home(): void
  create?(): void
  importProject(): void
}

/**
 * The workspace is a direct route home. The project opens the picker.
 */
export function ProjectSwitcher(props: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <nav className={css.breadcrumb} aria-label="工程路径">
      <button type="button" className={css.crumbWorkspace} title={`返回「${props.workspace.name}」工程主页`} onClick={props.home}>
        {props.workspace.name}
      </button>
      <span className={css.crumbSeparator} aria-hidden="true">/</span>
      <button ref={trigger} type="button" className={css.trigger} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`${t.open}：${props.workspace.name} / ${props.projectName}`} onClick={() => setOpen(value => !value)}>
        <strong data-current-project-name title={props.projectName}>{props.projectName}</strong>
        <IconChevronDownOutlineRegular size={14} />
      </button>
    </nav>
    {open && <SwitcherPanel {...props} anchor={trigger.current} close={() => { setOpen(false); trigger.current?.focus() }} />}
  </>
}

function SwitcherPanel({ workspace, workspaces, projectId, projects, loadProjects, open, home, create, importProject, anchor, close }:
  ProjectSwitcherProps & { anchor: HTMLElement | null; close(): void }) {
  const list = workspaces?.length ? workspaces : [workspace]
  const [browsing, setBrowsing] = useState(workspace.id)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [loaded, setLoaded] = useState<Record<string, readonly HomeProject[] | 'loading' | Error>>({})
  const [position, setPosition] = useState({ top: 48, left: 12 })
  useLayoutEffect(() => {
    const box = anchor?.getBoundingClientRect()
    if (box) setPosition({ top: box.bottom + 6, left: Math.max(8, Math.min(box.left, window.innerWidth - 640)) })
  }, [anchor])
  useEffect(() => {
    if (browsing === workspace.id || loaded[browsing]) return
    setLoaded(value => ({ ...value, [browsing]: 'loading' }))
    loadProjects(browsing).then(rows => setLoaded(value => ({ ...value, [browsing]: rows })))
      .catch(reason => setLoaded(value => ({ ...value, [browsing]: reason instanceof Error ? reason : new Error(String(reason)) })))
  }, [browsing, workspace.id, loaded, loadProjects])
  const target = list.find(item => item.id === browsing) ?? workspace
  const source = browsing === workspace.id ? projects : loaded[browsing]
  const rows = useMemo(() => Array.isArray(source)
    ? new TextSearchIndex(source as HomeProject[], row => ({ fuzzy: [row.name, row.platform] })).search(query)
    : [], [source, query])
  const selected = Math.min(active, Math.max(0, rows.length - 1))
  const choose = (row: HomeProject) => {
    close()
    if (row.id !== projectId || target.id !== workspace.id) open(target, row.id)
  }
  const act = (run: () => void) => { close(); run() }

  return createPortal(<>
    <div className={css.backdrop} onPointerDown={close} aria-hidden="true" />
    <div role="dialog" aria-label={t.open} className={css.panel} style={position}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setActive(rows.length ? (selected + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length : 0)
        }
        if (event.key === 'Enter' && rows[selected] && (event.target as HTMLElement).tagName === 'INPUT') {
          event.preventDefault(); choose(rows[selected])
        }
      }}>
      <nav className={css.workspaces} aria-label={t.workspaces}>
        <h3>{t.workspaces}</h3>
        <ul>{list.map(item => <li key={item.id}>
          <button type="button" aria-current={item.id === browsing ? 'true' : undefined} disabled={!item.available}
            title={item.path || item.name} onClick={() => { setBrowsing(item.id); setActive(0) }}>
            <span>{item.name}</span>
            {item.id === workspace.id ? <small>{t.current}</small> : !item.available && <small>{t.unavailable}</small>}
          </button>
        </li>)}</ul>
        <button type="button" className={css.homeLink} onClick={() => act(home)}>{t.home}</button>
      </nav>
      <section className={css.projects} aria-label={t.projects}>
        <div className={css.search}>
          <IconSearchOutlineRegular size={14} />
          <TextField autoFocus label={t.search} placeholder={t.search} value={query}
            onChange={value => { setQuery(value); setActive(0) }} />
        </div>
        <ul role="listbox" aria-label={target.name}>
          {rows.map((row, index) => <li key={row.id} role="presentation">
            <button type="button" role="option" aria-selected={index === selected}
              aria-current={row.id === projectId && target.id === workspace.id ? 'true' : undefined}
              title={target.id === workspace.id ? row.name : t.otherWorkspace}
              onMouseEnter={() => setActive(index)} onClick={() => choose(row)}>
              <span className={css.mark}>{row.platformMark}</span>
              <span className={css.name}>{row.name}</span>
              <span className={css.meta}>{row.platform} · {t.pages(row.pageCount)}</span>
            </button>
          </li>)}
        </ul>
        {source === 'loading' && <p className={css.note}>{t.loading}</p>}
        {source instanceof Error && <p className={css.note} role="alert">{source.message}</p>}
        {Array.isArray(source) && !rows.length && <p className={css.note}>{query.trim() ? t.noMatch : t.empty}</p>}
        {target.id === workspace.id && <footer className={css.footer}>
          {create && <button type="button" onClick={() => act(create)}>＋ {t.create}</button>}
          <button type="button" onClick={() => act(importProject)}>{t.import}</button>
        </footer>}
      </section>
    </div>
  </>, document.body)
}
