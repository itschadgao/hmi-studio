// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { PptExportRequest, ServiceReportExport } from '../src/types'

const overview = {
  total_troubleshoots: 12, ai_troubleshoots: 0, retrieval_troubleshoots: 12, rated_count: 3, up_count: 3, down_count: 0,
  ai_rated_count: 0, ai_up_count: 0, ai_avg_total_ms: null, ai_avg_first_token_ms: null, pending_confirm_records: 1,
  case_drafts_count: 1, case_exported_count: 0, report_exported_count: 2, projects_count: 1, sessions_count: 4, demo_record_count: 0,
}
const days = Array.from({ length: 30 }, (_, i) => ({ date: '2026-11-' + String(i + 1).padStart(2, '0'), total: 1, ai_count: 0, up_count: 0, down_count: 0 }))
const session = { id: 4, project_id: 2, kind: 'troubleshoot', title: '压盖机|停机', created_at: '2026-12-10T08:00:00', updated_at: '', turn_count: 1, pending_feedback: true }
let reports: Array<{ report: ServiceReportExport; format: string }> = []
let decks: PptExportRequest[] = []
let draft: object | null

beforeEach(() => {
  reports = []
  decks = []
  draft = { title: '', symptom: '', root_cause: '端子松动\n触点发热', resolution: '紧固并复测', desensitized: false }
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function (value) { this.open = false; this.returnValue = value ?? ''; this.dispatchEvent(new Event('close')) }
  vi.stubGlobal('hmiSupport', { invoke: async (_: Window, command: string, args: { report: ServiceReportExport; format: string; deck: PptExportRequest }) => {
    switch (command) {
      case 'list_sessions': return [session]
      case 'list_projects': return [{ id: 2, name: '一号包装线', site: '华东工厂', model: 'GD350A', load_type: null }]
      case 'get_session': return { session, turns: [{ kind: 'troubleshoot', seq: 1, record_id: 7 }] }
      case 'get_record': return { id: 7, mode: 'retrieval', model: 'GD350A', fault_code: 'OC1', load_type: '风机', symptom: '运行中停机', pack_id: null,
        result_json: JSON.stringify({ materials: [], fault_codes: [] }) }
      case 'load_case_draft': return draft
      case 'get_settings': return { 'checklist:7': JSON.stringify([{ text: '检查端子', status: 'abnormal', note: '松动' }, { text: '测母线电压', status: 'pending', note: '' }]) }
      case 'analytics_report': return { overview, daily_trend: days, top_fault_codes: [{ code: 'OC1', count: 5, up_count: 0, down_count: 0 }],
        load_type_dist: [{ label: '风机', count: 4 }], model_dist: [{ label: 'GD350A', count: 8 }],
        review_items: [{ record_id: 7, session_id: 4, created_at: '2026-12-10T08:00:00', fault_code: null, symptom: '停机|跳闸', rating: null, needs_confirmation: true, is_demo: false }] }
      case 'list_pack_cases': return []
      case 'list_fault_codes': return [{ code: 'OC1', name: '加速过流', document_title: '变频器手册', product_series: 'GD350A', description: '可能的原因：加速太快；\n故障解决方法：延长加速时间；', section: '7.2', page: 80, print_page: null, exact: true }]
      case 'export_report': reports.push(args); return 'D:/导出/报告.' + args.format
      case 'export_ppt': decks.push(args.deck); return 'D:/导出/汇报.pptx'
      default: return null
    }
  } })
})
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals() })

async function page(pack: object | null = null) {
  const { createDocsPage } = await import('../src/docsPage')
  const docs = createDocsPage(() => pack as never, () => 4)
  document.body.append(docs.element)
  await docs.refresh()
  return docs
}
const button = (text: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find(node => node.querySelector('strong')?.textContent === text || node.textContent === text)!
const main = () => document.querySelector<HTMLButtonElement>('.studio-actions:not([hidden]) .btn-primary')!

it('fills each Word document from the ticket and exports only sections with content', async () => {
  const docs = await page()
  expect(document.querySelectorAll('.docs-card')).toHaveLength(11)
  await docs.openReport('troubleshoot', 4, 7)
  fireEvent.click(button('添加一行', document.querySelector('[aria-label="更换备件"]')!))
  fireEvent.input(document.querySelector('[aria-label="更换备件 · 备件名称"]')!, { target: { value: '风扇' } })
  fireEvent.click(main())
  await waitFor(() => expect(reports).toHaveLength(1))
  const { report, format } = reports[0]!
  expect(format).toBe('docx')
  expect(report.title).toBe('GD350A OC1 故障排查报告')
  expect(Object.fromEntries(report.info)).toMatchObject({ '客户 / 现场': '一号包装线 · 华东工厂', 受理日期: '2026-12-10', 服务工程师: '' })
  expect(report.sections).toEqual([
    { title: '故障现象', body: '运行中停机' },
    { title: '现场实测', table: { columns: ['检查步骤', '结果', '实测值或说明'], rows: [['检查端子', '异常', '松动'], ['测母线电压', '未测', '']] } },
    { title: '原因分析', body: '端子松动\n触点发热' }, { title: '处理措施', body: '紧固并复测' },
    { title: '更换备件', table: { columns: ['备件名称', '型号规格', '数量', '序列号'], rows: [['风扇', '', '', '']] } },
  ])
  const saved = document.querySelector<HTMLElement>('.studio-export-feedback')!
  await waitFor(() => expect(saved.hidden).toBe(false))
  // A blank inspection keeps its checklist for use on site and claims no result.
  await docs.openReport('inspect', null, null)
  expect(saved.hidden).toBe(true)
  fireEvent.click(main())
  await waitFor(() => expect(reports).toHaveLength(2))
  const inspection = reports[1]!.report
  expect(inspection.sections).toHaveLength(1)
  expect(inspection.sections[0]!.table!.rows.every(row => row[0] && row[2] === '' && row[3] === '')).toBe(true)
  expect(inspection.signers).toEqual(['巡检工程师', '客户代表'])
})

it('asks before replacing an unexported draft and returns to it from the start page', async () => {
  const docs = await page()
  await docs.openReport('eightd', 4, null)
  const title = document.querySelector<HTMLInputElement>('input[name=title]')!
  fireEvent.input(title, { target: { value: '压盖机 8D' } })
  fireEvent.click(button('全部文档'))
  expect(document.querySelector('.docs-draft')!.textContent).toContain('有改动未导出')
  const opening = docs.openReport('training', null, null)
  await waitFor(() => expect(document.querySelector<HTMLDialogElement>('.studio-confirm')!.open).toBe(true))
  fireEvent.click(button('保留当前内容'))
  await opening
  fireEvent.click(document.querySelector('.docs-draft')!)
  expect(document.querySelector('.docs-editor-name')!.textContent).toBe('8D 报告')
  expect(title.value).toBe('压盖机 8D')
  expect(docs.isDirty()).toBe(true)
})

it('builds a full deck for every scenario from local records', async () => {
  const { localOutline, trendRows } = await import('../src/pptOutlines')
  const pack = { pack_id: 'a', pack_version: '1', title: '变频器资料', demo: false, product_series: ['GD350A'] } as never
  const source = { range: '30d' as const, siteId: 2, sessionId: 4, pack }
  const text = async (key: Parameters<typeof localOutline>[0], from = source) => (await localOutline(key, from)).slides
  const monthly = await text('monthly')
  expect(monthly.map(page => page.layout)).toEqual(['cover', 'metrics', 'chart', 'chart', 'compare', 'table', 'table', 'steps'])
  expect(trendRows(days)).toHaveLength(8)
  expect(trendRows(days).reduce((sum, row) => sum + Number(row.split(' | ')[1]), 0)).toBe(30)
  // A vertical bar typed by the user must not create another column.
  for (const page of monthly.filter(item => item.layout === 'table')) {
    expect(new Set(page.bullets.map(line => line.split('|').length)).size).toBe(1)
  }
  const eightD = await text('8d')
  for (let i = 1; i <= 8; i++) expect(eightD.some(page => page.title.startsWith('D' + i))).toBe(true)
  expect(eightD.find(page => page.title === 'D4 根本原因')!.bullets).toEqual(['端子松动', '触点发热'])
  draft = null
  expect((await text('8d')).find(page => page.title === 'D4 根本原因')!.bullets).toEqual(['根本原因待填写'])
  expect((await text('case')).map(page => page.title)).toContain('排查过程')
  expect((await text('site'))[1]!.bullets).toContain('客户 / 现场 | 华东工厂')
  const lesson = (await text('training')).find(page => page.title.startsWith('OC1'))!
  expect(lesson.bullets).toEqual(['# 可能原因', expect.stringContaining('加速太快'), '---', '# 处理方法', expect.stringContaining('延长加速时间')])
  expect(lesson.meta).toContain('变频器手册')
  await expect(localOutline('training', { ...source, pack: null })).rejects.toThrow('资源包')
  await expect(localOutline('site', { ...source, siteId: null })).rejects.toThrow('现场')
})

it('generates slides on opening and keeps page order, copies and layouts in the export', async () => {
  const docs = await page()
  await docs.openPpt('8d', { sessionId: 4 })
  const pages = () => document.querySelectorAll('.ppt-thumbnail').length
  const before = pages()
  expect(before).toBeGreaterThan(8)
  fireEvent.click(button('复制'))
  fireEvent.click(button('后移'))
  fireEvent.click(button('删除'))
  expect(pages()).toBe(before)
  fireEvent.change(document.querySelector('[name=ppt-layout]')!, { target: { value: 'chart' } })
  fireEvent.input(document.querySelector('[name=ppt-bullets]')!, { target: { value: '改善前 | 8\n改善后 | 2' } })
  expect(document.querySelectorAll('.ppt-stage-center .studio-slide-chart dt')).toHaveLength(2)
  fireEvent.click(main())
  await waitFor(() => expect(decks).toHaveLength(1))
  expect(decks[0]!.slides).toHaveLength(before)
  expect(decks[0]!.slides.some(item => item.layout === 'chart' && item.bullets.length === 2)).toBe(true)
  expect(docs.isDirty()).toBe(false)
})
