import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { ApiError } from '../../workbench/api/hmiApi.ts'
import { errorText } from '../api.ts'
import { CamChart } from '../cam/CamChart.tsx'
import { createCamApi, type CamSummary, type StoredCam } from '../cam/camApi.ts'
import { normalize } from '../cam/engine.ts'
import cam from '../cam/Cam.module.css'
import plc from '../Plc.module.css'
import { useOnReturn } from '../useOnReturn.ts'
import type { CamSnapshot } from './kernel/model.ts'
import styles from './VSim.module.css'

/** The follower has its own coupling, so a snapshot keeps the curve only. */
function curveOf(source: unknown) {
  const { coupling: _coupling, tappets: _tappets, ...curve } = normalize(source)
  return curve
}

export function VSimCamPicker({ workspaceId, snapshot, change, disabled }: {
  workspaceId: string; snapshot: CamSnapshot | null; change(snapshot: CamSnapshot | null): void; disabled: boolean
}) {
  const camApi = useMemo(() => createCamApi(workspaceId), [workspaceId])
  const id = snapshot?.id ?? ''
  const libraryId = id === 'example_flying_saw' ? '' : id
  const [cams, setCams] = useState<CamSummary[]>([])
  const [source, setSource] = useState<{ id: string; profile: StoredCam | null } | null>(null)
  const [readError, setReadError] = useState('')
  const [selectionError, setSelectionError] = useState('')
  const [busy, setBusy] = useState(false)
  const readVersion = useRef(0)
  const selectionVersion = useRef(0)
  const latest = useRef({ change, disabled })
  latest.current = { change, disabled }

  const refresh = useCallback(() => {
    const version = ++readVersion.current
    const library = camApi.list()
    const selected = libraryId ? camApi.get(libraryId).catch(error => {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }) : Promise.resolve(null)
    void Promise.all([library, selected]).then(([result, profile]) => {
      if (version !== readVersion.current) return
      setCams(result.cams)
      setSource({ id: libraryId, profile })
      setReadError('')
    }, error => {
      if (version === readVersion.current) setReadError(errorText(error))
    })
  }, [camApi, libraryId])
  useEffect(() => {
    refresh()
    return () => { readVersion.current++ }
  }, [refresh])
  useEffect(() => () => { selectionVersion.current++ }, [camApi])
  useOnReturn(refresh)

  const options = [{ value: '', label: '请选择凸轮' }, ...cams.filter(item => item.unit === 'mm')
    .map(item => ({ value: item.id, label: item.id === id ? snapshot!.name : item.name }))]
  if (snapshot && !options.some(option => option.value === id)) options.splice(1, 0, { value: id, label: snapshot.name })
  const profile = source?.id === libraryId ? source.profile : undefined
  const missing = !!libraryId && profile === null && !readError
  const updated = !!(snapshot && profile && JSON.stringify(curveOf(profile)) !== JSON.stringify(curveOf(snapshot.profile)))

  async function choose(next: string) {
    const version = ++selectionVersion.current
    setSelectionError('')
    if (!next) { change(null); return }
    setBusy(true)
    try {
      const selected = await camApi.get(next)
      if (version !== selectionVersion.current || latest.current.disabled) return
      if (selected.unit !== 'mm') throw new Error('请选择毫米从轴的凸轮')
      const profile = curveOf(selected)
      readVersion.current++
      setSource({ id: selected.id, profile: selected })
      latest.current.change({ id: selected.id, name: profile.name, profile })
    } catch (error) {
      if (version === selectionVersion.current) setSelectionError(errorText(error))
    } finally {
      if (version === selectionVersion.current) setBusy(false)
    }
  }

  return <div className={styles.camPicker}>
    <div className={styles.camFields}>
      <label className={cam.field}><span>凸轮曲线</span>
        <Select label="凸轮曲线" value={id} options={options} disabled={disabled || busy}
          onChange={value => { if (value !== id) void choose(value) }} />
      </label>
      {updated && <div className={styles.camStatus}>
        <span className={plc.warn} role="status">凸轮已更新</span>
        <KitButton className={plc.button} disabled={disabled || busy || profile?.unit !== 'mm'} onClick={() => void choose(id)}>重新引用</KitButton>
      </div>}
      {missing && <p className={plc.warn} role="status">当前项目无此曲线 · 使用已保存快照</p>}
      {(selectionError || readError) && <p className={plc.error} role="alert">{selectionError || readError}</p>}
    </div>
    {snapshot && <div className={styles.camPreview}><CamChart profile={snapshot.profile} locked compact /></div>}
  </div>
}
