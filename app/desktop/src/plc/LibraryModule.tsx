import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Dialog, KitButton, Select, TextField } from '../ui-kit/index.tsx'
import {
  IconApiOutlineRegular, IconArchiveOutlineRegular, IconBranchOutlineRegular, IconChecklistOutlineRegular, IconCheckCircleOutlineRegular, IconCodeOutlineRegular, IconDataOutlineRegular,
  IconDatabaseOutlineRegular, IconDownloadOutlineRegular, IconEditOutlineRegular, IconFlatListOutlineRegular, IconFolderCloseRegular,
  IconGaugeOutlineRegular, IconGoalOutlineRegular, IconLayersOutlineRegular, IconLinkOutlineRegular, IconPaperclipOutlineRegular,
  IconRefreshOutlineRegular, IconRemoteConnectionOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular,
  IconClockOutlineRegular, IconTrashOutlineRegular, IconUploadOutlineRegular, IconWarningTriangleOutlineRegular,
} from '../ui-primitives.ts'
import { errorText } from './api.ts'
import {
  LIBRARY_ACCEPT, importStatusText, kindText, libraryApi, platformText, sectionText,
  type BlockDetail, type BlockKind, type BlockPlatform, type BlockSummary, type ExportResult, type ImportItem,
} from './libraryApi.ts'
import { BlockDiagram, CodeView, PinMark, pinKind, pinsOf } from './CodeView.tsx'
import { usePlcLicence } from './PlcModule.tsx'
import styles from './Plc.module.css'
import { useOnReturn } from './useOnReturn.ts'

const kindOrder: BlockKind[] = ['FB', 'FC', 'UDT', 'DB', 'GVL']
const platforms = ['tia', 'codesys'] as const

type Icon = ComponentType<{ size?: number }>
/** One glyph per built-in category; user categories fall back to a folder. */
const categoryIcons: Record<string, Icon> = {
  motor: IconRefreshOutlineRegular, valve: IconSlidersTwoOutlineRegular, analog: IconGaugeOutlineRegular,
  pid: IconGoalOutlineRegular, alarm: IconWarningTriangleOutlineRegular, comm: IconRemoteConnectionOutlineRegular,
  algo: IconCodeOutlineRegular, utils: IconApiOutlineRegular, types: IconDataOutlineRegular, data: IconDatabaseOutlineRegular,
}
const CategoryIcon = ({ name, size = 14 }: { name: string; size?: number }) => {
  const Glyph = categoryIcons[name] ?? IconFolderCloseRegular
  return <Glyph size={size} />
}
/** Property label with a leading glyph, for the inspector's definition list. */
const Term = ({ icon: Glyph, children }: { icon: Icon; children: string }) =>
  <dt><Glyph size={13} /><span>{children}</span></dt>

/**
 * Function block library as a three-pane browser: categories and block types on the left,
 * a compact block list in the middle and the selected block's properties, interface and source on the right.
 */
export function LibraryModule() {
  const locked = usePlcLicence()
  const [blocks, setBlocks] = useState<BlockSummary[] | null>(null)
  const [categories, setCategories] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [kind, setKind] = useState<'all' | BlockKind>('all')
  const [platform, setPlatform] = useState<'all' | BlockPlatform>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState('')
  const [staged, setStaged] = useState<{ import_id: string; items: ImportItem[] } | null>(null)
  const [exporting, setExporting] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLTableSectionElement>(null)

  const refresh = async () => {
    try {
      const data = await libraryApi.list()
      setBlocks(data.blocks)
      setCategories(data.categories)
      setSelected(current => new Set([...current].filter(name => data.blocks.some(b => b.name === name))))
      setOpen(current => data.blocks.some(b => b.name === current) ? current : '')
    } catch (reason) { setError(errorText(reason)); setBlocks([]) }
  }
  useEffect(() => { void refresh() }, [])
  useOnReturn(() => void refresh())

  const pick = async (files: FileList | null) => {
    if (!files?.length) return
    setBusy(true)
    setError('')
    try {
      const texts = await Promise.all([...files].map(async file => ({ name: file.name, text: await file.text() })))
      setStaged(await libraryApi.stage(texts))
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }

  const all = blocks ?? []
  const shown = useMemo(() => all.filter(b => {
    if (category !== 'all' && b.category !== category) return false
    if (kind !== 'all' && b.kind !== kind) return false
    if (platform !== 'all' && !b.platforms.includes(platform)) return false
    const text = [b.name, b.title, b.description, b.tags.join(' '), b.search].join(' ').toLowerCase()
    return !query.trim() || text.includes(query.trim().toLowerCase())
  }), [all, category, kind, platform, query])

  useEffect(() => { if (open && blocks && !shown.some(b => b.name === open)) setOpen('') }, [shown])

  const toggle = (name: string, on: boolean) => setSelected(current => {
    const next = new Set(current)
    if (on) next.add(name); else next.delete(name)
    return next
  })
  const move = (step: number) => {
    const index = shown.findIndex(b => b.name === open)
    const next = shown[Math.min(shown.length - 1, Math.max(0, index + step))]
    if (!next) return
    setOpen(next.name)
    list.current?.querySelector<HTMLElement>(`[data-block="${CSS.escape(next.name)}"]`)?.focus()
  }

  const importButton = <>
    <KitButton className={styles.primary} disabled={busy || !!locked} onClick={() => fileInput.current?.click()}>
      <IconUploadOutlineRegular size={14} />{busy ? '正在读取…' : '导入源文件'}
    </KitButton>
    <input ref={fileInput} type="file" multiple hidden aria-label="导入功能块源文件" accept={LIBRARY_ACCEPT}
      onChange={event => { void pick(event.currentTarget.files); event.currentTarget.value = '' }} />
  </>

  const usedCategories = Object.entries(categories).filter(([key]) => all.some(b => b.category === key))
  const usedKinds = kindOrder.filter(k => all.some(b => b.kind === k))
  const filterItem = (label: string, count: number, active: boolean, choose: () => void, icon?: React.ReactNode) =>
    <li key={label}><button type="button" aria-current={active || undefined} onClick={choose}>
      {icon}<span>{label}</span><small>{count}</small>
    </button></li>

  return <section className={styles.page} aria-labelledby="library-title">
    <header className={styles.header}>
      <div className={styles.heading}>
        <h1 id="library-title">功能块库</h1>
        <span>常用 FB、FC 和数据类型，同一个块可同时保存博途和 CODESYS 源码，导出时自动带上依赖。</span>
      </div>
      <div className={styles.toolbar}>
        <KitButton className={styles.button} disabled={!selected.size || !!locked} onClick={() => setExporting([...selected])}>
          <IconDownloadOutlineRegular size={14} />导出所选{selected.size ? `（${selected.size}）` : ''}
        </KitButton>
        {importButton}
      </div>
    </header>
    {locked && <p className={styles.licence} role="status">{locked}。库中的块可以查看，导入、修改和导出需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {blocks === null ? <p className={styles.muted} role="status">正在读取功能块库…</p>
      : blocks.length === 0 ? <div className={styles.empty}>
        <IconArchiveOutlineRegular size={32} className={styles.emptyIcon} />
        <strong>库里还没有块</strong>
        <span>导入博途外部源文件（.scl / .udt / .db）、CODESYS 的 ST 文本或 PLCopen XML 导出文件。</span>
        {importButton}
      </div>
      : <div className={styles.library}>
        <nav className={styles.libraryNav} aria-label="块筛选">
          <h2 id="library-categories">分类</h2>
          <ul aria-labelledby="library-categories">
            {filterItem('全部块', all.length, category === 'all', () => setCategory('all'), <IconLayersOutlineRegular size={14} />)}
            {usedCategories.map(([key, label]) => filterItem(label, all.filter(b => b.category === key).length,
              category === key, () => setCategory(key), <CategoryIcon name={key} />))}
          </ul>
          <h2 id="library-kinds">类型</h2>
          <ul aria-labelledby="library-kinds">
            {filterItem('全部类型', all.length, kind === 'all', () => setKind('all'), <IconFlatListOutlineRegular size={14} />)}
            {usedKinds.map(k => filterItem(kindText[k], all.filter(b => b.kind === k).length, kind === k, () => setKind(k),
              <span className={styles.kind} data-kind={k}>{k}</span>))}
          </ul>
        </nav>
        <div className={styles.libraryList}>
          <div className={styles.listTools}>
            <label className={styles.search}><IconSearchOutlineRegular size={14} />
              <TextField label="搜索块名、说明或参数" placeholder="搜索块名、说明或参数" value={query} onChange={setQuery} />
            </label>
            <div className={styles.listMeta}>
              <div className={styles.segmented} role="group" aria-label="平台">
                {(['all', ...platforms] as const).map(p => <button key={p} type="button" aria-pressed={platform === p}
                  onClick={() => setPlatform(p)}>{p === 'all' ? '全部' : platformText[p]}</button>)}
              </div>
              <div className={styles.narrowFilter}><Select label="筛选分类" value={category} onChange={setCategory}
                options={[{ value: 'all', label: '全部分类' }, ...usedCategories.map(([value, label]) => ({ value, label }))]} /></div>
              <span className={styles.muted}>{shown.length} / {all.length} 个块</span>
            </div>
          </div>
          <div className={styles.listScroll}>
            {shown.length === 0 ? <p className={`${styles.muted} ${styles.noMatch}`}><IconSearchOutlineRegular size={16} />没有符合条件的块。</p>
              : <table className={`${styles.table} ${styles.blockTable}`} aria-label="功能块列表">
                <thead><tr>
                  <th className={styles.pick}><input type="checkbox" aria-label="全选"
                    checked={shown.every(b => selected.has(b.name))}
                    onChange={event => { const on = event.currentTarget.checked; for (const b of shown) toggle(b.name, on) }} /></th>
                  <th>块</th><th>版本</th><th>平台</th>
                </tr></thead>
                <tbody ref={list}>{shown.map(b => <tr key={b.name} data-block={b.name} tabIndex={0} className={styles.clickable}
                  aria-selected={open === b.name} onClick={() => setOpen(b.name)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') setOpen(b.name)
                    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1) }
                    else if (event.key === ' ') { event.preventDefault(); toggle(b.name, !selected.has(b.name)) }
                  }}>
                  <td className={styles.pick} onClick={event => event.stopPropagation()}>
                    <input type="checkbox" aria-label={'选择 ' + b.name} checked={selected.has(b.name)}
                      onChange={event => toggle(b.name, event.currentTarget.checked)} /></td>
                  <td className={styles.blockCell}>
                    <span className={styles.kind} data-kind={b.kind} title={kindText[b.kind]}>{b.kind}</span>
                    <span className={styles.blockName}><strong className={styles.mono}>{b.name}</strong>
                      <small className={styles.sub}>{b.title || b.description || categories[b.category] || ''}</small></span>
                  </td>
                  <td className={styles.mono}>{b.version}</td>
                  <td>{platforms.map(p => <span key={p} className={styles.platform} data-platform={p}
                    data-missing={!b.platforms.includes(p) || undefined}
                    title={platformText[p] + (b.platforms.includes(p) ? '' : '：无源码')}>{p === 'tia' ? 'TIA' : 'CDS'}</span>)}</td>
                </tr>)}</tbody>
              </table>}
          </div>
        </div>
        <aside className={styles.inspector} aria-label="块详情">
          {open ? <BlockInspector key={open} name={open} categories={categories} locked={locked}
            changed={() => void refresh()} />
            : <div className={styles.placeholder}>
              <IconLayersOutlineRegular size={28} />
              <strong>选择一个块</strong>
              <span>在列表中点选块，查看属性、接口和源码。勾选多个块可以一起导出。</span>
            </div>}
        </aside>
      </div>}
    {staged && <ImportDialog staged={staged} close={() => setStaged(null)}
      done={() => { setStaged(null); void refresh() }} />}
    {exporting && <ExportDialog names={exporting} blocks={all} close={() => setExporting(null)} />}
  </section>
}

function BlockInspector({ name, categories, locked, changed }: {
  name: string; categories: Record<string, string>; locked: string; changed(): void
}) {
  const [block, setBlock] = useState<BlockDetail | null>(null)
  const [version, setVersion] = useState('')
  const [tab, setTab] = useState<BlockPlatform>('tia')
  const [view, setView] = useState<'interface' | 'source'>('interface')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [removing, setRemoving] = useState(false)

  const load = async (v?: string) => {
    try {
      const data = await libraryApi.get(name, v)
      setBlock(data)
      setDescription(data.description)
      setTab(current => data.platforms[current] ? current : (Object.keys(data.platforms)[0] as BlockPlatform))
    } catch (reason) { setError(errorText(reason)) }
  }
  useEffect(() => { void load(version || undefined) }, [name, version])

  const save = async (meta: Parameters<typeof libraryApi.updateMeta>[1]) => {
    setError('')
    try {
      const data = await libraryApi.updateMeta(name, meta)
      setBlock(current => current && { ...current, category: data.category, description: data.description, current: data.current })
      if (meta.category || meta.current) changed()
    } catch (reason) { setError(errorText(reason)) }
  }

  if (!block) return error ? <p className={styles.error} role="alert">{error}</p>
    : <p className={styles.muted} role="status">正在读取…</p>

  const source = block.platforms[tab]
  const members = source?.interface ?? []
  const viewingOld = block.version !== block.current
  const detail = [kindText[block.kind], block.return_type && `返回 ${block.return_type}`,
    block.instance_of && `${block.instance_of} 的背景数据块`, block.builtin && '内置块'].filter(Boolean).join(' · ')
  return <>
    <header className={styles.inspectorHead}>
      <span className={styles.kind} data-kind={block.kind} data-large>{block.kind}</span>
      <div className={styles.inspectorTitle}>
        <h2 id="block-title" className={styles.mono}>{block.name}</h2>
        <span>{detail}{block.title && block.title !== block.description ? ` · ${block.title}` : ''}</span>
      </div>
      <div className={styles.toolbar}>
        <KitButton className={styles.iconAction} aria-label="删除" disabled={!!locked} onClick={() => setRemoving(true)}>
          <IconTrashOutlineRegular size={15} />
        </KitButton>
        <KitButton className={styles.button} disabled={!!locked} onClick={() => setExporting(true)}>
          <IconDownloadOutlineRegular size={14} />导出
        </KitButton>
      </div>
    </header>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.inspectorBody}>
      <dl className={styles.props}>
        <dt><CategoryIcon name={block.category} size={13} /><span>分类</span></dt>
        <dd><Select label="分类" value={block.category} disabled={!!locked} onChange={value => void save({ category: value })}
          options={Object.entries(categories).map(([value, label]) => ({ value, label }))} /></dd>
        <Term icon={IconClockOutlineRegular}>版本</Term>
        <dd className={styles.versionRow}><Select label="查看版本" value={block.version} onChange={setVersion}
          options={block.versions.map(v => ({ value: v, label: v + (v === block.current ? '（当前）' : '') }))} />
          {viewingOld && <KitButton className={styles.button} disabled={!!locked}
            onClick={() => void save({ current: block.version }).then(() => load(block.version))}>
            <IconCheckCircleOutlineRegular size={14} />设为当前版本</KitButton>}</dd>
        <Term icon={IconEditOutlineRegular}>说明</Term>
        <dd><TextField label="说明" value={description} maxLength={500} disabled={!!locked} onChange={setDescription}
          onBlur={() => { if (description !== block.description) void save({ description }) }} /></dd>
        {block.tags.length > 0 && <><Term icon={IconChecklistOutlineRegular}>标签</Term>
          <dd><span>{block.tags.map((tag, i) => <span key={tag} className={tag === '未编译' ? styles.warn : undefined}>{i > 0 && ' · '}{tag}</span>)}</span></dd></>}
        <Term icon={IconBranchOutlineRegular}>依赖</Term>
        <dd className={styles.mono}>{block.dependencies.join('、') || <span className={styles.muted}>无</span>}</dd>
        <Term icon={IconLinkOutlineRegular}>被引用</Term>
        <dd className={styles.mono}>{block.used_by.join('、') || <span className={styles.muted}>无</span>}</dd>
        {block.missing.length > 0 && <><Term icon={IconWarningTriangleOutlineRegular}>库中缺少</Term><dd className={`${styles.mono} ${styles.warn}`}>{block.missing.join('、')}</dd></>}
      </dl>
      <div className={styles.contentBar}>
        <div className={styles.segmented} role="group" aria-label="内容">
          <button type="button" aria-pressed={view === 'interface'} onClick={() => setView('interface')}>
            <IconFlatListOutlineRegular size={14} />接口（{members.length}）</button>
          <button type="button" aria-pressed={view === 'source'} onClick={() => setView('source')}>
            <IconCodeOutlineRegular size={14} />源码</button>
        </div>
        <div className={styles.tabs} role="tablist" aria-label="源码平台">
          {platforms.map(p => <button key={p} type="button" role="tab" aria-selected={tab === p}
            disabled={!block.platforms[p]} onClick={() => setTab(p)}>
            {platformText[p]}{block.platforms[p] ? '' : '（无）'}</button>)}
        </div>
      </div>
      {source?.warnings.length ? <ul className={styles.notes}>{source.warnings.map(w => <li key={w}>{w}</li>)}</ul> : null}
      {view === 'interface'
        ? <><BlockDiagram name={block.name} kind={block.kind} members={members} returnType={block.return_type} />
        <div className={styles.memberCard}>
          {members.length === 0 ? <p className={styles.muted}>没有接口成员。</p>
            : <table className={styles.table} aria-label="接口">
              <thead><tr><th>区</th><th>名称</th><th>类型</th><th>默认值</th><th>注释</th></tr></thead>
              <tbody>{members.map((m, i) => <tr key={i}>
                <td className={styles.muted}>{pinKind(m.section) ? <PinMark kind={pinKind(m.section)!} /> : sectionText[m.section] ?? m.section}</td>
                <td className={styles.mono}>{m.name}</td>
                <td className={styles.mono}>{m.type}</td>
                <td className={styles.mono}>{m.default}</td>
                <td className={styles.description} title={m.comment}>{m.comment}</td>
              </tr>)}</tbody>
            </table>}
        </div></>
        : <CodeView className={styles.sourceFull} label={platformText[tab] + ' 源码'} source={block.sources[tab] ?? ''} pins={pinsOf(members)} />}
      {source && <p className={styles.fileNote}><IconPaperclipOutlineRegular size={12} />{source.file}{source.declared_version ? ` · 源文件版本 ${source.declared_version}` : ''}</p>}
    </div>
    {exporting && <ExportDialog names={[block.name]} blocks={[]} platforms={Object.keys(block.platforms) as BlockPlatform[]}
      close={() => setExporting(false)} />}
    {removing && <Dialog open title={`删除 ${block.name}？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        void libraryApi.remove(block.name).then(changed).catch(reason => setError(errorText(reason)))
      }}>
      <p>全部 {block.versions.length} 个版本会移到库目录的回收文件夹（.trash）。
        {block.used_by.length > 0 && <strong className={styles.warn}> {block.used_by.join('、')} 引用了它，删除后导出这些块时会缺少依赖。</strong>}</p>
    </Dialog>}
  </>
}

const statusOrder: ImportItem['status'][] = ['new', 'new_version', 'new_platform', 'duplicate', 'error']

function ImportDialog({ staged, close, done }: {
  staged: { import_id: string; items: ImportItem[] }; close(): void; done(): void
}) {
  const writable = (item: ImportItem) => item.status !== 'error' && item.status !== 'duplicate'
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const chosen = staged.items.filter(i => writable(i) && !skip.has(i.id))
  const counts = statusOrder.map(s => [s, staged.items.filter(i => i.status === s).length] as const).filter(([, n]) => n)

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const skipped = staged.items.filter(i => !writable(i) || skip.has(i.id)).map(i => i.id)
      const r = await libraryApi.commit(staged.import_id, skipped)
      setResult(`已导入：新块 ${r.added} 个，新版本 ${r.versions} 个，补充平台 ${r.platforms} 个。`)
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  return <Dialog open title="导入功能块" confirmLabel={result ? '完成' : busy ? '正在导入…' : `导入 ${chosen.length} 个`}
    cancelLabel={result ? '关闭' : '取消'} onOpenChange={value => { if (!value) { if (result) done(); else close() } }}
    {...(result ? { onConfirm: done } : chosen.length && !busy ? { onConfirm: () => void run() } : {})}>
    <div className={styles.wide}>
      {result ? <p>{result}</p> : <>
        <p>{counts.map(([s, n]) => `${importStatusText[s]} ${n}`).join('，')}。已存在和不能导入的条目不会写入库。</p>
        <div className={styles.card}>
          <table className={styles.table} aria-label="导入预览">
            <thead><tr><th className={styles.pick}><span className={styles.hidden}>导入</span></th><th>块</th><th>平台</th><th>结果</th><th>说明</th></tr></thead>
            <tbody>{staged.items.map(item => <tr key={item.id}>
              <td className={styles.pick}>{writable(item) && <input type="checkbox" aria-label={'导入 ' + item.name}
                checked={!skip.has(item.id)} onChange={event => {
                  const next = new Set(skip)
                  if (event.currentTarget.checked) next.delete(item.id); else next.add(item.id)
                  setSkip(next)
                }} />}</td>
              <td><strong className={styles.mono}>{item.name || '（未识别）'}</strong>
                <small className={styles.sub}>{item.kind ? kindText[item.kind] + ' · ' : ''}{item.file}</small></td>
              <td>{platformText[item.platform]}</td>
              <td><span className={styles.status} data-import={item.status}>{importStatusText[item.status]}</span>
                {item.version && <small className={`${styles.sub} ${styles.mono}`}>{item.previous && item.previous !== item.version ? `${item.previous} → ` : ''}{item.version}</small>}</td>
              <td className={styles.issue}>
                {item.message && <span data-level="error">{item.message}</span>}
                {item.warnings.map(w => <span key={w} data-level="warning" className={styles.sub}>{w}</span>)}
              </td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  </Dialog>
}

function ExportDialog({ names, blocks, platforms, close }: {
  names: string[]; blocks: BlockSummary[]; platforms?: BlockPlatform[]; close(): void
}) {
  const available = platforms ?? (['tia', 'codesys'] as BlockPlatform[]).filter(p =>
    names.some(n => blocks.find(b => b.name === n)?.platforms.includes(p)))
  const [platform, setPlatform] = useState<BlockPlatform>(available[0] ?? 'tia')
  const [deps, setDeps] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ExportResult | null>(null)
  const run = async () => {
    setBusy(true)
    setError('')
    try { setResult(await libraryApi.export(names, platform, deps)) } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  return <Dialog open title={names.length === 1 ? `导出 ${names[0]}` : `导出 ${names.length} 个块`}
    confirmLabel={result ? '打开文件夹' : busy ? '正在导出…' : '导出'} cancelLabel={result ? '关闭' : '取消'}
    onOpenChange={value => { if (!value) close() }}
    {...(result ? { onConfirm: () => { void libraryApi.reveal(); close() } } : busy || !available.length ? {} : { onConfirm: () => void run() })}>
    {result ? <div className={styles.wide}>
      <p>已按导入顺序生成 {result.files.length} 个文件{platform === 'tia' ? '，在博途“外部源文件”中按“导入顺序.txt”依次添加并从源生成块' : '，在 CODESYS 中用“项目 › 导入 PLCopenXML”导入'}：</p>
      <ul className={styles.files}>{result.files.map(f => <li key={f} className={styles.mono}>{f.split(/[\\/]/).pop()}</li>)}</ul>
      {result.missing.length > 0 && <p className={styles.warn}>没有{platformText[platform]}源码，未导出：{result.missing.join('、')}</p>}
      {result.unresolved.length > 0 && <p className={styles.warn}>引用了库中没有的块，需在目标工程中已有：{result.unresolved.join('、')}</p>}
    </div> : <div className={styles.formats}>
      {available.length === 0 && <p className={styles.error}>所选块没有任何平台的源码。</p>}
      {(['tia', 'codesys'] as const).filter(p => available.includes(p)).map(p => <label key={p} className={styles.check}>
        <input type="radio" name="library-platform" checked={platform === p} onChange={() => setPlatform(p)} />
        <span><strong>{p === 'tia' ? '博途外部源文件' : 'CODESYS PLCopen XML'}</strong>
          <small>{p === 'tia' ? '每个块一个 .scl / .udt / .db 文件，附导入顺序说明' : '所有块合成一个 .xml，数据类型在前'}</small></span>
      </label>)}
      <label className={styles.check}>
        <input type="checkbox" checked={deps} onChange={event => setDeps(event.currentTarget.checked)} />
        <span><strong>带上依赖的块</strong><small>例如 FB_MotorDol 会连同 UDT_Motor 一起导出，并排在前面。</small></span>
      </label>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>}
  </Dialog>
}
