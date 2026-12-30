import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVariableLinks, type VariableLink } from '../projectVariables/useVariables.ts'
import { Dialog, KitButton, Select, TextField } from '../ui-kit/index.tsx'
import {
  IconDownloadOutlineRegular, IconFilesDiffOutlineRegular, IconFlatListOutlineRegular, IconFolderOpenOutlineRegular, IconInfoOutlineRegular,
  IconSearchOutlineRegular, IconTrashOutlineRegular, IconUploadOutlineRegular,
} from '../ui-primitives.ts'
import {
  addressText, errorText, roleText, signals, statusText, usePlcApi,
  type ColumnRole, type ExportWarning, type Mapping, type Point, type Signal, type Term, type UploadResult, type Workfile, type WorkfileSummary, type PlcPlatform,
} from './api.ts'
import type { LicenseStatus } from '../license/types.ts'
import { formatAddress } from '../workbench/domain/plcPoints.ts'
import { PointCompare } from './PointCompare.tsx'
import { qualityText, valueText } from './projectValues.ts'
import styles from './Plc.module.css'
import { useOnReturn } from './useOnReturn.ts'
import { useWorkbenchFocus } from '../WorkbenchContext.tsx'

/** Explains why changes are refused before the gateway does. Point tables stay readable either way. */
export function usePlcLicence() {
  return usePlcLicenceState().locked
}

export function usePlcLicenceState() {
  const [locked, setLocked] = useState('')
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    let live = true
    const check = () => fetch('/api/hmi/license/status', { credentials: 'same-origin' })
      .then(reply => reply.ok ? reply.json() as Promise<Partial<LicenseStatus>> : null)
      .then(status => {
        if (!live || !status) return
        if (status.valid === false) setLocked(`授权不可用（${status.message ?? '未激活'}）`)
        else if (Array.isArray(status.products) && !status.products.includes('plc')) setLocked('当前授权不含 IO 点表模块')
        else setLocked('')
        setChecked(true)
      })
      .catch(() => undefined)
    void check()
    window.addEventListener('hmi-license-updated', check)
    return () => { live = false; window.removeEventListener('hmi-license-updated', check) }
  }, [])
  return { locked, checked }
}

/**
 * IO point tables of one PLC project as a split view: a source list of the project's overview and its point tables,
 * and the selected item beside it. The project page supplies the header, toolbar extras and the overview.
 */
export function PlcModule({ title, projectId, platform = 'tia', header, actions, overview, sections = [], place, changed }: {
  title: string
  platform?: PlcPlatform
  projectId?: string
  header: ReactNode
  /** Extra toolbar buttons placed before the import button. */
  actions?: ReactNode
  /** Content of the "工程信息" item; without it the first point table is shown. */
  overview?: ReactNode
  /** More items of the project group, after "工程信息". */
  sections?: { key: string; label: string; icon: ReactNode; content: ReactNode }[]
  place?: { key: string } | undefined
  changed?(): void
}) {
  const plcApi = usePlcApi()
  const locked = usePlcLicence()
  const [list, setList] = useState<WorkfileSummary[] | null>(null)
  const [damaged, setDamaged] = useState<string[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [upload, setUpload] = useState<UploadResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  const refresh = async () => {
    try {
      const { workfiles: files, corrupted = [] } = await plcApi.list()
      setList(files)
      setDamaged(corrupted.map(f => f.filename))
      setOpen(current => current && (files.some(f => f.filename === current) || sections.some(item => item.key === current)) ? current
        : current === '' && overview ? '' : files[0]?.filename ?? '')
      changed?.()
    } catch (reason) { setError(errorText(reason)); setList([]) }
  }
  useEffect(() => { void refresh() }, [])
  useEffect(() => { if (place) setOpen(place.key === '#info' ? '' : place.key) }, [place])
  useOnReturn(() => void refresh())

  const pick = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setError('')
    try { setUpload(await plcApi.upload(file)) } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }

  const importButton = <>
    <KitButton className={styles.primary} disabled={busy || !!locked} onClick={() => fileInput.current?.click()}>
      <IconUploadOutlineRegular size={14} />{busy ? '正在读取…' : '导入 Excel 点表'}
    </KitButton>
    <input ref={fileInput} type="file" hidden aria-label="导入 Excel 点表" accept=".xlsx,.xlsm,.xls,.csv"
      onChange={event => { void pick(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
  </>

  // The mapping being checked is not saved anywhere yet.
  const showing = open ?? ''
  const tables = list ?? []
  const section = showing.startsWith('#')
  useWorkbenchFocus({ ...(upload ? { dirty: true } : {}),
    ...(list ? section || !showing ? { tab: section ? showing.slice(1) : 'info' } : { workfile: showing } : {}) })
  return <section className={styles.page} aria-label={title + ' IO 点表'}>
    <div className={styles.pageHead}>
      {header}
      <div className={styles.toolbar}>
        {actions}
        <KitButton className={styles.button} onClick={() => void plcApi.revealRules().catch(reason => setError(errorText(reason)))}>
          <IconFolderOpenOutlineRegular size={14} />命名词典
        </KitButton>
        {importButton}
      </div>
    </div>
    {locked && <p className={styles.licence} role="status">{locked}。已有点表可以查看，导入、改名和导出需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {notice && !error && <p className={styles.notice} role="status">{notice}</p>}
    <div className={styles.projectShell}>
      <nav className={styles.libraryNav} aria-label="工程内容">
        {overview && <>
          <h2 id="plc-project-section">工程</h2>
          <ul aria-labelledby="plc-project-section">
            <li><button type="button" aria-current={showing === '' || undefined} onClick={() => setOpen('')}>
              <IconInfoOutlineRegular size={14} /><span>工程信息</span>
            </button></li>
            {sections.map(item => <li key={item.key}><button type="button" aria-current={showing === item.key || undefined} onClick={() => setOpen(item.key)}>
              {item.icon}<span>{item.label}</span>
            </button></li>)}
          </ul>
        </>}
        <h2 id="plc-tables-section">IO 点表{list ? `（${tables.length}）` : ''}</h2>
        {list === null ? <p className={styles.navNote} role="status">正在读取点表…</p>
          : tables.length === 0 ? <p className={styles.navNote}>还没有点表。用“导入 Excel 点表”选择 Excel 或 CSV 文件。</p>
          : <ul aria-labelledby="plc-tables-section" className={styles.tableNav}>{tables.map(item => {
            const label = item.filename.replace(/\.points\.json$/, '')
            return <li key={item.filename}><button type="button" aria-current={showing === item.filename || undefined}
              onClick={() => setOpen(item.filename)}>
              <IconFlatListOutlineRegular size={14} />
              <span className={styles.navText}><span>{label}</span>
                <small>{item.points_count} 点{item.pending_count ? ` · ${item.pending_count} 待命名` : ''}</small></span>
              {item.error_count ? <small className={styles.badge} data-level="error" title={item.error_count + ' 个错误'}>{item.error_count}</small>
                : item.pending_count ? <small className={styles.badge} data-level="warning" title={item.pending_count + ' 个待命名'}>{item.pending_count}</small>
                : null}
            </button></li>
          })}</ul>}
        {damaged.length > 0 && <>
          <h2 id="plc-damaged-section">无法读取的点表（{damaged.length}）</h2>
          <ul aria-labelledby="plc-damaged-section" className={styles.damagedNav}>{damaged.map(file => {
            const label = file.replace(/\.points\.json$/, '')
            return <li key={file}><span title={label}>{label}</span>
              <KitButton className={styles.iconAction} aria-label={'删除无法读取的点表 ' + label} disabled={!!locked}
                onClick={() => setRemoving(file)}><IconTrashOutlineRegular size={14} /></KitButton></li>
          })}</ul>
        </>}
      </nav>
      <div className={styles.projectDetail}>
        {sections.find(item => item.key === showing)?.content ?? (showing ? <PointsView key={showing} platform={platform} projectId={projectId} name={showing} tables={tables} locked={locked} changed={() => void refresh()}
          remove={() => setRemoving(showing)} />
          : overview ?? <div className={styles.placeholder}>
            <IconFlatListOutlineRegular size={28} />
            <strong>还没有点表</strong>
            <span>选择 Excel 或 CSV 点表，确认各列的含义后生成点表。</span>
            {importButton}
          </div>)}
      </div>
    </div>
    {upload && <MappingDialog upload={upload} existing={tables} close={() => setUpload(null)}
      done={(name, message) => { setUpload(null); setNotice(message); setOpen(name); void refresh() }} />}
    {removing && <Dialog open title="删除点表？" confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(null) }}
      onConfirm={() => {
        const target = removing
        setRemoving(null)
        setError('')
        void plcApi.remove(target).then(() => {
          setOpen(current => current === target ? null : current)
          setNotice(`已删除“${target.replace(/\.points\.json$/, '')}”。`)
          return refresh()
        }).catch(reason => setError(errorText(reason)))
      }}>
      <p>“{removing.replace(/\.points\.json$/, '')}”及其导出文件会移到点表目录的回收文件夹（.trash），原始 Excel 不受影响。</p>
    </Dialog>}
  </section>
}

const roles: (ColumnRole | 'ignore')[] = ['ignore', 'address', 'description', 'signal', 'data_type', 'byte', 'bit', 'name', 'comment']

/** Confirm which sheets to read and what each column means, then build the workfile. */
function MappingDialog({ upload, existing, close, done }: {
  upload: UploadResult; existing: WorkfileSummary[]; close(): void; done(name: string, message: string): void
}) {
  const plcApi = usePlcApi()
  // A table imported again under its old name is most likely a new revision of it.
  const [replace, setReplace] = useState(() => {
    const stem = upload.filename.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\s]+/g, '_')
    return existing.find(w => w.filename === stem + '.points.json')?.filename ?? ''
  })
  const [mapping, setMapping] = useState<Mapping>(() => structuredClone(upload.mapping))
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sheets = upload.inspection.sheets
  const sheet = sheets[index]
  const config = mapping.sheets.find(s => s.name === sheet?.name)
  const update = (change: (s: Mapping['sheets'][number]) => void) => setMapping(prev => {
    const next = structuredClone(prev)
    let target = next.sheets.find(s => s.name === sheet!.name)
    if (!target) next.sheets.push(target = { name: sheet!.name, header_row: 1, data_start_row: 2, columns: {}, address_style: 'auto' })
    change(target)
    return next
  })
  const roleOf = (col: string) => (Object.entries(config?.columns ?? {}).find(([, value]) => value === col)?.[0] ?? 'ignore')
  const setRole = (col: string, role: string) => update(s => {
    for (const key of Object.keys(s.columns)) if (s.columns[key] === col) s.columns[key] = null
    if (role !== 'ignore') s.columns[role] = col
  })
  const used = mapping.sheets.filter(s => !skipped.has(s.name) && sheets.some(x => x.name === s.name))
  const run = async () => {
    if (!used.length) { setError('请至少保留一个工作表'); return }
    if (used.some(s => !s.columns.address || !s.columns.description)) { setError('每个保留的工作表都需要指定“地址”和“描述”列'); return }
    setBusy(true)
    setError('')
    try {
      const made = await plcApi.create(upload.source, { sheets: used }, replace)
      done(made.workfile, made.replaced ? `已作为“${made.replaced.replace(/\.points\.json$/, '')}”的新版本导入，旧版保留在历史中，可用“对比”查看变化`
        + (made.names_kept ? `；沿用了 ${made.names_kept} 个手动命名。` : '。') : '')
    }
    catch (reason) { setError(errorText(reason)); setBusy(false) }
  }
  const number = (value: string, fallback: number) => Math.max(1, Math.floor(Number(value)) || fallback)

  return <Dialog open title={'确认点表结构 · ' + upload.filename} confirmLabel={busy ? '正在生成…' : '生成点表'}
    onOpenChange={value => { if (!value && !busy) close() }} onConfirm={() => void run()}>
    <div className={styles.wide}>
      <p className={styles.muted}>已按表头自动识别各列。核对后生成点表：读取点位、按信号和地址整理、按词典命名并校验。</p>
      {existing.length > 0 && <div className={styles.sheetBar}><label className={styles.inline}>保存为<Select label="保存为" value={replace}
            options={[{ value: '', label: '新点表' }, ...existing.map(w => ({ value: w.filename,
              label: '替换 ' + w.filename.replace(/\.points\.json$/, '') + '（旧版保留）' }))]}
            onChange={setReplace} /></label>
        {replace && <span className={styles.muted}>旧版移到历史，手动改过的名称按地址沿用</span>}</div>}
      {sheets.length > 1 && <div className={styles.tabs} role="tablist" aria-label="工作表">
        {sheets.map((s, i) => <button key={s.name} type="button" role="tab" aria-selected={i === index}
          data-skipped={skipped.has(s.name) || undefined} onClick={() => setIndex(i)}>{s.name}</button>)}
      </div>}
      {sheet && <>
        <div className={styles.sheetBar}>
          <label className={styles.check}><input type="checkbox" checked={!skipped.has(sheet.name)} onChange={event => {
            const next = new Set(skipped)
            if (event.currentTarget.checked) next.delete(sheet.name); else next.add(sheet.name)
            setSkipped(next)
          }} />读取工作表“{sheet.name}”（{sheet.rows} 行）</label>
          <label className={styles.inline}>表头行<TextField label="表头行" value={String(config?.header_row ?? 1)}
            onChange={value => update(s => { s.header_row = number(value, 1) })} /></label>
          <label className={styles.inline}>数据起始行<TextField label="数据起始行" value={String(config?.data_start_row ?? 2)}
            onChange={value => update(s => { s.data_start_row = number(value, 2) })} /></label>
          <label className={styles.inline}>默认信号<Select label="默认信号" value={config?.default_signal ?? 'auto'}
            options={[{ value: 'auto', label: '按地址判断' }, ...signals.map(s => ({ value: s, label: s }))]}
            onChange={value => update(s => { s.default_signal = value === 'auto' ? null : value as Signal })} /></label>
        </div>
        <table className={styles.table} aria-label={sheet.name + ' 列映射'}>
          <thead><tr><th>列</th><th>表头</th><th>示例</th><th>含义</th></tr></thead>
          <tbody>{sheet.column_guesses.map((guess, col) => <tr key={guess.col}>
            <td className={styles.mono}>{guess.col}</td>
            <td>{guess.header || <span className={styles.muted}>无标题</span>}</td>
            <td className={styles.sample}>{sheet.sample_rows.slice(0, 3).map(row => row[col]).filter(v => v != null && v !== '').join(' · ')}</td>
            <td className={styles.roleCell}><Select label={guess.col + ' 列含义'} value={roleOf(guess.col)}
              options={roles.map(role => ({ value: role, label: roleText[role] }))} onChange={value => setRole(guess.col, value)} /></td>
          </tr>)}</tbody>
        </table>
        {sheet.notes.length > 0 && <ul className={styles.notes}>{sheet.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      </>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  </Dialog>
}

type Filter = 'all' | 'pending' | 'issues'

function PointsView({ platform, projectId, name, tables, locked, changed, remove }: { platform: PlcPlatform; projectId: string | undefined; name: string; tables: WorkfileSummary[]; locked: string; changed(): void; remove(): void }) {
  const plcApi = usePlcApi()
  const { links, ready, error: variableError } = useVariableLinks()
  const values = useMemo(() => new Map(links.filter(({ target }) => target.kind === 'io' && target.owner === projectId &&
    target.ref === name && target.point).map(link => [link.target.point!, link])), [links, name, projectId])
  const [workfile, setWorkfile] = useState<Workfile | null>(null)
  const [query, setQuery] = useState('')
  const [signal, setSignal] = useState<Signal | 'all'>('all')
  const [filter, setFilter] = useState<Filter>('all')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<'terms' | 'export' | 'compare' | null>(null)
  const load = async () => {
    try { setWorkfile(await plcApi.get(name)) } catch (reason) { setError(errorText(reason)) }
  }
  useEffect(() => { void load() }, [name])
  useOnReturn(() => void load())
  const act = async (task: () => Promise<unknown>, message = '') => {
    setError('')
    try { await task(); await load(); setNotice(message); changed() } catch (reason) { setError(errorText(reason)) }
  }
  const points = workfile?.points ?? []
  const ambiguous = useMemo(() => {
    const ids = new Set<string>(), addresses = new Map<string, string>(), duplicates = new Set<string>()
    for (const point of workfile?.points ?? []) {
      if (ids.has(point.id)) duplicates.add(point.id)
      ids.add(point.id)
      const address = canonicalAddress(formatAddress(point.address) || addressText(point.address))
      if (!address) continue
      const other = addresses.get(address)
      if (other !== undefined) { duplicates.add(other); duplicates.add(point.id) }
      else addresses.set(address, point.id)
    }
    return duplicates
  }, [workfile])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return points.filter(p => (signal === 'all' || p.signal === signal)
      && (filter === 'all' || (filter === 'pending' ? p.name_status === 'pending' || !p.name : p.issues.length > 0))
      && (!q || [p.id, p.name ?? '', p.description, addressText(p.address)].some(text => text.toLowerCase().includes(q))))
  }, [points, query, signal, filter])
  const pending = points.filter(p => p.name_status === 'pending' || !p.name).length
  const errors = points.reduce((n, p) => n + p.issues.filter(i => i.level === 'error').length, 0)
  const warnings = points.reduce((n, p) => n + p.issues.filter(i => i.level === 'warning').length, 0)

  return <section className={styles.detailPane} aria-labelledby="plc-points-title">
    <header className={styles.inspectorHead}>
      <div className={styles.inspectorTitle}>
        <h2 id="plc-points-title">{name.replace(/\.points\.json$/, '')}</h2>
        <span>{workfile?.source.path ? workfile.source.path.split(/[\\/]/).pop() + ' · ' : ''}{points.length} 个点 · {pending ? `${pending} 待命名` : '全部已命名'}
          {errors ? ` · ${errors} 错误` : ''}{warnings ? ` · ${warnings} 警告` : ''}</span>
      </div>
      <div className={styles.toolbar}>
        <KitButton className={styles.button} aria-label="删除点表" disabled={!!locked} {...(locked ? { title: locked } : {})} onClick={remove}>
          <IconTrashOutlineRegular size={14} />删除
        </KitButton>
        {!!workfile?.pending_terms.length && <KitButton className={styles.button} onClick={() => setDialog('terms')}>
          补充词典（{workfile.pending_terms.length}）</KitButton>}
        <KitButton className={styles.button} onClick={() => void act(() => plcApi.rename(name), '已按当前词典重新命名，手动改过的名称保持不变。')}>
          重新命名</KitButton>
        <KitButton className={styles.button} onClick={() => setDialog('compare')}><IconFilesDiffOutlineRegular size={14} />对比…</KitButton>
        <KitButton className={styles.button} onClick={() => setDialog('export')}><IconDownloadOutlineRegular size={14} />导出…</KitButton>
      </div>
    </header>
    <div className={styles.detailTools}>
      <div className={styles.search}><IconSearchOutlineRegular size={14} />
        <TextField label="筛选点" placeholder="筛选地址、描述或名称" value={query} onChange={setQuery} /></div>
      <div className={styles.segmented} role="group" aria-label="信号">
        {(['all', ...signals] as const).map(s => <button key={s} type="button" aria-pressed={signal === s}
          onClick={() => setSignal(s)}>{s === 'all' ? '全部信号' : s}</button>)}
      </div>
      <div className={styles.segmented} role="group" aria-label="状态">
        {([['all', '全部状态'], ['pending', '待命名'], ['issues', '有问题']] as const).map(([key, label]) =>
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
      <span className={styles.muted}>{shown.length} / {points.length}</span>
    </div>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {notice && !error && <p className={styles.notice} role="status">{notice}</p>}
    <div className={styles.detailScroll}>
      {workfile === null ? <p className={styles.muted} role="status">正在读取点表…</p> :
        <table className={styles.table} aria-label="点位">
          <thead><tr><th>ID</th><th>信号</th><th>地址</th><th>类型</th><th>描述</th><th>名称</th><th>状态</th><th>问题</th>{values.size > 0 && <th>项目变量值</th>}</tr></thead>
          <tbody>{shown.map(point => <PointRow key={point.id} point={point}
            projectValue={values.size ? <PointValue point={point} link={values.get(point.id)} ambiguous={ambiguous.has(point.id)} available={ready && !variableError && !error} /> : undefined}
            commit={value => void act(() => plcApi.setNames(name, [{ id: point.id, name: value }]))} />)}</tbody>
        </table>}
      {workfile && shown.length === 0 && <p className={styles.muted}>没有符合筛选条件的点。</p>}
    </div>
    {dialog === 'terms' && workfile && <TermsDialog terms={workfile.pending_terms} close={() => setDialog(null)}
      save={terms => act(() => plcApi.addTerms(name, terms), `已加入 ${terms.length} 个词条并重新命名。`).then(() => setDialog(null))} />}
    {dialog === 'export' && <ExportDialog platform={platform} name={name} errors={errors} close={() => setDialog(null)} />}
    {dialog === 'compare' && <PointCompare name={name} tables={tables} close={() => setDialog(null)} />}
  </section>
}

function canonicalAddress(address: string) {
  return address.trim().toUpperCase().replace(/^%/, '').replace(/^([IQM])X(?=\d+\.\d+$)/, '$1')
}

function PointValue({ point, link, ambiguous, available }: { point: Point; link: VariableLink | undefined; ambiguous: boolean; available: boolean }) {
  if (!link) return <td className={styles.muted}>—</td>
  const { target, variable, label, quality, value } = link
  const address = canonicalAddress(target.address)
  const currentAddresses = [addressText(point.address), formatAddress(point.address)].map(canonicalAddress).filter(Boolean)
  const matches = !ambiguous && !target.disabled && !point.spare && target.nativeType === point.signal &&
    target.name === (point.name || point.description || point.id) &&
    (address ? currentAddresses.includes(address) : !currentAddresses.length)
  const fits = point.signal === 'DI' || point.signal === 'DO' ? typeof value === 'boolean' : typeof value === 'number' && Number.isFinite(value)
  const show = matches && available && quality === 'good' && fits && value !== null
  const status = ambiguous ? '点号或地址重复，需重新核对' : !matches ? '点位已变更，需重新核对' : !available ? '来源待核对'
    : quality === 'good' && !fits ? '值类型不符' : qualityText[quality]
  return <td title={variable.name}><strong className={styles.mono}>{show ? valueText(value, variable.unit) : '—'}</strong>
    <span className={styles.muted}> · {label} · {status}</span>
  </td>
}

function PointRow({ point, projectValue, commit }: { point: Point; projectValue?: ReactNode; commit(value: string): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  useWorkbenchFocus(draft === null ? undefined : { dirty: true })
  const finish = () => {
    if (draft !== null && draft.trim() && draft.trim() !== point.name) commit(draft.trim())
    setDraft(null)
  }
  const issue = point.issues[0]
  return <tr data-spare={point.spare || undefined}>
    <td className={styles.mono}>{point.id}</td>
    <td>{point.signal && <span className={styles.signal} data-signal={point.signal}>{point.signal}</span>}</td>
    <td className={styles.mono}>{addressText(point.address)}</td>
    <td className={styles.mono}>{point.data_type}</td>
    <td className={styles.description} title={point.description}>{point.spare ? <span className={styles.muted}>备用 </span> : null}{point.description}</td>
    <td className={styles.nameCell}>
      <input className={styles.nameInput} aria-label={point.id + ' 名称'} value={draft ?? point.name ?? ''} placeholder="待命名"
        onChange={event => setDraft(event.currentTarget.value)} onBlur={finish}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur() }
        }} />
    </td>
    <td><span className={styles.status} data-status={point.name_status}>{statusText[point.name_status]}</span></td>
    <td className={styles.issue} title={point.issues.map(i => i.message).join('\n')}>
      {issue && <span data-level={issue.level}>{issue.message}{point.issues.length > 1 ? ` 等 ${point.issues.length} 项` : ''}</span>}
    </td>
    {projectValue}
  </tr>
}

/** Teach the dictionary the words naming could not translate. */
function TermsDialog({ terms, close, save }: {
  terms: { term: string; count: number; examples: string[] }[]
  close(): void
  save(terms: Term[]): Promise<void>
}) {
  const [rows, setRows] = useState(() => terms.map(t => ({ zh: t.term, en: '', abbr: '' })))
  const [busy, setBusy] = useState(false)
  const filled = rows.filter(r => r.en.trim() && r.abbr.trim())
  const edit = (i: number, key: 'en' | 'abbr', value: string) => setRows(prev => prev.map((r, j) => j === i ? { ...r, [key]: value } : r))
  return <Dialog open title="补充命名词典" confirmLabel={busy ? '正在保存…' : `加入 ${filled.length} 个词条`}
    onOpenChange={value => { if (!value) close() }}
    {...(filled.length && !busy ? { onConfirm: () => { setBusy(true); void save(filled.map(r => ({ zh: r.zh, en: r.en.trim(), abbr: r.abbr.trim() }))).finally(() => setBusy(false)) } } : {})}>
    <div className={styles.wide}>
      <p className={styles.muted}>以下中文词没有对应的英文缩写，相关的点无法自动命名。填写英文和缩写后加入词典，点表会自动重新命名。留空的词条跳过。</p>
      <table className={styles.table} aria-label="待补充词条">
        <thead><tr><th>中文</th><th>出现</th><th>英文</th><th>缩写</th></tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row.zh}>
          <td title={terms[i]!.examples.join('\n')}><strong>{row.zh}</strong></td>
          <td className={styles.num}>{terms[i]!.count}</td>
          <td><TextField label={row.zh + ' 英文'} placeholder="Feed Valve" value={row.en} onChange={v => edit(i, 'en', v)} /></td>
          <td><TextField label={row.zh + ' 缩写'} placeholder="FeedVlv" value={row.abbr} onChange={v => edit(i, 'abbr', v)} /></td>
        </tr>)}</tbody>
      </table>
    </div>
  </Dialog>
}

const allFormats = [
  { key: 'tia', label: 'TIA Portal 变量表', detail: 'xlsx，可在 TIA Portal V20+ 的 PLC 变量表中导入' },
  { key: 'codesys', label: 'CODESYS 全局变量', detail: 'GVL 的 .st 和 PLCopenXML，适用 CODESYS 3.5.18+' },
  { key: 's7_200_smart', label: 'S7-200 SMART 符号表', detail: 'xlsx，符号、地址、注释三列，用于 STEP 7-Micro/WIN SMART' },
  { key: 'organized', label: '整理后的点表', detail: 'xlsx，按信号和地址排序并带规范名称，便于审核' },
] as const

function ExportDialog({ platform, name, errors, close }: { platform: PlcPlatform; name: string; errors: number; close(): void }) {
  const plcApi = usePlcApi()
  const smart = platform === 's7_200_smart'
  // Its V, AIW and AQW addresses exist nowhere else, and the other platforms cannot use its symbol table.
  const formats = allFormats.filter(f => f.key === 'organized' || (f.key === 's7_200_smart') === smart)
  const [chosen, setChosen] = useState<Set<string>>(new Set([platform]))
  const [force, setForce] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ files: string[]; warnings?: ExportWarning[] } | null>(null)
  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const keys = formats.map(f => f.key).filter(k => chosen.has(k))
      setResult(await plcApi.export(name, keys, force))
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  const blocked = !chosen.size || (errors > 0 && !force) || busy
  return <Dialog open title="导出点表" confirmLabel={result ? '打开文件夹' : busy ? '正在导出…' : '导出'} cancelLabel={result ? '关闭' : '取消'}
    onOpenChange={value => { if (!value) close() }}
    {...(result ? { onConfirm: () => { void plcApi.reveal(name); close() } } : blocked ? {} : { onConfirm: () => void run() })}>
    {result ? <div className={styles.wide}>
      <p>已导出 {result.files.length} 个文件：</p>
      <ul className={styles.files}>{result.files.map(f => <li key={f} className={styles.mono}>{f.split(/[\\/]/).pop()}</li>)}</ul>
      {smart && chosen.has('s7_200_smart') && <p className={styles.muted}>用法：V2.x 打开符号表，按 Insert 键切换到覆盖（OVR）模式，再从 Excel 复制各行粘贴。
        V3 先在变量表上点右键导出一份 Excel 作样板，把内容填进去后再导入。先用几个点试一次。</p>}
      {!!result.warnings?.length && <section className={styles.exportWarnings} aria-label="导出提示">
        <h3>使用前请核对</h3>
        {result.warnings.map(w => <details key={w.format + w.kind}>
          <summary>{formats.find(f => f.key === w.format)?.label}：{w.text}</summary>
          <ul>{w.points.map(p => <li key={p.id}><span className={styles.mono}>{[p.address, p.name].filter(Boolean).join(' · ')}</span> {p.description}</li>)}
            {w.count > w.points.length && <li>另有 {w.count - w.points.length} 个点未列出</li>}</ul>
        </details>)}
      </section>}
    </div> : <div className={styles.formats}>
      {formats.map(f => <label key={f.key} className={styles.check}>
        <input type="checkbox" checked={chosen.has(f.key)} onChange={event => {
          const next = new Set(chosen)
          if (event.currentTarget.checked) next.add(f.key); else next.delete(f.key)
          setChosen(next)
        }} />
        <span><strong>{f.label}</strong><small>{f.detail}</small></span>
      </label>)}
      {errors > 0 && <label className={styles.check}>
        <input type="checkbox" checked={force} onChange={event => setForce(event.currentTarget.checked)} />
        <span><strong>点表还有 {errors} 个错误，仍然导出</strong><small>有错误的点可能缺名称或地址冲突，导入后需要在 PLC 软件中修正。</small></span>
      </label>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>}
  </Dialog>
}
