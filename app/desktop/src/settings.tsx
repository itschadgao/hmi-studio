import { lazy, Suspense, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { KitButton } from './ui-kit/index.tsx'
import { appearanceOptions, type Appearance } from './appearance.ts'
import { LicenseSection } from './license/client/LicenseSection.tsx'
import { ReleaseNotes } from './releaseNotes.tsx'
import { SoftwareUpdateSettings } from './softwareUpdates.tsx'
import { PackLibrarySettings, SupportSettings, type SupportProjects, type SupportScope } from './SupportSettings.tsx'
import { linkageAccess } from './linkageControl.ts'
import { ProjectContext } from './ProjectManagement.tsx'
import { useProjectToolsTheme } from './projectToolsTheme.ts'
import materials from './SettingsMaterials.module.css'
import styles from './SupportSettings.module.css'

export type SettingsSection = 'appearance' | 'updates' | 'mcp' | 'license' | 'support' | 'resources'

const MaterialLibrary = lazy(async () => {
  await import('../pm-module/components/project-tools.css')
  const { MaterialLibrary } = await import('../pm-module/components/project-tools.js')
  return { default: MaterialLibrary }
})

const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

function McpConfig() {
  const [config, setConfig] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [reviewCopied, setReviewCopied] = useState(false)
  const [workflowCopied, setWorkflowCopied] = useState(false)
  useEffect(() => {
    let current = true
    window.hmiDesktop.getMcpConfig().then(server => {
      if (current) setConfig(JSON.stringify({ mcpServers: { 'hmi-studio': server } }, null, 2))
    }).catch(reason => { if (current) setError(errorText(reason)) })
    return () => { current = false }
  }, [])
  return <>
    <p className="settings-note">将配置添加到支持本机 stdio 的 Agent，使用时保持画面工坊打开。升级后请更新客户端中的启动路径。</p>
    <label className="settings-label" htmlFor="mcp-config">MCP 服务配置</label>
    <textarea id="mcp-config" className="settings-code" readOnly rows={9} value={config} spellCheck={false} />
    {error && <p className="desktop-error" role="alert">{error}</p>}
    <div className="settings-row-end">
      <KitButton className="desktop-button desktop-primary" disabled={!config} onClick={() => {
        void navigator.clipboard.writeText(config).then(() => setCopied(true)).catch(reason => setError(errorText(reason)))
      }}>{copied ? '已复制' : '复制配置'}</KitButton>
    </div>
    <h3>工程自动化</h3>
    <p className="settings-note">Agent 可打开项目页面、批量编辑画面、准备变量和设备、搭建 3D 场景与工站。改写画面、变量、设备或联合运行配置前，会保留原有记录的历史副本。</p>
    <p className="settings-note">仅连接可信的本机 Agent。需要逐项确认时，请让 Agent 提交「Agent 草案」。删除和现场写入须在窗口另行确认。</p>
    <div className="settings-row-end">
      <KitButton className="desktop-button" onClick={() => {
        void navigator.clipboard.writeText('先调用 hmi_automation_guide 和 hmi_get_workbench_context，核对当前工作区及工程 ID。按我指定的目标操作。界面的工站对应 vsim，3D 场景对应 assembly，逻辑对应 sequence，场景和逻辑归在使用它们的工站下。同一台设备只建一个工站，新建前用 plc_list_vsims 查重，内部逻辑和外部程序都用它运行。搭建 3D 场景先调用 plc_list_assembly_models，优先复用设备库模板。读取 plc_get_scene_schema 的 placementExample，用 anchorsMm 和 placements 对齐安装面，不凭外形尺寸猜中心。先定基准、朝向和间隙，Y 向上，单位 mm。随动用 parent，纯传动用 source。先调用 plc_create_assembly 预检，根据 placementReport 核对零位世界坐标、重叠和入地提示，修正后再保存，然后用 hmi_apply_assembly 交给工站使用。外部程序控制工站时，用 hmi_save_line_plan 保存绑定，用 hmi_start_line 传 station_id 单独运行。库中没有符合需求的设备或我明确指定时再自建。写入前先预检，保留最新 revision 和返回的 historyId，写入后重新读取并核对。遇到冲突先停下，不要重放写入。涉及删除、现场写入或未保存编辑时请让我确认。')
          .then(() => setWorkflowCopied(true)).catch(reason => setError(errorText(reason)))
      }}>{workflowCopied ? '已复制自动化提示' : '复制自动化提示'}</KitButton>
    </div>
    <h3>只读联查</h3>
    <p className="settings-note">连接后，Agent 可读取当前页面、3D 场景编辑稿（含未保存的部件）及选中项，并对照工站已保存的逻辑和报告。检查过程只读。</p>
    <div className="settings-row-end">
      <KitButton className="desktop-button" onClick={() => {
        void navigator.clipboard.writeText('请先用 hmi_get_workbench_context 定位当前工作台。若在 3D 场景编辑页，用 plc_get_assembly 检查选中件的安装、传动与传感器。用 plc_review_vsim 追踪逻辑等待信号并核对报告版本、报警和覆盖缺口。请区分场景编辑稿与已保存的工站，只给出证据和复测建议，不修改工程。')
          .then(() => setReviewCopied(true)).catch(reason => setError(errorText(reason)))
      }}>{reviewCopied ? '已复制检查提示' : '复制 3D 调试检查提示'}</KitButton>
    </div>
    <p className="settings-note">在左侧选择客户项目，通过「项目概览 → 自动化工程」复制检查提示，或直接打开「Agent 联查」。仿真范围由「更新调试摘要」中的选择决定。</p>
  </>
}

function LinkageAccess() {
  const allowed = useSyncExternalStore(linkageAccess.subscribe, linkageAccess.snapshot)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { void linkageAccess.load().catch(reason => setError(errorText(reason))) }, [])
  return <>
    <h3>仿真联动</h3>
    <label className="settings-check">
      <input type="checkbox" checked={!!allowed} disabled={allowed === undefined || saving} aria-describedby="linkage-access-note"
        onChange={event => {
          setSaving(true)
          setError('')
          void linkageAccess.save(event.target.checked).catch(reason => setError(errorText(reason))).finally(() => setSaving(false))
        }} />
      <span>允许 Agent 控制仿真联动</span>
    </label>
    <p id="linkage-access-note" className="settings-note">打开后，Agent 可共享项目变量、连接本机 LinkScope、启停仿真和注入故障，不再逐项确认。LinkScope 流程若连接了真实设备，共享变量的变化可能写入设备。关闭后立即停止由 Agent 开启的共享和仿真。</p>
    {error && <p className="desktop-error" role="alert">{error}</p>}
  </>
}

/** Appearance preview: a miniature window in the colors that choice produces. */
function AppearanceSwatch({ id }: { id: Appearance }) {
  return <span className="appearance-swatch" data-appearance={id} aria-hidden="true">
    <span /><span /><span />
  </span>
}

function MaterialsSettings({ focused }: { focused: boolean }) {
  const hub = useContext(ProjectContext)
  const theme = useProjectToolsTheme()
  const [expanded, setExpanded] = useState(focused)
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => { if (focused) setExpanded(true) }, [focused])

  async function refresh() {
    if (!hub || hub.busy || refreshing) return
    setRefreshing(true)
    setMessage('')
    try { await hub.reload() } finally { setRefreshing(false) }
  }

  const data = hub?.data?.resources
  return <section id="settings-resources" className="settings-group" aria-labelledby="settings-resources-title">
    <h2 id="settings-resources-title">素材库</h2>
    <div className="settings-card">
      <div className={materials.toolbar}>
        {!expanded && <p className="settings-note">工程预设、规则文件和提示词模板</p>}
        <div className={materials.actions}>
          <button type="button" className="desktop-button" aria-expanded={expanded} aria-controls="settings-resource-library"
            onClick={() => { setExpanded(!expanded); setMessage('') }}>
            {expanded ? '收起素材库' : '打开素材库'}
          </button>
          {expanded && <KitButton className="desktop-button" disabled={!hub || !!hub.busy || refreshing}
            onClick={() => void refresh()}>{refreshing ? '正在刷新…' : '刷新素材库'}</KitButton>}
        </div>
      </div>
      <div id="settings-resource-library" hidden={!expanded}>
        {expanded && <>
          <p className={materials.status} role="status">{message}</p>
          {data ? <Suspense fallback={<p className="settings-note" role="status">正在打开素材库…</p>}>
            <MaterialLibrary data={data} {...theme} notify={setMessage} />
          </Suspense> : hub?.error
            ? <p className="desktop-error" role="alert">{hub.error}</p>
            : <p className="settings-note" role="status">{!hub ? '素材库暂不可用。'
              : hub.data ? '未读取到素材清单，请刷新重试。' : '正在读取素材库…'}</p>}
        </>}
      </div>
    </div>
  </section>
}

export function SettingsPage({ appearance, onAppearance, focus, support, supportProjects }: {
  appearance: Appearance
  onAppearance(next: Appearance): void
  focus?: SettingsSection | undefined
  support?: SupportScope | undefined
  supportProjects?: SupportProjects | undefined
}) {
  const page = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focus) return
    const target = focus === 'support' ? page.current : page.current?.querySelector('#settings-' + focus)
    target?.scrollIntoView?.({ block: 'start' })
  }, [focus])
  return <div className="settings-page" ref={page}>
    {support ? <div className={styles.heading}><h1>设置</h1>
      <KitButton className="desktop-button" disabled={support.busy} onClick={support.back}>返回技术支持</KitButton>
    </div> : <h1>设置</h1>}
    <PackLibrarySettings key={'packs:' + (support?.id ?? '')} scope={support} />
    <SupportSettings key={support?.id} scope={support} selection={supportProjects} />
    <MaterialsSettings focused={focus === 'resources'} />
    <section id="settings-appearance" className="settings-group" aria-labelledby="settings-appearance-title">
      <h2 id="settings-appearance-title">外观</h2>
      <div className="settings-card">
        <div className="appearance-options" role="radiogroup" aria-label="外观">
          {appearanceOptions.map(option => <button key={option.id} type="button" role="radio"
            aria-checked={appearance === option.id} className="appearance-option" onClick={() => onAppearance(option.id)}>
            <AppearanceSwatch id={option.id} />
            <span>{option.label}</span>
          </button>)}
        </div>
        <p className="settings-note">选择“跟随系统”时，画面工坊随 Windows 的深浅色设置切换。HMI 画面本身的颜色不受影响。</p>
      </div>
    </section>
    <section id="settings-updates" className="settings-group" aria-labelledby="settings-updates-title">
      <h2 id="settings-updates-title">软件更新</h2>
      <SoftwareUpdateSettings />
    </section>
    <ReleaseNotes />
    <section id="settings-mcp" className="settings-group" aria-labelledby="settings-mcp-title">
      <h2 id="settings-mcp-title">MCP 接入</h2>
      <div className="settings-card">
        <p className="settings-note">技术支持项目的 MCP 连接已关闭。以下配置不开放工单或资源包访问权限。</p>
        <LinkageAccess />
        <McpConfig />
      </div>
    </section>
    <section id="settings-license" className="settings-group" aria-labelledby="settings-license-title">
      <h2 id="settings-license-title">软件授权</h2>
      <div className="settings-license"><LicenseSection /></div>
    </section>
  </div>
}
