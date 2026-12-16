import { useEffect, useRef, useState } from 'react'
import styles from './Sequence.module.css'

const key = 'hmi-studio:sequence-editor-layout'
export const MIN_INSPECTOR_WIDTH = 320
const MAX_INSPECTOR_WIDTH = 560
const clamp = (width: number) => Math.min(MAX_INSPECTOR_WIDTH, Math.max(MIN_INSPECTOR_WIDTH, width))
export type SequenceView = 'chart' | 'siemens_scl' | 'codesys_st'
const views: SequenceView[] = ['chart', 'siemens_scl', 'codesys_st']
type Preferences = { listShown: boolean; inspectorWidth: number; inheritActions: boolean; view: SequenceView }
const defaults: Preferences = { listShown: true, inspectorWidth: MIN_INSPECTOR_WIDTH, inheritActions: true, view: 'chart' }

export function useSequenceLayout() {
  const [layout, setLayout] = useState<Preferences>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Preferences> | null
      return {
        listShown: typeof value?.listShown === 'boolean' ? value.listShown : defaults.listShown,
        inspectorWidth: typeof value?.inspectorWidth === 'number' ? clamp(value.inspectorWidth) : defaults.inspectorWidth,
        inheritActions: typeof value?.inheritActions === 'boolean' ? value.inheritActions : defaults.inheritActions,
        view: views.find(view => view === value?.view) ?? defaults.view,
      }
    } catch { return defaults }
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(layout)) } catch { /* Storage can be unavailable. */ }
  }, [layout])
  return { ...layout,
    toggleList: () => setLayout(current => ({ ...current, listShown: !current.listShown })),
    resize: (width: number) => setLayout(current => current.inspectorWidth === clamp(width) ? current : { ...current, inspectorWidth: clamp(width) }),
    setView: (view: SequenceView) => setLayout(current => ({ ...current, view })),
    setInheritance: (inheritActions: boolean) => setLayout(current => ({ ...current, inheritActions })),
  }
}

export function InspectorResize({ width, resize }: { width: number; resize(width: number): void }) {
  const drag = useRef<{ x: number; width: number } | null>(null)
  return <div className={styles.resize} role="separator" tabIndex={0} aria-label="调整步序属性栏宽度" aria-orientation="vertical"
    aria-valuemin={MIN_INSPECTOR_WIDTH} aria-valuemax={MAX_INSPECTOR_WIDTH} aria-valuenow={width}
    onPointerDown={event => {
      if (event.button !== 0) return
      drag.current = { x: event.clientX, width }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => { if (drag.current) resize(drag.current.width + drag.current.x - event.clientX) }}
    onLostPointerCapture={() => { drag.current = null }}
    onKeyDown={event => {
      const next = { ArrowLeft: width + 12, ArrowRight: width - 12, Home: MIN_INSPECTOR_WIDTH, End: MAX_INSPECTOR_WIDTH }[event.key]
      if (next === undefined) return
      event.preventDefault()
      resize(next)
    }} />
}
