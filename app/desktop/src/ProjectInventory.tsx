import { useEffect, useState } from 'react'
import { AlertDialog, Dialog, KitButton } from './ui-kit/index.tsx'
import { canDeleteItem, ownScene, rowLabel, itemTypes, unusedScenes, type Item, type ItemKind } from './projectTree.ts'
import type { Management, Removal } from './ProjectManagement.tsx'
import { inspectRemoval, pathKey, projectFolder, projectRemoval, type FolderContents, type FolderRemoval, type ProjectRow } from './projectCatalog.ts'
import { ImportLocal, CopyProject } from './ProjectData.tsx'
import styles from './ProjectInventory.module.css'
import { IconChevronDownOutlineRegular, Menu, IconFolderCloseRegular, IconTrashOutlineRegular } from './ui-primitives.ts'

const marks: Record<ItemKind, string> = { hmi: 'HMI', plc: 'PLC', software: 'APP', sim: '工站', design: '3D', pid: 'PID', timing: '时序', sequence: '逻辑', cam: 'CAM', motion: '运动', script: '</>', docs: 'DOC' }
const kinds = Object.keys(itemTypes) as ItemKind[]
export function KindMark({ kind }: { kind: ItemKind }) {
  return <span aria-hidden="true" className={styles.mark} data-kind={kind}>{marks[kind]}</span>
}

const recycled = '移到当前项目的回收文件夹（.trash）。'
const disposal: Partial<Record<ItemKind, string>> = {
  hmi: '画面工程及其导入副本、导出记录会移到 Windows 回收站。“工程”文件夹里已导出的文件会保留。',
  plc: '工程和它的点表会' + recycled + '“工程”文件夹里已生成的程序、变量表和原厂工程会保留。',
  sim: '工站的设备配置和最近的报告会' + recycled + '关联的 PLC 逻辑会保留。',
  design: '3D 场景会' + recycled + 'GLB 模型文件会保留。',
  sequence: '逻辑会' + recycled + '使用它的工站需要重新关联逻辑。',
}

/** Projects stored in a folder, including a project that is the folder itself. */
export function projectsInside(path: string, rows: readonly ProjectRow[]) {
  const root = pathKey(path)
  return rows.filter(row => row.id !== 'local' && (pathKey(projectFolder(row)) === root || pathKey(projectFolder(row)).startsWith(root + '\\')))
}

export function folderRemoval(target: Removal): FolderRemoval | undefined {
  return target.kind === 'project' && target.row.id !== 'local' ? projectRemoval(target.row) : undefined
}

function sizeText(bytes: number) {
  const units = ['字节', 'KB', 'MB', 'GB', 'TB']
  let value = bytes, unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return (unit ? value.toFixed(value < 10 ? 1 : 0) : value) + ' ' + units[unit]
}

export function RemoveRegistration({ target, rows = [], items = [], cancel, confirm }: {
  target: Removal; rows?: readonly ProjectRow[]
  /** The engineering files of the project, to tell which station shows a scene. */
  items?: readonly Item[]
  cancel(): void
  /** For a project: delete its folder. For a station: delete its scene too. For a scene: take it out of its stations. */
  confirm(linked: boolean): void
}) {
  const [files, setFiles] = useState(false)
  const [withScene, setWithScene] = useState(true)
  const [contents, setContents] = useState<FolderContents>()
  const folder = folderRemoval(target)
  const key = folder && JSON.stringify(folder)
  useEffect(() => {
    if (!key) return
    let live = true
    setContents(undefined)
    inspectRemoval(JSON.parse(key) as FolderRemoval).then(result => { if (live) setContents(result) }, reason => {
      if (live) setContents({ blocked: reason instanceof Error ? reason.message : String(reason), files: 0, bytes: 0, tickets: false, entries: [] })
    })
    return () => { live = false }
  }, [key])
  if (target.kind === 'item') {
    const { item, row } = target
    const scene = item.kind === 'sim' ? ownScene(items, item) : undefined
    const users = item.kind === 'design' ? items.filter(other => other.parts?.design === item.id) : []
    return <AlertDialog open title={'删除“' + item.name + '”？'} confirmLabel="删除" cancelLabel="取消"
      onOpenChange={open => { if (!open) cancel() }} onConfirm={() => confirm(scene ? withScene : !!users.length)}>
      <div className={styles.form}>
        <span>{itemTypes[item.kind]} · {rowLabel(row)}</span>
        <span>{disposal[item.kind] ?? itemTypes[item.kind] + '会' + recycled}</span>
        {users.length > 0 && <strong>工站{users.map(user => '「' + user.name + '」').join('')}正在使用它，删除后工站的 3D 画面变为空白。设备和逻辑不受影响。</strong>}
        {scene && <label className={styles.withScene}><input type="checkbox" checked={withScene} onChange={event => setWithScene(event.target.checked)} />
          <span>同时删除它的 3D 场景「{scene.name}」</span></label>}
        {!scene && item.kind === 'sim' && item.parts?.design && <span>它的 3D 场景还有其他工站使用，会保留。</span>}
      </div>
    </AlertDialog>
  }
  if (target.kind === 'scenes') return <AlertDialog open title={'删除 ' + target.items.length + ' 个未使用的 3D 场景？'} confirmLabel="全部删除" cancelLabel="取消"
    onOpenChange={open => { if (!open) cancel() }} onConfirm={() => confirm(false)}>
    <div className={styles.form}>
      <ul className={styles.sceneNames} aria-label="将删除的 3D 场景">{target.items.map(item => <li key={item.id}>{item.name}</li>)}</ul>
      <span>{disposal.design}</span>
    </div>
  </AlertDialog>
  const { row } = target
  const local = row.id === 'local'
  const path = local ? '' : projectFolder(row)
  // Only this window knows projects registered with project management alone.
  const others = folder ? projectsInside(folder.path, rows).filter(item => item.id !== row.id) : []
  const blocked = others.length ? '目录中还有其他已登记的项目，请先分别移除：' + others.map(rowLabel).join('、') : contents?.blocked
  const deleting = files && !blocked && !!contents
  return <Dialog open title={local ? '隐藏本机项目' : '移除项目'} confirmLabel={deleting ? '删除到回收站' : local ? '隐藏' : '确认移除'} cancelLabel="取消"
    danger={deleting} onOpenChange={open => { if (!open) cancel() }} onConfirm={() => confirm(deleting)}>
    <div className={styles.form}>
      <strong>{rowLabel(row)}</strong>
      {path && <span>{path}</span>}
      {folder && <fieldset className={styles.removal} aria-label="文件处理方式">
        <label><input type="radio" name="removal" checked={!deleting} onChange={() => setFiles(false)} />
          <span><strong>只从列表移除</strong><small>磁盘上的文件夹、工程和资料全部保留，以后可以重新添加。</small></span></label>
        <label><input type="radio" name="removal" checked={deleting} disabled={!contents || !!blocked} onChange={() => setFiles(true)} />
          <span><strong>同时删除文件</strong><small role="status">{blocked ? '不可用：' + blocked
            : contents ? '整个文件夹移到 Windows 回收站，共 ' + contents.files.toLocaleString('zh-CN') + ' 个文件，' + sizeText(contents.bytes) + '。'
              : '正在查看文件夹…'}</small></span></label>
      </fieldset>}
      {deleting && <div className={styles.removed}>
        <span>文件夹内容：{contents.entries.slice(0, 8).join('、') || '空文件夹'}{contents.entries.length > 8 && ' 等 ' + contents.entries.length + ' 项'}</span>
        {contents.tickets && <span>技术支持工单会一起删除，资源包不受影响。需要恢复时，请在回收站还原两个文件夹：项目文件夹，以及同时删除的编号文件夹。</span>}
      </div>}
      {!deleting && (local ? <span>本机项目是内置的，只能隐藏。里面的工程全部保留，可从「＋ → 恢复本机项目」重新显示。</span>
        : <span>仅从列表移除。以后双击项目文件夹里的 .hmistudio 索引文件，或从「＋ → 打开项目索引」选择它，可重新添加。</span>)}
    </div>
  </Dialog>
}

/** Shown while no project is open. */
export function Welcome({ hub }: { hub: Management }) {
  const empty = !hub.rows?.some(row => row.id !== 'local')
  return <section className={styles.group} aria-label="选择项目">
    <div className={styles.groupEmpty}>
      <IconFolderCloseRegular size={32} />
      <strong>{empty ? '还没有项目' : '从左侧选择一个项目'}</strong>
      <p>画面、PLC 和仿真都在项目里做。已有的项目从左侧「＋ → 打开项目索引」加入。</p>
      <KitButton className="desktop-button desktop-primary" disabled={hub.busy} onClick={() => hub.setPage('templates')}>新建项目</KitButton>
    </div>
  </section>
}

/** A page that manages every file of one kind: rename, copy, export. */
export interface ManagePage { id: string; label: string; open(): void }

export function ProjectInventory({ hub, manage = [] }: { hub: Management; manage?: readonly ManagePage[] }) {
  const [menu, setMenu] = useState(false)
  const inventory = hub.inventory
  const target = !hub.projectOnly && hub.row?.available && hub.row.id !== 'local' ? hub.row : undefined
  const picker = target && !inventory?.loading && hub.picker?.row === target.id ? hub.picker.kind : undefined
  const [filter, setFilter] = useState<ItemKind>()
  if (!inventory) return null
  const items = inventory.items
  const unused = unusedScenes(items)
  const matches = items.filter(item => !filter || item.kind === filter)
  return <div className={styles.box}>
    <div className={styles.top}>
      <strong>工程清单</strong>
      <small>{inventory.loading ? '读取中…' : items.length + ' 项'}</small>
      {manage.length > 0 && <Menu open={menu} onClose={() => setMenu(false)} align="end" portal
        anchor={<KitButton className="desktop-button" aria-label="管理工程" aria-haspopup="menu" aria-expanded={menu} disabled={hub.busy}
          onClick={() => setMenu(value => !value)}>管理<IconChevronDownOutlineRegular size={14} /></KitButton>}
        items={manage.map(({ id, label }) => ({ id, label }))}
        onSelect={id => { setMenu(false); manage.find(item => item.id === id)?.open() }} />}
    </div>
    <div className={styles.filters} role="group" aria-label="按工程类型筛选">
      <button aria-pressed={!filter} onClick={() => setFilter(undefined)}>全部</button>
      {kinds.filter(k => items.some(item => item.kind === k) || filter === k).map(k => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
        {itemTypes[k]} <span>{items.filter(item => item.kind === k).length}</span>
      </button>)}
    </div>
    {filter === 'design' && unused.length > 1 && hub.row && <div className={styles.cleanup}>
      <span>{unused.length} 个 3D 场景没有工站使用。</span>
      <KitButton className="desktop-button" disabled={hub.busy}
        onClick={() => hub.setRemoval({ kind: 'scenes', row: hub.row!, items: unused })}>全部删除…</KitButton>
    </div>}
    {inventory.errors.map((error, i) => <p role="alert" key={i}>{error}</p>)}
    {!inventory.loading && !matches.length && <p className={styles.note}>暂无{filter ? itemTypes[filter] : '工程'}。在左侧项目上点右键，选择「添加工程」。{target && !!inventory.pending?.length && '旧版关联的仿真可用同一菜单的「从本机导入」找回。'}</p>}
    <div className={styles.list}>
      {matches.map(item => <div key={item.kind + item.id} className={styles.line}>
        <button className={styles.row} disabled={item.missing || hub.busy} title={item.detail} onClick={() => hub.onItem(item)}>
          <KindMark kind={item.kind} />
          <span><strong>{item.name}</strong><small>{item.detail}</small></span>
          <span className={styles.location}>{item.location}</span>
          <span aria-hidden="true">{item.missing ? '—' : '›'}</span>
        </button>
        {hub.row && canDeleteItem(item) && <KitButton className={'desktop-icon-button ' + styles.lineRemove}
          aria-label={'删除 ' + itemTypes[item.kind] + ' ' + item.name} title="删除…" disabled={hub.busy}
          onClick={() => hub.setRemoval({ kind: 'item', row: hub.row!, item })}><IconTrashOutlineRegular size={16} /></KitButton>}
      </div>)}
    </div>
    {target && picker === 'import' && <ImportLocal key={target.id} hub={hub} row={target} close={() => hub.setPicker(undefined)} />}
    {target && picker === 'copy' && <CopyProject key={target.id} hub={hub} row={target} close={() => hub.setPicker(undefined)} />}
  </div>
}
