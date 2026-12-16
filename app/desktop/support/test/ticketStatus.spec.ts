// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { PackInfoDto } from '../src/types'
import { sectionName, trustedSection } from '../src/sectionTitle'

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.resetModules() })

it('replaces table fragments used as headings and keeps real headings', () => {
  for (const name of ['22 G 66 92 75', '3倍', '4 400VAC', '13 端 子 起', '8 9', '12 其它零散不良，客户接线不良等 12.54%', '', null]) {
    expect(trustedSection(name), String(name)).toBeNull()
  }
  for (const name of ['8 故障跟踪', '10 EtherNet/IP通讯', '21 4G物联网扩展卡', '9 故障处理 / 9.1 驱动器故障代码', '5.3 故障表', 'PDF 第 15 页', '附录A']) {
    expect(trustedSection(name)).toBe(name)
  }
  const text = '要驱动器上设置。\nQ79：1200PLC如何回原点？\nA79：使用命令。\nQ80：如何设置？'
  expect(sectionName('22 G 66 92 75', text)).toBe('Q79：1200PLC如何回原点？ 等 2 问')
  expect(sectionName('3 安装指导', text)).toBe('3 安装指导')
  expect(sectionName('3倍', '22 G 66\nEr17-0（驱动器过载故障）\n原因及对策')).toBe('Er17-0 （驱动器过载故障）')
  expect(sectionName(null, 'A57：现场带编码器')).toBe('Q57 的解答')
  expect(sectionName('3倍', '机械性能')).toBeNull()
})

it('filters solved tickets and stops counting them as pending', async () => {
  const row = (id: number) => ({ id, kind: 'troubleshoot', project_id: null, title: '工单 ' + id, created_at: '2026-12-16T10:00:00+08:00',
    updated_at: '2026-12-16T10:00:00+08:00', turn_count: 1, pending_feedback: true })
  vi.stubGlobal('hmiSupport', { invoke: async (_: Window, command: string, args: { prefix?: string }) =>
    command === 'list_sessions' ? [row(1), row(11)] : command === 'get_settings'
      ? args.prefix === 'ticket_solved:' ? { 'ticket_solved:11': '2026-12-16T12:00:00+08:00' } : {} : [] })
  const { createTicketDesk } = await import('../src/ticketDesk')
  const pending = vi.fn()
  const desk = createTicketDesk({ onSelect: vi.fn(), onNew: vi.fn(), onPending: pending })
  document.body.append(desk.element)
  await desk.refresh()
  expect(pending).toHaveBeenLastCalledWith(1)
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-ticket-id]')].map(item => item.dataset.ticketId)
  const pick = (name: string) => fireEvent.click([...document.querySelectorAll('.ticket-segment')].find(b => b.textContent === name)!)
  pick('已解决')
  expect(rows()).toEqual(['11'])
  pick('排查中')
  expect(rows()).toEqual(['1'])
})

it('answers an entered fault code without a second query and leaves a typed query alone', async () => {
  const alarm = (code: string, series: string) => ({ code, name: '编码器通讯异常', product_series: series, document_id: 1, document_title: '说明书',
    section: null, page: 235, print_page: 229, description: '可能的原因：• 1.未接编码器。\n故障解决方法：• 检查插头。' })
  const invoke = vi.fn(async (_: Window, command: string, args: { productSeries?: string | null; query?: string }) =>
    command === 'list_fault_codes' ? [alarm('Er02-0', 'DA180系列'), alarm('Er02-0', 'DA200系列')]
      .filter(hit => hit.code === args.query && (!args.productSeries || hit.product_series === args.productSeries)) : [])
  vi.stubGlobal('hmiSupport', { name: () => '示例', invoke })
  const { createTicketIntake } = await import('../src/ticketIntake')
  const pack = { title: '伺服', pack_id: 'invt-servo', pack_version: '1', demo: false, built_at: '', format_version: 3,
    product_series: ['DA180系列', 'DA200系列'] } as PackInfoDto
  const intake = createTicketIntake({ getPack: () => pack, onSubmit: vi.fn(), onDraft: vi.fn(), onDocument: vi.fn(), onCase: vi.fn(), onBack: vi.fn() })
  document.body.append(intake.element)
  await intake.open(false)
  const lookups = () => invoke.mock.calls.filter(call => call[1] === 'list_fault_codes').length
  const fault = document.querySelector<HTMLInputElement>('.ticket-fields input')!
  const result = document.querySelector('.intake-results')!
  fireEvent.input(fault, { target: { value: 'er020' } })
  await waitFor(() => expect(result.textContent).toContain('多个系列有这个代码'))
  expect(result.querySelector('details[open]')).toBeNull()
  expect(fault.value).toBe('Er02-0')
  const series = document.querySelectorAll<HTMLSelectElement>('.ticket-fields select')[2]!
  series.value = 'DA180系列'
  fireEvent.input(series)
  fireEvent.change(series)
  await waitFor(() => expect(result.querySelector('details[open]')!.textContent).toContain('检查插头'))
  expect(result.querySelectorAll('details')).toHaveLength(1)
  const before = lookups()
  fireEvent.input(document.querySelector('.ticket-description')!, { target: { value: '上电报警' } })
  await new Promise(resolve => setTimeout(resolve, 450))
  expect(lookups()).toBe(before)
  fireEvent.input(document.querySelector('.intake-lookup input')!, { target: { value: 'P0.01' } })
  expect(result.textContent).toBe('')
  fireEvent.input(fault, { target: { value: 'Er03-0' } })
  await new Promise(resolve => setTimeout(resolve, 450))
  expect(lookups()).toBe(before)
})
