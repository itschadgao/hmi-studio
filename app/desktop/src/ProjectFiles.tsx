import { useEffect, useState } from 'react'
import { projectCall } from './projectCatalog.ts'
import { KitButton } from './ui-kit/index.tsx'
import { IconFolderCloseRegular } from './ui-primitives.ts'
import styles from './ProjectSections.module.css'

type FileRow = { path: string; name: string; kind: 'directory' | 'file' | 'unavailable'; bytes: number; modified_at: string }
type Directory = { path: string; entries: FileRow[]; places: { label: string; path: string }[]; truncated: boolean }
type Preview = { file: FileRow; text: string; reason: string; encoding: string }

export function ProjectFiles({ project, start = '' }: { project: string; start?: string }) {
  const [folder, setFolder] = useState(start)
  const [directory, setDirectory] = useState<Directory>()
  const [selected, setSelected] = useState<FileRow>()
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    let live = true
    void projectCall<Directory>('BrowseWorkspace', project, folder).then(value => {
      if (live) setDirectory(value)
    }).catch(reason => { if (live) setError(String(reason)) })
    return () => { live = false }
  }, [project, folder])
  useEffect(() => {
    if (!selected) return
    let live = true
    void projectCall<Preview>('PreviewWorkspaceFile', project, selected.path).then(value => {
      if (live) setPreview(value)
    }).catch(reason => { if (live) setError(String(reason)) })
    return () => { live = false }
  }, [project, selected])

  function openFolder(path: string) {
    setQuery(''); setSelected(undefined); setPreview(undefined); setError(''); setFolder(path)
  }
  const rows = directory?.path === folder ? directory.entries.filter(entry =>
    !/^(?:hmi\/secrets|\.git|(?:_?pm)\/tasks\.md)$/i.test(entry.path.replaceAll('\\', '/')) &&
    entry.name.toLowerCase().includes(query.trim().toLowerCase())) : null
  return <div className={styles.files}>
    <nav className={styles.places} aria-label="常用目录">
      {(directory?.places ?? [{ path: '', label: '项目根目录' }]).map(place =>
        <button key={place.path} aria-current={place.path === folder || undefined}
          onClick={() => openFolder(place.path)}>{place.label}</button>)}
    </nav>
    <div className={styles.fileTools}>
      {folder && <KitButton className="desktop-button" onClick={() => openFolder(folder.split('/').slice(0, -1).join('/'))}>上一级</KitButton>}
      <span title={project}>{folder || '项目根目录'}</span>
      <input type="search" aria-label="筛选文件" placeholder="筛选本目录" value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    {error && <p role="alert">{error}</p>}
    <div className={styles.fileGrid}>
      <div className={styles.entries} role="group" aria-label="项目文件">
        {rows?.map(item => <button key={item.path} title={item.name} disabled={item.kind === 'unavailable'}
          aria-current={selected?.path === item.path || undefined}
          onClick={() => {
            if (item.kind === 'directory') openFolder(item.path)
            else { setError(''); setPreview(undefined); setSelected({ ...item }) }
          }}>
          {item.kind === 'directory' ? <IconFolderCloseRegular size={16} /> : <span aria-hidden="true">·</span>}
          <span>{item.name}</span>
        </button>)}
        {!rows?.length && <p className={styles.muted}>{rows ? '没有匹配的文件' : error ? '目录不可读取' : '正在读取…'}</p>}
        {directory?.truncated && <p className={styles.muted}>本目录文件较多，仅显示部分条目。</p>}
      </div>
      <div className={styles.preview}>
        {!selected ? <p className={styles.muted}>选择文件查看内容或定位原件。</p> : <>
          <div className={styles.fileTools}>
            <strong>{selected.name}</strong>
            <KitButton className="desktop-button" onClick={() => void projectCall('LocateWorkspaceFile', project, selected.path)
              .catch(reason => setError(String(reason)))}>定位文件</KitButton>
          </div>
          <p className={styles.muted}>{selected.bytes.toLocaleString()} 字节 · {new Date(selected.modified_at).toLocaleString('zh-CN')} {preview?.encoding}</p>
          <pre>{preview ? preview.reason || preview.text || '空文件' : error ? '' : '正在读取…'}</pre>
        </>}
      </div>
    </div>
  </div>
}
