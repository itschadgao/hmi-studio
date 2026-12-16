import { normalizeText, renderHighlightedText } from './highlight'

// Show the matching line first. Keep the complete, unchanged text in the reader.
export function previewText(text: string, query: string, maxLength = 320): string {
  const term = normalizeText(query.trim())
  const index = term ? normalizeText(text).indexOf(term) : -1
  const line = index > 0 ? text.lastIndexOf('\n', index - 1) + 1 : 0
  let start = index < 0 ? 0 : Math.max(line, index - 64)
  if (start && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
  let end = Math.min(text.length, start + maxLength)
  if (end < text.length) {
    const prev = text.lastIndexOf('\n', end - 1)
    if (prev > start + maxLength / 2 && prev >= index + term.length) end = prev
    if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--
  }
  return (start ? '… ' : '') + text.slice(start, end).trim() + (end < text.length ? ' …' : '')
}

export function renderPreview(target: HTMLElement, text: string, query: string): void {
  const excerpt = previewText(text, query)
  const normalized = normalizeText(excerpt)
  const term = normalizeText(query.trim())
  let index = term ? normalized.indexOf(term) : -1
  if (index < 0) { renderHighlightedText(target, excerpt, query); return }
  let offset = 0
  while (index >= 0) {
    const mark = document.createElement('mark')
    mark.className = 'kw-highlight'
    mark.textContent = excerpt.slice(index, index + term.length)
    target.append(excerpt.slice(offset, index), mark)
    offset = index + term.length
    index = normalized.indexOf(term, offset)
  }
  target.append(excerpt.slice(offset))
}
