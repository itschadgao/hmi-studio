import { createContext, useContext, useState } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import { IconCopyOutlineRegular } from '../ui-primitives.ts'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'

export const ToolTransfer = createContext<{ label: string; append(text: string): void } | undefined>(undefined)

export function CopyToolResult({ text, label = '复制结果摘要' }: { text: string; label?: string }) {
  const target = useContext(ToolTransfer)
  const [attempt, setAttempt] = useState<{ text: string; status: 'copied' | 'manual' }>()
  const status = attempt?.text === text ? attempt.status : undefined
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setAttempt({ text, status: 'copied' })
    } catch {
      setAttempt({ text, status: 'manual' })
    }
  }
  return <div className={styles.copyResult}>
    <KitButton className={plc.button} disabled={!text} onClick={() => void copy()}><IconCopyOutlineRegular size={14} />{label}</KitButton>
    {target && label === '复制结果摘要' && <KitButton className="desktop-button desktop-primary" disabled={!text}
      onClick={() => target.append(text)}>带回{target.label}</KitButton>}
    {status === 'copied' && <span aria-live="polite">已复制</span>}
    {status === 'manual' && <label className={styles.field}>
      <span role="alert">剪贴板不可用，可选中内容手动复制。</span>
      <textarea className="hmi-field" aria-label={label + '的内容'} value={text} rows={3} readOnly onFocus={event => event.currentTarget.select()} />
    </label>}
  </div>
}
