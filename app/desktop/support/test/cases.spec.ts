// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { LocalCase, PackInfoDto } from '../src/types'

const written = (id: number, more: Partial<LocalCase>): LocalCase => ({
  record_id: id, session_id: id + 100, created_at: '2026-12-15T10:00:00+08:00', title: '案例 ' + id, model: 'DA200系列',
  fault_code: 'Er02-0', load_type: null, symptom: '上电报警', root_cause: '线缆断线', resolution: '更换线缆', exported_at: null, is_demo: false, ...more,
})
const saved = {
  cases: [written(1, {}), written(2, { model: 'DA180系列', root_cause: '编码器插头松动' }), written(3, { fault_code: 'OC1', model: 'Goodrive20系列', root_cause: '加速时间过短' })],
  waiting: [{ record_id: 9, session_id: 109, created_at: '2026-12-16T10:00:00+08:00', title: '待整理工单', fault_code: null }],
}
const pack = {
  title: '全部', pack_id: 'multi-pack', pack_version: '1', demo: false, built_at: '', format_version: 3, filter: 'all',
  product_series: ['Goodrive20系列', 'DA180系列'],
  members: [{ line: 'vfd', product_series: ['Goodrive20系列'] }, { line: 'servo', product_series: ['DA180系列'] }],
} as unknown as PackInfoDto
const click = (root: ParentNode, text: string) =>
  fireEvent.click([...root.querySelectorAll('button')].find(b => b.textContent!.includes(text))!)
const copied = vi.fn(async (_: string) => {})

beforeEach(() => {
  vi.stubGlobal('hmiSupport', { name: () => '示例', invoke: async (_: Window, command: string) => command === 'list_local_cases' ? saved : [] })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } })
})
afterEach(() => { document.body.replaceChildren(); copied.mockClear(); vi.unstubAllGlobals(); vi.resetModules() })

it('finds local cases by any word or by a code typed without its separator', async () => {
  const { matchCases, similarCases } = await import('../src/localCases')
  const ids = (rows: LocalCase[]) => rows.map(row => row.record_id)
  expect(ids(matchCases(saved.cases, 'ER020'))).toEqual([1, 2])
  expect(ids(matchCases(saved.cases, 'er02-0 插头'))).toEqual([2])
  expect(ids(matchCases(saved.cases, 'Er02'))).toEqual([1, 2])
  expect(ids(matchCases(saved.cases, '不存在'))).toEqual([])
  expect(ids(matchCases(saved.cases, ' '))).toEqual([1, 2, 3])
  expect(ids(similarCases(saved.cases, 'er02-0', 'DA180系列'))).toEqual([2, 1])
  expect(similarCases(saved.cases, 'Er02', '')).toEqual([])
  expect(similarCases(saved.cases, '', 'DA180系列')).toEqual([])
})

it('shows written cases, offers solved tickets for writing and keeps pack cases separate', async () => {
  const open = vi.fn()
  const { createCaseCenter } = await import('../src/localCases')
  const center = createCaseCenter({ onOpenTicket: open })
  document.body.append(center.element)
  await center.refresh()
  expect(document.querySelectorAll('[data-record]')).toHaveLength(3)
  click(document, '待整理工单')
  expect(open).toHaveBeenLastCalledWith(109, 9)
  fireEvent.input(document.querySelector('[aria-label=搜索本机案例]')!, { target: { value: '插头' } })
  expect(document.querySelectorAll('[data-record]')).toHaveLength(1)
  expect(document.body.textContent).not.toContain('待整理工单')
  click(document, '案例 2')
  expect(document.querySelector('[aria-label=本机案例详情]')!.textContent).toContain('未经审核，仅供本项目参考')
  click(document, '打开工单')
  expect(open).toHaveBeenLastCalledWith(102)
  click(document, '修改案例')
  expect(open).toHaveBeenLastCalledWith(102, 2)
  click(document, '资源包案例')
  expect(document.querySelector<HTMLElement>('[aria-label=已审核案例]')!.hidden).toBe(false)
  await center.openLocal(3)
  expect(document.querySelector<HTMLElement>('[aria-label=已审核案例]')!.hidden).toBe(true)
  expect(document.querySelector('[aria-label=本机案例详情]')!.textContent).toContain('加速时间过短')
})

it('lists what to ask per product, skips what the form answers and never edits the draft by ticking', async () => {
  const showCase = vi.fn()
  const { createTicketIntake } = await import('../src/ticketIntake')
  const intake = createTicketIntake({ getPack: () => pack, onSubmit: vi.fn(), onDraft: vi.fn(), onDocument: vi.fn(), onCase: showCase, onBack: vi.fn() })
  document.body.append(intake.element)
  await intake.open(false)
  const panel = document.querySelector<HTMLElement>('.customer-info')!
  const line = panel.querySelector('select')!
  const fields = document.querySelectorAll<HTMLSelectElement>('.ticket-fields select')
  expect(line.value).toBe('vfd')
  fireEvent.change(fields[2], { target: { value: 'DA180系列' } })
  fireEvent.input(fields[2])
  expect(line.value).toBe('servo')
  const row = (text: string) => [...panel.querySelectorAll('label')].find(item => item.textContent!.includes(text))!
  // A chosen series is not a full model.
  expect(row('铭牌').querySelector('input')!.checked).toBe(false)
  expect(row('完整报警代码').querySelector('input')!.checked).toBe(false)
  fireEvent.input(document.querySelector('.ticket-fields input')!, { target: { value: 'er020' } })
  expect(row('完整报警代码').querySelector('input')!.checked).toBe(true)
  await waitFor(() => expect(document.querySelector('.intake-cases')!.textContent).toContain('编码器插头松动'))
  click(document.querySelector('.intake-cases')!, '案例 2')
  expect(showCase).toHaveBeenCalledWith(2)

  fireEvent.click(row('铭牌').querySelector('input')!)
  click(panel, '复制给客户')
  const message = copied.mock.calls[0][0]
  expect(message).toContain('2. 编码器类型')
  expect(message).not.toMatch(/铭牌|完整报警代码/)
  click(panel, '记入待跟进')
  click(panel, '记入待跟进')
  const next = [...document.querySelectorAll<HTMLInputElement>('.record-more input')].at(-1)!
  expect(next.value.match(/待客户补充/g)).toHaveLength(1)
  expect(next.value).toContain('编码器与线缆、控制方式与上位机')

  click(document, '参数咨询')
  expect(panel.textContent).toContain('想实现的效果')
  expect(panel.textContent).not.toContain('完整报警代码')
})

it('keeps an untouched intake clean when only the request list is used', async () => {
  const { createTicketIntake } = await import('../src/ticketIntake')
  const intake = createTicketIntake({ getPack: () => null, onSubmit: vi.fn(), onDraft: vi.fn(), onDocument: vi.fn(), onCase: vi.fn(), onBack: vi.fn() })
  document.body.append(intake.element)
  await intake.open(false)
  const panel = document.querySelector('.customer-info')!
  fireEvent.change(panel.querySelector('select')!, { target: { value: 'plc' } })
  expect(panel.textContent).toContain('CPU 和扩展模块')
  for (const tick of panel.querySelectorAll('input')) fireEvent.click(tick)
  expect(panel.textContent).toContain('资料已齐')
  expect([...panel.querySelectorAll('button')].slice(-2).every(b => b.disabled)).toBe(true)
  expect(intake.isDirty()).toBe(false)
})

it('drops the bullet in front of alarm causes the manual already numbers', async () => {
  const { createFaultItem } = await import('../src/textFormat')
  expect(createFaultItem('1.未接编码器。').style.listStyle).toContain('none')
  expect(createFaultItem('1.2倍额定负载以上').style.listStyle).toBe('')
  expect(createFaultItem('未接编码器。').textContent).toBe('未接编码器。')
})

it('leaves open follow-ups and unknown conditions out of cases and reports', async () => {
  const { confirmedSymptom } = await import('../src/intakeRecord')
  expect(confirmedSymptom('现场现象：报警\n发生阶段：待确认　出现规律：待确认\n待跟进：待客户补充：铭牌')).toBe('现场现象：报警')
  expect(confirmedSymptom('现场现象：报警\n发生阶段：启动　出现规律：待确认')).toBe('现场现象：报警\n发生阶段：启动')
})
