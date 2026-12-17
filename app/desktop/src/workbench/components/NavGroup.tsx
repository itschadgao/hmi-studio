import { useEffect, useState, type ReactNode } from 'react'
import { IconChevronRightOutlineRegular } from '../../ui-primitives.ts'

export type NavGroupId = 'hmi' | 'plc' | 'motion' | 'files' | 'team'
type Choices = Partial<Record<NavGroupId, boolean>>

const key = (kind: string) => 'hmi-studio:nav-groups:' + kind
const owner: Record<string, NavGroupId> = {
  simulation: 'motion', folders: 'files', analysis: 'files', git: 'files', health: 'files', snapshots: 'files', plc: 'files',
  prompts: 'team', rules: 'team', collaboration: 'team', handoffs: 'team',
}

function readChoices(kind: string): Choices {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(kind)) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Choices : {}
  } catch { return {} }
}

/**
 * Collapsible source-list groups. Relevant groups start open, the engineer's own choice is kept per
 * project kind, and opening a page inside a closed group reveals that group.
 */
export function useNavGroups(kind: string, page: string | null, relevant: Record<NavGroupId, boolean>) {
  const [choices, setChoices] = useState<{ kind: string; value: Choices }>(() => ({ kind, value: readChoices(kind) }))
  const [revealed, reveal] = useState<NavGroupId | undefined>(page ? owner[page] : undefined)
  const current = choices.kind === kind ? choices.value : readChoices(kind)
  useEffect(() => { reveal(page ? owner[page] : undefined) }, [page])
  const isOpen = (id: NavGroupId) => revealed === id || (current[id] ?? relevant[id])
  return {
    isOpen,
    toggle(id: NavGroupId) {
      const value = { ...current, [id]: !isOpen(id) }
      if (revealed === id) reveal(undefined)
      setChoices({ kind, value })
      try { localStorage.setItem(key(kind), JSON.stringify(value)) } catch { /* preference only */ }
    },
  }
}

export function NavGroup({ id, label, groups, children }: {
  id: Exclude<NavGroupId, 'hmi' | 'plc'>; label: string; groups: ReturnType<typeof useNavGroups>; children: ReactNode
}) {
  const open = groups.isOpen(id)
  return <>
    <h3><button type="button" aria-expanded={open} aria-controls={'project-nav-' + id} onClick={() => groups.toggle(id)}>
      <span>{label}</span><IconChevronRightOutlineRegular size={14} aria-hidden="true" />
    </button></h3>
    <ul id={'project-nav-' + id} aria-label={label} hidden={!open}>{children}</ul>
  </>
}
