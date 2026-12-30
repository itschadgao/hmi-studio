import { useMemo, useState } from 'react'
import { KitButton } from '../../ui-kit/index.tsx'
import { IconCheckCircleOutlineRegular, IconCopyOutlineRegular } from '../../ui-primitives.ts'
import { CodeView } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import { generate, ruleCode, type Check, type Sequence } from './engine.ts'
import styles from './Sequence.module.css'

export type ProgramFormat = 'siemens_scl' | 'codesys_st'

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

function excerpt(content: string, [from, to]: [number, number]) {
  const lines = content.split(/\r?\n/).slice(from, to + 1)
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.length - line.trimStart().length))
  return lines.map(line => line.slice(indent)).join('\n').trimEnd()
}

/** The generated program under the editor. It follows the selected rule or step and is read only. */
export function ProgramPanel({ smart = false, seq, chk, format, setFormat, rule, step, onCheck }: {
  /** The PLC project is an S7-200 SMART, which has neither language. */
  smart?: boolean
  seq: Sequence; chk: Check; format: ProgramFormat; setFormat(format: ProgramFormat): void
  /** The selected rule. Without one the panel follows the step. */
  rule?: string | undefined; step: string; onCheck(): void
}) {
  const [whole, setWhole] = useState(false)
  const [copied, setCopied] = useState<{ text: string; ok: boolean }>()
  const output = useMemo(() => generate(seq, format), [seq, format])
  const lines = useMemo(() => stepLines(output.content, seq, step), [output, seq, step])
  const scl = format === 'siemens_scl'
  const part = rule !== undefined ? ruleCode(seq, chk, scl, rule).join('\n') : output.help && lines ? excerpt(output.content, lines) : ''
  const source = whole ? output.help ? output.content : '' : part
  const notice = copied?.text === source ? copied : undefined
  const choices: [ProgramFormat, string][] = [['siemens_scl', 'SCL'], ['codesys_st', 'ST']]
  return <section className={styles.program} aria-label="程序">
    <div className={styles.codeBar}>
      <strong>程序</strong>
      <small>{whole && output.help ? `${output.filename} · ` : ''}{smart ? '仅供参考，S7-200 SMART 不支持 SCL 和 ST' : '自动生成，只读'}</small>
      <span role="status">{notice && <>{notice.ok && <IconCheckCircleOutlineRegular size={13} />}{notice.ok ? '已复制' : '无法写入剪贴板'}</>}</span>
      <div className={plc.segmented} role="group" aria-label="程序范围">
        <button type="button" aria-pressed={!whole} onClick={() => setWhole(false)}>{rule !== undefined ? '所选规则' : '所选步'}</button>
        <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>完整程序</button>
      </div>
      <div className={plc.segmented} role="group" aria-label="程序语言">
        {choices.map(([key, label]) => <button key={key} type="button" aria-pressed={format === key} onClick={() => setFormat(key)}>{label}</button>)}
      </div>
      <KitButton className={plc.iconAction} aria-label="复制代码" title="复制代码" disabled={!source}
        onClick={() => void navigator.clipboard.writeText(source).then(() => setCopied({ text: source, ok: true }), () => setCopied({ text: source, ok: false }))}><IconCopyOutlineRegular size={14} /></KitButton>
    </div>
    {source ? <CodeView className={styles.code} label={scl ? 'SCL 代码' : 'ST 代码'} source={source} focusLines={whole && rule === undefined ? lines : undefined} />
      : <div className={styles.programEmpty}>
        <p>{!output.help ? '有错误，改正后显示程序。' : rule !== undefined ? '选中一条规则查看它的程序。' : '选中一步查看它的程序。'}</p>
        {!output.help && <KitButton className={plc.button} onClick={onCheck}>查看检查结果</KitButton>}
      </div>}
  </section>
}
