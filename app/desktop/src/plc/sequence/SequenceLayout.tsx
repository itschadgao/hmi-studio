import { useEffect, useRef, useState } from 'react'
import type { ProgramFormat } from './SequenceCode.tsx'
import styles from './Sequence.module.css'

const key = 'hmi-studio:sequence-editor-layout'
export const MIN_INSPECTOR_WIDTH = 320
const MAX_INSPECTOR_WIDTH = 560
const clamp = (width: number) => Math.min(MAX_INSPECTOR_WIDTH, Math.max(MIN_INSPECTOR_WIDTH, width))
export type SequenceView = 'map' | 'rules' | 'chart'
type Preferences = { listShown: boolean; inspectorWidth: number; inheritActions: boolean; programShown: boolean; format: ProgramFormat }
const defaults: Preferences = { listShown: true, inspectorWidth: MIN_INSPECTOR_WIDTH, inheritActions: true, programShown: false, format: 'siemens_scl' }

export function useSequenceLayout() {
  const [layout, setLayout] = useState<Preferences>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Preferences> | null
      return {
        listShown: typeof value?.listShown === 'boolean' ? value.listShown : defaults.listShown,
        inspectorWidth: typeof value?.inspectorWidth === 'number' ? clamp(value.inspectorWidth) : defaults.inspectorWidth,
        inheritActions: typeof value?.inheritActions === 'boolean' ? value.inheritActions : defaults.inheritActions,
        programShown: value?.programShown === true,
        format: value?.format === 'codesys_st' ? 'codesys_st' : defaults.format,
      }
    } catch { return defaults }
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(layout)) } catch { /* Storage can be unavailable. */ }
  }, [layout])
  return { ...layout,
    toggleList: () => setLayout(current => ({ ...current, listShown: !current.listShown })),
    resize: (width: number) => setLayout(current => current.inspectorWidth === clamp(width) ? current : { ...current, inspectorWidth: clamp(width) }),
    toggleProgram: () => setLayout(current => ({ ...current, programShown: !current.programShown })),
    setFormat: (format: ProgramFormat) => setLayout(current => ({ ...current, format })),
    setInheritance: (inheritActions: boolean) => setLayout(current => ({ ...current, inheritActions })),
  }
}

export function InspectorResize({ width, resize }: { width: number; resize(width: number): void }) {
  const drag = useRef<{ x: number; width: number } | null>(null)
  return <div className={styles.resize} role="separator" tabIndex={0} aria-label="调整属性栏宽度" aria-orientation="vertical"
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
