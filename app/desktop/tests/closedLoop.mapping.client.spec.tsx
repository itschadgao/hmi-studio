// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import Mapping from '../src/closedLoop/Mapping.tsx'
import { emptySetup, slotFor, type Slot } from '../src/closedLoop/types.ts'
import type { StoredSequence } from '../src/plc/sequence/sequenceApi.ts'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'
import type { StoredVSim } from '../src/plc/vsim/vsimApi.ts'
import type { Variable } from '../src/projectVariables/model.ts'

afterEach(cleanup)

function variable(id: number, name: string, type: Variable['type'] = 'bool', unit = '', source: Variable['source'] = 'manual'): Variable {
  return { id: id.toString(16).padStart(12, '0'), name, type, unit, source, manual: type === 'bool' ? false : 0,
    min: 0, max: 100, periodMs: 4000, signal: null, targets: [] }
}

function scene() {
  const id = '1234567890ab'
  const config: StoredVSim = { ...checkingConfig(id), id: '0123456789ab', updatedAt: '2026-12-13' }
  const sequence: StoredSequence = { ...checkingSequence(), id, created_at: '2026-12-13', updated_at: '2026-12-13' }
  return { config, sequence }
}

function mount(variables: Variable[], initial: Slot[] = [], model?: ReturnType<typeof scene>, disabled = false) {
  const changed = vi.fn<(value: Slot[]) => void>()
  function State() {
    const [signals, setSignals] = useState(initial)
    return <Mapping setup={{ ...emptySetup(), vsimId: model?.config.id ?? '', signals }}
      config={model?.config ?? null} sequence={model?.sequence ?? null} variables={variables} disabled={disabled}
      onChange={next => { changed(next); setSignals(next) }} />
  }
  render(<State />)
  return changed
}

const select = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })

it('shows the original scene port and direction, with compatible and unbound variables as choices', () => {
  const candidate = variable(1, '送料气缸'), other = variable(2, '气缸原位')
  const wrongType = variable(3, '称重', 'real', 'kg'), wrongUnit = variable(4, '带单位的开关', 'bool', 'mm')
  const changed = mount([candidate, other, wrongType, wrongUnit], [], scene())
  expect(screen.getByText('FeedBox')).toBeTruthy()
  expect(screen.getByText('命令 · 软 PLC → 模型')).toBeTruthy()
  expect(screen.getAllByText('反馈 · 模型 → 软 PLC')).toHaveLength(2)
  const feed = select('FeedBox 项目变量')
  expect(within(feed).getAllByRole('option').map(option => option.textContent)).toEqual(['未绑定', '送料气缸', '气缸原位'])
  fireEvent.change(feed, { target: { value: candidate.id } })
  expect(changed).toHaveBeenLastCalledWith([slotFor(candidate, 'FeedBox', 'command')])
  const home = select('Home 项目变量')
  expect(within(home).queryByRole('option', { name: '送料气缸' })).toBeNull()
  fireEvent.change(home, { target: { value: other.id } })
  expect(changed).toHaveBeenLastCalledWith([slotFor(candidate, 'FeedBox', 'command'), slotFor(other, 'Home', 'feedback')])
  expect(select('AtEnd 项目变量').disabled).toBe(true)
  expect(screen.getAllByText(/补齐场景变量/).length).toBeGreaterThan(0)
})

it('recovers a stale scene variable and removes a port that disappeared from the model', () => {
  const renamed = variable(1, '修订后原位')
  const oldHome = slotFor({ ...renamed, name: '旧原位' }, 'Home', 'feedback')
  const orphan = slotFor(variable(2, '旧信号'), 'OldPort', 'feedback')
  const changed = mount([renamed], [oldHome, orphan], scene())
  const home = select('Home 项目变量')
  expect(home.getAttribute('aria-invalid')).toBe('true')
  expect(within(home).getByRole('option', { name: /旧原位/ })).toBeTruthy()
  fireEvent.change(home, { target: { value: renamed.id } })
  expect(changed).toHaveBeenLastCalledWith([slotFor(renamed, 'Home', 'feedback'), orphan])
  fireEvent.click(button('移除失效端口 OldPort'))
  expect(changed).toHaveBeenLastCalledWith([slotFor(renamed, 'Home', 'feedback')])
  expect(screen.queryByText('OldPort')).toBeNull()
})

it('requires an exact numerical type and engineering unit for a scene axis feedback port', () => {
  const model = scene()
  model.sequence.variables.push(
    { name: 'AxisStart', type: 'Bool', dir: 'output', comment: '', address: '' },
    { name: 'AxisTarget', type: 'Real', dir: 'output', comment: '', address: '' },
    { name: 'AxisDone', type: 'Bool', dir: 'input', comment: '', address: '' },
    { name: 'ActualMM', type: 'Real', dir: 'input', comment: '', address: '' },
  )
  model.config.devices.push({ kind: 'axis', name: '定位轴', id: 'Axis', start: 'AxisStart', target: 'AxisTarget', done: 'AxisDone',
    actual: 'ActualMM', params: { v: 100, a: 200, d: 200, j: 0, min: 0, max: 500 } })
  const real = variable(1, '实际位置', 'real', 'mm')
  const changed = mount([real, variable(2, '整数位置', 'int', 'mm'), variable(3, '英寸位置', 'real', 'in')], [], model)
  const port = select('ActualMM 项目变量')
  expect(within(port).getAllByRole('option').map(option => option.textContent)).toEqual(['未绑定', '实际位置'])
  fireEvent.change(port, { target: { value: real.id } })
  expect(changed).toHaveBeenLastCalledWith([slotFor(real, 'ActualMM', 'feedback')])
})

it('paginates generic variables and adds or removes the entire filtered result', () => {
  const variables = Array.from({ length: 34 }, (_, index) => variable(index + 1, '秤台 ' + index))
  variables.push(variable(80, '无关变量'))
  const changed = mount(variables)
  expect(screen.getAllByRole('checkbox')).toHaveLength(16)
  fireEvent.click(button('下一页'))
  expect(screen.getByText('第 2 / 3 页')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索共享变量' }), { target: { value: '秤台' } })
  expect(screen.getByText('第 1 / 3 页')).toBeTruthy()
  fireEvent.click(button('添加筛选结果（34）'))
  const added = changed.mock.lastCall![0]
  expect(added).toHaveLength(34)
  expect(added.every(slot => slot.direction === 'command' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(slot.port))).toBe(true)
  expect(new Set(added.map(slot => slot.port.toLowerCase())).size).toBe(34)
  fireEvent.change(select('共享状态'), { target: { value: 'shared' } })
  expect(screen.getByRole('status', { name: '共享点数' }).textContent).toContain('已共享 34 项')
  fireEvent.click(button('移除筛选结果（34）'))
  expect(changed).toHaveBeenLastCalledWith([])
  expect(screen.getByText('没有符合筛选条件的项目变量。')).toBeTruthy()
})

it('only offers manual and simulated feedback and validates editable port names case-insensitively', () => {
  const manual = variable(1, 'Manual', 'real'), sim = variable(2, 'Sim', 'int', 'mm', 'simulation')
  const external = variable(3, 'External', 'real', '', 'linkscope')
  const changed = mount([manual, sim, external], [slotFor(external, 'External', 'command')])
  expect(within(select('External 交换方向')).getByRole<HTMLOptionElement>('option', { name: /反馈/ }).disabled).toBe(true)
  fireEvent.change(select('添加方向'), { target: { value: 'feedback' } })
  fireEvent.click(button('添加筛选结果（2）'))
  expect(changed.mock.lastCall![0].map(({ direction }) => direction)).toEqual(['command', 'feedback', 'feedback'])
  const port = screen.getByRole<HTMLInputElement>('textbox', { name: 'Manual 端口名' })
  fireEvent.change(port, { target: { value: 'EXTERNAL' } })
  fireEvent.keyDown(port, { key: 'Enter' })
  expect(screen.getByText(/端口名已被占用/)).toBeTruthy()
  fireEvent.change(port, { target: { value: '秤台' } })
  fireEvent.blur(port)
  expect(screen.getByText(/以英文字母或下划线开头/)).toBeTruthy()
  expect(changed).toHaveBeenCalledTimes(1)
  fireEvent.change(port, { target: { value: 'Weight_01' } })
  fireEvent.keyDown(port, { key: 'Enter' })
  expect(changed.mock.lastCall![0].find(slot => slot.id === manual.id)?.port).toBe('Weight_01')
})

it('caps each direction independently when adding a large matching set', () => {
  const occupied = Array.from({ length: 999 }, (_, index) => variable(index + 1, 'Cmd_' + index))
  const pending = [variable(1100, 'CandidateA'), variable(1101, 'CandidateB')]
  const changed = mount([...pending, ...occupied], occupied.map(item => slotFor(item, item.name, 'command')))
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索共享变量' }), { target: { value: 'Candidate' } })
  fireEvent.click(button('添加筛选结果（2）'))
  expect(changed.mock.lastCall![0].filter(slot => slot.direction === 'command')).toHaveLength(1000)
  expect(checkbox('共享 CandidateB').disabled).toBe(true)
  fireEvent.change(select('添加方向'), { target: { value: 'feedback' } })
  fireEvent.click(checkbox('共享 CandidateB'))
  expect(changed.mock.lastCall![0]).toHaveLength(1001)
  expect(changed.mock.lastCall![0].at(-1)).toEqual(slotFor(pending[1]!, 'CandidateB', 'feedback'))
})

it('refreshes variable metadata, exposes a deleted variable, and respects the edit lock', () => {
  const revised = variable(1, 'NewTitle'), deleted = variable(2, 'Deleted')
  const old = slotFor({ ...revised, name: 'OldTitle' }, 'ModelInput', 'command')
  const missing = slotFor(deleted, 'OldInput', 'command')
  const changed = mount([revised], [old, missing])
  fireEvent.click(button('重新核对'))
  expect(changed).toHaveBeenLastCalledWith([slotFor(revised, 'ModelInput', 'command'), missing])
  fireEvent.click(checkbox('共享 Deleted'))
  expect(changed).toHaveBeenLastCalledWith([slotFor(revised, 'ModelInput', 'command')])
  cleanup()
  mount([revised], [old, missing], undefined, true)
  expect(button('重新核对').disabled).toBe(true)
  expect(checkbox('共享 Deleted').disabled).toBe(true)
  expect(select('NewTitle 交换方向').disabled).toBe(true)
})
