import { useMemo, useState } from 'react'
import { KitButton } from '../../ui-kit/index.tsx'
import { IconCheckCircleOutlineRegular, IconCopyOutlineRegular, IconWarningTriangleOutlineRegular } from '../../ui-primitives.ts'
import { CodeView } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import { generate, type Sequence } from './engine.ts'
import styles from './Sequence.module.css'

/** Lines of one step inside the generated CASE, counted from 0. */
export function stepLines(content: string, seq: Sequence, id: string): [number, number] | undefined {
  const step = seq.steps.find(item => item.id === id)
  if (!step) return undefined
  const lines = content.split(/\r?\n/)
  const start = lines.findIndex(line => new RegExp(`^\\s*${step.no}: (//|\\(\\*)`).test(line))
  if (start < 0) return undefined
  const next = lines.findIndex((line, i) => i > start && /^\s*(\d+: (\/\/|\(\*)|END_CASE;)/.test(line))
  return [start, next - 1]
}

/** The function block generated from the chart. It is read only and follows every edit of the chart. */
export function SequenceCode({ seq, format, step, onCheck, onExport }: {
  seq: Sequence; format: 'siemens_scl' | 'codesys_st'; step: string; onCheck(): void; onExport(): void
}) {
  const output = useMemo(() => generate(seq, format), [seq, format])
  const focus = useMemo(() => stepLines(output.content, seq, step), [output, seq, step])
  const [copied, setCopied] = useState<{ text: string; ok: boolean }>()
  const notice = copied?.text === output.content ? copied : undefined
  if (!output.help) return <div className={styles.codeEmpty}>
    <IconWarningTriangleOutlineRegular size={24} />
    <p>{output.content}</p>
    <KitButton className={plc.button} onClick={onCheck}>查看检查结果</KitButton>
  </div>
  return <div className={styles.codePane}>
    <div className={styles.codeBar}>
      <span className={plc.mono}>{output.filename}</span>
      <small>{output.content.split('\n').length - 1} 行 · 由流程图生成，只读</small>
      <span role="status">{notice && <>{notice.ok && <IconCheckCircleOutlineRegular size={13} />}{notice.ok ? '已复制' : '无法写入剪贴板'}</>}</span>
      <KitButton className={plc.button} onClick={() => {
        const text = output.content
        void navigator.clipboard.writeText(text).then(() => setCopied({ text, ok: true }), () => setCopied({ text, ok: false }))
      }}><IconCopyOutlineRegular size={14} />复制代码</KitButton>
      <KitButton className={plc.button} onClick={onExport}>保存文件…</KitButton>
    </div>
    <CodeView className={styles.code} label={format === 'siemens_scl' ? 'SCL 代码' : 'ST 代码'} source={output.content} focusLines={focus} />
  </div>
}
