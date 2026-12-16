import { createDeviceTicket, listDeviceTickets, listDocuments, listFaultCodes, lookupParameter } from './api'
import { renderPreview } from './referencePreview'
import { searchReferences } from './materialSearch'
import { entries, matchesDevice, reference, type ManualEntry } from './deviceManual'
import { createIntakeRecord } from './intakeRecord'
import { createCustomerInfo, lineOfSeries } from './customerInfo'
import { createNativeSelect, replaceSelectOptions } from './nativeSelect'
import { draftChanged } from './host'
import { icon } from './icons'
import { BookOpen, Search, Wrench } from './lucide'
import { localIsoNow } from './time'
import { packSummary, sourceLabel } from './packSource'
import type { DeviceRoute, DeviceSource, DocumentInfo, PackInfoDto, PackSource } from './types'
import './styles/device.css'
import './styles/support-workspace.css'

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  return node
}

function button(text: string, click: () => void, cls = 'btn') {
  const node = el('button', cls, text)
  node.type = 'button'
  node.addEventListener('click', click)
  return node
}

function label(text: string, control: HTMLElement) {
  const wrapper = el('label', 'device-field')
  wrapper.append(el('span', '', text), control)
  return wrapper
}

export function deviceCaption(source: DeviceSource) {
  return [source.workspaceName, source.brand || '品牌待核对', source.model || '型号待核对'].join(' · ')
}

export function createDevicePage(route: DeviceRoute, actions: {
  openDocument(id: number, chunkId?: number, source?: PackSource, term?: string): void
  openTicket(id: number, created: boolean): void
}) {
  const { source } = route
  const element = el('section', 'device-page')
  const header = el('header', 'device-heading')
  const identity = el('div')
  identity.append(el('h1', '', source.code + ' · ' + source.name), el('p', 'device-muted', deviceCaption(source)))
  const packInfo = el('span', 'device-pack device-muted')
  header.append(icon(Wrench, 20), identity, packInfo)
  const area = el('div', 'device-work')
  element.append(header, area)

  const manual = el('section', 'device-manual')
  const heading = el('h2', '', '查手册')
  heading.prepend(icon(BookOpen, 16))
  const search = el('form', 'device-search')
  const query = el('input', 'input')
  query.type = 'search'
  query.setAttribute('aria-label', '参数号、故障码或关键词')
  query.placeholder = '参数号、故障码或关键词，如 P00.00'
  query.maxLength = 80
  const series = createNativeSelect()
  series.setAttribute('aria-label', '手册系列')
  const find = el('button', 'btn btn-primary', '查询')
  find.type = 'submit'
  find.prepend(icon(Search, 14))
  search.append(query, series, find)
  const status = el('div', 'device-muted')
  status.setAttribute('role', 'status')
  const results = el('div', 'device-results')
  manual.append(heading, search, status, results)

  const aside = el('aside', 'device-tickets')
  const tabs = el('div', 'ticket-segments')
  const newTab = button('新建工单', () => mode(false), 'ticket-segment')
  const pastTab = button('历史工单', () => mode(true), 'ticket-segment')
  tabs.append(newTab, pastTab)
  const history = el('div', 'device-history')
  const form = el('form', 'device-intake')
  const fault = el('input', 'input')
  fault.placeholder = '选填，按设备显示录入'
  fault.maxLength = 64
  const record = createIntakeRecord()
  const symptom = record.detail
  const selected = el('div', 'device-selected')
  const submit = el('button', 'btn btn-primary', '建立设备工单')
  submit.type = 'submit'
  const error = el('div', 'device-error')
  error.setAttribute('role', 'alert')
  form.append(label('故障码', fault), record.element, selected)
  const evidence = el('input')
  evidence.type = 'checkbox'
  evidence.checked = !!source.evidence
  if (source.evidence) {
    const details = el('details', 'device-evidence')
    details.append(el('summary', '', '查看已选内部证据'), el('div', 'device-original', source.evidence))
    const include = el('label', 'device-include')
    include.append(evidence, el('span', '', '将证据附到本工单'))
    form.append(details, include)
  }
  const note = el('p', 'device-muted', '设备信息、所选出处和内部证据只用于内部交接。请核对现象，避免录入客户隐私。')
  const asks = createCustomerInfo(record.followUp)
  const refreshAsks = () => asks.update({ known: { ...record.known(), fault: !!fault.value.trim() } })
  form.append(asks.element, note, error, submit)
  aside.append(tabs, form, history)
  area.append(manual, aside)

  let current: PackInfoDto | null = null
  let docs: DocumentInfo[] = []
  let catalogRevision = 0
  let searchRevision = 0
  let historyRevision = 0
  let selection: ManualEntry | undefined
  let selectedQuery = ''
  let enteredCode = false
  fault.addEventListener('input', () => { enteredCode = !!fault.value.trim() })
  let saving = false
  let searching = false
  let catalogReady = false

  function updateControls() {
    find.disabled = !catalogReady || !current || saving || searching
    series.disabled = !catalogReady || !current || saving
    query.disabled = !current || saving
    record.disable(saving)
    evidence.disabled = fault.disabled = newTab.disabled = pastTab.disabled = saving
    submit.disabled = saving
    submit.textContent = saving ? '正在建单…' : '建立设备工单'
  }

  function select(hit?: ManualEntry) {
    if (saving) return
    selection = hit
    selectedQuery = hit ? query.value.trim() : ''
    if (!enteredCode) fault.value = hit?.kind === '故障码' ? hit.code : ''
    refreshAsks()
    selected.replaceChildren()
    if (hit) {
      const remove = button('移除', () => select(), 'btn btn-ghost')
      selected.append(el('strong', '', '已选出处'), remove,
        el('div', '', hit.match), el('div', 'device-muted', [sourceLabel(hit.packSource), hit.series, hit.document, hit.version, hit.pages].filter(Boolean).join(' · ')))
      mode(false)
      if (element.clientWidth && element.clientWidth < 670) selected.scrollIntoView({ block: 'nearest' })
    } else {
      const hint = !current ? '未打开资源包，可先记录现象。' : series.value ? '首轮检索限定为 ' + series.value + '，尚未选定出处。' : '首轮检索包含全部系列，请核对型号和适用范围。'
      selected.append(el('span', 'device-muted', hint))
    }
    draftChanged()
  }

  function mode(past: boolean) {
    form.hidden = past
    history.hidden = !past
    newTab.setAttribute('aria-pressed', String(!past))
    pastTab.setAttribute('aria-pressed', String(past))
    if (past) void refreshHistory()
  }

  async function refreshHistory() {
    const revision = ++historyRevision
    history.textContent = '正在读取设备工单…'
    try {
      const rows = await listDeviceTickets(source)
      if (revision !== historyRevision) return
      history.replaceChildren()
      for (const row of rows) {
        const open = button('', () => actions.openTicket(row.id, false), 'device-document')
        open.append(el('strong', '', '#' + row.id + ' · ' + row.title),
          el('span', 'device-muted', row.updated_at.slice(0, 16).replace('T', ' ') + ' · ' + row.turn_count + ' 条记录'))
        history.append(open)
      }
      if (!rows.length) history.textContent = '这台设备还没有关联工单。'
    } catch (reason) {
      if (revision === historyRevision) history.textContent = '读取设备工单失败，' + String(reason)
    }
  }

  function showCatalog() {
    const pack = current
    if (!pack || !catalogReady) return
    const ordered = docs.filter(doc => !series.value || doc.product_series === series.value)
      .map(doc => ({ doc, match: doc.source_class !== 'demo' && !(pack.pack_id !== 'multi-pack' && pack.demo) && matchesDevice(source, pack, doc) }))
      .sort((a, b) => Number(b.match) - Number(a.match))
    status.textContent = !ordered.length ? '当前范围没有文档，请调整系列。'
      : ordered.some(row => row.match) ? '已按台账品牌和型号将可能适用的手册置顶，请核对具体版本。'
      : '请根据铭牌核对适用系列和手册版本。'
    results.replaceChildren()
    for (const { doc, match } of ordered) {
      const open = button('', () => actions.openDocument(doc.document_id), 'device-document')
      open.append(el('strong', '', doc.title), el('span', 'device-muted',
        [sourceLabel(doc.pack_source), doc.product_series, doc.doc_version || '版本待核对', match && '匹配台账'].filter(Boolean).join(' · ')))
      results.append(open)
    }
  }

  async function updatePack(pack: PackInfoDto | null) {
    current = pack
    const revision = ++catalogRevision
    ++searchRevision
    docs = []
    catalogReady = searching = false
    const hadSelection = !!selection
    if (fault.value.trim()) enteredCode = true
    const previousSeries = series.value
    replaceSelectOptions(series, new Option('全部系列', ''))
    select()
    if (hadSelection) selected.textContent = '资料范围或资源包已变化，请重新选用出处。'
    packInfo.textContent = pack ? packSummary(pack) : '尚无本机资料'
    packInfo.title = packInfo.textContent
    packInfo.classList.toggle('is-demo', !!pack?.demo)
    status.textContent = pack ? '正在读取手册…' : '在系统设置 → 技术支持 → 资源包加载本机资料。仍可建单和查看历史工单，当前没有手册依据。'
    results.replaceChildren()
    updateControls()
    if (!pack) return
    try {
      const next = await listDocuments()
      if (revision !== catalogRevision) return
      docs = next
      for (const name of new Set([...pack.product_series, ...docs.map(doc => doc.product_series)])) {
        if (name) series.append(new Option(name, name))
      }
      if ([...series.options].some(option => option.value === previousSeries)) series.value = previousSeries
      asks.setLine(lineOfSeries(pack, series.value || docs.find(doc => matchesDevice(source, pack, doc))?.product_series || ''))
      catalogReady = true
      if (query.value.trim()) void lookup()
      else showCatalog()
    } catch (reason) {
      if (revision === catalogRevision) status.textContent = '读取目录失败，请在系统设置中检查资源包。' + String(reason)
    } finally {
      if (revision === catalogRevision) updateControls()
    }
  }

  function renderHit(hit: ManualEntry) {
    const row = el('article', 'device-hit')
    const head = el('div', 'device-hit-head')
    const label = el('strong', '', hit.kind + ' · ' + hit.match)
    head.append(label, button('选用出处', () => select(hit), 'btn device-use'))
    const meta = el('div', 'device-muted', [sourceLabel(hit.packSource), hit.series, hit.document, hit.version, hit.pages].filter(Boolean).join(' · '))
    const flags = el('div', 'device-hit-flags', [hit.recommended && '匹配台账', hit.origin, hit.section].filter(Boolean).join(' · '))
    const detail = el('details')
    if (hit.chunkId && hit.kind === '全文') {
      const excerpt = el('div', 'device-original')
      renderPreview(excerpt, hit.text, query.value)
      detail.append(el('summary', '', '预览命中段落'), excerpt)
      if (hit.documentId) detail.append(button('定位到原文', () => actions.openDocument(hit.documentId!, hit.chunkId, hit.packSource, query.value), 'btn btn-ghost'))
    } else {
      detail.append(el('summary', '', '查看原文'), el('div', 'device-original', hit.text))
    }
    row.append(head, meta, flags)
    if (hit.text) row.append(detail)
    return row
  }

  async function lookup() {
    const pack = current
    const code = query.value.trim()
    if (!pack || !catalogReady || saving) return
    const revision = ++searchRevision
    if (!code) { showCatalog(); return }
    searching = true
    updateControls()
    results.replaceChildren()
    status.textContent = '正在检索本机资源包…'
    try {
      const filter = series.value || null
      const [params, faults, chunks] = await Promise.all([
        lookupParameter(code, filter), listFaultCodes(filter, code, 100), searchReferences(code, filter, 30),
      ])
      if (revision !== searchRevision || pack !== current) return
      const hits = entries(source, pack, docs, code, params, faults, chunks)
      const families = new Set(hits.map(hit => hit.series))
      status.textContent = hits.length
        ? families.size + ' 个系列，' + (params.length + faults.length) + ' 条参数或代码，' + (hits.length - params.length - faults.length) + ' 处全文结果。请核对型号和页码。'
        : '当前范围没有命中。可切换系列，或清空查询词浏览手册目录。'
      for (const hit of hits) results.append(renderHit(hit))
      results.scrollTop = 0
    } catch (reason) {
      if (revision === searchRevision) status.textContent = '检索失败，' + String(reason)
    } finally {
      if (revision === searchRevision) { searching = false; updateControls() }
    }
  }

  search.addEventListener('submit', event => { event.preventDefault(); void lookup() })
  query.addEventListener('input', () => {
    ++searchRevision
    searching = false
    updateControls()
    showCatalog()
  })
  series.addEventListener('change', () => {
    asks.setLine(lineOfSeries(current, series.value))
    if (!selection || series.value && series.value !== selection.series) select()
    void lookup()
  })

  form.addEventListener('input', () => { error.textContent = ''; refreshAsks(); draftChanged() })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (saving) return
    const entry = record.read()
    if (entry.error) {
      error.textContent = entry.error
      entry.focus()
      return
    }
    const ticketSource = { ...source }
    if (!evidence.checked) delete ticketSource.evidence
    if (current && selection) ticketSource.reference = reference(current, selection)
    const req = {
      symptom: entry.text, load_type: null,
      // Only the engineer's chosen document or explicit series filter scopes the initial lookup.
      model: selection && selection.series !== '系列待核对' ? selection.series : series.value || null,
      fault_code: fault.value.trim() || null,
    }
    saving = true
    error.textContent = ''
    updateControls()
    try {
      const title = Array.from([req.fault_code, entry.title].filter(Boolean).join(' · ')).slice(0, 80).join('')
      const lookupTerm = current ? selectedQuery || query.value.trim() : ''
      const created = await createDeviceTicket(ticketSource, req, title, localIsoNow(), lookupTerm, selection?.documentId, selection?.pdfPage, entry.searchSymptom)
      enteredCode = false
      record.clear()
      fault.value = ''
      asks.clear()
      evidence.checked = false
      saving = false
      select()
      actions.openTicket(created.id, true)
    } catch (reason) {
      error.textContent = '建单失败，' + String(reason)
    } finally {
      saving = false
      updateControls()
    }
  })
  mode(false)
  let initial = true
  area.dataset.first = route.action === 'manual' ? 'manual' : 'tickets'
  return {
    element, updatePack,
    startNew() { mode(false); symptom.focus() },
    refresh() {
      if (initial) {
        initial = false
        mode(route.action === 'history')
        if (route.action === 'new') symptom.focus()
        if (route.action === 'manual') query.focus()
      } else if (!history.hidden) void refreshHistory()
    },
    isDirty: () => !!(selection || record.dirty() || fault.value.trim()),
  }
}
