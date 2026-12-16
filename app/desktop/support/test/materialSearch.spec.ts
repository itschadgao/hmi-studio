// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { ChunkHit, DocumentInfo, PackInfoDto, PackMember } from '../src/types'

const member: PackMember = { line: 'servo', title: '伺服样本', pack_id: 'invt-servo', pack_version: '1',
  sha256: 'sample-sha', format_version: 3, built_at: '', demo: false, product_series: ['通用伺服'] }
const pack: PackInfoDto = { ...member, filter: 'all', members: [member] }
const doc = { document_id: 4294967297, doc_type: 'faq', title: '伺服常见问题', source_class: 'public',
  product_series: '通用伺服', doc_version: null, pack_source: member, chunk_count: 1,
  note_count: 0, param_count: 0, figure_count: 0, table_count: 0, fault_code_count: 0 } satisfies DocumentInfo
const faq: ChunkHit = { ...doc, document_title: doc.title, chunk_id: 4294967304,
  section: '示例', page_start: 11, page_end: 13, print_page_start: null, print_page_end: null,
  text: 'Er01-0 隔离验证', kind: 'text', score: 0, param: null }
const target = { ...faq, ordinal: 7, is_target: true }
const invoke = vi.fn(async (_source: Window, command: string, _args: object): Promise<unknown> => {
  switch (command) {
    case 'current_pack': return pack
    case 'list_documents': return [doc]
    case 'search_materials': return [
      { ...faq, kind: 'note' }, { ...faq, doc_type: 'case' }, faq,
      { ...faq, product_series: '另一个系列', text: '其他' },
    ]
    case 'chunk_context': case 'document_chunks': return [target]
    case 'list_projects': case 'list_fault_codes': case 'lookup_parameter': case 'document_outline': return []
    default: return null
  }
})
beforeEach(() => {
  vi.stubGlobal('hmiSupport', { invoke, name: () => '测试' })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.resetModules()
})

it('includes FAQ material but excludes notes, cases and a mismatched series before limiting', async () => {
  const { searchReferences } = await import('../src/materialSearch')
  expect(await searchReferences('  Er01-0  ', '通用伺服', 1)).toEqual([faq])
  expect(invoke).toHaveBeenCalledWith(window, 'search_materials', { query: 'Er01-0', docType: null, productSeries: '通用伺服', limit: 50 })
  expect(await searchReferences('   ', null, 1)).toEqual([])
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('preserves an intake draft, page range and exact source while opening a FAQ hit', async () => {
  const { createTicketIntake } = await import('../src/ticketIntake')
  const onSubmit = vi.fn(), onDocument = vi.fn()
  const intake = createTicketIntake({ getPack: () => pack, onDocument, onSubmit, onDraft: vi.fn(), onBack: vi.fn() })
  const root = intake.element
  document.body.append(root)
  await intake.open(false)
  const draft = root.querySelector('textarea')!
  fireEvent.input(draft, { target: { value: '演练草稿' } })
  fireEvent.change(root.querySelectorAll('select')[2]!, { target: { value: '通用伺服' } })
  fireEvent.input(root.querySelector('.intake-lookup input')!, { target: { value: 'Er01-0' } })
  fireEvent.submit(root.querySelector('.intake-lookup')!)
  await waitFor(() => expect(root.querySelectorAll('.intake-match')).toHaveLength(1))
  const row = root.querySelector('.intake-match')!
  expect(row.textContent).toContain('常见问题')
  expect(row.textContent).toContain('PDF 第 11–13 页')
  expect(row.textContent).not.toContain('手册 版本待核对')
  fireEvent.click(row.querySelector('button')!)
  expect(onDocument).toHaveBeenCalledWith(faq.document_id, faq.chunk_id, member, 'Er01-0')
  expect(draft.value).toBe('演练草稿')
  expect(onSubmit).not.toHaveBeenCalled()
})

it('opens the selected chunk ordinal and rejects another edition before requesting context', async () => {
  const { KnowledgePageController } = await import('../src/knowledgePage')
  const root = document.createElement('div')
  document.body.append(root)
  const kb = new KnowledgePageController(root)
  await kb.refresh()
  expect(await kb.openDocument(doc.document_id, faq.chunk_id, { ...member, sha256: 'changed' })).toBe(false)
  expect(invoke.mock.calls.some(([, command]) => command === 'chunk_context')).toBe(false)
  expect(await kb.openDocument(doc.document_id, faq.chunk_id, member, 'Er01-0')).toBe(true)
  expect(invoke).toHaveBeenCalledWith(window, 'document_chunks', expect.objectContaining({
    documentId: doc.document_id, fromOrdinal: 7, packSource: member,
  }))
  expect(root.textContent).toContain('隔离验证')
  expect(root.querySelector('.kb-read-text mark')?.textContent).toBe('Er01-0')
})

it('puts the matched alarm ahead of adjacent unrelated alarm text without changing the stored original', async () => {
  const { previewText } = await import('../src/referencePreview')
  const message = 'Er01-4 上一段\n其他资料\nEr01-5 本段\n' + '原件'.repeat(300)
  const excerpt = previewText(message, 'er01-5')
  expect(excerpt).toContain('Er01-5 本段')
  expect(excerpt).not.toContain('Er01-4')
  expect(excerpt.length).toBeLessThan(340)
})
