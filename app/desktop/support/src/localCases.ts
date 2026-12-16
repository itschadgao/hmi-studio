import { listLocalCases } from './api'
import { createCaseLibraryPage } from './caseLibraryPage'
import { createEmptyState } from './emptyState'
import { Copy, Search, icon } from './icons'
import type { LocalCase, LocalCases, PackInfoDto } from './types'
import { showToast } from './ui'
import './styles/local-cases.css'

// Cases written by engineers in this support project. The text stays theirs: nothing is inferred,
// and a solved ticket without a written cause and remedy is only a reminder, never a result.

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  return node
}

function button(text: string, cls: string, run: () => void) {
  const node = el('button', cls, text)
  node.type = 'button'
  node.addEventListener('click', run)
  return node
}

const plain = (text: string) => text.normalize('NFKC').toLowerCase()
const code = (text: string | null) => plain(text ?? '').replace(/[^a-z0-9]/g, '')
const tags = (item: LocalCase) => [...new Set(
  [item.is_demo ? '演示' : '', item.model, item.fault_code, item.load_type].map(value => value?.trim() ?? '').filter(Boolean))]

/** Every word must occur. Fault codes also match without their separator, so "er020" finds Er02-0. */
export function matchCases(cases: readonly LocalCase[], query: string): LocalCase[] {
  const words = plain(query).split(/[\s,;、]+/).filter(Boolean)
  return cases.filter(item => {
    const text = plain([item.title, ...tags(item), item.symptom, item.root_cause, item.resolution].join('\n'))
    return words.every(word => text.includes(word) || (code(word).length > 2 && code(word) === code(item.fault_code)))
  })
}

/** Same fault code, same series first. A code can mean something else on another product, so the model stays visible. */
export function similarCases(cases: readonly LocalCase[], fault: string, series: string): LocalCase[] {
  const wanted = code(fault)
  if (!wanted) return []
  const near = (item: LocalCase) => Number(!!series && !!item.model && (item.model.includes(series) || series.includes(item.model)))
  return cases.filter(item => code(item.fault_code) === wanted).sort((a, b) => near(b) - near(a)).slice(0, 3)
}

interface Options {
  /** Opens the ticket. With a record it also opens the case editor for that round. */
  onOpenTicket(sessionId: number, recordId?: number): void
}

function createLocalPanel(opts: Options) {
  const element = el('div', 'cl-body')
  const pane = el('div', 'cl-list-pane')
  const filters = el('div', 'cl-filters')
  const field = el('div', 'cl-search')
  const search = el('input', 'input cl-search-input')
  search.type = 'search'
  search.placeholder = '故障码、型号、现象或原因'
  search.setAttribute('aria-label', '搜索本机案例')
  field.append(icon(Search, 14), search)
  const count = el('span', 'cl-count')
  count.setAttribute('role', 'status')
  filters.append(field, count)
  const list = el('div', 'cl-grid')
  pane.append(filters, list)
  const detail = el('section', 'cl-detail')
  detail.setAttribute('aria-label', '本机案例详情')
  const content = el('div', 'cl-detail-scroll')
  const actions = el('div', 'cl-detail-actions')
  detail.append(content, actions)
  element.append(pane, detail)

  let data: LocalCases = { cases: [], waiting: [] }
  let selected: number | undefined
  let failed = false
  let revision = 0

  function showDetail() {
    const item = data.cases.find(row => row.record_id === selected)
    content.replaceChildren()
    actions.replaceChildren()
    if (!item) {
      const note = el('div', 'cl-detail-placeholder')
      note.append(createEmptyState(data.cases.length
        ? { icon: 'inbox', title: '在左边选择一个案例查看' }
        : { icon: 'inbox', title: '还没有本机案例',
          description: '工单解决后点「标记已解决」，写全现象、原因和处理过程并保存，就能在这里搜到。' }))
      content.append(note)
      return
    }
    const labels = el('div', 'cl-detail-tags')
    labels.append(...tags(item).map(tag => el('span', 'cl-tag', tag)))
    content.append(el('h2', 'cl-detail-title', item.title), labels)
    for (const [name, text] of [['故障现象', item.symptom], ['最终原因', item.root_cause], ['处理过程', item.resolution]]) {
      const block = el('div', 'cl-detail-section')
      block.append(el('div', 'cl-detail-label', name), el('div', 'lc-text', text))
      content.append(block)
    }
    content.append(el('div', 'cl-detail-meta', ['工单记录于 ' + item.created_at.slice(0, 10),
      item.exported_at ? '已导出待审 ' + item.exported_at.slice(0, 10) : '未经审核，仅供本项目参考'].join(' · ')))
    const copy = button('复制', 'btn cl-copy-btn', () => {
      const text = [item.title, tags(item).join(' · '), '故障现象：\n' + item.symptom,
        '最终原因：\n' + item.root_cause, '处理过程：\n' + item.resolution].filter(Boolean).join('\n\n')
      navigator.clipboard.writeText(text)
        .then(() => showToast('案例已复制到剪贴板', 'success'), () => showToast('复制失败，请重试', 'error'))
    })
    copy.prepend(icon(Copy, 14))
    actions.append(copy)
    const session = item.session_id
    if (session !== null) {
      actions.append(
        button('修改案例', 'btn cl-copy-btn', () => opts.onOpenTicket(session, item.record_id)),
        button('打开工单', 'btn cl-copy-btn', () => opts.onOpenTicket(session)))
    }
    content.scrollTop = 0
  }

  function mark() {
    for (const card of list.querySelectorAll<HTMLElement>('.cl-card')) {
      const on = card.dataset.record === String(selected)
      card.classList.toggle('is-selected', on)
      card.setAttribute('aria-pressed', String(on))
    }
  }

  function render() {
    const found = matchCases(data.cases, search.value)
    if (!found.some(item => item.record_id === selected)) selected = undefined
    list.replaceChildren()
    count.textContent = failed ? '' : '共 ' + found.length + ' 条'
    if (failed) list.append(el('p', 'cl-grid-tip', '本机案例读取失败，请重新进入案例库。'))
    else if (!found.length) list.append(el('p', 'cl-grid-tip', data.cases.length ? '没有符合条件的案例' : '还没有整理好的案例'))
    for (const item of found) {
      const card = button('', 'cl-card', () => {
        selected = item.record_id
        mark()
        showDetail()
      })
      card.dataset.record = String(item.record_id)
      const labels = el('div', 'cl-card-tags')
      labels.append(...tags(item).map(tag => el('span', 'cl-tag', tag)))
      card.append(el('div', 'cl-card-title', item.title), labels, el('div', 'cl-card-symptom', '原因：' + item.root_cause))
      list.append(card)
    }
    if (data.waiting.length && !search.value.trim()) {
      const waiting = el('section', 'lc-waiting')
      waiting.append(el('h2', 'cl-ov-label', '已解决，待整理成案例 · ' + data.waiting.length))
      for (const item of data.waiting) {
        const row = button('', 'lc-waiting-row', () => opts.onOpenTicket(item.session_id, item.record_id))
        row.append(el('span', '', item.title), el('span', 'lc-write', '编写案例'))
        row.title = '工单 #' + item.session_id + ' · ' + item.created_at.slice(0, 10)
        waiting.append(row)
      }
      list.append(waiting)
    }
    mark()
    showDetail()
  }
  search.addEventListener('input', render)
  render()
  return {
    element,
    async refresh(open?: number) {
      const request = ++revision
      const next = await listLocalCases().catch(() => null)
      if (request !== revision) return
      failed = !next
      data = next ?? { cases: [], waiting: [] }
      if (open !== undefined) { search.value = ''; selected = open }
      render()
    },
  }
}

/** One case library with two sources that are never mixed: reviewed pack cases and this project's own. */
export function createCaseCenter(opts: Options) {
  const element = el('div', 'case-center')
  const bar = el('div', 'case-source')
  const source = el('div', 'ticket-segments')
  source.setAttribute('role', 'group')
  source.setAttribute('aria-label', '案例来源')
  const hint = el('span', 'case-source-hint')
  bar.append(source, hint)
  const mine = createLocalPanel(opts)
  const page = el('div', 'cl-page')
  page.append(mine.element)
  const pack = createCaseLibraryPage()
  element.append(bar, page, pack.element)
  let local = true
  const choices = ([['本机案例', true], ['资源包案例', false]] as const).map(([name, value]) => {
    const node = button(name, 'ticket-segment', () => { show(value); void refresh() })
    source.append(node)
    return { node, value }
  })
  function show(value: boolean) {
    local = value
    page.hidden = !value
    pack.element.hidden = value
    hint.textContent = value ? '本项目工单整理出的案例，未经审核' : '随资源包发布，已经审核'
    for (const choice of choices) choice.node.setAttribute('aria-pressed', String(choice.value === value))
  }
  const refresh = () => local ? mine.refresh() : pack.refresh()
  show(true)
  return {
    element, refresh,
    updatePack: (info: PackInfoDto | null) => pack.updatePack(info),
    async openLocal(recordId: number) { show(true); await mine.refresh(recordId) },
  }
}
