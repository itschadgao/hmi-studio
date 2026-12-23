import { useEffect, useState } from 'react'
import { TextField } from '../../ui-kit/index.tsx'
import cam from '../cam/Cam.module.css'
import styles from './Sequence.module.css'

/** Inputs of the inspector that write once, on Enter or when they lose the focus. */
export function TextCommit({ label, value, onCommit, disabled, maxLength, placeholder, mono, hidden }: {
  label: string; value: string; onCommit(value: string): void; disabled?: boolean; maxLength: number; placeholder?: string; mono?: boolean; hidden?: boolean
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => { if (text !== value) onCommit(text) }
  return <label className={`${cam.field} ${mono ? styles.mono : ''}`}>{!hidden && <span>{label}</span>}
    <TextField label={label} value={text} maxLength={maxLength} disabled={!!disabled} onChange={setText} onBlur={commit}
      {...(placeholder ? { placeholder } : {})}
      onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(value) }} /></label>
}

export function NumberCommit({ label, value, onCommit, disabled, unit, min, max }: {
  label: string; value: number; onCommit(value: number): void; disabled?: boolean; unit?: string; min: number; max: number
}) {
  const shown = String(value)
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const parsed = Number(text.trim())
    if (text.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) { if (parsed !== value) onCommit(parsed) } else setText(shown)
  }
  return <label className={cam.field}><span>{label}</span>
    <span className={cam.fieldInput}>
      <TextField label={label} value={text} onChange={setText} disabled={!!disabled} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(shown) }} />
      {unit && <small>{unit}</small>}
    </span></label>
}
