import { useLayoutEffect, useRef, useState } from 'react'
import type { Management } from './ProjectManagement.tsx'
import type { ProjectRow } from './projectCatalog.ts'
import type { SupportClient, SupportTab } from '../support/src/preferences.ts'
import type { DeviceRoute } from '../support/src/types.ts'
import { deviceArgs, verifySource } from './deviceSupport.ts'
import { selectStore } from './packLibrary.ts'
import type { RegisterPlcLeave } from './plc/navigation.tsx'
import { Dialog, KitButton, TextField } from './ui-kit/index.tsx'
import styles from './SupportProject.module.css'

export function SupportIcon() {
  return <svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 14v-3a9 9 0 0 1 18 0v5a5 5 0 0 1-5 5h-4M3 11h4v6H5a2 2 0 0 1-2-2zM21 11h-4v6h3" />
  </svg>
}

export function ProjectCategory({ selected, choose, disabled, blank, onBlank }: {
  blank?: boolean; onBlank?(): void
  selected: boolean; choose(value: boolean): void; disabled: boolean
}) {
  return <div className={styles.category} role="group" aria-label="项目类目">
    <button type="button" disabled={disabled} aria-pressed={!selected && !blank} onClick={() => choose(false)}>自动化与软件</button>
    {onBlank && <button type="button" disabled={disabled} aria-pressed={!!blank} onClick={onBlank}>空白项目</button>}
    <button type="button" disabled={disabled} aria-pressed={selected} onClick={() => choose(true)}>
      <SupportIcon />技术支持
    </button>
  </div>
}

const locationKey = 'hmi-studio:project-location'
/** New projects start in the folder chosen last time. */
function useLocation() {
  const [location, setLocation] = useState(() => { try { return localStorage.getItem(locationKey) ?? '' } catch { return '' } })
  return [location, (next: string) => {
    setLocation(next)
    try {
      if (next) localStorage.setItem(locationKey, next)
      else localStorage.removeItem(locationKey)
    } catch { /* Only the suggestion is lost. */ }
  }] as const
}

/** A project without template folders. Screens, PLC and simulation files are added to it afterwards. */
export function BlankProject({ hub }: { hub: Management }) {
  const [name, setName] = useState('')
  const [parent, setLocation] = useLocation()
  const [error, setError] = useState('')
  return <form className={styles.form} onSubmit={event => {
    event.preventDefault()
    if (hub.busy) return
    if (name.trim()) hub.createProject(name.trim(), parent)
    else setError('请填写项目名称。')
  }}>
    <h3>新建空白项目</h3>
    <p>项目有自己的变量中心和设备台账。建好后右键该项目，从「添加工程」加入触摸屏、PLC 和工站。</p>
    <div className={styles.field}>
      <strong>项目名称</strong>
      <TextField label="空白项目名称" autoFocus maxLength={64} value={name} onChange={setName} placeholder="例如 包装线调试" />
    </div>
    <div className={styles.field}>
      <strong>项目位置</strong>
      <div className={styles.location}>
        <span>{parent ? parent.replace(/[\\/]+$/, '') : '画面工坊数据目录下的 workspaces'}{name.trim() ? '\\' + name.trim() : ''}</span>
        {parent && <KitButton className="desktop-button" disabled={hub.busy} onClick={() => setLocation('')}>默认位置</KitButton>}
        <KitButton className="desktop-button" disabled={hub.busy} onClick={() => {
          setError('')
          void window.hmiDesktop.pickWorkspace().then(folder => { if (folder) setLocation(folder) })
            .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
        }}>更改…</KitButton>
      </div>
    </div>
    {error && <div role="alert" className="desktop-error">{error}</div>}
    <KitButton disabled={hub.busy} className="desktop-button desktop-primary" type="submit">创建并打开</KitButton>
  </form>
}

export function SupportForm({ hub, attach }: { hub: Management; attach: boolean }) {
  const [name, setName] = useState('')
  const [saved, save] = useLocation()
  const [source, setSource] = useState('')
  const [error, setError] = useState('')
  const parent = attach ? source : saved
  const running = useRef(false)
  async function perform(action: () => Promise<void>) {
    if (running.current || hub.busy) return
    running.current = true
    hub.setBusy(true)
    setError('')
    try { await action() }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { running.current = false; hub.setBusy(false) }
  }
  function submit() {
    if (attach && !parent) { setError('请选择原技术支持项目文件夹。'); return }
    if (!attach && !name.trim()) { setError('请填写项目名称。'); return }
    void perform(() => hub.registerSupport(attach ? { path: parent } : { name: name.trim(), parent }))
  }
  return <form className={styles.form} onSubmit={e => { e.preventDefault(); submit() }}>
    <h3>{attach ? '重新登记技术支持项目' : '新建技术支持项目'}</h3>
    <p>{attach ? '选择本机原项目文件夹，其中应保留 HMIStudio.support.json。重新登记后可继续使用该项目的工单和设置。'
      : '受理工单、管理现场档案、查阅手册和整理报告。本地资源包在「设置 → 资源包」中加载，所有项目共用。'}</p>
    {!attach && <div className={styles.field}>
      <strong>项目名称</strong>
      <TextField label="技术支持项目名称" autoFocus maxLength={64} value={name} onChange={setName} placeholder="例如 华东区售后支持" />
    </div>}
    <div className={styles.field}>
      <strong>{attach ? '原项目文件夹' : '项目位置'}</strong>
      <div className={styles.location}>
        <span>{parent || (attach ? '尚未选择文件夹' : '画面工坊数据目录下的 support-projects')}{!attach && name.trim() ? '\\' + name.trim() : ''}</span>
        {!attach && parent && <KitButton className="desktop-button" disabled={hub.busy} onClick={() => save('')}>默认位置</KitButton>}
        <KitButton className="desktop-button" disabled={hub.busy} onClick={() => void perform(async () => {
          const folder = await window.hmiDesktop.pickWorkspace()
          if (folder) (attach ? setSource : save)(folder)
        })}>{attach ? '选择文件夹…' : '更改…'}</KitButton>
      </div>
    </div>
    <p>工单和设置按项目保存在本机。项目文件夹只存放识别信息，复制文件夹不会带走工单。</p>
    {error && <div role="alert" className="desktop-error">{error}</div>}
    <KitButton disabled={hub.busy} className="desktop-button desktop-primary" type="submit">
      {attach ? '登记并打开' : '创建并打开'}
    </KitButton>
  </form>
}

interface SupportBridge {
  name(source: Window): string
  device(source: Window): DeviceRoute | null
  invoke(source: Window, command: string, args?: Record<string, unknown>): Promise<unknown>
  settings(source: Window, tab: SupportTab): void
  ready(source: Window, client: SupportClient): void
  dirty(source: Window, value: boolean): void
}

declare global {
  interface Window { hmiSupport?: SupportBridge }
}

export function SupportWorkbench({ row, setDraft, setBusy, registerLeave, openSettings, bindClient, device }: {
  device?: DeviceRoute | undefined
  row: ProjectRow; setDraft: Management['setDraft']; setBusy: Management['setBusy']; registerLeave: RegisterPlcLeave
  openSettings(tab: SupportTab): void
  bindClient(client: SupportClient | undefined): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [issue, setIssue] = useState('')
  const [proceed, setProceed] = useState<(() => void) | null>(null)
  const [attempt, setAttempt] = useState(0)
  const id = row.supportId
  // A device visit and the standalone view can share an ID and URL. The document captures
  // its bridge at load time, so never reuse the old frame across these routes.
  const frameKey = JSON.stringify([attempt, id, device?.source.workspaceId, device?.source.deviceId, device?.action])
  const projectName = useRef(row.name)
  projectName.current = row.name
  useLayoutEffect(() => {
    if (!id || !row.available || !window.hmiDesktop?.supportCall) { setStatus('failed'); return }
    setStatus('loading')
    const element = frame.current!
    const syncTheme = () => element.contentDocument?.documentElement?.toggleAttribute(
      'data-studio-dark-theme', document.body.hasAttribute('data-studio-dark-theme'))
    const themeObserver = new MutationObserver(syncTheme)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-studio-dark-theme'] })
    element.addEventListener('load', syncTheme)
    let active = true, dirty = false, pending = 0
    const owns = (source: Window) => active && source === element.contentWindow
    const unregister = registerLeave(next => {
      if (pending) return
      if (dirty) setProceed(() => () => next(false))
      else next(true)
    }, () => pending ? 'busy' : dirty ? 'dirty' : undefined)
    const timeout = window.setTimeout(() => setStatus('failed'), 20000)
    // Project identity comes only from the selected row. Ignore late messages from a disposed document.
    const bridge: SupportBridge = {
      name: source => owns(source) ? projectName.current : '',
      device: source => owns(source) && device ? structuredClone(device) : null,
      settings(source, tab) {
        if (owns(source)) openSettings(tab)
      },
      ready(source, client) {
        if (!owns(source)) return
        syncTheme()
        bindClient(client)
        window.clearTimeout(timeout)
        setStatus('ready')
      },
      dirty(source, value) {
        if (!owns(source)) return
        dirty = !!value
        setDraft(dirty)
      },
      async invoke(source, command, args) {
        if (!owns(source)) throw new Error('技术支持项目已切换')
        if (++pending === 1) setBusy(true)
        try {
          if (command === 'create_device_ticket') {
            if (!device) throw new Error('请从设备台账受理设备工单。')
            args = deviceArgs(device, args)
            await verifySource(device.source, id)
            if (!owns(source)) throw new Error('来源工程已切换')
          }
          if (command === 'list_device_tickets') {
            if (!device) throw new Error('请先选择台账设备。')
            args = { workspaceId: device.source.workspaceId, deviceId: device.source.deviceId }
          }
          const result = await window.hmiDesktop.supportCall(id, command, args)
          if (!owns(source)) throw new Error('技术支持项目已切换')
          return result
        } finally {
          if (--pending === 0 && active) setBusy(false)
        }
      },
    }
    void selectStore(id, 'open_project').then(() => {
      if (!active) return
      window.hmiSupport = bridge
      element.src = '/support/index.html#' + id
    }).catch(reason => {
      if (!active) return
      setIssue(String(reason))
      setStatus('failed')
    })
    return () => {
      active = false
      themeObserver.disconnect()
      element.removeEventListener('load', syncTheme)
      bindClient(undefined)
      window.clearTimeout(timeout)
      unregister()
      if (window.hmiSupport === bridge) delete window.hmiSupport
      setDraft(false)
      if (pending) setBusy(false)
      void selectStore(id, 'close_project')
    }
  }, [id, row.available, setDraft, setBusy, registerLeave, attempt, bindClient, openSettings, device])

  return <main className={styles.workbench}>
    <iframe key={frameKey} ref={frame} title={'技术支持 · ' + row.name} />
    {status !== 'ready' && <div className={styles.loading} role="status">
      {status === 'loading' ? '正在打开技术支持…' : !row.available ? '项目文件夹或标记不可用，请核对原目录。' : <>
        无法打开技术支持。{issue || '请确认使用已更新的画面工坊桌面程序。'}
        <KitButton className="desktop-button" onClick={() => { setStatus('loading'); setAttempt(n => n + 1) }}>重试</KitButton>
      </>}
    </div>}
    {proceed && <Dialog open title="离开技术支持项目？" confirmLabel="放弃并离开" cancelLabel="继续编辑"
      onOpenChange={open => { if (!open) setProceed(null) }}
      onConfirm={() => { setProceed(null); proceed() }}>
      「{row.name}」还有未提交的内容。离开后将丢弃未保存的输入或草稿。
    </Dialog>}
  </main>
}
