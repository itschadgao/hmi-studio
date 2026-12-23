import { useCallback, useRef, useState } from 'react'
import type { VSim } from './kernel/model.ts'
import type { StoredVSim } from './vsimApi.ts'

export type EditState = 'saved' | 'dirty' | 'saving' | 'failed' | 'conflict'
const historyLimit = 120
/** Changes this close together, such as typing a name, are undone as one. */
const burst = 700

interface Edits { config: StoredVSim | null; draft: VSim | null; state: EditState; past: VSim[]; future: VSim[] }
const blank: Edits = { config: null, draft: null, state: 'saved', past: [], future: [] }

/** The open station with its unsaved edits and undo history. The page decides when to write it. */
export function useStationEdits() {
  const [value, setValue] = useState<Edits>(blank)
  // Saving and leaving read the newest edits before React has painted them.
  const latest = useRef(value)
  const edited = useRef(0)
  // Edits made while a save is under way wait for it, then count as the next change.
  const touched = (state: EditState): EditState => state === 'saving' || state === 'conflict' ? state : 'dirty'
  const put = useCallback((next: Edits) => { latest.current = next; setValue(next) }, [])

  /** Shows a stored station. A new scene or another version ends the undo history. */
  const load = useCallback((config: StoredVSim | null, keepHistory = false) => {
    edited.current = 0
    put({ ...blank, config, draft: config, ...(keepHistory ? { past: latest.current.past, future: latest.current.future } : {}) })
  }, [put])
  const edit = useCallback((draft: VSim) => {
    const old = latest.current
    if (!old.draft || draft === old.draft) return
    const now = Date.now()
    const past = now - edited.current < burst && old.past.length ? old.past : [...old.past.slice(1 - historyLimit), old.draft]
    edited.current = now
    put({ ...old, draft, past, future: [], state: touched(old.state) })
  }, [put])
  /** `data` was written. Edits made during the request stay open. */
  const saved = useCallback((data: VSim, config: StoredVSim) => {
    const old = latest.current
    if (old.config?.id !== config.id) return
    const current = old.draft === data
    put({ ...old, config, draft: current ? config : old.draft, state: current ? 'saved' : 'dirty' })
  }, [put])
  const travel = useCallback((from: 'past' | 'future', to: 'past' | 'future') => {
    const old = latest.current, target = old[from].at(-1)
    if (!old.draft || !old.config || !target) return
    edited.current = 0
    put({ ...old, draft: { ...target, scene: { ...target.scene, ...(old.draft.scene.camera ? { camera: old.draft.scene.camera } : {}) } },
      [from]: old[from].slice(0, -1), [to]: [...old[to], old.draft], state: touched(old.state) })
  }, [put])
  const undo = useCallback(() => travel('past', 'future'), [travel])
  const redo = useCallback(() => travel('future', 'past'), [travel])
  const discard = useCallback(() => load(latest.current.config), [load])
  /** Continues from a version another program wrote, with the open edits on top. */
  const rebase = useCallback((config: StoredVSim) => put({ ...latest.current, config, state: 'dirty' }), [put])
  const setState = useCallback((state: EditState) => put({ ...latest.current, state }), [put])

  return { config: value.config, draft: value.draft, state: value.state, dirty: value.draft !== value.config,
    canUndo: value.past.length > 0, canRedo: value.future.length > 0,
    current: useCallback(() => latest.current.draft, []), stored: useCallback(() => latest.current.config, []),
    load, edit, saved, undo, redo, discard, rebase, setState }
}
