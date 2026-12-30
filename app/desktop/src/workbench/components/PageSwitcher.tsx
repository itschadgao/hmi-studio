import { useState } from 'react'
import { IconChevronDownOutlineRegular, Menu } from '../../ui-primitives.ts'
import type { Page } from '../domain/model.ts'
import styles from './Workbench.module.css'

/** The open screen and its place among all screens, always visible while the outline pane is hidden. */
export function PageSwitcher({ pages, pageId, open }: {
  readonly pages: readonly Pick<Page, 'id' | 'name'>[]
  readonly pageId: string
  readonly open: (id: string) => void
}) {
  const [shown, setShown] = useState(false)
  const [query, setQuery] = useState('')
  const index = Math.max(0, pages.findIndex(page => page.id === pageId))
  const step = (by: number) => { const next = pages[index + by]; if (next) open(next.id) }
  const wanted = query.trim().toLowerCase()
  const close = () => { setShown(false); setQuery('') }
  return <div className={styles.pageSwitcher} role="group" aria-label="切换画面">
    <button type="button" aria-label="上一个画面" title="上一个画面" disabled={index === 0} onClick={() => step(-1)}>
      <span className={styles.pagePrevious}><IconChevronDownOutlineRegular size={12} /></span>
    </button>
    <Menu portal compact open={shown} onClose={close}
      anchor={<button type="button" className={styles.pageSwitcherName} aria-haspopup="menu" aria-expanded={shown}
        aria-label={`画面 ${pages[index]?.name ?? ''}，第 ${index + 1} 个，共 ${pages.length} 个`} title="选择画面" onClick={() => setShown(value => !value)}>
        <span>{pages[index]?.name}</span><small>{index + 1} / {pages.length}</small><IconChevronDownOutlineRegular size={12} />
      </button>}
      {...(pages.length > 12 ? { search: { label: '搜索画面', value: query, onChange: setQuery, emptyMessage: '没有匹配的画面' } } : {})}
      items={pages.filter(page => page.name.toLowerCase().includes(wanted)).map(page => ({ id: page.id, label: page.name }))}
      onSelect={id => { close(); open(id) }} />
    <button type="button" aria-label="下一个画面" title="下一个画面" disabled={index === pages.length - 1} onClick={() => step(1)}>
      <span className={styles.pageNext}><IconChevronDownOutlineRegular size={12} /></span>
    </button>
  </div>
}
