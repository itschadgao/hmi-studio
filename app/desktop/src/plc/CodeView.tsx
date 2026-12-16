import { Fragment, useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { BlockMember } from './libraryApi.ts'
import styles from './CodeView.module.css'

export type PinKind = 'input' | 'output' | 'inout'
export type Token = { text: string; kind?: 'keyword' | 'type' | 'comment' | 'string' | 'number' | 'pragma' | PinKind }

export const pinKind = (section: string): PinKind | undefined =>
  section === 'Input' ? 'input' : section === 'Output' ? 'output' : section === 'InOut' ? 'inout' : undefined

const words = (text: string) => new Set(text.split(' '))
const keywords = words('ABSTRACT ACTION AND AND_THEN ARRAY AT BEGIN BY CASE CONFIGURATION CONSTANT CONTINUE DATA_BLOCK DIV DO ELSE ELSIF END_ACTION END_CASE END_CONFIGURATION END_DATA_BLOCK END_FOR END_FUNCTION END_FUNCTION_BLOCK END_IF END_INTERFACE END_METHOD END_NAMESPACE END_ORGANIZATION_BLOCK END_PROGRAM END_PROPERTY END_REGION END_REPEAT END_RESOURCE END_STRUCT END_TYPE END_VAR END_WHILE EXIT EXTENDS FINAL FOR FUNCTION FUNCTION_BLOCK GOTO IF IMPLEMENTS INTERFACE INTERNAL METHOD MOD NAMESPACE NON_RETAIN NOT NULL OF OR OR_ELSE ORGANIZATION_BLOCK OVERLAP PERSISTENT PRIVATE PROGRAM PROPERTY PROTECTED PUBLIC READ_ONLY REF_TO REGION REPEAT RESOURCE RETAIN RETURN STRUCT SUPER THEN THIS TITLE TO TYPE UNTIL USING VAR VAR_ACCESS VAR_CONFIG VAR_EXTERNAL VAR_GLOBAL VAR_IN_OUT VAR_INPUT VAR_INST VAR_OUTPUT VAR_STAT VAR_TEMP VERSION WHILE WITH XOR')
const types = words('ANY BIT BOOL BYTE CHAR CTD CTU CTUD DATE DATE_AND_TIME DINT DT DTL DWORD F_TRIG INT IEC_COUNTER IEC_TIMER LDATE LDT LINT LREAL LTIME LTOD LWORD POINTER R_TRIG REAL REFERENCE RS S5TIME SINT SR STRING TIME TIME_OF_DAY TOD TOF TOF_TIME TON TON_TIME TONR TONR_TIME TP TP_TIME UDINT UINT ULINT USINT VARIANT VOID WCHAR WORD WSTRING')

// Order matters: comments and quoted text first, then typed literals, then names.
const pattern = /(\(\*[\s\S]*?(?:\*\)|$)|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*)|(\{[^}\n]*\})|('(?:\$.|[^'\n$])*'?)|("[^"\n]*"?)|(\b(?:(?:BOOL|BYTE|D?WORD|LWORD|[SUDL]*INT|L?REAL|L?TIME|LT|T|S5T(?:IME)?|L?D|L?DT|L?TOD|DATE(?:_AND_TIME)?|TIME_OF_DAY)#[\w#.:+-]+|(?:2|8|16)#[0-9A-Fa-f_]+)|\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:TRUE|FALSE)\b)|(%[A-Za-z]+[\d.]+)|(#?[A-Za-z_一-鿿][\w一-鿿]*)/gi

/** Split ST or SCL source into coloured runs. Joining every text gives the source back unchanged. */
export function tokenize(source: string, pins?: ReadonlyMap<string, PinKind>): Token[] {
  const out: Token[] = []
  const push = (text: string, kind?: Token['kind']) => {
    const last = out.at(-1)
    if (last && last.kind === kind) last.text += text
    else if (text) out.push(kind ? { text, kind } : { text })
  }
  let at = 0
  for (const match of source.matchAll(pattern)) {
    push(source.slice(at, match.index))
    at = match.index + match[0].length
    const [text, comment, pragma, string, quoted, literal, address, name] = match
    if (comment) push(text, 'comment')
    else if (pragma) push(text, 'pragma')
    else if (string) push(text, 'string')
    else if (literal || address) push(text, 'number')
    else if (quoted) push(text, pins?.get(quoted.replaceAll('"', '').toLowerCase()))
    else {
      const local = name!.startsWith('#')
      // A member such as Axis.Type is a name even when it spells a keyword.
      const field = source[match.index - 1] === '.'
      const member = local || field
      const upper = name!.toUpperCase()
      push(text, !member && keywords.has(upper) ? 'keyword' : !member && types.has(upper) ? 'type'
        : field ? undefined : pins?.get(name!.replace('#', '').toLowerCase()))
    }
  }
  push(source.slice(at))
  return out
}

export function pinsOf(members: readonly Pick<BlockMember, 'section' | 'name'>[]) {
  const pins = new Map<string, PinKind>()
  for (const member of members) {
    const kind = pinKind(member.section)
    if (kind) pins.set(member.name.toLowerCase(), kind)
  }
  return pins
}

/** Input and output names declared in the source itself, for text that has no parsed interface. */
export function declaredPins(source: string) {
  const pins = new Map<string, PinKind>()
  const clean = source.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*|\{[^}\n]*\}/g, '')
  for (const [, section, body] of clean.matchAll(/\bVAR_(INPUT|OUTPUT|IN_OUT)\b([\s\S]*?)\bEND_VAR\b/gi)) {
    const kind = section!.toUpperCase() === 'INPUT' ? 'input' : section!.toUpperCase() === 'OUTPUT' ? 'output' : 'inout'
    for (const [, names] of body!.matchAll(/^\s*([\w一-鿿"]+(?:\s*,\s*[\w一-鿿"]+)*)\s*(?:AT\s+\S+\s*)?:/gmi)) {
      for (const name of names!.split(',')) pins.set(name.trim().replaceAll('"', '').toLowerCase(), kind)
    }
  }
  return pins
}

/** Exports also contain CSV and Markdown, which are shown without colours. */
export const isPlcSource = (filename: string) => /\.(scl|st|db|udt|awl)$/i.test(filename)

export function CodeView({ source, label, pins, plain, className = '', focusLines }: {
  source: string; label: string; pins?: ReadonlyMap<string, PinKind>; plain?: boolean; className?: string | undefined
  /** First and last line (from 0) to mark and bring into view. */
  focusLines?: readonly [number, number] | undefined
}) {
  const text = useMemo(() => source.replace(/\r\n/g, '\n'), [source])
  const lines = useMemo(() => {
    const rows: ReactNode[][] = [[]]
    let key = 0
    for (const token of plain ? [{ text } as Token] : tokenize(text, pins ?? declaredPins(text))) token.text.split('\n').forEach((part, i) => {
      if (i) rows.push([])
      if (part) rows.at(-1)!.push(token.kind ? <span key={key++} data-token={token.kind}>{part}</span> : <Fragment key={key++}>{part}</Fragment>)
    })
    return rows
  }, [text, pins, plain])
  const root = useRef<HTMLPreElement>(null)
  const first = focusLines?.[0]
  useEffect(() => {
    const box = root.current, row = first === undefined ? undefined : box?.querySelector<HTMLElement>(`[data-line="${first}"]`)
    if (!box || !row) return
    const top = row.offsetTop - box.offsetTop
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 72) box.scrollTop = Math.max(0, top - 48)
  }, [first])
  return <pre ref={root} className={`${styles.code} ${className}`} aria-label={label} tabIndex={0}>
    <code>{lines.map((row, i) => <span key={i} data-line={i} className={styles.line}
      data-focus={focusLines && i >= focusLines[0] && i <= focusLines[1] || undefined}>{row}{i < lines.length - 1 && '\n'}</span>)}</code>
  </pre>
}

const pinText: Record<PinKind, string> = { input: '输入', output: '输出', inout: '输入输出' }
export function PinMark({ kind }: { kind: PinKind }) {
  return <span className={styles.pinMark} data-pin={kind}>{pinText[kind]}</span>
}

/** The block as it appears when called: inputs on the left, outputs on the right. */
export function BlockDiagram({ name, kind, members, returnType }: {
  name: string; kind: string; members: readonly BlockMember[]; returnType?: string
}) {
  const left = members.filter(m => m.section === 'Input' || m.section === 'InOut')
  const right: Pick<BlockMember, 'name' | 'type' | 'comment' | 'section'>[] = members.filter(m => m.section === 'Output')
  if (returnType && returnType.toUpperCase() !== 'VOID') right.unshift({ section: 'Output', name, type: returnType, comment: '返回值' })
  if (!left.length && !right.length) return null
  const pin = (m: typeof right[number]) => <li key={m.section + m.name} data-pin={pinKind(m.section)} title={[m.name, m.comment].filter(Boolean).join(' · ')}>
    <span className={styles.pinName}>{m.name}</span><span className={styles.pinType}>{m.type}</span></li>
  return <figure className={styles.diagram} aria-label={name + ' 引脚预览'}>
    <div className={styles.block}>
      <figcaption><small>{kind}</small>{name}</figcaption>
      <div className={styles.pins}>
        <ul aria-label="输入引脚">{left.map(pin)}</ul>
        <ul aria-label="输出引脚" data-side="right">{right.map(pin)}</ul>
      </div>
    </div>
  </figure>
}
