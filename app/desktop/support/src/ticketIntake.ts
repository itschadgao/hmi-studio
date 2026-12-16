import { Activity, BookOpen, FileText, SlidersHorizontal, ArrowRight, Check, Search } from './lucide'
import { listProjects, listDocuments, lookupParameter, listFaultCodes, listLocalCases } from './api'
import { createCustomerInfo, lineOfSeries } from './customerInfo'
import { similarCases } from './localCases'
import { referenceType, searchReferences } from './materialSearch'
import { createIntakeRecord, type RecordMode } from './intakeRecord'
import { createNativeSelect, replaceSelectOptions } from './nativeSelect'
import { renderPreview } from './referencePreview'
import { entries, type ManualEntry } from './deviceManual'
import { createFaultItem, parseFaultDescription } from './textFormat'
import { draftChanged, host } from './host'
import { packSummary, sourceLabel } from './packSource'
import type { ComposerSubmit } from './composer'
import { icon } from './icons'
import { showToast } from './ui'
import type { LocalCase, PackInfoDto, PackSource } from './types'

export interface TicketPrefill {
  series?: string
  fault_code?: string
  load_type?: string
  project_id?: number | null
  desc?: string
}

interface Options {
  getPack(): PackInfoDto | null
  onSubmit(ticket: ComposerSubmit): Promise<void>
  onDraft(dirty: boolean): void
  onDocument(id: number, chunkId?: number, source?: PackSource, term?: string): void
  onCase(recordId: number): void
  onBack(): void
}

const presets: Array<{name: RecordMode; glyph: typeof Activity; prompts: string[]}> = [
  { name: '故障排查', glyph: Activity,
    prompts: ['报警发生在启动、运行还是停机时？', '记录设备显示的完整代码和型号后缀。', '哪些检查已做过，结果如何？'] },
  { name: '参数咨询', glyph: SlidersHorizontal,
    prompts: ['期望设备达到什么效果？', '区分参数编号与故障代码。', '核对当前值、单位和手册版本。'] },
  { name: '通话纪要', glyph: FileText,
    prompts: ['先复述现象，请对方确认。', '区分已完成的操作和口头建议。', '记录下次回访需要补充的材料。'] },
]

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  return node
}

function button(label: string, cls: string, run: () => void) {
  const node = el('button', cls, label)
  node.type = 'button'
  node.addEventListener('click', run)
  return node
}

function field(label: string, control: HTMLElement) {
  const node = el('label', 'ticket-field')
  node.append(el('span', '', label), control)
  return node
}

function choices(select: HTMLSelectElement, placeholder: string, values: [string, string][], value = '') {
  replaceSelectOptions(select, new Option(placeholder, ''), ...values.map(([key, text]) => new Option(text, key)))
  select.value = values.some(([key]) => key === value) ? value : ''
}

// Intake lookups are read-only. They must not create a second ticket or silently choose a source.
function referencePane(opts: Options & { followUp(text: string): boolean }, series: HTMLSelectElement, fault: HTMLInputElement) {
  const element = el('aside', 'intake-reference')
  const heading = el('h2', '', '手册速查')
  heading.prepend(icon(BookOpen, 18))
  const source = el('p', 'intake-source')
  const search = el('form', 'intake-lookup')
  const query = el('input', 'input')
  query.type = 'search'
  query.maxLength = 80
  query.placeholder = '故障码、参数号或关键词'
  query.setAttribute('aria-label', '受理时查手册')
  const find = el('button', 'btn', '查询')
  find.prepend(icon(Search, 15))
  search.append(query, find)
  const result = el('div', 'intake-results')
  result.setAttribute('aria-live', 'polite')
  const cases = el('section', 'intake-cases')
  cases.hidden = true
  const asks = createCustomerInfo(opts.followUp)
  const guidance = el('details', 'intake-guidance')
  const tips = el('ul', '')
  guidance.append(el('summary', '', '受理要点'), tips)
  element.append(heading, source, search, result, cases, asks.element, guidance)
  let solved: LocalCase[] = []
  function showCases() {
    const found = similarCases(solved, fault.value, series.value)
    cases.hidden = !found.length
    cases.replaceChildren(el('h2', '', '本机处理过的同码案例'), ...found.map(item => {
      const row = button('', 'intake-case', () => opts.onCase(item.record_id))
      row.append(el('strong', '', item.title), el('span', '', [item.model || '型号未填', '原因：' + item.root_cause].join(' · ')))
      return row
    }))
  }
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  // The fault code and series the automatic lookup last answered for.
  let looked = ''
  let automatic = false
  function showMatches(matches: ManualEntry[], text: string) {
    const exact = matches.filter(match => match.kind === '故障码')
    for (const match of matches) {
      const row = el('details', 'intake-match')
      // One exact alarm is the answer. Several belong to different products and stay closed for comparison.
      row.open = automatic && exact.length === 1 && match === exact[0]
      const summary = el('summary', '')
      summary.append(el('strong', '', match.match), el('span', '', [sourceLabel(match.packSource), match.series, match.document, match.version === '版本待核对' ? match.version : referenceType(match.docType ?? 'manual') + ' ' + match.version, match.pages].filter(Boolean).join(' · ')))
      const excerpt = el('div', '')
      const parsed = match.chunkId ? null : parseFaultDescription(match.text)
      if (match.chunkId) renderPreview(excerpt, match.text, text)
      else if (parsed) {
        for (const [name, items] of [['可能的原因', parsed.causes], ['处理方法', parsed.solutions]] as const) {
          if (!items.length) continue
          const list = el('ul', 'turn-fc-list')
          list.append(...items.map(createFaultItem))
          excerpt.append(el('div', 'turn-fc-group-title', name + '：'), list)
        }
      } else excerpt.textContent = match.text || '原文只给出代码和名称，没有原因和处理方法。'
      row.append(summary, excerpt)
      const id = match.documentId
      if (id != null) row.append(button(match.chunkId ? '定位到原文' : '浏览手册', 'btn btn-ghost', () => opts.onDocument(id, match.chunkId, match.packSource, text)))
      result.append(row)
    }
  }
  // Answers the code typed in the form. A query the engineer typed here is never replaced.
  function follow() {
    const pack = opts.getPack()
    // Servo panels show no separator clearly, so "er020" also means Er02-0.
    const text = fault.value.trim().replace(/^er\s?(\d{2})[\s._]?([0-9a-f])$/i, 'Er$1-$2')
    const key = pack && text.length > 1 ? JSON.stringify([text, series.value]) : ''
    if (key === looked || (!automatic && query.value.trim())) return
    looked = key
    clearTimeout(timer)
    if (automatic) reset()
    if (!pack || !key) return
    timer = setTimeout(async () => {
      const turn = ++revision
      const filter = series.value || null
      automatic = true
      try {
        const [docs, faults] = await Promise.all([listDocuments(), listFaultCodes(filter, text, 50)])
        if (turn !== revision || pack !== opts.getPack()) return
        const found = entries(null, pack, docs, text, [], faults, [])
        const exact = found.filter(match => match.kind === '故障码')
        // Store the manual's spelling, so the ticket, its search and its case all use one code.
        if (exact.length && fault.value.trim() !== exact[0].code) {
          fault.value = exact[0].code
          looked = JSON.stringify([exact[0].code, series.value])
        }
        const shown = exact.length ? exact : found.slice(0, 8)
        const note = exact.length > 1 && !filter ? '多个系列有这个代码，请先选产品系列'
          : exact.length ? '按故障代码自动查到，请核对型号和页码'
            : shown.length ? '没有完全相同的代码，以下为相近代码' : '故障码表中没有这个代码，可在上方查询手册全文。'
        result.replaceChildren(el('p', 'intake-match-count', note))
        showMatches(shown, text)
      } catch {
        if (turn === revision) result.textContent = '故障码自动查询失败，可在上方手动查询。'
      }
    }, 400)
  }
  function reset() {
    clearTimeout(timer)
    automatic = false
    revision++
    result.replaceChildren()
    guidance.hidden = false
    find.disabled = false
  }
  function update() {
    reset()
    looked = ''
    const pack = opts.getPack()
    search.hidden = !pack
    source.textContent = pack ? [pack.demo ? '演示资料' : '', packSummary(pack)].filter(Boolean).join(' · ')
      : '尚未加载本地手册。可以直接建单，需要检索时请在「设置 → 技术支持 → 资源包」中加载。'
  }
  query.addEventListener('input', () => {
    reset()
    if (!query.value.trim()) { looked = ''; follow() }
  })
  series.addEventListener('change', () => { if (query.value.trim()) reset() })
  search.addEventListener('submit', async event => {
    event.preventDefault()
    const pack = opts.getPack()
    const text = query.value.trim()
    if (!pack || !text || find.disabled) { query.focus(); return }
    clearTimeout(timer)
    automatic = false
    const key = ++revision
    const filter = series.value || null
    find.disabled = true
    result.textContent = '正在查阅…'
    try {
      const [docs, params, faults, chunks] = await Promise.all([listDocuments(), lookupParameter(text, filter),
        listFaultCodes(filter, text, 50), searchReferences(text, filter, 20)])
      if (key !== revision || pack !== opts.getPack()) return
      const matches = entries(null, pack, docs, text, params, faults, chunks)
      result.replaceChildren(el('p', 'intake-match-count', matches.length
        ? (filter || '全部系列') + ' · 请核对型号和页码' : '未找到匹配资料，请核对系列与关键词。'))
      guidance.hidden = !!matches.length
      showMatches(matches, text)
    } catch (reason) {
      if (key === revision) result.textContent = '检索失败，' + String(reason)
    } finally {
      if (key === revision) find.disabled = false
    }
  })
  return {
    element, update, asks, showCases, follow,
    async loadCases() {
      solved = await listLocalCases().then(found => found?.cases ?? [], () => [])
      showCases()
    },
    clear() { query.value = ''; looked = ''; asks.clear(); guidance.open = false; reset() },
    describe(mode: typeof presets[number]) {
      asks.update({ mode: mode.name })
      tips.replaceChildren(...mode.prompts.map(text => {
        const item = el('li', '', text)
        item.prepend(icon(Check, 14))
        return item
      }))
    },
  }
}

export function createTicketIntake(opts: Options) {
  const element = el('section', 'ticket-intake')
  const form = el('form', 'ticket-intake-form')
  const header = el('header', 'ticket-intake-head')
  const title = el('h1', '', '受理新工单')
  const project = el('span', 'intake-project', host.name?.(window))
  const back = button('返回工单列表', 'btn btn-ghost', opts.onBack)
  header.append(title, project, back)
  const mode = el('div', 'ticket-presets')
  mode.setAttribute('role', 'group')
  mode.setAttribute('aria-label', '受理场景')
  const grid = el('div', 'ticket-fields')
  const series = createNativeSelect()
  const fault = el('input', 'input')
  fault.placeholder = '按设备显示填写，选填'
  fault.maxLength = 64
  fault.autocomplete = 'off'
  const load = createNativeSelect()
  const site = createNativeSelect()
  grid.append(field('归属现场', site), field('负载类型', load), field('产品系列', series), field('故障代码', fault))
  const record = createIntakeRecord()
  const desc = record.detail
  const pane = referencePane({ ...opts, followUp: record.followUp }, series, fault)
  const error = el('p', 'ticket-error')
  error.setAttribute('role', 'alert')
  const status = el('p', 'ticket-form-status')
  status.setAttribute('role', 'status')
  const footer = el('footer', 'ticket-intake-foot')
  const reset = button('清空', 'btn', () => {
    if (confirm.hidden) {
      confirm.hidden = false
      cancel.focus()
    }
  })
  const submit = el('button', 'btn btn-primary')
  submit.type = 'submit'
  const confirm = el('div', 'intake-confirm')
  const cancel = button('继续填写', 'btn', () => { confirm.hidden = true; desc.focus() })
  const discard = button('确认清空', 'btn', () => { clear(); void refreshSites(); desc.focus() })
  confirm.hidden = true
  confirm.append('清空这份草稿？', cancel, discard)
  footer.append(status, confirm, reset, submit)
  form.append(header, mode, grid, record.element, error, footer)
  const sheet = el('div', 'intake-sheet')
  sheet.append(form, pane.element)
  element.append(sheet)
  let busy = false
  let loading = false
  let revision = 0
  let oldSeries = ''
  const isDirty = () => record.dirty() || [fault, series, site, load].some(item => !!item.value.trim())
  const buttons = presets.map(item => {
    const b = button(item.name, 'ticket-preset', () => {
      choose(item)
      error.textContent = ''
      confirm.hidden = true
      sync()
    })
    b.prepend(icon(item.glyph, 17))
    mode.append(b)
    return b
  })
  function choose(item: typeof presets[number]) {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(item === presets[i])))
    record.changeMode(item.name)
    pane.describe(item)
  }
  function sync() {
    const dirty = isDirty()
    submit.disabled = busy || loading
    reset.disabled = busy || !dirty
    reset.hidden = !confirm.hidden
    submit.hidden = !confirm.hidden
    site.disabled = busy || loading
    series.disabled = busy || series.options.length < 2
    record.disable(busy)
    fault.disabled = load.disabled = busy
    for (const b of buttons) b.disabled = busy
    submit.replaceChildren(busy ? '正在受理…' : opts.getPack() ? '建单并检索' : '建立工单', icon(ArrowRight, 15))
    record.refresh()
    pane.asks.update({ known: { ...record.known(), fault: !!fault.value.trim(), load: !!load.value } })
    pane.showCases()
    pane.follow()
    opts.onDraft(dirty)
    draftChanged()
  }
  function updatePack(prefill?: string) {
    const pack = opts.getPack()
    const prior = prefill ?? series.value
    const values = new Set(pack?.product_series || [])
    if (prefill) values.add(prefill)
    choices(series, values.size ? '不限系列' : '未加载系列', Array.from(values, name => [name, name]), prior)
    if (prior && !series.value) {
      oldSeries = prior
      status.textContent = '请重新核对产品系列，当前资料不包含 ' + prior
    }
    pane.update()
    pane.asks.setLine(lineOfSeries(pack, series.value))
    sync()
  }
  async function refreshSites(selected = site.value) {
    const key = ++revision
    loading = true
    sync()
    try {
      const rows = await listProjects()
      if (key !== revision) return
      choices(site, '不关联现场', rows.map(row => [String(row.id), row.name]), selected)
      if (selected && !site.value) status.textContent = '原现场已不存在，请重新选择。'
    } catch {
      if (key === revision) status.textContent = '现场列表读取失败，请核对归属。'
    } finally {
      if (key === revision) { loading = false; sync() }
    }
  }
  function clear() {
    revision++
    loading = false
    record.clear()
    fault.value = oldSeries = ''
    choices(site, '不关联现场', [])
    choices(load, '请选择负载', ['风机水泵', '传送带', '提升起重', '其他'].map(key => [key, key]))
    status.textContent = error.textContent = ''
    confirm.hidden = true
    pane.clear()
    choose(presets[0])
    updatePack('')
  }
  form.addEventListener('input', () => { error.textContent = ''; confirm.hidden = true; sync() })
  series.addEventListener('change', () => {
    if (oldSeries) { status.textContent = ''; oldSeries = '' }
    pane.asks.setLine(lineOfSeries(opts.getPack(), series.value))
  })
  reset.addEventListener('click', sync)
  cancel.addEventListener('click', sync)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled || !confirm.hidden) return
    const entry = record.read()
    if (entry.error) {
      error.textContent = entry.error
      entry.focus()
      return
    }
    busy = true
    error.textContent = ''
    sync()
    try {
      await opts.onSubmit({ kind: 'troubleshoot', text: entry.text, searchSymptom: entry.searchSymptom, ticketTitle: entry.title, project_id: site.value ? Number(site.value) : null,
        params: { model: series.value || null, fault_code: fault.value.trim() || null, load_type: load.value || null,
          doc_type: null, product_series: null, record_id: null } })
      clear()
    } catch (reason) {
      error.textContent = '受理工单失败，' + (reason instanceof Error ? reason.message : String(reason))
    } finally { busy = false; sync() }
  })
  clear()
  return {
    element, updatePack, isDirty, busy: () => busy,
    resume() { project.textContent = host.name?.(window) || ''; sync() },
    async open(hasTickets: boolean, prefill: TicketPrefill = {}) {
      back.hidden = !hasTickets
      void pane.loadCases()
      if (isDirty()) {
        if (Object.keys(prefill).length) showToast('已保留当前草稿。请先提交或清空后再带入新内容。', 'info')
        await refreshSites()
        return
      }
      clear()
      fault.value = prefill.fault_code ?? ''
      desc.value = prefill.desc ?? ''
      if (prefill.load_type) {
        if (!Array.from(load.options).some(o => o.value === prefill.load_type)) load.add(new Option(prefill.load_type))
        load.value = prefill.load_type
      }
      updatePack(prefill.series)
      await refreshSites(prefill.project_id == null ? '' : String(prefill.project_id))
    },
  }
}
