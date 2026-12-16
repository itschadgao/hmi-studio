import { useEffect } from 'react'
import type { WorkbenchIconSource } from '../icons.ts'

export interface IconView {
  readonly icons: ReadonlyMap<string, WorkbenchIconSource>
  readonly fallback: WorkbenchIconSource
  readonly warnMissing: (name: string) => void
}
export function WorkbenchIcon({ name, view, size = 16 }: { name?: string | undefined; view: IconView; size?: number }) {
  const definition = name ? view.icons.get(name) : undefined
  useEffect(() => { if (name && !definition) view.warnMissing(name) }, [name, definition, view.warnMissing])
  const source = definition ?? view.fallback
  if (!('paths' in source)) { const Icon = source; return <Icon size={size} /> }
  const { viewBox, paths } = source
  return <svg aria-hidden="true" width={size} height={size} viewBox={viewBox} fill="currentColor" fillRule="evenodd">
    {paths.map((d, index) => <path key={index} d={d} />)}
  </svg>
}
