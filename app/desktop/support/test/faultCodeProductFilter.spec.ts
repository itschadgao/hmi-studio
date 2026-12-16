// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KnowledgePageController } from '../src/knowledgePage'
import { createQuickPage } from '../src/quickPage'
import type { DocumentInfo, FaultCodeHit, PackInfoDto, PackMember, PackSource } from '../src/types'

const api = vi.hoisted(() => ({
  chunkContext: vi.fn(), documentChunks: vi.fn(), documentOutline: vi.fn(), getCurrentPack: vi.fn(), getPackStats: vi.fn(),
  getSettings: vi.fn(), listDocuments: vi.fn(), listFaultCodes: vi.fn(), listParameters: vi.fn(), lookupParameter: vi.fn(),
  searchMaterials: vi.fn(), setSetting: vi.fn(),
}))
vi.mock('../src/api', () => api)

const vfd: PackSource = { line: 'vfd', pack_id: 'invt-vfd', pack_version: '2', title: '变频器资料', sha256: 'a' }
const servo: PackSource = { line: 'servo', pack_id: 'invt-servo', pack_version: '3', title: '伺服资料', sha256: 'b' }
const plc: PackSource = { line: 'plc', pack_id: 'invt-plc', pack_version: '4', title: 'PLC 资料', sha256: 'c' }
const makeDoc = (document_id: number, pack_source: PackSource, product_series: string): DocumentInfo => ({
  pack_source, document_id, title: `${product_series} 用户手册`, doc_type: 'manual', product_series, doc_version: '1',
  source_class: 'public', chunk_count: 2, note_count: 0, param_count: 0, figure_count: 0, table_count: 0, fault_code_count: 0,
})
const docs = [makeDoc(1, vfd, 'GD350'), makeDoc(2, servo, 'DA200A'), makeDoc(3, plc, 'TS600')]
const pack: PackInfoDto = {
  pack_id: 'multi-pack', pack_version: 'test', title: '三类资源', filter: 'all', product_series: ['GD350', 'DA200A', 'TS600'],
  members: docs.map((doc): PackMember => ({ ...doc.pack_source!, product_series: [doc.product_series!], built_at: '2026-12-15', format_version: 3, demo: false })),
  demo: false, built_at: '2026-12-15', format_version: 3,
}
const a: FaultCodeHit = { pack_source: vfd, code: 'E01', product_series: 'GD350', name: '变频器同号记录', description: '变频器手册原文',
  document_id: 1, document_title: 'GD350 用户手册', section: null, page: 12, print_page: 9, exact: true }
const b: FaultCodeHit = { ...a, pack_source: servo, product_series: 'DA200A', name: '伺服同号记录', description: '伺服手册原文',
  document_id: 2, document_title: 'DA200A 用户手册' }
const unassigned: FaultCodeHit = { code: 'E01', product_series: 'GD350', name: '来源未标注', description: null, document_id: null,
  document_title: null, section: null, page: null, print_page: null, exact: true }

const pickProduct = (group: string, name: string) => fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name, exact: true }))

beforeEach(() => {
  api.getCurrentPack.mockResolvedValue(pack)
  api.getPackStats.mockResolvedValue(null)
  api.getSettings.mockResolvedValue({})
  api.listDocuments.mockResolvedValue(docs)
  api.listFaultCodes.mockResolvedValue([a, b, unassigned])
  api.searchMaterials.mockResolvedValue([])
  api.setSetting.mockResolvedValue(undefined)
})

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.body.replaceChildren()
  vi.resetAllMocks()
})

it('classifies identical codes by source and resets an incompatible series and late results in Quick Search', async () => {
  let resolveServo!: (hits: FaultCodeHit[]) => void
  api.listFaultCodes.mockImplementation(async (_series, _query, _limit, line) => {
    if (line === 'servo') return new Promise<FaultCodeHit[]>(resolve => { resolveServo = resolve })
    if (line === 'plc') return []
    return [a, b, unassigned]
  })
  const onOpenFaultCode = vi.fn()
  const quick = createQuickPage(document.body, { onOpenFaultCode, onOpenParam: vi.fn(), onOpenText: vi.fn(), onTroubleshoot: vi.fn() })
  await quick.refresh()
  quick.showFaultCode('E01')
  await screen.findByText('变频器同号记录', { selector: 'td' })
  expect(screen.getByText('伺服同号记录', { selector: 'td' })).toBeTruthy()
  expect(screen.getByText('来源未标注', { selector: 'td' })).toBeTruthy()

  pickProduct('故障代码产品类型', '变频器')
  await screen.findByText('变频器同号记录', { selector: 'td' })
  expect(screen.queryByText('伺服同号记录')).toBeNull()
  expect(screen.queryByText('来源未标注')).toBeNull()
  expect(api.listFaultCodes).toHaveBeenLastCalledWith(null, 'E01', 500, 'vfd')
  fireEvent.click(screen.getByRole('button', { name: '看手册原文' }))
  expect(onOpenFaultCode).toHaveBeenCalledExactlyOnceWith('E01', 1, vfd)
  fireEvent.click(screen.getByRole('combobox', { name: '系列' }))
  expect(screen.queryByRole('option', { name: 'DA200A' })).toBeNull()
  fireEvent.click(screen.getByRole('option', { name: 'GD350' }))
  expect(api.listFaultCodes).toHaveBeenLastCalledWith('GD350', 'E01', 500, 'vfd')

  pickProduct('故障代码产品类型', '伺服')
  expect(screen.queryByText('变频器同号记录')).toBeNull()
  expect(api.listFaultCodes).toHaveBeenLastCalledWith(null, 'E01', 500, 'servo')
  pickProduct('故障代码产品类型', 'PLC')
  resolveServo([b])
  await screen.findByText('PLC没有匹配的结构化故障代码。')
  expect(screen.queryByText('伺服同号记录')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '转为资料全文搜索' }))
  expect(api.searchMaterials).toHaveBeenLastCalledWith('E01', null, null, 50, 'plc')
  expect(within(screen.getByRole('group', { name: '资料全文产品类型' })).getByRole('button', { name: 'PLC', pressed: true })).toBeTruthy()
})

it('limits the Knowledge table to the global scope and transfers its empty search with product and series', async () => {
  api.getCurrentPack.mockResolvedValue({ ...pack, filter: 'servo' })
  api.listFaultCodes.mockResolvedValue([])
  const openText = vi.fn()
  const page = new KnowledgePageController(document.body, openText)
  await page.refresh()
  fireEvent.click(screen.getByRole('button', { name: /故障代码表/ }))
  const group = within(screen.getByRole('group', { name: '故障代码表产品类型' }))
  expect(group.getAllByRole('button')).toHaveLength(1)
  expect(group.getByRole('button', { name: '伺服', pressed: true })).toBeTruthy()
  await screen.findByText('伺服暂无结构化故障代码。')
  fireEvent.click(screen.getByRole('combobox', { name: '按产品系列过滤' }))
  const series = within(screen.getByRole('listbox'))
  expect(series.queryByRole('option', { name: 'GD350' })).toBeNull()
  fireEvent.click(series.getByRole('option', { name: 'DA200A' }))
  fireEvent.input(screen.getByRole('textbox', { name: '搜索代码或名称' }), { target: { value: 'Er01-0' } })
  fireEvent.click(await screen.findByRole('button', { name: '转查资料全文' }))
  expect(api.listFaultCodes).toHaveBeenLastCalledWith('DA200A', 'Er01-0', 500, 'servo')
  expect(openText).toHaveBeenCalledExactlyOnceWith('Er01-0', 'DA200A', 'servo')
})

it('shows the same code in both Knowledge source packages and opens the selected source', async () => {
  const page = new KnowledgePageController(document.body)
  await page.refresh()
  fireEvent.click(screen.getByRole('button', { name: /故障代码表/ }))
  const aRow = await screen.findByRole('button', { name: /变频器同号记录/ })
  expect(screen.getByRole('button', { name: /伺服同号记录/ })).toBeTruthy()
  fireEvent.click(aRow)
  expect(screen.getByText(/变频器 · 包 v2.*GD350 用户手册.*PDF 第 12 页/)).toBeTruthy()
  pickProduct('故障代码表产品类型', '伺服')
  await waitFor(() => expect(screen.queryByRole('button', { name: /变频器同号记录/ })).toBeNull())
  expect(screen.queryByRole('button', { name: /来源未标注/ })).toBeNull()
  const bRow = await screen.findByRole('button', { name: /伺服同号记录/ })
  fireEvent.click(bRow)
  expect(screen.getByText(/伺服 · 包 v3.*DA200A 用户手册.*PDF 第 12 页/)).toBeTruthy()
})
