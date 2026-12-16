import { MultilineField, FileField, KitButton } from '../../ui-kit/index.tsx'
import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { LicenseStatus } from '../types.ts'
import css from './LicenseStyles.module.css'

async function fetchLicenseStatus(): Promise<LicenseStatus> {
  const res = await fetch('/api/hmi/license/status', { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`读取授权状态失败 (${res.status})`)
  return res.json() as Promise<LicenseStatus>
}

async function postActivate(token: string): Promise<LicenseStatus> {
  const res = await fetch('/api/hmi/license/activate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  const data = await res.json().catch(() => ({})) as { detail?: string } & Partial<LicenseStatus>
  if (!res.ok) {
    throw new Error(data.detail || `激活失败 (${res.status})`)
  }
  return data as LicenseStatus
}

async function postDeactivate(): Promise<LicenseStatus> {
  const res = await fetch('/api/hmi/license/deactivate', {
    method: 'POST',
    credentials: 'same-origin',
  })
  if (!res.ok) throw new Error(`移除授权失败 (${res.status})`)
  return res.json() as Promise<LicenseStatus>
}

export function LicenseSection(): ReactNode {
  const [status, setStatus] = useState<LicenseStatus | null>(null)
  const [tokenInput, setTokenInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchLicenseStatus())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void refresh()
    const onUpdated = (): void => { void refresh() }
    window.addEventListener('hmi-license-updated', onUpdated)
    return () => { window.removeEventListener('hmi-license-updated', onUpdated) }
  }, [refresh])

  const broadcastUpdate = (): void => {
    window.dispatchEvent(new CustomEvent('hmi-license-updated'))
  }

  const handleActivate = async (rawToken: string): Promise<void> => {
    if (!rawToken.trim()) {
      setError('请粘贴激活码或选择 .hmilic 授权文件')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await postActivate(rawToken)
      setStatus(next)
      setTokenInput('')
      setNotice('授权激活成功，已立即生效')
      broadcastUpdate()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCopyMachineId = async (): Promise<void> => {
    if (!status?.machineId) return
    try {
      await navigator.clipboard.writeText(status.machineId)
      setNotice('机器码已复制到剪贴板')
      setError('')
    } catch {
      setError('请手动选中并复制上方机器码')
    }
  }

  const handleDeactivate = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setStatus(await postDeactivate())
      setNotice('已清除正式授权，恢复试用检测')
      broadcastUpdate()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (status?.state === 'unlimited') {
    return (
      <div className={css.section} data-hmi-license-section>
        <section className={css.card}>
          <div className={css.statusRow} role="status">
            <strong>当前授权状态</strong>
            <span className={`${css.badge} ${css.badgeValid}`}>无限期使用</span>
          </div>
          <div>{status.message}</div>
        </section>
      </div>
    )
  }

  const badgeClass =
    status?.state === 'licensed'
      ? css.badgeValid
      : status?.state === 'trial'
        ? css.badgeWarn
        : css.badgeBad

  return (
    <div className={css.section} data-hmi-license-section>
      <h2 className={css.title}>软件授权与激活</h2>

      <section className={css.card}>
        <div className={css.statusRow}>
          <strong>当前授权状态</strong>
          {status && (
            <span className={`${css.badge} ${badgeClass}`}>
              {status.state === 'licensed' ? '正式版已激活' : status.state === 'trial' ? '14 天试用中' : '未授权 / 已过期'}
            </span>
          )}
        </div>
        {status ? (
          <>
            <div className={css.metaGrid}>
              <div className={css.metaItem}>
                <span className={css.metaLabel}>状态说明</span>
                <span>{status.message}</span>
              </div>
              <div className={css.metaItem}>
                <span className={css.metaLabel}>授权版本</span>
                <span>{status.edition === 'pro' ? '专业版 (Pro)' : status.edition === 'standard' ? '标准版' : '试用版'}</span>
              </div>
              <div className={css.metaItem}>
                <span className={css.metaLabel}>授权模块</span>
                <span>{(status.products ?? []).map(product => product === 'plc' ? 'IO 点表' : '画面组态').join('、') || '无'}</span>
              </div>
              {status.customer && (
                <div className={css.metaItem}>
                  <span className={css.metaLabel}>授权客户</span>
                  <span>{status.customer}</span>
                </div>
              )}
              {status.expiresAt && (
                <div className={css.metaItem}>
                  <span className={css.metaLabel}>有效期至</span>
                  <span>{status.expiresAt.slice(0, 10)}</span>
                </div>
              )}
            </div>
            <div className={css.metaItem}>
              <span className={css.metaLabel}>本机设备指纹（请将此机器码发给供应商签发离线授权）</span>
              <div className={css.machineRow}>
                <code className={css.codeBox}>{status.machineId}</code>
                <KitButton type="button" className={css.btnSecondary ?? ''} onClick={() => { void handleCopyMachineId() }}>
                  复制机器码
                </KitButton>
              </div>
            </div>
          </>
        ) : error ? (
          <p className={css.error} role="alert">{error}</p>
        ) : (
          <span>正在检查本机授权信息…</span>
        )}
      </section>

      {status && <section className={css.card}>
        <strong>离线激活</strong>
        <MultilineField label="激活码"
          placeholder="在此粘贴供应商签发的激活码（支持单行激活码或 .hmilic JSON 内容）"
          value={tokenInput}
          disabled={busy}
          onChange={setTokenInput}
        />
        <div className={css.actions}>
          <KitButton
            type="button"
            className={css.btnPrimary ?? ''}
            disabled={busy || !tokenInput.trim()}
            onClick={() => { void handleActivate(tokenInput) }}
          >
            {busy ? '正在校验…' : '立即激活'}
          </KitButton>
          <FileField label="导入 .hmilic 授权文件" accept=".hmilic,.json,.txt" disabled={busy} onSelect={file=>{void file.text().then(handleActivate)}} />
          {status?.state === 'licensed' && (
            <KitButton type="button" className={css.btnSecondary ?? ''} disabled={busy} onClick={() => { void handleDeactivate() }}>
              注销当前授权
            </KitButton>
          )}
        </div>
        {error && <p className={css.error} role="alert">{error}</p>}
        {notice && <p className={css.info}>{notice}</p>}

      </section>}
    </div>
  )
}
