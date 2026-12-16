import { TextField } from '../ui-kit/index.tsx'
import { useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconSearchOutlineRegular, MenuSurface } from '../ui-primitives.ts'
import { TextSearchIndex } from '../ui/text-search.ts'
import css from './commandPalette.module.css'
import type { HmiCommand } from './commands.ts'

interface Props {
  renderIcon?: (name?: string) => ReactNode
  open: boolean
  commands: readonly HmiCommand[]
  recent: readonly string[]
  onRun: (id: string) => unknown
  onClose: () => void
  labels: { search: string; recent: string; other: string; empty: string }
}

/**
 * Commands the palette leaves out because they are one click away on screen (canvas dock, view bar,
 * selection toolbar, page and control context menus) or only make sense with a pointer target.
 * They keep their keyboard shortcuts.
 */
const onScreen = [
  /^hmi\.palette$/, /^hmi\.(undo|redo)$/, /^hmi\.(grid|snap)$/, /^hmi\.zoom\./, /^hmi\.pan$/, /^hmi\.nudge\./,
  /^hmi\.arrange\./, /^hmi\.(copy|paste|duplicate|delete)$/, /^hmi\.layer-/, /^hmi\.locate-control$/,
  /^hmi\.open-project$/, /^hmi\.insert$/, /^hmi\.(new|rename|copy|delete)-page$/, /^hmi\.reset-simulation$/,
]
export const inPalette = (command: Pick<HmiCommand, 'id'>): boolean => !onScreen.some(pattern => pattern.test(command.id))

export function CommandPalette(props: Props) {
  return props.open ? <PaletteContent {...props} /> : null
}
function PaletteContent({ commands, recent, onRun, onClose, labels, renderIcon }: Props) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const offered = useMemo(() => commands.filter(inPalette), [commands])
  const index = useMemo(() => new TextSearchIndex(offered, command => ({ fuzzy: [command.title, command.category ?? '', command.id] })), [offered])
  // Per-control insert commands duplicate the dock's insert menu; offer them only to a typed search.
  const matches = index.search(query).filter(command => query.trim() || !command.id.startsWith('hmi.insert.'))
  const groups = new Map<string, HmiCommand[]>()
  const recentRows = query.trim() ? [] : recent.flatMap(id => matches.filter(command => command.id === id)).slice(0, 4)
  if (recentRows.length) groups.set(labels.recent, recentRows)
  for (const command of matches) {
    if (recentRows.includes(command)) continue
    const key = command.category ?? labels.other
    groups.set(key, [...(groups.get(key) ?? []), command])
  }
  const rows = [...groups.values()].flat()
  const selected = Math.min(active, Math.max(0, rows.length - 1))
  const execute = (id: string) => { onClose(); onRun(id) }
  return createPortal(<>
    <div className={css.backdrop} aria-hidden="true" onPointerDown={onClose} />
    <MenuSurface role="dialog" aria-label={labels.search} className={css.surface} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(rows.length ? (selected + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length : 0) }
      if (event.key === 'Enter' && rows[selected]) { event.preventDefault(); execute(rows[selected].id) }
    }}>
      <div className={css.search}>
        <IconSearchOutlineRegular />
        <TextField autoFocus label={labels.search} placeholder={labels.search} value={query} onChange={value => { setQuery(value); setActive(0) }} />
        <kbd className={css.escape}>Esc</kbd>
      </div>
      <div role="listbox" aria-label={labels.search} className={css.list}>
        {[...groups].map(([category, items]) => <div role="group" aria-label={category} key={category}>
          <div className={css.groupTitle}>{category}</div>
          {items.map(command => <button type="button" role="option" aria-selected={rows[selected]?.id === command.id} key={command.id}
            onMouseEnter={() => setActive(rows.indexOf(command))} onClick={() => execute(command.id)} className={css.row}>
            {renderIcon?.(command.icon)}<span>{command.title}</span>
            <span className={css.shortcut}>{command.shortcut?.split('+').map((key, index) => <kbd key={index}>{key}</kbd>)}</span>
          </button>)}
        </div>)}
        {!rows.length && <div className={css.empty}>{labels.empty}</div>}
      </div>
    </MenuSurface>
  </>, document.body)
}
