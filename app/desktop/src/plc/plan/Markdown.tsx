import { Fragment, type ReactNode } from 'react'
import styles from './Plan.module.css'

/** A small Markdown renderer for implementation plans: headings, paragraphs, lists, tables, quotes, code and rules.
 *  It builds React elements only, so text from an agent can never inject markup. Links show their text and address. */

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: { text: string; depth: number; checked?: boolean }[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'rule' }

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'))

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i += 1; continue }
    if (line.trim().startsWith('```')) {
      const body: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) body.push(lines[i++]!)
      blocks.push({ kind: 'code', text: body.join('\n') })
      i += 1
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) { blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.replace(/\s+#+\s*$/, '') }); i += 1; continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ kind: 'rule' }); i += 1; continue }
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(cells(lines[i++]!))
      blocks.push({ kind: 'table', head, rows })
      continue
    }
    if (line.trimStart().startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && lines[i]!.trimStart().startsWith('>')) body.push(lines[i++]!.trimStart().replace(/^>\s?/, ''))
      blocks.push({ kind: 'quote', text: body.join(' ') })
      continue
    }
    const first = LIST.exec(line)
    if (first) {
      const ordered = /\d/.test(first[2]!)
      const items: { text: string; depth: number; checked?: boolean }[] = []
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!)
        if (m) {
          const box = m[3]?.trim()
          items.push({ text: m[4]!, depth: Math.min(3, Math.floor(m[1]!.replace(/\t/g, '  ').length / 2)),
            ...(box ? { checked: box !== '[ ]' } : {}) })
          i += 1
        } else if (lines[i]!.trim() && /^\s{2,}/.test(lines[i]!) && items.length) {
          items[items.length - 1]!.text += ' ' + lines[i]!.trim()
          i += 1
        } else break
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    const body: string[] = []
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|```|\s*>|\s*\|)/.test(lines[i]!) && !LIST.test(lines[i]!)) body.push(lines[i++]!.trim())
    blocks.push({ kind: 'paragraph', text: body.join(' ') })
  }
  return blocks
}

/** Inline marks: `code`, **bold**, *italic* and [text](address). */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index))
    const token = match[0]
    const key = out.length
    if (match[1]) out.push(<code key={key}>{token.slice(1, -1)}</code>)
    else if (match[2]) out.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    else if (match[3]) out.push(<em key={key}>{token.slice(1, -1)}</em>)
    else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!
      out.push(<span key={key} className={styles.link} title={link[2]}>{link[1]}</span>)
    }
    last = match.index + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Markdown({ source }: { source: string }) {
  return <div className={styles.markdown}>{parseMarkdown(source).map((block, i) => {
    switch (block.kind) {
      case 'heading': {
        const Tag = (`h${Math.min(6, block.level + 1)}`) as 'h2'
        return <Tag key={i}>{inline(block.text)}</Tag>
      }
      case 'paragraph': return <p key={i}>{inline(block.text)}</p>
      case 'quote': return <blockquote key={i}>{inline(block.text)}</blockquote>
      case 'code': return <pre key={i}><code>{block.text}</code></pre>
      case 'rule': return <hr key={i} />
      case 'table': return <div key={i} className={styles.tableWrap}><table>
        <thead><tr>{block.head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, r) => <tr key={r}>{block.head.map((_, j) => <td key={j}>{inline(row[j] ?? '')}</td>)}</tr>)}</tbody>
      </table></div>
      case 'list': {
        // Nested items are kept flat and indented; in an ordered list only top-level items carry a number.
        const Tag = block.ordered ? 'ol' : 'ul'
        let number = 0
        return <Tag key={i}>{block.items.map((item, j) => <li key={j} data-depth={item.depth || undefined}
          {...(block.ordered && !item.depth ? { value: ++number } : {})}>
          {item.checked !== undefined && <input type="checkbox" checked={item.checked} readOnly aria-label={item.checked ? '已完成' : '未完成'} />}
          <Fragment>{inline(item.text)}</Fragment>
        </li>)}</Tag>
      }
    }
  })}</div>
}
