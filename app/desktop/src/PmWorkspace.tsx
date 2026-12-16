import { useEffect, useState } from 'react'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import { hmiFetch, type HmiWorkspace } from './workbench/api/hmiApi.ts'
import styles from './PmWorkspace.module.css'

type Request = { token: string; workspaceId: string; name: string; path: string; remainingMs: number }
type Item = { id: string; name: string }
type Preview = { linkId: string; name: string; plcs: Item[]; screens: Item[]; simulations: Item[] }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function PmRequest({ disabled, accept, fail, pause }: {
  disabled: boolean; accept: (request: Request) => void; fail: (text: string) => void
  pause: (value: boolean) => void
}) {
  const [pending, setPending] = useState<Request | null>(null)
  const [sending, setSending] = useState(false)
  useEffect(() => {
    if (disabled || pending || sending) return
    const abort = new AbortController()
    let timer = 0
    async function poll() {
      try {
        const value = await hmiFetch<Request | null>('/pm/pending', 'GET', undefined, abort.signal)
        if (value && !abort.signal.aborted) { pause(true); setPending(value); return }
      } catch { /* The next poll reconnects after a kernel restart. */ }
      if (!abort.signal.aborted) timer = window.setTimeout(poll, 2200)
    }
    void poll()
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [disabled, pending, sending, pause])
  useEffect(() => {
    if (!pending || sending) return
    const timer = window.setTimeout(() => {
      pause(false)
      setPending(null)
    }, pending.remainingMs)
    return () => window.clearTimeout(timer)
  }, [pending, sending, pause])
  async function decide(ok: boolean) {
    if (!pending || sending) return
    setSending(true)
    try {
      const answer = await hmiFetch<{ workspaceId: string } | null>(`/pm/decision/${pending.token}?accept=${ok}`, 'POST')
      // Release the temporary pause before the editor's own unsaved-changes guard takes over.
      pause(false)
      if (ok && answer?.workspaceId === pending.workspaceId) accept(pending)
    } catch (e) { pause(false); if (ok) fail(message(e)) }
    finally { setPending(null); setSending(false) }
  }
  if (!pending) return null
  return <Dialog open title="PM Studio 请求打开工作区" hideActions onOpenChange={open => { if (!open) void decide(false) }}>
    <div className="desktop-form">
      <strong>{pending.name}</strong>
      <div className={styles.path}>{pending.path}</div>
      <p className="settings-note">请核对目标目录。若有未保存的修改，切换前可选择保存、放弃或取消。</p>
      <div className="settings-row-end">
        <KitButton className="desktop-button" disabled={sending} onClick={() => void decide(false)}>取消</KitButton>
        <KitButton className="desktop-button desktop-primary" disabled={sending} onClick={() => void decide(true)}>打开工作区</KitButton>
      </div>
    </div>
  </Dialog>
}

export function PmSummary({ workspace, close }: { workspace: HmiWorkspace; close(): void }) {
  const [preview, setPreview] = useState<Preview>()
  const [chosen, setChosen] = useState<string[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ observedAt: string; retest: number }>()
  const path = '/pm/summary?workspaceId=' + encodeURIComponent(workspace.id)
  useEffect(() => {
    const abort = new AbortController()
    void hmiFetch<Preview>(path, 'GET', undefined, abort.signal).then(setPreview)
      .catch(e => { if (!abort.signal.aborted) setError(message(e)) })
    return () => abort.abort()
  }, [path])
  const submit = async () => {
    if (!preview || saving) return
    setSaving(true); setError('')
    try {
      setResult(await hmiFetch(path, 'POST', { linkId: preview.linkId, vsimIds: chosen, confirmed: true }))
    } catch (e) { setError(message(e)) } finally { setSaving(false) }
  }
  return <Dialog open hideActions title="更新 PM 工程摘要" onOpenChange={open => { if (!open && !saving) close() }}>
    <div className="desktop-form">
      <div className={styles.path}>{workspace.path}</div>
      {error && <p className="desktop-error" role="alert">{error}</p>}
      {!preview && !error && <p role="status">正在核对关联…</p>}
      {result ? <p role="status">摘要已更新。{chosen.length ? `选中 ${chosen.length} 份仿真，${result.retest} 份需复测。` : '本次未包含仿真。'}请在 PM 概览刷新查看。</p>
        : preview && <>
          <strong>{preview.name} · {preview.plcs.length} 台 PLC · {preview.screens.length} 份画面</strong>
          <div className={styles.list}>
            {[...preview.plcs, ...preview.screens].map(item => <div key={item.id}>{item.name} <small>{item.id.slice(0, 8)}</small></div>)}
          </div>
          <div>
            <strong>纳入本次摘要的仿真（{chosen.length}）</strong>
            <p className="settings-note">仅列出当前项目的仿真。旧版关联的试验可先在工程清单中导入，未勾选的不会保留在新摘要中。</p>
          </div>
          {preview.simulations.length > 0 && <div className={styles.list}>
            {preview.simulations.map(item => <label key={item.id}>
              <input type="checkbox" checked={chosen.includes(item.id)} disabled={saving}
                onChange={e => setChosen(e.target.checked ? [...chosen, item.id] : chosen.filter(id => id !== item.id))} />
              {item.name} <small>{item.id}</small>
            </label>)}
          </div>}
          <p className="settings-note">只核对已保存版本。写入 hmi/HMIStudio.summary.json，更新前备份旧摘要。包含 IO 统计与报告状态，不含模型或原始点表。</p>
        </>}
      <div className="settings-row-end">
        <KitButton className="desktop-button" disabled={saving} onClick={close}>{result ? '完成' : '关闭'}</KitButton>
        {preview && !result && <KitButton className="desktop-button desktop-primary" disabled={saving || chosen.length > 128} onClick={() => void submit()}>
          {saving ? '核对中…' : '确认更新摘要'}
        </KitButton>}
      </div>
    </div>
  </Dialog>
}
