import { useEffect, useState } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import { IconCheckCircleOutlineRegular, IconCopyOutlineRegular } from '../ui-primitives.ts'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'

/** Generated PLC code with a copy button. */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { setCopied(false) }, [code])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  return <div className={styles.code}>
    <pre aria-label={label}>{code}</pre>
    <KitButton className={plc.button} onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true)) }}>
      {copied ? <IconCheckCircleOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />}{copied ? '已复制' : '复制'}
    </KitButton>
  </div>
}
