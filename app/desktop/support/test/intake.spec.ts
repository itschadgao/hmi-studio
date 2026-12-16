// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { PackInfoDto } from '../src/types'

const pack: PackInfoDto = {
  title: '练习资料', pack_id: 'training', pack_version: '1', demo: true,
  product_series: ['A', 'B'], built_at: '2026-12-15', format_version: 3,
}
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.resetModules() })

it('retains a pending intake across settings, invalidates obsolete results and never starts a ticket on lookup', async () => {
  const submit = vi.fn()
  let current = pack
  let release: (hits: unknown[]) => void = () => {}
  const invoke = vi.fn(async (_: Window, command: string) => {
    if (command === 'list_projects') return [{ id: 7, name: '示例现场' }]
    if (command === 'lookup_parameter') return new Promise(resolve => { release = resolve })
    return []
  })
  vi.stubGlobal('hmiSupport', { name: () => '示例', invoke })
  const { createTicketIntake } = await import('../src/ticketIntake')
  const intake = createTicketIntake({ getPack: () => current, onSubmit: submit, onDraft: vi.fn(), onDocument: vi.fn(), onCase: vi.fn(), onBack: vi.fn() })
  document.body.append(intake.element)
  await intake.open(false, { desc: '核对时间', series: 'B', project_id: 7 })
  const field = document.querySelector<HTMLTextAreaElement>('.ticket-description')!
  const series = document.querySelectorAll<HTMLSelectElement>('.ticket-fields select')[2]!
  expect(series.value).toBe('B')
  fireEvent.input(document.querySelector('.intake-lookup input')!, { target: { value: 'P00.00' } })
  fireEvent.submit(document.querySelector('.intake-lookup')!)
  expect(invoke).toHaveBeenCalledWith(window, 'lookup_parameter', { code: 'P00.00', productSeries: 'B' })
  current = { ...pack, pack_version: '2', product_series: ['A'] }
  intake.updatePack()
  release([{ code: 'P00.00', name: '过期结果' }])
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(submit).not.toHaveBeenCalled()
  expect(series.value).toBe('')
  expect(intake.element.textContent).not.toContain('过期结果')
  expect(intake.element.textContent).toContain('当前资料不包含 B')
  expect(field.value).toBe('核对时间')
  expect(intake.isDirty()).toBe(true)
  fireEvent.submit(document.querySelector('.ticket-intake-form')!)
  await waitFor(() => expect(intake.isDirty()).toBe(false))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ text: '现场现象：核对时间\n发生阶段：待确认　出现规律：待确认', searchSymptom: '核对时间', project_id: 7, params: expect.objectContaining({ model: null }) }))
})

it('keeps a rejected draft until clearing is confirmed', async () => {
  vi.stubGlobal('hmiSupport', { name: () => '试用', invoke: async () => [] })
  const { createTicketIntake } = await import('../src/ticketIntake')
  const intake = createTicketIntake({ getPack: () => null, onSubmit: async () => { throw Error('数据写入失败') },
    onDraft: vi.fn(), onDocument: vi.fn(), onCase: vi.fn(), onBack: vi.fn() })
  document.body.append(intake.element)
  await intake.open(true, { desc: '演练' })
  fireEvent.submit(document.querySelector('.ticket-intake-form')!)
  await waitFor(() => expect(document.body.textContent).toContain('数据写入失败'))
  expect(intake.isDirty()).toBe(true)
  const click = (text: string) => fireEvent.click([...document.querySelectorAll('button')].find(b => b.textContent === text)!)
  click('清空')
  click('继续填写')
  expect(intake.isDirty()).toBe(true)
  click('清空')
  click('确认清空')
  expect(intake.isDirty()).toBe(false)
})
