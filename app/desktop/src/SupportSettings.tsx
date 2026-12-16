import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useEffect, useRef, useState } from 'react'
import { openPackLibrary, type PackClient, type PackSnapshot } from './packLibrary.ts'
import type { SupportClient, SupportPreference, SupportTab } from '../support/src/preferences.ts'
import { lineForId, lineLabel } from '../support/src/packSource.ts'
import type { PackLine, PackSlot, RecentPack } from '../support/src/types.ts'
import type { ProjectRow } from './projectCatalog.ts'
import { AlertDialog, KitButton } from './ui-kit/index.tsx'
import styles from './SupportSettings.module.css'

export interface SupportScope {
  id: string
  name: string
  client: SupportClient | undefined
  initialTab: SupportTab
  busy: boolean
  back(): void
}

export interface SupportProjects {
  projects: readonly Pick<ProjectRow, 'id' | 'name' | 'path' | 'available'>[]
  busy: boolean
  openProject(id: string): void
}

const tabs = [['general', '常规'], ['data', '数据与关于']] as const
const preferences: { key: SupportPreference; label: string; fallback: string; options: [string, string][] }[] = [
  { key: 'ui.zoom', label: '技术支持界面缩放', fallback: '1', options: [['0.9', '90%'], ['1', '100%'], ['1.1', '110%'], ['1.25', '125%']] },
  { key: 'ui.startup', label: '打开项目时显示', fallback: 'home', options: [['home', '支持工单'], ['last_session', '上次的会话']] },
  { key: 'ui.side_width', label: '右侧详情面板宽度', fallback: 'standard', options: [['narrow', '窄'], ['standard', '标准'], ['wide', '宽']] },
  { key: 'ui.confirm_delete', label: '删除会话前确认', fallback: 'on', options: [['on', '开启'], ['off', '关闭']] },
]
const lines = ['vfd', 'servo', 'plc'] as const
const pathKey = (path: string) => path.replaceAll('\\', '/').toLowerCase()
type RunPacks = (operation: (client: PackClient) => Promise<void>) => Promise<void>

function versionNote(slot: PackSlot | undefined, entry: RecentPack) {
  if (!slot?.info || slot.error || slot.info.pack_id !== entry.pack_id) return ''
  const parse = (version: string) => /^\d{1,12}(?:\.\d{1,12}){0,7}$/.test(version) ? version.split('.').map(Number) : undefined
  const current = parse(slot.info.pack_version), candidate = parse(entry.pack_version)
  if (!current || !candidate) return ''
  for (let index = 0; index < Math.max(current.length, candidate.length); index++) {
    const difference = (candidate[index] ?? 0) - (current[index] ?? 0)
    if (difference) return difference > 0 ? '较新版' : '较早版'
  }
  return '同版本'
}

function RecentVersion({ entry, line, slot, busy, run }: {
  entry: RecentPack; line?: PackLine; slot?: PackSlot | undefined; busy: boolean; run: RunPacks
}) {
  const [manualLine, setManualLine] = useState<PackLine | ''>('')
  const label = `${entry.title} v${entry.pack_version}`
  const target = line ?? manualLine
  const comparison = versionNote(slot, entry)
  return <li className={styles.recentRow}>
    <div>
      <strong>{entry.title} · v{entry.pack_version}</strong>
      {comparison && <span className={styles.versionNote}>{comparison}</span>}
      <p className="settings-note">{entry.pack_id} · {entry.exists ? entry.opened_at.slice(0, 10) : '文件不在原位置'}</p>
      <p className="settings-note" title={entry.path}>{entry.path}</p>
    </div>
    <div className={styles.actions}>
      {!line && <NativeSelect aria-label={'为 ' + label + ' 指定产品线'} value={manualLine} disabled={busy || !entry.exists}
        onChange={event => setManualLine(event.currentTarget.value as PackLine | '')}>
        <option value="">指定产品线</option>
        {lines.map(value => <option key={value} value={value}>{lineLabel(value)}</option>)}
      </NativeSelect>}
      <KitButton className="desktop-button" aria-label={`${target ? lineLabel(target) + ' ' : ''}恢复此版本 ${label}`}
        disabled={busy || !entry.exists || !target} onClick={() => { if (target) void run(api => api.choosePack(target, entry)) }}>恢复此版本</KitButton>
      <KitButton className="desktop-button" aria-label={'从最近列表移除 ' + label} disabled={busy}
        onClick={() => void run(api => api.removeRecent(entry.path))}>从列表移除</KitButton>
    </div>
  </li>
}

function packContents(stats: PackSlot['stats']): string {
  if (!stats) return '统计暂不可用'
  return [
    `${stats.documents} 份资料`,
    stats.manuals && `${stats.manuals} 份手册`,
    stats.faqs && `${stats.faqs} 份常见问题`,
    stats.app_notes && `${stats.app_notes} 份应用说明`,
    stats.fault_tables && `${stats.fault_tables} 份代码表`,
    stats.fault_codes && `${stats.fault_codes} 条故障码`,
    `${stats.chunks} 段原文`,
    stats.cases && `${stats.cases} 个案例`,
    !stats.fault_codes && stats.chunks > 0 && '未收录结构化故障码，可查资料全文',
  ].filter(Boolean).join(' · ')
}

function PackSettings({ slots, recent, busy, run }: {
  slots: readonly PackSlot[]; recent: readonly RecentPack[]; busy: boolean; run: RunPacks
}) {
  const [removing, setRemoving] = useState<{ line: PackLine; path: string }>()
  const inUse = new Set(slots.filter(slot => slot.info && !slot.error).map(slot => pathKey(slot.path)))
  const history = recent.filter(entry => !inUse.has(pathKey(entry.path)))
  const unclassified = history.filter(entry => !lineForId(entry.pack_id))
  const removal = removing && slots.find(slot => slot.line === removing.line && slot.path === removing.path)
  return <>
    <p className="settings-note">从本机 .tskb 文件加载资料，所有技术支持项目共用。正式包可按产品线同时使用，演示包需单独加载。</p>
    <div className={styles.packList}>
      {lines.map(line => {
        const label = lineLabel(line)
        const slot = slots.find(entry => entry.line === line)
        const versions = history.filter(entry => lineForId(entry.pack_id) === line)
        const info = slot?.info
        const previous = slot && !info ? recent.find(entry => pathKey(entry.path) === pathKey(slot.path)) : undefined
        const loaded = !!info && !slot?.error
        const addLabel = slot ? '更换本地版本…' : '添加本地版本…'
        return <section key={line} className={styles.packSlot} aria-labelledby={'support-pack-' + line}>
          <div className={styles.packHeader}>
            <div className={styles.packTitle}>
              <h3 id={'support-pack-' + line}>{label}</h3>
              <span className={styles.packStatus} data-status={loaded ? 'loaded' : slot ? 'error' : 'empty'}>
                {loaded ? '在用' : slot ? '失效' : '未加载'}
              </span>
            </div>
            <div className={styles.actions}>
              <KitButton className="desktop-button" aria-label={label + ' ' + addLabel} disabled={busy}
                onClick={() => void run(api => api.choosePack(line))}>{addLabel}</KitButton>
              {slot && <KitButton className="desktop-button" disabled={busy} aria-label={label + ' 移除登记'}
                onClick={() => setRemoving({ line, path: slot.path })}>移除登记</KitButton>}
            </div>
          </div>
          {slot && <div className={styles.details}>
            {info && <>
              <div><strong>{info.title} · v{info.pack_version}</strong>
                <p className="settings-note">{info.pack_id} · 格式 v{info.format_version} · {info.built_at.slice(0, 10)}</p></div>
              {info.demo && <strong className={styles.demo}>演示包 · 内容为虚构示例，仅供演示</strong>}
            </>}
            {previous && <div><strong>{previous.title} · v{previous.pack_version}</strong><p className="settings-note">{previous.pack_id} · 上次登记</p></div>}
            {slot.error && <p className="desktop-error">{slot.error}</p>}
            <p className="settings-note" title={slot.path}>{slot.path}</p>
            {loaded && <p className="settings-note">{packContents(slot.stats)}</p>}
            {loaded && info.product_series.length > 0 && <p className="settings-note">{info.product_series.join('、')}</p>}
          </div>}
          {versions.length > 0 && <details className={styles.packHistory}>
            <summary aria-label={label + ' 最近版本'}>最近版本（{versions.length}）</summary>
            <ul>{versions.map(entry => <RecentVersion key={entry.path} entry={entry} line={line} slot={slot} busy={busy} run={run} />)}</ul>
          </details>}
        </section>
      })}
      {unclassified.length > 0 && <details className={`${styles.packHistory} ${styles.packSlot}`}>
        <summary>未分类的最近版本（{unclassified.length}）</summary>
        <p className="settings-note">恢复旧资源包时，请先指定适用产品线。</p>
        <ul>{unclassified.map(entry => <RecentVersion key={entry.path} entry={entry} busy={busy} run={run} />)}</ul>
      </details>}
    </div>
    {removal && <AlertDialog open title={`移除${lineLabel(removal.line)}资源包登记？`} confirmLabel="确认移除登记"
      onOpenChange={open => { if (!open) setRemoving(undefined) }} onConfirm={() => {
        setRemoving(undefined)
        void run(api => api.removePack(removal.line))
      }}>
      <p>所有技术支持项目都不再使用此资源包。本地文件保留，可重新加载。</p>
      <p className="settings-note">{removal.path}</p>
    </AlertDialog>}
  </>
}

/** Read a store, run one operation at a time and read it again. Late answers of a replaced client are dropped. */
function useStore<Client extends { read(): Promise<unknown> }>(client: Client | undefined, blocked: boolean) {
  type Snapshot = Awaited<ReturnType<Client['read']>>
  const [read, setRead] = useState<{ client: Client; snapshot: Snapshot }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const version = useRef(0)
  const busy = pending || blocked
  useEffect(() => {
    const current = ++version.current
    setRead(undefined)
    setError('')
    setPending(false)
    if (client) void client.read().then(value => {
      if (current === version.current) setRead({ client, snapshot: value as Snapshot })
    }).catch(reason => { if (current === version.current) setError(String(reason)) })
    return () => { version.current++ }
  }, [client])

  async function run(operation: (client: Client) => Promise<void>) {
    if (!client || busy) return
    const current = ++version.current
    setPending(true)
    setError('')
    try {
      await operation(client)
      if (current !== version.current) return
      const result = await client.read()
      if (current === version.current) setRead({ client, snapshot: result as Snapshot })
    } catch (reason) {
      if (current === version.current) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (current === version.current) setPending(false)
    }
  }
  return { snapshot: read && read.client === client ? read.snapshot : undefined, error, setError, busy, run }
}

function StoreError({ error, busy, retry }: { error: string; busy: boolean; retry(): void }) {
  return error ? <div className={styles.row} role="alert">
    <span className="desktop-error">{error}</span>
    <KitButton className="desktop-button" disabled={busy} onClick={retry}>重新读取</KitButton>
  </div> : null
}

/** Packs belong to this computer. An open support project runs the operations itself so its page stays current. */
export function PackLibrarySettings({ scope }: { scope?: SupportScope | undefined }) {
  const standalone = !scope
  const supported = !!window.hmiDesktop?.supportCall
  const [library, setLibrary] = useState<PackClient>()
  useEffect(() => {
    if (!standalone || !supported) return
    const opened = openPackLibrary()
    setLibrary(opened)
    return () => { setLibrary(undefined); opened.close() }
  }, [standalone, supported])
  const client: PackClient | undefined = scope ? scope.client : library
  const { snapshot, error, busy, run } = useStore<PackClient>(client, !!scope?.busy)
  const packs: PackSnapshot | undefined = snapshot
  return <section id="settings-packs" className="settings-group" aria-labelledby="settings-packs-title">
    <h2 id="settings-packs-title">资源包</h2>
    <div className={'settings-card ' + styles.card}>
      <StoreError error={error} busy={busy} retry={() => void run(async () => {})} />
      {!supported ? <p className="settings-note">请在画面工坊桌面程序中加载资源包。</p>
        : packs ? <PackSettings slots={packs.slots} recent={packs.recent} busy={busy} run={run} />
          : !error && <p className="settings-note" role="status">正在读取资源包…</p>}
    </div>
  </section>
}

export function SupportSettings({ scope, selection }: {
  scope?: SupportScope | undefined
  selection?: SupportProjects | undefined
}) {
  const [selectedId, setSelectedId] = useState(scope?.id ?? '')
  const initialTab = scope?.initialTab === 'data' ? 'data' : 'general'
  const [tab, setTab] = useState<Exclude<SupportTab, 'pack'>>(initialTab)
  const [copied, setCopied] = useState(false)
  const client = scope?.client
  const { snapshot, error, setError, busy, run } = useStore<SupportClient>(client, !!scope?.busy || !!selection?.busy)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  useEffect(() => { setCopied(false) }, [client])

  const project = selection?.projects.find(entry => entry.id === selectedId)
  const active = scope && (!project || project.id === scope.id)
  const info = snapshot?.info
  if (!active && !selection?.projects.length) return null
  return <section id="settings-support" className="settings-group" aria-labelledby="settings-support-title">
    <div className={styles.title}>
      <h2 id="settings-support-title">技术支持</h2>
      {active && <span title={scope.name}>{scope.name}</span>}
    </div>
    <div className={'settings-card ' + styles.card}>
      {selection && selection.projects.length > 0 && <div className={styles.picker}>
        <label htmlFor="settings-support-project" className="settings-label">技术支持项目</label>
        <div className={styles.pickerRow}>
          <NativeSelect id="settings-support-project" value={project?.id ?? ''} disabled={busy} title={project?.path}
            onChange={event => setSelectedId(event.currentTarget.value)}>
            <option value="" disabled>选择项目</option>
            {selection.projects.map(entry => <option key={entry.id} value={entry.id} disabled={!entry.available}>
              {entry.name} · {entry.path}{entry.available ? '' : '（不可用）'}
            </option>)}
          </NativeSelect>
          {!active && <KitButton className="desktop-button desktop-primary" disabled={busy || !project?.available}
            onClick={() => { if (project?.available) selection.openProject(project.id) }}>进入项目设置</KitButton>}
        </div>
      </div>}
      {!active ? <p className="settings-note">每个项目单独保存界面偏好和工单数据。资源包在上面统一加载。</p> : <>
        <div className={styles.tabs} role="group" aria-label="技术支持设置">
          {tabs.map(([id, name]) => <button key={id} type="button" aria-pressed={tab === id}
            onClick={() => setTab(id)}>{name}</button>)}
        </div>
        <StoreError error={error} busy={busy} retry={() => void run(async () => {})} />
        {!client ? <p className="settings-note">等待技术支持项目就绪。若项目不可用，请返回项目核对目录。</p>
          : !snapshot && !error && <p className="settings-note" role="status">正在读取项目设置…</p>}
        {snapshot && tab === 'general' && <>
          {preferences.map(({ key, label, fallback, options }) => <div className={styles.row} key={key}>
            <label htmlFor={'support-' + key}>{label}</label>
            <NativeSelect value={options.some(([value]) => value === snapshot.settings[key]) ? snapshot.settings[key] : fallback}
              id={'support-' + key} disabled={busy}
              onChange={event => { const value = event.currentTarget.value; void run(api => api.change(key, value)) }}>
              {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </NativeSelect>
          </div>)}
          <p className="settings-note">以上偏好只保存到当前技术支持项目。深浅色随画面工坊的外观设置切换。</p>
        </>}
        {snapshot && info && tab === 'data' && <>
          <strong>本周概览</strong>
          <p className="settings-note">{snapshot.week.troubleshoot_count} 次排查　{snapshot.week.pending_confirm} 条待确认{'　'}
            {snapshot.week.useful_rate == null ? '暂无评价' : Math.round(snapshot.week.useful_rate * 100) + '% 标为有用'}</p>
          <strong className={styles.subhead}>本机数据</strong>
          <div className={styles.details}>
            <span>{info.counts.sessions} 个会话　{info.counts.projects} 个现场　{info.counts.records} 条记录　{info.counts.rated} 条已评价　{info.counts.case_drafts} 份案例草稿</span>
            <span>数据库 v{info.userdb_schema_version} · {(info.userdb_bytes / 1024).toLocaleString()} KB</span>
            <span className="settings-note">{info.userdb_path}</span>
            <p className="settings-note">导出文件在数据库旁的「导出」文件夹中。复制项目文件夹不会带走这些数据。</p>
          </div>
          <div className={styles.actions}>
            <KitButton className="desktop-button" onClick={() => void navigator.clipboard.writeText(info.userdb_path)
              .then(() => setCopied(true)).catch(() => setError('复制失败，请手动复制路径。'))}>{copied ? '已复制' : '复制路径'}</KitButton>
            <KitButton className="desktop-button" disabled={busy} onClick={() => void run(api => api.openData())}>打开数据文件夹</KitButton>
          </div>
          <div className={styles.row}>
            <p className="settings-note">HMI Studio {info.version} · 技术支持 · 资源包格式 v1 至 v3</p>
            <KitButton className="desktop-button" disabled={busy} onClick={() => { scope.back(); client?.licenses() }}>查看开源许可</KitButton>
          </div>
        </>}
      </>}
    </div>
  </section>
}
