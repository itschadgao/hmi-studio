// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { fireEvent, within } from '@testing-library/react'
import { createIntakeRecord } from '../src/intakeRecord'

it('records a common observation and structured conditions without requiring handwriting', () => {
  const form = createIntakeRecord()
  const pick = (name: string, value: string) => fireEvent.change(within(form.element).getByLabelText(name), { target: { value } })
  expect(form.dirty()).toBe(false)
  expect(form.read().error).toContain('填写')
  pick('发生阶段','启动')
  expect(form.read().error).toBeTruthy()
  pick('典型现象','运行无输出')
  pick('出现规律','每次出现')
  pick('信号或参数','输出频率')
  pick('期望值','30')
  pick('实际值','0')
  pick('单位','Hz')
  pick('已检查及结果','待核对')
  expect(form.read()).toMatchObject({
    text:'现场现象：运行无输出\n发生阶段：启动　出现规律：每次出现\n数据对比：输出频率　期望 30 Hz　实际 0 Hz\n已检查及结果：待核对',
    searchSymptom:'运行无输出', error:'', title:'运行无输出',
  })
  expect(form.dirty()).toBe(true)
  form.clear()
  expect(form.dirty()).toBe(false)
  expect(form.read().text).not.toMatch(/Hz|运行无输出/)
})

it('keeps observations on scenario changes and excludes generated headings and tool notes from search', () => {
  const form = createIntakeRecord()
  form.detail.value = '【常用工具计算结果】\n50 Hz'
  expect(form.read().error).toBeTruthy()
  form.detail.value = 'P00.00\n【常用工具计算结果】\n50 Hz'
  form.changeMode('参数咨询')
  expect(form.read().searchSymptom).toBe('P00.00')
  expect(form.read().text).toContain('调试目标：P00.00')
  form.changeMode('通话纪要')
  expect(form.read().text).toContain('50 Hz')
  form.disable(true)
  expect([...form.element.querySelectorAll('input,select,textarea')].every(n => (n as HTMLInputElement).disabled)).toBe(true)
  form.disable(false)
  form.detail.value = 'x'.repeat(12000)
  expect(form.read().error).toContain('12,000')
})

it('rejects an orphan comparison value and incomplete name, preserving the draft for correction', () => {
  const form = createIntakeRecord()
  form.detail.value = '反馈异常'
  const field = (name: string) => within(form.element).getByLabelText(name) as HTMLInputElement
  field('单位').value = 'Hz'
  expect(form.read().error).toContain('信号')
  field('信号或参数').value = '频率'
  expect(form.read().error).toContain('实际值')
  field('实际值').value = '0'
  expect(form.read().text).toContain('期望 待确认　实际 0 Hz')
  expect(form.read().error).toBe('')
})
