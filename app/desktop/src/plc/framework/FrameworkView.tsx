import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { TextField } from '../../ui-kit/index.tsx'
import { IconCheckCircleOutlineRegular, IconWarningTriangleOutlineRegular } from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { CodeView } from '../CodeView.tsx'
import plc from '../Plc.module.css'
import {
  entryText, kindText, templateApi,
  type FrameworkBlock, type FrameworkPreview, type Platform, type TemplateParameter,
} from './frameworkApi.ts'
import styles from './Framework.module.css'

/** Expands a template on the backend; asks again shortly after the inputs settle. */
export function usePreview(id: string, platform: Platform, values: Record<string, string>, revision = 0,
  load?: (id: string, values: Record<string, string>) => Promise<FrameworkPreview>, extra = '') {
  const [preview, setPreview] = useState<FrameworkPreview | null>(null)
  const [error, setError] = useState('')
  const key = JSON.stringify(values)
  const loader = useRef(load)
  loader.current = load
  useEffect(() => {
    if (!id) { setPreview(null); return }
    let current = true
    const timer = window.setTimeout(() => {
      const parsed = JSON.parse(key) as Record<string, string>
      ;(loader.current ? loader.current(id, parsed) : templateApi.preview(id, platform, parsed))
        .then(data => { if (current) { setPreview(data); setError('') } })
        .catch(reason => { if (current) setError(errorText(reason)) })
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [id, platform, key, revision, extra])
  return { preview, error }
}

/** Parameter inputs; values stay text until the backend checks them, so a half-typed number is not reset. */
export function ParamFields({ parameters, values, onChange, disabled }: {
  parameters: TemplateParameter[]; values: Record<string, string>; onChange(values: Record<string, string>): void; disabled?: boolean
}) {
  if (!parameters.length) return null
  return <div className={styles.params}>
    {parameters.map(p => <label key={p.key} className={styles.field} title={p.help || undefined}>
      <span>{p.label}{p.kind === 'int' && p.min != null && p.max != null ? <small>{p.min}–{p.max}</small> : null}</span>
      <TextField label={p.label} value={values[p.key] ?? String(p.default)} disabled={!!disabled}
        {...(p.kind === 'text' ? { placeholder: '（不加）' } : {})} maxLength={24}
        onChange={value => onChange({ ...values, [p.key]: value })} />
    </label>)}
  </div>
}

export function CheckSummary({ preview, error }: { preview: FrameworkPreview | null; error?: string }) {
  if (error) return <p className={plc.error} role="alert">{error}</p>
  if (!preview) return <p className={`${plc.muted} ${styles.verdict}`} role="status">正在展开模板…</p>
  const errors = preview.checks.filter(c => c.level === 'error')
  const warnings = preview.checks.filter(c => c.level === 'warning')
  const total = preview.blocks.length + preview.library.length
  return <div className={styles.verdict} data-level={errors.length ? 'error' : warnings.length ? 'warning' : 'ok'} role="status">
    {errors.length ? <IconWarningTriangleOutlineRegular size={16} /> : <IconCheckCircleOutlineRegular size={16} />}
    <div>
      <strong>{errors.length ? `有 ${errors.length} 个错误，不能生成` : `可以生成：${total} 个块，${preview.files.length} 个文件`}</strong>
      {(errors.length > 0 || warnings.length > 0) && <ul>
        {[...errors, ...warnings].map((c, i) => <li key={i} data-level={c.level}>{c.message}</li>)}
      </ul>}
    </div>
  </div>
}

interface Row { key: string; depth: number; name: string; kind: string; title: string; note?: string; select?: string }

/** The call structure: entries with the FCs they call and the instances those FCs call, then data and library blocks. */
export function StructureList({ preview, selected, onSelect }: {
  preview: FrameworkPreview; selected: string; onSelect(name: string): void
}) {
  const groups = useMemo(() => {
    const byName = new Map(preview.blocks.map(b => [b.name, b]))
    const reached = new Set<string>()
    const calls: Row[] = []
    const walk = (b: FrameworkBlock, depth: number, path: string) => {
      reached.add(b.name)
      calls.push({ key: path + b.name, depth, name: b.name, kind: b.kind === 'ENTRY' ? 'ENTRY' : b.kind,
        title: b.kind === 'ENTRY' ? `${b.title} · ${entryText[b.entry!.kind]}${b.entry!.kind === 'cyclic' ? ` ${b.entry!.interval} ms` : ''}` : b.title,
        select: b.name })
      if (depth > 8) return
      for (const callee of b.calls) {
        const target = byName.get(callee)
        if (target) walk(target, depth + 1, path + b.name + '/')
      }
      for (const inst of b.instances) {
        const idb = byName.get(inst.instance)
        calls.push({ key: path + b.name + '/' + inst.instance, depth: depth + 1, name: inst.instance.split('.').pop()!, kind: 'FB',
          title: inst.fb, select: idb ? idb.name : inst.fb })
      }
    }
    for (const b of preview.blocks) if (b.kind === 'ENTRY') walk(b, 0, '')
    const loose = preview.blocks.filter(b => b.kind === 'FC' && !reached.has(b.name))
      .map(b => ({ key: 'loose/' + b.name, depth: 0, name: b.name, kind: 'FC', title: b.title, select: b.name }))
    const data = preview.blocks.filter(b => b.kind === 'DB' || b.kind === 'UDT')
      .map(b => ({ key: 'data/' + b.name, depth: 0, name: b.name, kind: preview.platform === 'codesys' && b.kind === 'DB' ? 'GVL' : b.kind,
        title: b.title, note: b.members ? `${b.members} 个变量` : '', select: b.name }))
    const library = preview.library.map(b => ({ key: 'lib/' + b.name, depth: 0, name: b.name, kind: b.kind, title: '功能块库', note: b.version, select: b.name }))
    const out: [string, Row[]][] = [['调用结构', calls]]
    if (loose.length) out.push(['没有被调用', loose])
    if (data.length) out.push(['数据', data])
    if (library.length) out.push(['功能块库', library])
    return out
  }, [preview])

  return <div className={styles.structure}>
    {groups.map(([title, rows]) => <section key={title} aria-label={title}>
      <h3>{title}</h3>
      {rows.length === 0 ? <p className={plc.muted}>没有入口。</p> : <ul>
        {rows.map(row => <li key={row.key}>
          <button type="button" aria-current={row.select === selected || undefined} style={{ paddingLeft: 10 + row.depth * 18 }}
            onClick={() => row.select && onSelect(row.select)}>
            {row.depth > 0 && <span className={styles.elbow} aria-hidden="true" />}
            <span className={plc.kind} data-kind={row.kind === 'ENTRY' ? 'OB' : row.kind}>{row.kind === 'ENTRY' ? '入口' : row.kind === 'IDB' ? 'DB' : row.kind}</span>
            <span className={styles.rowName}>{row.name}</span>
            <span className={styles.rowTitle}>{row.title}</span>
            {row.note && <small>{row.note}</small>}
          </button>
        </li>)}
      </ul>}
    </section>)}
  </div>
}

export function sourceOf(preview: FrameworkPreview | null, name: string): { title: string; text: string; hint: string } | null {
  if (!preview) return null
  const b = preview.blocks.find(x => x.name === name)
  if (b) return { title: `${b.name} · ${kindText[b.kind]}${b.title ? ' · ' + b.title : ''}`, text: b.source, hint: b.hint }
  const lib = preview.library.find(x => x.name === name)
  if (lib) return { title: `${lib.name} · 功能块库 ${lib.version}`, text: lib.source, hint: '' }
  return null
}

export function SourcePane({ preview, name, empty }: { preview: FrameworkPreview | null; name: string; empty: ReactNode }) {
  const source = sourceOf(preview, name)
  if (!source) return <div className={styles.paneNote}>{empty}</div>
  return <div className={styles.sourcePane}>
    <p className={styles.sourceTitle}>{source.title}</p>
    {source.hint && <p className={styles.hint}>{source.hint}</p>}
    <CodeView label="源码" source={source.text || '（CODESYS 中实例在全局变量列表里声明，没有单独的块）'} plain={!source.text} />
  </div>
}
