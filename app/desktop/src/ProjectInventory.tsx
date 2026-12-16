import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useState } from 'react'
import { AlertDialog, Dialog, KitButton } from './ui-kit/index.tsx'
import { canDeleteItem, rowLabel, itemTypes, type ItemKind } from './projectTree.ts'
import type { Management, Removal } from './ProjectManagement.tsx'
import { componentName, pathKey, type ProjectRow } from './projectCatalog.ts'
import { ImportLocal, CopyProject } from './ProjectData.tsx'
import styles from './ProjectInventory.module.css'
import { ProjectCategory, SupportIcon } from './SupportProject.tsx'
import { IconFolderCloseRegular, IconTrashOutlineRegular, IconWorkspaceTreeOutlineRegular } from './ui-primitives.ts'

const marks: Record<ItemKind, string> = { hmi: 'HMI', plc: 'PLC', software: 'APP', sim: '3D', design: '装配', pid: 'PID', timing: '时序', sequence: '步序', cam: 'CAM', motion: '运动', script: '</>', docs: 'DOC' }
const kinds = Object.keys(itemTypes) as ItemKind[]
export function KindMark({ kind }: { kind: ItemKind }) {
  return <span aria-hidden="true" className={styles.mark} data-kind={kind}>{marks[kind]}</span>
}

export function AssignProject({ hub, row }: { hub: Management; row: ProjectRow }) {
  const [group, setGroup] = useState(hub.tree.groups.find(g => g.projects.includes(row))?.id ?? 'local')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await hub.tree.assign(row, group)
      hub.setAssigning(undefined)
    } catch (reason) { setError(String(reason)) } finally { setBusy(false) }
  }
  return <Dialog open title="调整项目所属工作区" confirmLabel="确认归属" onConfirm={() => void save()}
    onOpenChange={open => { if (!open && !busy) hub.setAssigning(undefined) }}>
    <div className={styles.form}>
      <strong>{rowLabel(row)}</strong><span>{row.project?.path ?? row.path}</span>
      <NativeSelect aria-label="所属工作区" value={group} disabled={busy} onChange={e => setGroup(e.target.value)}>
        {hub.tree.groups.map(g => <option value={g.id} key={g.id}>{g.name}{g.path && ' · ' + g.path}</option>)}
        {hub.tree.localHidden && !hub.tree.groups.some(g => g.id === 'local') && <option value="local">未分组项目</option>}
        <option value="">自动按目录归组</option>
      </NativeSelect>
      <span>仅调整本机列表中的归属。原有文件和 Git 仓库保留在原目录。</span>
      {error && <span role="alert">{error}</span>}
    </div>
  </Dialog>
}

const recycled = '移到当前项目的回收文件夹（.trash）。'
const disposal: Partial<Record<ItemKind, string>> = {
  hmi: '画面工程及其导入副本、导出记录会移到 Windows 回收站。',
  plc: '工程和它的点表会' + recycled,
  sim: '仿真配置、3D 场景和最近的报告会' + recycled + '步序会保留。',
  design: '装配会' + recycled + 'GLB 模型文件会保留。',
  sequence: '步序会' + recycled + '使用它的仿真需要重新选择步序。',
}

export function RemoveRegistration({ target, cancel, confirm }: { target: Removal; cancel(): void; confirm(): void }) {
  if (target.kind === 'item') {
    const { item, row } = target
    return <AlertDialog open title={'删除“' + item.name + '”？'} confirmLabel="删除" cancelLabel="取消"
      onOpenChange={open => { if (!open) cancel() }} onConfirm={confirm}>
      <div className={styles.form}>
        <span>{itemTypes[item.kind]} · {rowLabel(row)}</span>
        <span>{disposal[item.kind] ?? itemTypes[item.kind] + '会' + recycled}</span>
      </div>
    </AlertDialog>
  }
  const group = target.kind === 'group'
  const local = group && target.group.id === 'local'
  const label = group ? target.group.name : rowLabel(target.row)
  const path = group ? target.group.path : target.row.project?.path ?? target.row.path
  return <Dialog open title={group ? '移除工作区' : '移除项目'} confirmLabel="确认移除" cancelLabel="取消"
    onOpenChange={open => { if (!open) cancel() }} onConfirm={confirm}>
    <div className={styles.form}>
      <strong>{label}</strong>
      {path && <span>{path}</span>}
      {local ? <span>从工作台隐藏本机工作区和内置的本机项目。其他项目仍可在所属工作区或「未分组项目」中打开。可从工作区旁的加号选择「恢复本机工作区」。</span>
        : group ? <span>仅移除工作区分组。项目仍在列表中，将按所在目录重新归组。可从「打开工作区文件夹」重新添加。</span>
        : <span>仅从本机工作台移除项目登记。可从「{target.row.supportId ? '登记已有项目 → 技术支持' : target.row.project ? '登记已有项目' : '打开 HMI 项目文件夹'}」重新添加。</span>}
      <span>磁盘上的文件夹、工程和资料全部保留。</span>
    </div>
  </Dialog>
}

export function GroupProjects({ hub }: { hub: Management }) {
  const group = hub.tree.selected
  const empty = hub.tree.localHidden && !hub.tree.groups.length
  return <section className={styles.group} aria-label="工作区项目">
    <header className={styles.groupHeader}>
      <span className={styles.folder}><IconFolderCloseRegular size={22} /></span>
      <div>
        <h2>{group.name}</h2>
        <p>{group.path || (empty ? '尚未打开工作区' : group.id === 'local' && !hub.tree.localHidden ? '本机存储与已登记的项目' : '尚未指定工作区的项目')}</p>
      </div>
      <small>{group.projects.length} 个项目</small>
    </header>
    {group.projects.length ? <ul className={styles.projects}>
      {group.projects.map(row => {
        const kind = row.supportId ? '技术支持' : row.project?.config?.components?.map(componentName).join(' · ') || '自动化工程'
        const path = row.id === 'local' ? '内置存储' : row.project?.path ?? row.path
        const parent = group.path.replace(/[\\/]+$/, '')
        const location = parent && pathKey(path).startsWith(pathKey(parent) + '\\') ? '.\\' + path.slice(parent.length + 1) : path
        return <li key={row.id}>
          <button className={styles.projectCard} data-support={!!row.supportId || undefined}
            onClick={() => hub.onSelect(row, 'overview')} disabled={!row.available || hub.busy}>
            <span className={styles.category}>
              {row.supportId ? <SupportIcon /> : <IconWorkspaceTreeOutlineRegular size={16} />}
              {kind}
            </span>
            <strong>{rowLabel(row)}</strong>
            <span className={styles.directory} title={path}>{location}</span>
            <span className={styles.open}>{row.available ? '打开项目' : '目录不可用'}{row.available && <span aria-hidden="true">›</span>}</span>
          </button>
          {row.id !== 'local' && <KitButton className={'desktop-button ' + styles.cardRemove} aria-label={'移除项目 ' + rowLabel(row)}
            disabled={hub.busy} onClick={() => hub.setRemoval({ kind: 'project', row })}>移除</KitButton>}
        </li>
      })}
    </ul> : <div className={styles.groupEmpty}>
      <IconFolderCloseRegular size={32} />
      <strong>{empty ? '添加工作区' : '这个工作区还没有项目'}</strong>
      <p>{empty ? '从左侧「＋」添加工作区或恢复本机工作区。' : '从左侧「＋」新建项目或登记已有项目。'}</p>
    </div>}
  </section>
}

export function ProjectInventory({ hub }: { hub: Management }) {
  const inventory = hub.inventory
  const [picker, setPicker] = useState<'import' | 'copy'>()
  const target = !hub.projectOnly && hub.row?.available && hub.row.id !== 'local' ? hub.row : undefined
  const [filter, setFilter] = useState<ItemKind>()
  if (!inventory) return null
  const items = inventory.items
  const matches = items.filter(item => !filter || item.kind === filter)
  return <div className={styles.box}>
    <div className={styles.top}>
      <strong>工程清单</strong>
      <small>{inventory.loading ? '读取中…' : items.length + ' 项'}</small>
      {target && <>
        <KitButton className="desktop-button" disabled={inventory.loading || hub.busy} onClick={() => setPicker('import')}>
          从本机导入{inventory.pending?.length ? ' (' + inventory.pending.length + ')' : ''}
        </KitButton>
        <KitButton className="desktop-button" disabled={inventory.loading || hub.busy} onClick={() => setPicker('copy')}>复制项目</KitButton>
      </>}
      {hub.row && hub.row.id !== 'local' && <KitButton className="desktop-button" disabled={hub.busy}
        onClick={() => hub.setRemoval({ kind: 'project', row: hub.row! })}>移除项目</KitButton>}
    </div>
    <div className={styles.filters} role="group" aria-label="按工程类型筛选">
      <button aria-pressed={!filter} onClick={() => setFilter(undefined)}>全部</button>
      {kinds.filter(k => items.some(item => item.kind === k) || filter === k).map(k => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
        {itemTypes[k]} <span>{items.filter(item => item.kind === k).length}</span>
      </button>)}
    </div>
    {inventory.errors.map((error, i) => <p role="alert" key={i}>{error}</p>)}
    {!inventory.loading && !matches.length && <p className={styles.note}>暂无{filter ? itemTypes[filter] : '工程'}，可从左侧「＋ → 新建项目」选择工程类型。{target && !!inventory.pending?.length && '旧版关联的仿真可从本机导入。'}</p>}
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
    {target && picker === 'import' && <ImportLocal key={target.id} hub={hub} row={target} close={() => setPicker(undefined)} />}
    {target && picker === 'copy' && <CopyProject key={target.id} hub={hub} row={target} close={() => setPicker(undefined)} />}
  </div>
}

export function CreateChoices({ hub, support, choose, engineering, onEngineering }: {
  hub: Management; support: boolean; choose(value: boolean): void; engineering: boolean; onEngineering(): void
}) {
  const group = hub.tree.selected
  const row = hub.row
  return <div className={styles.create}>
    <div className={styles.top}>
      <ProjectCategory selected={support} choose={choose} engineering={engineering} onEngineering={onEngineering} disabled={hub.busy || hub.draftOpen} />
      <label className={styles.workspace}>
        <span>所属工作区</span>
        <NativeSelect aria-label="新项目所属工作区" title={group.path || group.name} disabled={hub.busy || hub.draftOpen}
          value={group.id} onChange={e => hub.tree.select(e.target.value)}>
          {!hub.tree.groups.length && <option value="local">不指定工作区</option>}
          {hub.tree.groups.map(g => <option key={g.id} value={g.id} title={g.path || g.name}>{g.name}</option>)}
        </NativeSelect>
      </label>
    </div>
    {!engineering && !support && row && !hub.tree.browsing && hub.tree.owner.id === group.id && !hub.projectOnly && <div className={styles.actions}>
      <strong>添加到「{rowLabel(row)}」</strong>
      {(['hmi', 'plc'] as const).map(kind => <button key={kind} disabled={hub.busy || hub.draftOpen} onClick={() => hub.create(kind)}>
        <KindMark kind={kind} />{kind === 'hmi' ? '触摸屏工程' : itemTypes[kind]}
      </button>)}
      <button disabled={hub.busy || hub.draftOpen} onClick={() => hub.create('import')}>导入原厂画面</button>
    </div>}
  </div>
}
