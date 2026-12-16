import { Dialog, TextField, Select } from '../../ui-kit/index.tsx'
import { IconCloseOutlineRegular } from '../../ui-primitives.ts'
import { useEffect, useState } from 'react'
import type { createHmiApi, PortalProject, PortalState } from '../api/hmiApi.ts'
import type { Project } from '../domain/model.ts'
import styles from './Workbench.module.css'

interface Props {
  readonly api: ReturnType<typeof createHmiApi>
  readonly project: Project
  readonly pageId: string
  readonly onAdopt: (project: Project, pageId?: string) => void
  readonly flushDraft: () => Promise<boolean>
  readonly onReceipt?: (state: PortalState) => void
}

export function SiemensConnection(props: Props) {
  return <Connection key={props.project.id} {...props} />
}

function Connection({ api, project, pageId, onAdopt, flushDraft, onReceipt }: Props) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<PortalState | null>(null)
  const [instances, setInstances] = useState<{id: number; instanceKey: string; projectPath: string}[]>([])
  const [pid, setPid] = useState(0)
  const [projects, setProjects] = useState<PortalProject[]>([])
  const [path, setPath] = useState('')
  const [device, setDevice] = useState('')
  const [screen, setScreen] = useState('')
  const [screenWindowPath, setWindowPath] = useState('')
  const [mode, setMode] = useState<'existing' | 'create'>('existing')
  const [message, setMessage] = useState('')
  const [reviewedRevision, setReviewedRevision] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const target = projects.find(item => item.path === path)
  const deviceInfo = target?.devices.find(item => item.name === device)
  const remote = deviceInfo?.screens.find(item => item.name === screen)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (): Promise<void> => {
      try {
        const next = await api.portalState(project.id)
        if (active) setState(next)
      } catch {
        if (active) setState(null)
      } finally {
        if (active) timer = setTimeout(() => void refresh(), 2500)
      }
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [api, project.id])

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setMessage('')
    try { await action() }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  async function discover() {
    setInstances([]); setProjects([]); setPid(0); setPath(''); setDevice(''); setScreen('')
    const result = await api.portalInstances()
    setInstances(result.instances)
    if (!result.instances.length) setMessage(result.reason || '请先用博途 V21.0 打开 Unified 工程，再刷新实例。')
  }
  async function selectInstance(id: number) {
    setPid(id); setPath(''); setDevice(''); setScreen(''); setProjects([])
    if (!id) return
    const result = await api.portalTargets(id)
    setProjects(result.projects)
    if (!result.projects.some(p => p.devices.length)) setMessage('所选实例没有可用的 Unified HMI 设备。')
  }
  async function bind() {
    const instance = instances.find(item=>item.id===pid)
    if (!target || !instance || !deviceInfo || !screen.trim()) return
    if (!await flushDraft()) throw new Error('请先保存或处理本地草稿冲突')
    const saved = await api.getProject(project.id)
    const result = await api.connectPortal(saved.id, { processId: pid, instanceKey:instance.instanceKey, tiaProject: target.name,
      projectPath: target.path, device, screen: screen.trim(), pageId, mode, expectedRevision: saved.revision,
      ...(screenWindowPath.trim() ? {screenWindowPath:screenWindowPath.trim()} : {}) })
    onAdopt(result.project, result.status.target?.pageId)
    setState(result.status); setOpen(false)
    onReceipt?.(result.status)
  }
  const bound = state?.target
  const indicator = state?.state === 'paused' ? '同步已暂停' : state?.state === 'syncing' ? '同步中'
    : state?.connected ? '已连接' : '离线创作'
  return <>
    <button type="button" className={styles.btnSecondary} title={bound ? `${bound.tiaProject} / ${bound.device} / ${bound.screen}` : '连接博途 V21.0'}
      onClick={() => { setOpen(true); if (!state?.connected) void perform(discover) }}>
      {indicator} · {state?.connected && bound ? `${bound.tiaProject} / ${bound.device} / ${bound.screen}` : '连接博途'}
    </button>
    {open && <Dialog bare open title="连接博途 V21.0" onOpenChange={value => { if (!busy) setOpen(value) }}>
      <form onSubmit={event => { event.preventDefault(); void perform(bind) }}>
        <header><h2 id="portal-connect-title">连接博途 V21.0</h2><span className={styles.statusNote}>{indicator}</span><button type="button" className={styles.btnIcon} aria-label="关闭连接窗口" title="关闭连接窗口" disabled={busy} onClick={() => setOpen(false)}><IconCloseOutlineRegular /></button></header>
        <div className={`${styles.wizardBody} ${styles.modalBody}`}>
          {bound && <p>{bound.tiaProject} / {bound.device} / {bound.screen}</p>}
          {state?.reason && <p className={styles.modalError} role="alert">{state.reason}</p>}
          {bound && state?.confirmedRevision != null && <button type="button" className={styles.btnSecondary} disabled={busy}
            onClick={() => void perform(async () => {
              if (!await flushDraft()) throw new Error('请先保存本地草稿')
              const diff = await api.comparePortal(project.id)
              setReviewedRevision(diff.canResume ? diff.localRevision : null)
              setMessage(`相对已确认修订 ${diff.baseRevision}，本地变化：${diff.local.join('、') || '无'}。博途变化：${diff.remote.join('、') || '无'}。`)
            })}>核对本地与博途变化</button>}
          {bound && !state?.connected && reviewedRevision !== null &&
            <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void perform(async () => {
              if (!await flushDraft()) throw new Error('请先保存本地草稿')
              const receipt = await api.resumePortal(project.id, reviewedRevision)
              setState(receipt)
              onReceipt?.(receipt)
              setReviewedRevision(null); setOpen(false)
            })}>恢复绑定并同步本地差异</button>}
          {state?.connected ? <p>画面修改经读回确认后更新同步状态。请在博途中保存工程。已确认修订 {state.confirmedRevision}。</p> : <>
            <label>博途实例<Select label="博途实例" value={String(pid)} disabled={busy} onChange={value => void perform(() => selectInstance(Number(value)))} options={[{value:'0',label:'选择已打开的实例'},...instances.map(i=>({value:String(i.id),label:`${i.projectPath || 'TIA Portal'} · ${i.id}`}))]}/></label>
            {projects.length > 0 && <label>工程<Select label="工程" value={path} disabled={busy} onChange={value=>{setPath(value);setDevice('');setScreen('')}} options={[{value:'',label:'选择工程'},...projects.map(p=>({value:p.path,label:p.name}))]}/></label>}
            {target && <label>Unified 设备<Select label="Unified 设备" value={device} disabled={busy} onChange={value=>{setDevice(value);setScreen('')}} options={[{value:'',label:'选择设备'},...target!.devices.map(d=>({value:d.name,label:d.name}))]}/></label>}
            {deviceInfo && <>
              <label>连接方式<Select label="连接方式" value={mode} disabled={busy} onChange={value=>{setMode(value==='create'?'create':'existing');setScreen('')}} options={[{value:'existing',label:'读取已有画面到新本地页'},{value:'create',label:'从当前草稿创建博途画面'}]}/></label>
              <label>目标画面{mode === 'create' ? <TextField label="目标画面" maxLength={128} value={screen} disabled={busy} onChange={setScreen} /> :
                <Select label="目标画面" value={screen} disabled={busy} onChange={setScreen} options={[{value:'',label:'选择画面'},...deviceInfo!.screens.map(s=>({value:s.name,label:`${s.name} · ${s.width} × ${s.height}`}))]}/>}</label>
              <label>跳转按钮的画面窗口路径（按需填写）<TextField label="跳转按钮的画面窗口路径（按需填写）" value={screenWindowPath} maxLength={256} disabled={busy}
                onChange={setWindowPath} placeholder="例如 ~/Screen_window_1" /></label>
              {remote && mode === 'existing' && (remote.width !== project.screen.width || remote.height !== project.screen.height) && <p>请使用与目标画面相同的工程分辨率。</p>}
            </>}
            <button className={styles.btnSecondary} type="button" disabled={busy} onClick={()=>void perform(discover)}>刷新实例</button>
          </>}
          {message && <p className={styles.statusNote} role="status">{message}</p>}
        </div>
        <footer className={styles.modalFooter}>
          <button type="button" className={styles.btnSecondary} disabled={busy} onClick={()=>setOpen(false)}>关闭</button>
          {state?.connected ? <button type="button" className={styles.btnPrimary} disabled={busy} onClick={()=>void perform(async()=>{
            const receipt = await api.disconnectPortal(project.id)
            setState(receipt); setOpen(false)
            onReceipt?.(receipt)
          })}>断开连接</button> : <button className={styles.btnPrimary} disabled={busy || !device || !screen.trim()}>
            {busy ? '正在连接…' : mode === 'create' ? '创建并绑定画面' : '读取并绑定画面'}</button>}
        </footer>
      </form>
    </Dialog>}
  </>
}
