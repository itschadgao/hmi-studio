import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { errorText } from './api.ts'
import { usePlcLicenceState } from './PlcModule.tsx'

export type PlcWorkfileEntry = {
  initialId?: string | undefined
  initialCreate?: boolean | undefined
  onActive?: ((id: string) => void) | undefined
  onInventoryChange?: (() => void) | undefined
}

export function usePlcWorkfiles<T extends { id: string; name: string }>(
  listFiles: () => Promise<T[]>, { initialId, initialCreate, onActive, onInventoryChange }: PlcWorkfileEntry, enabled = true,
) {
  const { locked, checked } = usePlcLicenceState()
  const [items, setItems] = useState<T[] | null>(null)
  const [openId, setSelection] = useState(initialCreate ? '' : initialId ?? '')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const preserveEmpty = useRef(!!initialCreate)
  const lastRequest = useRef(0)
  const names = useRef(new Map<string, string>())
  const creationRequested = useRef(false)
  const reportActive = useEffectEvent((id: string) => onActive?.(id))
  const inventoryCallback = useRef(onInventoryChange)
  inventoryCallback.current = onInventoryChange

  const inventoryChanged = useCallback(() => inventoryCallback.current?.(), [])
  const setOpenId = useCallback((id: string) => {
    preserveEmpty.current = !id
    setSelection(id)
  }, [])
  const refresh = useCallback(async (select?: string) => {
    const request = ++lastRequest.current
    try {
      const list = await listFiles()
      if (request !== lastRequest.current) return
      names.current = new Map(list.map(file => [file.id, file.name]))
      setItems(list)
      if (select !== undefined) setOpenId(select)
      else {
        const fallback = preserveEmpty.current ? '' : list[0]?.id ?? ''
        setSelection(current => list.some(file => file.id === current) ? current : fallback)
      }
    } catch (reason) {
      if (request !== lastRequest.current) return
      setError(errorText(reason))
      setItems([])
    }
  }, [listFiles, setOpenId])

  useEffect(() => {
    if (!enabled) return
    const select = initialCreate ? '' : initialId
    if (select !== undefined) setOpenId(select)
    void refresh(select)
    return () => { ++lastRequest.current }
  }, [enabled, initialId, initialCreate, refresh, setOpenId])

  useEffect(() => {
    if (!initialCreate) creationRequested.current = false
    if (locked) setCreating(false)
    if (!initialCreate || !enabled || !checked || creationRequested.current) return
    creationRequested.current = true
    if (!locked) setCreating(true)
  }, [initialCreate, enabled, checked, locked])

  const activeId = enabled && items !== null ? items.some(file => file.id === openId) ? openId : '' : undefined
  useEffect(() => { if (activeId !== undefined) reportActive(activeId) }, [activeId])

  const updateSummary = useCallback((id: string, changes: Partial<T> & { name: string }) => {
    const previousName = names.current.get(id)
    names.current.set(id, changes.name)
    setItems(list => list?.map(file => file.id === id ? { ...file, ...changes } : file) ?? list)
    if (previousName !== undefined && previousName !== changes.name) inventoryChanged()
  }, [inventoryChanged])

  return { items, openId, setOpenId, creating, setCreating, locked, error, setError, refresh, updateSummary, inventoryChanged }
}
