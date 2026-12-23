import { useEffect, useState, type ReactNode } from 'react'
import { useWorkspaceId } from '../../../WorkbenchContext.tsx'
import { KitButton } from '../../../ui-kit/index.tsx'
import { errorText } from '../../api.ts'
import plc from '../../Plc.module.css'
import { listDesigns, type DesignRow } from '../assembly/files.ts'
import styles from './Scene.module.css'

/** Where a simulation gets its scene: an assembly of this project, a new assembly, or a GLB file. */
export function ScenePicker({ disabled, current, usedBy, use, create, children }: {
  disabled: boolean; current?: string | undefined
  /** Other stations that show a design. It is copied instead of shared. */
  usedBy?: ((id: string) => string) | undefined; use(design: DesignRow): void; create(): void; children: ReactNode
}) {
  const workspaceId = useWorkspaceId()
  const [designs, setDesigns] = useState<DesignRow[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const request = new AbortController()
    void listDesigns(workspaceId, request.signal).then(({ items }) => { if (!request.signal.aborted) setDesigns(items) },
      reason => { if (!request.signal.aborted) { setDesigns([]); setError('3D 场景列表读取失败。' + errorText(reason)) } })
    return () => request.abort()
  }, [workspaceId])
  return <div className={styles.picker}>
    <h4>项目中的 3D 场景</h4>
    {designs === null ? <p role="status">正在读取 3D 场景…</p>
      : error ? <p role="alert">{error}</p>
      : !designs.length ? <p>还没有 3D 场景。可搭建一个，或导入 GLB。</p>
      : <ul aria-label="可用的 3D 场景">{designs.map((row, index) => <li key={row.id}>
        <span><strong>{row.name}</strong><small>{row.count} 个部件{row.id === current ? ' · 当前场景' : usedBy?.(row.id) ? ` · 「${usedBy(row.id)}」正在使用，将复制一份` : ''}</small></span>
        <KitButton className={!current && index === 0 ? plc.primary : plc.button} aria-label={'使用场景 ' + row.name}
          disabled={disabled} onClick={() => use(row)}>{row.id === current ? '重新应用' : '使用'}</KitButton>
      </li>)}</ul>}
    <div className={styles.pickerActions}>
      <KitButton className={plc.button} disabled={disabled} onClick={create}>搭建新场景</KitButton>
      {children}
    </div>
  </div>
}
