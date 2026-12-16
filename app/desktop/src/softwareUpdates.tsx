import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { ApiError, hmiFetch } from './workbench/api/hmiApi.ts'

type Channel = 'stable' | 'test'
type Phase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
type Preferences = { automatic: boolean; channel: Channel }
type UpdateAction =
  | (Preferences & { action: 'configure' })
  | { action: 'check' | 'download' | 'cancel' }

interface UpdateStatus extends Preferences {
  current: string
  repository: string
  supported: boolean
  configured: boolean
  phase: Phase
  lastCheck: number | null
  message: string
  release?: { version: string; notes: string; size: number; cached?: boolean }
  received?: number
  installBlocked?: boolean
  installing?: boolean
  installedVersion?: string
}

type UpdateSession = {
  status: UpdateStatus | undefined
  pending: UpdateAction['action'] | null
  error: string
  snapshot(): { status?: UpdateStatus; pending: UpdateSession['pending'] }
  refresh(signal?: AbortSignal): Promise<UpdateStatus | undefined>
  send(action: UpdateAction): Promise<boolean>
  requestClose(): void
}

const UpdatesContext = createContext<UpdateSession | null>(null)
const redact = (text: string) => text.replace(/\b(?:github_pat_|gh[pousr]_)[a-zA-Z0-9_]+/g, '［令牌已隐藏］')

export function SoftwareUpdatesProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<UpdateStatus>()
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<UpdateSession['pending']>(null)
  const [starting, setStarting] = useState(true)
  const revision = useRef(0)
  const live = useRef<ReturnType<UpdateSession['snapshot']>>({ pending: null })
  const request = useRef(0)
  const applied = useRef(0)
  const updateStatus = useCallback((next: UpdateStatus) => {
    live.current.status = next
    setStatus(next)
  }, [])
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (live.current.pending) return
    const before = revision.current
    const read = ++request.current
    try {
      const next = await hmiFetch<UpdateStatus>('/updates', 'GET', undefined, signal)
      if (!signal?.aborted && before === revision.current) {
        if (read >= applied.current) {
          applied.current = read
          updateStatus(next)
          setReadError('')
        }
        return live.current.status
      }
    } catch {
      if (!signal?.aborted && before === revision.current && read >= applied.current) {
        setReadError('暂时无法读取本机更新状态，请重试。')
      }
    }
  }, [updateStatus])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    const timer = window.setTimeout(() => setStarting(false), 15_000)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [refresh])

  const busy = status?.phase === 'checking' || status?.phase === 'downloading'
  const delay = status?.supported && status.installing ? 2_000
    : status?.supported && status.configured
      ? busy ? 1_000 : status.phase === 'ready' ? 3_000 : status.automatic ? (starting ? 3_000 : 60_000) : null
      : null
  useEffect(() => {
    if (delay === null || pending) return
    const controller = new AbortController()
    let timer: number
    const schedule = () => {
      timer = window.setTimeout(() => {
        void refresh(controller.signal).then(() => { if (!controller.signal.aborted) schedule() })
      }, delay)
    }
    schedule()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [delay, pending, refresh])

  async function send(action: UpdateAction) {
    if (live.current.pending) return false
    live.current.pending = action.action
    revision.current += 1
    setPending(action.action)
    setError('')
    try {
      const next = await hmiFetch<UpdateStatus>('/updates', 'POST', action)
      updateStatus(next)
      return true
    } catch (reason) {
      setError(reason instanceof ApiError ? redact(reason.message) : '本机更新服务暂时无响应，请重试。')
      return false
    } finally {
      revision.current += 1
      live.current.pending = null
      setPending(null)
    }
  }

  function requestClose() {
    void window.hmiDesktop.windowControl?.('close').catch(() => setError('暂时无法关闭工作台，请重试。'))
  }

  return <UpdatesContext.Provider value={{ status, pending, error: status ? error : readError,
    snapshot: () => live.current, refresh, send, requestClose }}>{children}</UpdatesContext.Provider>
}

const phases: Record<Phase, string> = {
  idle: '暂无可安装的新版',
  checking: '正在检查更新…',
  available: '发现新版本',
  downloading: '正在下载并验证更新…',
  ready: '已下载并通过验证',
  error: '更新遇到问题',
}
const channelLabels: Record<Channel, string> = { stable: '稳定版', test: '测试版' }
const checkTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const sizeFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const sizeText = (bytes: number) => sizeFormat.format(bytes / 1024 / 1024) + ' MB'
const installBlocked = '请先停止仿真、变量共享和外部数据源，并等待正在进行的操作结束。安装包已保留。'

export function SoftwareUpdateCloseGuard({ onClose }: { onClose(): void }) {
  const updates = useContext(UpdatesContext)!
  const current = useRef({ updates, onClose })
  current.current = { updates, onClose }
  const [prompt, setPrompt] = useState<'download' | 'blocked' | 'unavailable' | null>(null)
  const checking = useRef(false)
  const [checkingStatus, setCheckingStatus] = useState(false)
  const checkClose = useCallback(async () => {
    if (checking.current) return
    const { snapshot, refresh } = current.current.updates
    const { status, pending } = snapshot()
    if (pending === 'download' || pending === 'cancel') {
      setPrompt('download')
      return
    }
    if (status?.supported && (status.phase === 'ready' || status.phase === 'downloading')) {
      checking.current = true
      setCheckingStatus(true)
      const next = await refresh(AbortSignal.timeout(3_000))
      checking.current = false
      setCheckingStatus(false)
      if (!next) { setPrompt('unavailable'); return }
      if (next.phase === 'downloading') { setPrompt('download'); return }
      if (next.phase === 'ready' && next.installBlocked) { setPrompt('blocked'); return }
    }
    setPrompt(null)
    current.current.onClose()
  }, [])
  useEffect(() => window.hmiDesktop.onPrepareClose(() => { void checkClose() }), [checkClose])

  if (!prompt) return null
  const { status, pending, error, send } = updates
  const ready = status?.phase === 'ready'
  const downloading = pending === 'download' || pending === 'cancel' || status?.phase === 'downloading'
  const busy = checkingStatus || pending !== null
  const stay = () => {
    if (checking.current || current.current.updates.snapshot().pending === 'cancel') return
    setPrompt(null)
    window.hmiDesktop.finishClose(false)
  }
  const cancelAndExit = async () => {
    if (!await send({ action: 'cancel' })) return
    setPrompt(null)
    current.current.onClose()
  }
  const title = prompt === 'blocked' ? '暂时无法退出并安装'
    : prompt === 'unavailable' ? '暂时无法确认更新状态'
    : downloading ? '更新正在下载' : ready ? '更新已就绪' : '更新下载已结束'
  return <Dialog open hideActions title={title} onOpenChange={open => { if (!open) stay() }}>
    <p>{prompt === 'blocked' ? installBlocked
      : prompt === 'unavailable' ? '请重新确认下载和安装状态，或返回工作台继续工作。'
      : downloading ? '请等待下载和验证完成，或明确取消下载后退出。'
      : ready ? '退出后将显示安装进度。请等更新完成，再从开始菜单打开 HMI Studio。'
      : status?.message ? redact(status.message) : '可返回软件更新查看详情。'}</p>
    {error && <p className="desktop-error" role="alert">{error}</p>}
    <footer>
      <KitButton disabled={checkingStatus || pending === 'cancel'} onClick={stay}>
        {prompt === 'download' && downloading ? '继续等待' : '返回工作台'}
      </KitButton>
      {prompt !== 'blocked' && (prompt === 'download' && downloading
        ? <KitButton disabled={busy} onClick={() => void cancelAndExit()}>
          {pending === 'cancel' ? '正在取消…' : '取消下载并退出'}
        </KitButton>
        : <KitButton disabled={busy} onClick={() => void checkClose()}>
          {checkingStatus ? '正在确认…' : prompt === 'unavailable' ? '重新确认' : ready ? '立即退出并安装' : '退出工作台'}
        </KitButton>)}
    </footer>
  </Dialog>
}

export function SoftwareUpdateSettings() {
  const updates = useContext(UpdatesContext)
  const [draft, setDraft] = useState<Preferences>()
  if (!updates) return null
  const { status, pending, error, refresh, send, requestClose } = updates
  if (!status) return <div className="settings-card">
    {error ? <>
      <p className="desktop-error" role="alert">{error}</p>
      <div className="settings-update-actions">
        <KitButton className="desktop-button" onClick={() => void refresh()}>重新读取状态</KitButton>
      </div>
    </> : <p className="settings-note" role="status">正在读取本机更新状态…</p>}
  </div>
  if (!status.supported) return <div className="settings-card">
    <p className="settings-note">当前版本 {status.current}。通过正式 Windows 安装包启动后可使用软件更新。预览和源码运行不会连接 GitHub。</p>
  </div>

  const preferences = draft ?? status
  const working = status.installing === true || pending !== null || status.phase === 'checking' || status.phase === 'downloading'
  const ready = status.phase === 'ready'
  const { release } = status
  const cached = status.phase === 'available' && release?.cached === true
  const lastCheck = status.lastCheck ? new Date(status.lastCheck) : null
  const preferencesChanged = preferences.channel !== status.channel || preferences.automatic !== status.automatic
  const canSave = !working && !ready && (!status.configured || preferencesChanged)
  const canCancel = !status.installing && !pending && (status.phase === 'downloading' || ready)
  const statusHeading = status.installing ? '正在安装新版…'
    : status.installedVersion ? '新版已安装' : !status.configured ? '请重新保存更新设置'
    : pending === 'check' ? phases.checking
    : pending === 'download' ? (cached ? '正在重新安排安装…' : phases.downloading)
    : cached ? '已有保留的安装包' : phases[status.phase]
  const statusMessage = status.message && redact(status.message)
  const downloaded = status.phase === 'downloading' && typeof status.received === 'number'
    ? Math.max(0, status.received) : undefined

  async function save() {
    if (!canSave) return
    const { automatic, channel } = preferences
    if (await send({ action: 'configure', automatic, channel })) setDraft(undefined)
  }

  return <>
    <div className="settings-card">
      <dl className="settings-update-info">
        <dt>当前版本</dt><dd>{status.current}</dd>
        <dt>最近检查</dt><dd>{lastCheck ? checkTime.format(lastCheck) : '尚未检查'}</dd>
      </dl>
      <div className="settings-update-status">
        <p className="settings-update-state" role="status">{statusHeading}</p>
        {statusMessage && statusMessage !== statusHeading && <p className="settings-note">{statusMessage}</p>}
        {release && <div className="settings-update-release">
          <strong>版本 {release.version}{release.size > 0 ? ' · ' + sizeText(release.size) : ''}</strong>
          {release.notes && <p>{redact(release.notes)}</p>}
        </div>}
        {status.phase === 'downloading' && <div className="settings-update-progress">
          <progress aria-label="更新下载进度"
            max={release?.size && release.size > 0 ? release.size : 1}
            value={release?.size && downloaded !== undefined ? Math.min(downloaded, release.size) : undefined} />
          {downloaded !== undefined && <span className="settings-note">{sizeText(downloaded)}</span>}
        </div>}
        {ready && <p className="settings-note">{status.installBlocked ? installBlocked
          : '退出后将显示安装进度。请等更新完成，再从开始菜单打开 HMI Studio。'}</p>}
        {error && <p className="desktop-error" role="alert">{error}</p>}
      </div>
      {status.configured && <div className="settings-update-actions">
        {canCancel && <KitButton className="desktop-button" onClick={() => void send({ action: 'cancel' })}>
          {ready ? '取消安装' : '取消下载'}
        </KitButton>}
        {!ready && status.phase !== 'downloading' && <KitButton className="desktop-button" disabled={working}
          onClick={() => void send({ action: 'check' })}>检查更新</KitButton>}
        {status.phase === 'available' && release && <KitButton className="desktop-button desktop-primary" disabled={working}
          onClick={() => void send({ action: 'download' })}>{cached ? '重新安排安装' : '下载并在退出后安装'}</KitButton>}
        {ready && <KitButton className="desktop-button desktop-primary" disabled={working} onClick={requestClose}>
          立即退出并安装
        </KitButton>}
        {pending === 'cancel' && <span className="settings-note" role="status">正在取消…</span>}
      </div>}
    </div>
    <div className="settings-card">
      <p className="settings-update-state">更新来源 <span className="settings-update-repository">{status.repository}</span></p>
      <p className="settings-note">无需登录 GitHub。自动检查每天运行一次，确认后才下载安装包。验签通过后，软件会在正常退出时安装新版。</p>
      <label className="settings-update-field">
        <span className="settings-label">更新通道</span>
        <NativeSelect className="hmi-field" value={preferences.channel} disabled={working || ready}
          onChange={event => setDraft({ automatic: preferences.automatic, channel: event.currentTarget.value as Channel })}>
          {Object.entries(channelLabels).map(([channel, label]) => <option key={channel} value={channel}>{label}</option>)}
        </NativeSelect>
      </label>
      <label className="settings-update-checkbox">
        <input type="checkbox" checked={preferences.automatic} disabled={working || ready}
          onChange={event => setDraft({ automatic: event.currentTarget.checked, channel: preferences.channel })} />
        自动检查更新
      </label>
      <div className="settings-update-actions">
        <KitButton className="desktop-button desktop-primary" disabled={!canSave} onClick={() => void save()}>
          {pending === 'configure' ? '正在保存…' : '保存设置'}
        </KitButton>
      </div>
    </div>
  </>
}

export function SoftwareUpdateNotice({ hidden, onOpen }: { hidden: boolean; onOpen(): void }) {
  const updates = useContext(UpdatesContext)
  const status = updates?.status
  const [dismissed, setDismissed] = useState('')
  if (!updates || !status?.supported || hidden) return null
  if (!status.installing && !status.installedVersion && (!status.configured ||
    (status.phase !== 'available' && status.phase !== 'ready' && status.phase !== 'error'))) return null
  const version = status.release?.version
  const ready = status.phase === 'ready'
  const cached = status.phase === 'available' && status.release?.cached === true
  const key = status.installing ? 'installing' : status.installedVersion ? `installed:${status.installedVersion}`
    : `${status.phase}:${version ?? ''}:${cached}`
  if (dismissed === key) return null
  return <div className="desktop-update-notice">
    <span role="status">{status.installing ? redact(status.message || '正在安装新版…')
      : status.installedVersion ? redact(status.message || `已安装 ${status.installedVersion}，请从开始菜单打开新版。`)
      : ready ? (version ? `版本 ${version} ` : '新版') + '已就绪，将在正常退出后安装'
      : cached ? '上次安装未完成，已保留安装包。可检查更新或重新安排安装。'
      : status.phase === 'error' ? redact(status.message || phases.error)
      : version ? `画面工坊 ${version} 可更新` : '画面工坊有可用更新'}</span>
    <div className="settings-update-actions">
      <KitButton className="desktop-button" onClick={onOpen}>查看更新</KitButton>
      {ready && <KitButton className="desktop-button desktop-primary" disabled={updates.pending !== null}
        onClick={updates.requestClose}>立即退出并安装</KitButton>}
      <KitButton className="desktop-button" onClick={() => setDismissed(key)}>{ready ? '知道了' : '稍后'}</KitButton>
    </div>
  </div>
}
