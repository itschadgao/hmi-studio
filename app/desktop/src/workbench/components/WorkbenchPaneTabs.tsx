import type { KeyboardEvent } from 'react'
import styles from './Workbench.module.css'

interface PaneTab<T extends string> {
  readonly id: T
  readonly label: string
}

export function WorkbenchPaneTabs<T extends string>({ id, label, items, selected, onSelect }: {
  readonly id: string
  readonly label: string
  readonly items: readonly PaneTab<T>[]
  readonly selected: T
  readonly onSelect: (id: T) => void
}) {
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + items.length - 1) % items.length; break
      case 'ArrowRight': next = (index + 1) % items.length; break
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      default: return
    }
    const tab = items[next]
    if (!tab) return
    event.preventDefault()
    onSelect(tab.id)
    document.getElementById(id + '-tab-' + tab.id)?.focus()
  }

  return <div className={styles.paneTabs} role="tablist" aria-label={label}>
    {items.map((tab, index) => <button key={tab.id} id={id + '-tab-' + tab.id} type="button" role="tab"
      aria-selected={selected === tab.id} aria-controls={id + '-panel-' + tab.id} tabIndex={selected === tab.id ? 0 : -1}
      onClick={() => onSelect(tab.id)} onKeyDown={event => navigate(event, index)}>{tab.label}</button>)}
  </div>
}
