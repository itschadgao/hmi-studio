import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import { errorText } from './api.ts'

export type VSimTab = 'config' | 'run' | '3d' | 'source' | 'timing' | 'report'
export type SequenceLink = { to: 'sequence'; sequenceId: string; stepId?: string; from?: { vsimId: string; name: string } }
export type VSimLink = { to: 'vsim'; vsimId: string; tab?: VSimTab; external?: boolean } | { to: 'vsim'; createForSequence: string }
  | { to: 'vsim'; newSimulation: true } | { to: 'vsim'; startTab: 'design' }
export type PlcLink = SequenceLink | VSimLink

type LeaveAction = (keepEdits: boolean) => void
type RequestLeave = (next: LeaveAction) => void
type LeaveBlock = () => 'dirty' | 'busy' | undefined
export type RegisterPlcLeave = (request: RequestLeave, blocked: LeaveBlock) => () => void
export type PlcNavigation = { onNavigate?(link: PlcLink): void; registerLeave?: RegisterPlcLeave }

export function usePlcLeave(register: RegisterPlcLeave | undefined, changes: {
  hasDraft(): boolean; saving(): Promise<unknown> | null; save(): Promise<void>; discard?(): void; pauseAutosave?(paused: boolean): void
}) {
  const [next, setNext] = useState<LeaveAction | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const requested = useRef(false)
  const current = useRef(changes)
  current.current = changes
  const requestLeave = useCallback<RequestLeave>(proceed => {
    if (requested.current) return
    requested.current = true
    const decide = () => {
      if (current.current.hasDraft()) {
        current.current.pauseAutosave?.(true)
        setError(''); setNext(() => proceed)
      }
      else { requested.current = false; proceed(true) }
    }
    const writing = current.current.saving()
    if (writing) void writing.then(decide, decide)
    else decide()
  }, [])
  const blocked = useCallback<LeaveBlock>(() => {
    if (current.current.hasDraft()) return 'dirty'
    if (requested.current || current.current.saving()) return 'busy'
  }, [])
  useLayoutEffect(() => register?.(requestLeave, blocked), [register, requestLeave, blocked])

  const close = () => {
    requested.current = false
    current.current.pauseAutosave?.(false)
    setNext(null)
  }
  const saveAndLeave = async () => {
    if (!next || saving) return
    setSaving(true); setError('')
    try { await changes.save() }
    catch (reason) { setError(errorText(reason)); return }
    finally { setSaving(false) }
    close(); next(true)
  }
  const prompt = next && <Dialog open hideActions title="当前修改尚未保存" onOpenChange={open => { if (!open && !saving) close() }}>
    <p>离开前保存修改？</p>
    {error && <p role="alert">{error}</p>}
    <footer>
      <KitButton disabled={saving} onClick={close}>取消</KitButton>
      <KitButton disabled={saving} onClick={() => { changes.discard?.(); close(); next(false) }}>放弃</KitButton>
      <KitButton disabled={saving} onClick={() => void saveAndLeave()}>{saving ? '正在保存…' : '保存'}</KitButton>
    </footer>
  </Dialog>

  return { requestLeave, prompt }
}
