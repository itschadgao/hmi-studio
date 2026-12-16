// @vitest-environment jsdom
import { afterAll, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { entries, matchesDevice, reference } from '../src/deviceManual'
import type { DeviceSource, DocumentInfo, PackInfoDto, ParamHit, FaultCodeHit } from '../src/types'
import type { SupportClient } from '../src/preferences'

// Metadata and short excerpts checked against the local public invt-gd 2026.10.8 pack.
const pack = {
  pack_id: 'invt-gd', title: '英威腾 Goodrive 低压通用变频器公开资料', pack_version: '2026.10.8',
  product_series: ['Goodrive350系列', 'Goodrive350A系列'], demo: false,
} as PackInfoDto
const source: DeviceSource = {
  deviceId: '123456789abc', workspaceId: 'local', revision: '1'.repeat(24), workspaceName: '隔离项目',
  code: 'INTERNAL-ONLY', name: '演示设备', brand: '英威腾', model: 'GD350', evidence: '内部证据 <b>模拟</b>',
}
const docs = [
  { document_id: 10, product_series: 'Goodrive350A系列', doc_version: 'V1.1', title: 'GD350A-S系列变频器产品说明书', source_class: 'public' },
  { document_id: 13, product_series: 'Goodrive350系列', doc_version: 'V2.1', title: 'Goodrive350系列高性能多功能变频器', source_class: 'public' },
] as DocumentInfo[]
const params = [[10, 41, 31], [10, 43, 33], [13, 85, 75], [13, 310, 300]].map(([id, page, print]) => ({
  document_id: id, page, print_page: print, code: 'P00.00', name: '速度控制模式',
  description: id === 10 ? '3：有PG矢量控制模式' : '3：闭环矢量控制模式',
})) as ParamHit[]

it('ranks only matching brands and models and retains distinct same-code references', () => {
  const hits = entries(source, pack, docs, 'P00.00', params, [], [])
  expect(hits.map(hit => hit.recommended)).toEqual([true, true, false, false])
  expect(hits.map(hit => hit.pages)).toEqual([
    '第 75 页（PDF 第 85 页）', '第 300 页（PDF 第 310 页）',
    '第 31 页（PDF 第 41 页）', '第 33 页（PDF 第 43 页）',
  ])
  expect(hits[0].version).toBe('V2.1')
  expect(hits[2].version).toBe('V1.1')
  expect(matchesDevice({ ...source, model: 'GD350A-S' }, pack, docs[0])).toBe(true)
  expect(matchesDevice({ ...source, model: 'GD350A' }, pack, docs[0])).toBe(false)
  expect(matchesDevice({ ...source, brand: '' }, pack, docs[1])).toBe(false)
  expect(matchesDevice({ ...source, brand: '其他' }, pack, docs[1])).toBe(false)
  expect(reference(pack, { ...hits[0], text: '测'.repeat(2600) }).length).toBeLessThanOrEqual(2200)
  const faults = [{ code: 'OC1', document_id: 13, page: 215, print_page: 205, name: '[4] 加速过电流' }] as FaultCodeHit[]
  expect(entries(source, pack, docs, 'oc1', [], faults, [])[0].kind).toBe('故障码')
  expect(entries(source, pack, docs, 'OC', [], faults, [])[0].kind).toBe('相关代码')
})

it('keeps same-code sources distinct and matches only the device family', () => {
  const vfd = { line: 'vfd', pack_id: 'invt-gd', pack_version: '1', title: '英威腾变频器', sha256: 'vfd-sha' } as const
  const servo = { line: 'servo', pack_id: 'invt-servo', pack_version: '2', title: '英威腾伺服', sha256: 'servo-sha' } as const
  const plc = { line: 'plc', pack_id: 'invt-plc', pack_version: '3', title: '英威腾PLC', sha256: 'plc-sha' } as const
  const multi = { ...pack, pack_id: 'multi-pack', title: '全部产品', pack_version: '摘要' }
  const documents = [
    { ...docs[0], document_id: 31, title: 'DA200A 伺服手册', product_series: 'DA200A系列', pack_source: servo },
    { ...docs[1], document_id: 32, title: 'DA200 伺服手册', product_series: 'DA200系列', pack_source: servo },
    { ...docs[1], document_id: 33, title: 'TS600 PLC 手册', product_series: 'TS600系列', pack_source: plc },
    { ...docs[1], document_id: 34, title: 'GD350 手册', product_series: 'GD350系列', pack_source: vfd },
  ]
  const motor = { ...source, model: 'DA200A' }
  expect(documents.map(doc => matchesDevice(motor, multi, doc))).toEqual([true, false, false, false])
  expect(matchesDevice({ ...motor, model: 'TS600' }, multi, documents[2])).toBe(true)
  expect(matchesDevice({ ...motor, model: 'TS600A' }, multi, documents[2])).toBe(false)
  expect(matchesDevice({ ...motor, model: 'AX3' }, multi, { ...documents[2], title: 'AX3 PLC', product_series: 'AX3系列' })).toBe(true)
  expect(matchesDevice({ ...motor, model: 'IVC1' }, multi, { ...documents[2], title: 'IVC1 PLC', product_series: 'IVC1系列' })).toBe(true)
  expect(matchesDevice({ ...motor, model: 'AX' }, multi, { ...documents[2], title: 'MAX控制器', product_series: '' })).toBe(false)
  const duplicates = [31, 34].map((document_id, i) => ({ ...params[0], document_id, pack_source: [servo, vfd][i] }))
  const hits = entries(motor, multi, documents, 'P00.00', duplicates, [], [])
  expect(hits.map(hit => hit.packSource?.pack_id)).toEqual(['invt-servo', 'invt-gd'])
  expect(reference(multi, hits[0])).toContain('invt-servo · 2')
  expect(reference(multi, hits[0])).not.toContain('multi-pack')
  const missing = entries(motor, multi, [], 'P00.00', [{ ...params[0], document_id: 99 }], [], [])[0]
  expect(reference(multi, missing)).toContain('来源待核对')
  expect(reference(multi, missing)).not.toContain('multi-pack')
})

afterAll(() => {
  window.dispatchEvent(new Event('pagehide'))
  vi.unstubAllGlobals()
})

it('opens the routed device, keeps the draft through a pack change, and separates evidence from the customer reply', { timeout: 15000 }, async () => {
  const app = document.createElement('div')
  app.id = 'app'
  document.body.append(app)
  const find = (selector: string) => {
    const element = app.querySelector<HTMLElement>(selector)
    if (!element) throw Error(selector)
    return element
  }
  const click = (selector: string) => fireEvent.click(find(selector))
  const input = (selector: string, value: string) => fireEvent.input(find(selector), { target: { value } })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const ready = vi.fn<(frame: Window, client: SupportClient) => void>()
  const settings = vi.fn()
  const writeText = vi.fn()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  let dirty = false
  let current: PackInfoDto | null = null
  const ticket = { id: 1, title: '核对参数', kind: 'troubleshoot', project_id: null, updated_at: '2026-12-15', turn_count: 1 }
  const saved: { source: DeviceSource; title: string; req: unknown; query: string; documentId?: number }[] = []
  const invoke = vi.fn(async (_: Window, command: string, args) => {
    switch (command) {
      case 'restore_last_pack': return { info: null }
      case 'pick_pack': return 'test.tskb'
      case 'install_pack': return current = pack
      case 'current_pack': return current
      case 'get_settings': return { 'ui.startup': 'last_session', 'session.last_id': '1' }
      case 'list_sessions': return [ticket]
      case 'list_documents': return docs
      case 'list_projects': case 'list_fault_codes': case 'list_pack_cases': case 'search_materials': return []
      case 'lookup_parameter': return params
      case 'create_device_ticket': saved.push(args); return ticket
      case 'ticket_source': return saved[0]?.source
      case 'list_device_tickets': return [ticket]
      case 'get_session': return { session: ticket, turns: [{ kind: 'troubleshoot', seq: 1, record_id: 1 }] }
      case 'get_record': return { id: 1, symptom: '核对参数', created_at: '2026-12-15', pack_id: 'invt-gd',
        result_json: JSON.stringify({ materials: [], fault_codes: [], similar_cases: [], no_material: true }) }
      default: return null
    }
  })
  vi.stubGlobal('hmiSupport', {
    device: () => ({ action: 'new', source }), invoke, ready, settings, dirty: (_: Window, state: boolean) => { dirty = state },
  })
  await import('../src/main')
  await waitFor(() => expect(ready).toHaveBeenCalledOnce())
  expect(find('[data-nav-view=device]').getAttribute('aria-current')).toBe('page')
  expect(find('.device-heading').textContent).toContain('GD350')
  expect(find('.device-manual').textContent).toContain('没有手册依据')
  expect(find('.device-intake button[type=submit]').hasAttribute('disabled')).toBe(false)
  input('.device-intake textarea', '核对参数')
  await waitFor(() => expect(dirty).toBe(true))
  expect(find('.device-pack').tagName).toBe('SPAN')
  expect(settings).not.toHaveBeenCalled()
  await ready.mock.calls[0][1].choosePack('vfd')
  await waitFor(() => expect(find('.device-manual .device-document').textContent).toContain('Goodrive350系列'))
  input('.device-search input', 'P00.00')
  click('.device-search button')
  await waitFor(() => expect(app.querySelectorAll('.device-hit')).toHaveLength(4))
  click('.device-use')
  expect(find('.device-selected').textContent).toContain('V2.1')
  click('.device-intake button[type=submit]')
  await waitFor(() => expect(find('.device-handoff').textContent).toContain(source.evidence))
  expect(saved).toHaveLength(1)
  expect(saved[0].source.reference).toContain('第 75 页（PDF 第 85 页）')
  expect(saved[0].source.reference).toContain('闭环矢量控制模式')
  expect(saved[0].source.reference).not.toContain('GD350A-S')
  expect(saved[0].query).toBe('P00.00')
  expect(saved[0].documentId).toBe(13)
  expect(saved[0]).toMatchObject({ searchSymptom: '核对参数' })
  expect(saved[0].req).toEqual({ symptom: '现场现象：核对参数\n发生阶段：待确认　出现规律：待确认', model: 'Goodrive350系列', load_type: null, fault_code: null })
  expect(saved[0].title).not.toContain(source.code)
  expect(app.querySelector('.device-handoff b')).toBeNull()
  expect(dirty).toBe(false)
  click('.device-handoff button')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining(source.evidence!)))
  const reply = Array.from(app.querySelectorAll('.sv-artifact-tabs button')).find(node => node.textContent === '客户答复')!
  fireEvent.click(reply)
  await waitFor(() => expect((find('.cr-draft') as HTMLTextAreaElement).value).toContain('您好'))
  expect((find('.cr-draft') as HTMLTextAreaElement).value).not.toContain('内部证据')
  click('[data-nav-view=device]')
  click('.device-tickets .ticket-segment:nth-child(2)')
  await waitFor(() => expect(find('.device-history').textContent).toContain('核对参数'))
  expect(invoke).toHaveBeenCalledWith(window, 'list_device_tickets', { workspaceId: 'local', deviceId: source.deviceId })
  click('.device-history button')
  await waitFor(() => expect(find('[data-nav-view=tickets]').getAttribute('aria-current')).toBe('page'))
})

it('retains rejected drafts, omits unchecked evidence and drops stale results when the pack changes', async () => {
  vi.resetModules()
  let reject = true
  let pending!: (value: ParamHit[]) => void
  const invoke = vi.fn(async (_: Window, command: string) => {
    switch (command) {
      case 'list_documents': return docs
      case 'lookup_parameter': return new Promise<ParamHit[]>(resolve => { pending = resolve })
      case 'search_materials': case 'list_fault_codes': return []
      case 'create_device_ticket':
        if (reject) throw new Error('台账版本已变化')
        return { id: 2 }
      default: return null
    }
  })
  vi.stubGlobal('hmiSupport', { invoke })
  const { createDevicePage } = await import('../src/devicePage')
  const openTicket = vi.fn()
  const page = createDevicePage({ action: 'new', source }, { openTicket, openDocument: vi.fn() })
  const $ = (name: string) => page.element.querySelector<HTMLElement>(name)!
  await page.updatePack(pack)
  fireEvent.input($('.device-search input'), { target: { value: 'P00.00' } })
  fireEvent.submit($('.device-search'))
  await page.updatePack(null)
  pending(params)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect($('.device-hit')).toBeNull()
  expect(($('.device-search input') as HTMLInputElement).value).toBe('P00.00')
  fireEvent.input($('.device-intake textarea'), { target: { value: '演示工单' } })
  fireEvent.click($('.device-include input'))
  fireEvent.submit($('.device-intake'))
  await waitFor(() => expect($('.device-error').textContent).toContain('台账版本已变化'))
  expect(page.isDirty()).toBe(true)
  expect(openTicket).not.toHaveBeenCalled()
  const asks = [...page.element.querySelectorAll<HTMLElement>('.customer-info button')]
  fireEvent.click(asks.find(node => node.textContent === '记入待跟进')!)
  const followUp = [...page.element.querySelectorAll<HTMLInputElement>('.record-more input')].at(-1)!
  expect(followUp.value).toContain('待客户补充：变频器铭牌')
  reject = false
  fireEvent.submit($('.device-intake'))
  await waitFor(() => expect(openTicket).toHaveBeenCalledWith(2, true))
  expect(page.isDirty()).toBe(false)
  const payload = invoke.mock.lastCall as unknown as [Window, string, { source: DeviceSource; req: { model: string | null } }]
  expect(payload[2].source.evidence).toBeUndefined()
  expect(payload[2].source.reference).toBeUndefined()
  expect(payload[2].req.model).toBeNull()
  expect(payload[2].req).toMatchObject({ symptom: expect.stringContaining('待跟进：待客户补充：变频器铭牌') })
  expect(followUp.value).toBe('')
})
