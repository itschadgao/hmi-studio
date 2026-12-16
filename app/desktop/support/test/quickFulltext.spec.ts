// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createQuickPage } from '../src/quickPage'
import type { ChunkHit, DocumentInfo } from '../src/types'

const mock = vi.hoisted(() => ({
  documentChunks: vi.fn(), getCurrentPack: vi.fn(), getSettings: vi.fn(), listDocuments: vi.fn(),
  listFaultCodes: vi.fn(), listParameters: vi.fn(), lookupParameter: vi.fn(), setSetting: vi.fn(), searchMaterials: vi.fn(),
}))
vi.mock('../src/api', () => mock)

const source = { line: 'servo', pack_id: 'invt-servo', pack_version: '2026.12', title: '伺服资料包', sha256: 'test' } as const
const textHit: ChunkHit = {
  pack_source: source, chunk_id: 16, document_id: 8, document_title: 'SV-D 调试问答', doc_type: 'faq',
  doc_version: 'V1.2', source_class: 'public', section: '调试', page_start: 10, page_end: 11, print_page_start: 8,
  print_page_end: 9, kind: 'text', text: '故障代码 Er01-0 出现在这段原文。<原文字符>', score: 1,
  product_series: 'SV-D', param: null,
}
const manual: DocumentInfo = {
  pack_source: source, document_id: 7, title: 'SV-D 用户手册', doc_type: 'manual', product_series: 'SV-D',
  doc_version: 'V1.0', source_class: 'public', chunk_count: 25, note_count: 0, param_count: 0, figure_count: 0,
  table_count: 0, fault_code_count: 0,
}

function setup() {
  const onOpenText = vi.fn()
  const page = createQuickPage(document.body, { onOpenText, onOpenParam: vi.fn(), onOpenFaultCode: vi.fn(), onTroubleshoot: vi.fn() })
  return { page, onOpenText }
}

const queryField = () => screen.getByRole('searchbox', { name: '搜索资料全文' }) as HTMLInputElement
const seriesField = () => screen.getByRole('combobox', { name: '资料全文系列' }) as HTMLSelectElement

beforeEach(() => {
  mock.getCurrentPack.mockResolvedValue({ pack_id: 'invt-servo' })
  mock.getSettings.mockResolvedValue({})
  mock.listDocuments.mockResolvedValue([manual])
  mock.listFaultCodes.mockResolvedValue([])
  mock.searchMaterials.mockResolvedValue([textHit])
  mock.setSetting.mockResolvedValue(undefined)
})

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.body.replaceChildren()
  vi.resetAllMocks()
})

it('transfers a missing fault code and the selected series and opens the exact FAQ passage', async () => {
  const { page, onOpenText } = setup()
  await page.refresh()
  page.showFaultCode('Er01-0')
  fireEvent.click(screen.getByRole('combobox', { name: '系列' }))
  fireEvent.click(screen.getByRole('option', { name: 'SV-D' }))
  fireEvent.click(await screen.findByRole('button', { name: '转为资料全文搜索' }))

  expect(screen.getByRole('tab', { name: '资料全文', selected: true })).toBeTruthy()
  expect(queryField().value).toBe('Er01-0')
  expect(seriesField().value).toBe('SV-D')
  expect(document.activeElement).toBe(queryField())
  expect(mock.searchMaterials).toHaveBeenCalledExactlyOnceWith('Er01-0', null, 'SV-D', 50)
  const heading = await screen.findByRole('heading', { name: 'SV-D 调试问答' })
  const row = heading.closest('li')!
  expect(row.textContent).toContain('常见问题 · SV-D · V1.2 · 第 8–9 页（PDF 第 10–11 页）')
  expect(row.querySelector('mark')?.textContent).toBe('Er01-0')
  expect(row.textContent).toContain('<原文字符>')
  fireEvent.click(within(row).getByRole('button', { name: '查看原文' }))
  expect(onOpenText).toHaveBeenCalledExactlyOnceWith(textHit, 'Er01-0')
})

it('transfers a parameter search from a manual without a structured parameter table', async () => {
  const plc = { ...source, line: 'plc', pack_id: 'invt-plc', title: 'PLC 资料包' } as const
  mock.listDocuments.mockResolvedValue([{ ...manual, pack_source: plc, product_series: 'TS600' }])
  mock.searchMaterials.mockResolvedValue([{ ...textHit, pack_source: plc, doc_type: 'manual', product_series: 'TS600',
    text: 'MC_MoveVelocity 用于此功能。', print_page_start: null, print_page_end: null }])
  const { page } = setup()
  await page.refresh()
  fireEvent.click(screen.getByRole('tab', { name: '参数' }))
  expect(screen.getByText('这份手册没有结构化参数表。')).toBeTruthy()
  fireEvent.input(screen.getByRole('searchbox', { name: '输入参数号或名称' }), { target: { value: 'MC_MoveVelocity' } })
  fireEvent.click(await screen.findByRole('button', { name: '转为资料全文搜索' }))
  expect(queryField().value).toBe('MC_MoveVelocity')
  expect(mock.searchMaterials).toHaveBeenCalledExactlyOnceWith('MC_MoveVelocity', null, 'TS600', 50, 'plc')
  await screen.findByText('MC_MoveVelocity', { selector: 'mark' })
  expect(screen.getByText(/手册 · TS600.*PDF 第 10–11 页/)).toBeTruthy()
})

it('keeps the query through a product line change and drops the pending search from the previous range', async () => {
  let resolveOld!: (hits: ChunkHit[]) => void
  mock.searchMaterials.mockReturnValueOnce(new Promise<ChunkHit[]>(resolve => { resolveOld = resolve }))
  const { page } = setup()
  page.showTab('text')
  await page.refresh()
  fireEvent.change(seriesField(), { target: { value: 'SV-D' } })
  fireEvent.input(queryField(), { target: { value: 'Er01-0' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索', exact: true }))
  expect(mock.searchMaterials).toHaveBeenCalledExactlyOnceWith('Er01-0', null, 'SV-D', 50)

  mock.listDocuments.mockResolvedValue([{ ...manual, product_series: 'TS600' }])
  mock.searchMaterials.mockResolvedValue([])
  await page.refresh()
  expect(queryField().value).toBe('Er01-0')
  expect(seriesField().value).toBe('')
  expect(screen.getByRole('status').textContent).toContain('原选系列不在当前产品范围')
  expect(mock.searchMaterials).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: '搜索', exact: true }))
  resolveOld([textHit])
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('没有匹配的原文'))
  expect(mock.searchMaterials).toHaveBeenLastCalledWith('Er01-0', null, null, 50)
  expect(screen.queryByRole('heading', { name: 'SV-D 调试问答' })).toBeNull()

  mock.listDocuments.mockResolvedValue([])
  await page.refresh()
  expect(screen.getByRole('status').textContent).toContain('当前产品范围内没有可检索的资料')
  expect(queryField().disabled).toBe(true)
})
