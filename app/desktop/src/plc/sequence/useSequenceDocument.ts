import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useProjectApi } from '../../WorkbenchContext.tsx'
import { errorText } from '../api.ts'
import { normalize, type Sequence } from './engine.ts'
import { createSequenceApi, type StoredSequence } from './sequenceApi.ts'
import type { EditSequence } from './sequenceEdits.ts'
import type { InlineDraft, RegisterInline } from './SequenceInlineEditors.tsx'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'
export type SequenceDocument = ReturnType<typeof useSequenceDocument>
const historyLimit = 120

/** The open step sequence with its undo history and autosave. The sequence page and the station page share it. */
export function useSequenceDocument({ locked, paused = false, onError, onSaved }: {
  locked: boolean
  /** Holds the autosave back while the engineer decides about the open edits. */
  paused?: boolean
  onError(text: string): void; onSaved?(saved: StoredSequence): void
}) {
  const sequenceApi = useProjectApi(createSequenceApi)
  const [seq, setSeq] = useState<Sequence | null>(null)
  const [selected, setSelected] = useState('')
  const [save, setSave] = useState<SaveState>('saved')
  const pending = useRef<{ id: string; seq: Sequence } | null>(null)
  const written = useRef<{ id: string; seq: Sequence; updatedAt: string } | null>(null)
  const writing = useRef<Promise<void> | null>(null)
  const inline = useRef<InlineDraft | null>(null)
  const history = useRef<{ past: Sequence[]; future: Sequence[] }>({ past: [], future: [] })
  const surface = useRef<HTMLElement>(null)
  const historyFocus = useRef<{ stepId: string } | null>(null)
  const callbacks = useRef({ onError, onSaved })
  callbacks.current = { onError, onSaved }

  const registerInline: RegisterInline = useCallback(draft => {
    inline.current = draft
    return () => { if (inline.current === draft) inline.current = null }
  }, [])
  const finishInline = useCallback(() => {
    if (!inline.current) return true
    if (!inline.current.save()) return false
    inline.current = null
    return true
  }, [])
  const hasDraft = useCallback(() => !!pending.current || !!inline.current, [])
  const saving = useCallback(() => writing.current, [])

  const flush = useCallback(() => {
    if (writing.current) return writing.current
    const job = pending.current
    if (!job) return Promise.resolve()
    pending.current = null
    setSave('saving')
    const request = sequenceApi.save(job.id, job.seq).then(saved => {
      // Another sequence may have been opened during the request.
      if (written.current?.id === job.id) {
        const value = normalize(saved)
        written.current = { id: job.id, seq: JSON.stringify(value) === JSON.stringify(job.seq) ? job.seq : value, updatedAt: saved.updated_at }
      }
      setSave(pending.current ? 'dirty' : 'saved')
      callbacks.current.onSaved?.(saved)
    }).catch(reason => {
      pending.current ??= job
      setSave('failed')
      throw reason
    }).finally(() => { writing.current = null })
    writing.current = request
    return request
  }, [sequenceApi])
  const saveChanges = useCallback(async () => {
    if (!finishInline()) throw new Error('请先修正步序图上的编辑，或取消本次编辑。')
    while (pending.current || writing.current) await flush()
  }, [finishInline, flush])
  const discard = useCallback(() => {
    inline.current?.cancel()
    inline.current = null
    pending.current = null
    history.current = { past: [], future: [] }
    const previous = written.current?.seq
    if (previous) {
      setSeq(previous)
      setSelected(id => previous.steps.some(step => step.id === id) ? id : previous.initial)
    }
    setSave('saved')
  }, [])

  const clear = useCallback(() => {
    written.current = null
    history.current = { past: [], future: [] }
    setSeq(null)
  }, [])
  /** Shows a stored sequence. A newer version of the open one waits while there are unsaved edits. */
  const load = useCallback((stored: StoredSequence) => {
    const open = written.current
    if (open?.id === stored.id && (open.updatedAt === stored.updated_at || pending.current || writing.current || inline.current)) return
    const value = normalize(stored)
    history.current = { past: [], future: [] }
    written.current = { id: stored.id, seq: value, updatedAt: stored.updated_at }
    setSeq(value)
    setSelected(id => open?.id === stored.id && value.steps.some(step => step.id === id) ? id : value.initial)
    setSave('saved')
  }, [])

  useEffect(() => {
    if (save !== 'dirty' || paused) return
    const timer = window.setTimeout(() => void flush().catch(reason => callbacks.current.onError(errorText(reason))), 600)
    return () => window.clearTimeout(timer)
  }, [seq, save, paused, flush])
  useEffect(() => () => { void flush().catch(() => {}) }, [flush])
  useLayoutEffect(() => {
    const restore = historyFocus.current
    historyFocus.current = null
    const root = surface.current
    if (!restore || !root || root.contains(document.activeElement)) return
    const steps = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-row-key^="step:"]'))
    const target = steps.find(step => step.dataset.rowKey === `step:${restore.stepId}`) ?? steps.find(step => step.hasAttribute('aria-current')) ?? steps[0]
    if (target) target.focus()
    else root.focus()
  }, [seq])

  const currentDraft = () => pending.current?.seq ?? seq
  const queue = (id: string, value: Sequence) => {
    pending.current = { id, seq: value }
    setSeq(value)
    setSelected(step => value.steps.some(row => row.id === step) ? step : value.initial)
    setSave('dirty')
    callbacks.current.onError('')
  }
  const edit: EditSequence = next => {
    const current = currentDraft(), id = written.current?.id
    if (locked || !current || !id) return
    const value = typeof next === 'function' ? next(current) : next
    if (value === current) return
    history.current.past = [...history.current.past.slice(1 - historyLimit), current]
    history.current.future = []
    queue(id, value)
  }
  const travelHistory = (direction: 'undo' | 'redo') => {
    const id = written.current?.id
    if (locked || !id || !finishInline()) return
    const current = currentDraft()
    if (!current) return
    const { past, future } = history.current
    const value = direction === 'undo' ? past.pop() : future.pop()
    if (!value) return
    const active = document.activeElement
    if (active instanceof HTMLElement && surface.current?.contains(active)) {
      const key = active.dataset.rowKey ?? ''
      const source = key.startsWith('transition:') ? current.transitions.find(transition => transition.id === key.slice('transition:'.length))?.from : undefined
      historyFocus.current = { stepId: source ?? selected }
    }
    if (direction === 'undo') future.push(current)
    else past.push(current)
    queue(id, value)
  }
  const historyShortcut = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || (!event.ctrlKey && !event.metaKey)) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]')) return
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return
    event.preventDefault()
    travelHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')
  }

  return { seq, openId: written.current?.id ?? '', selected, setSelected, save, surface, registerInline, finishInline, hasDraft, saving, flush, saveChanges,
    discard, clear, load, currentDraft, edit, travelHistory, historyShortcut,
    canUndo: history.current.past.length > 0, canRedo: history.current.future.length > 0 }
}
