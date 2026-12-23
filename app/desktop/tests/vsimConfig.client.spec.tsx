// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { newDevice } from '../src/plc/vsim/deviceDefaults.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { CheckResult, Device, VSim } from '../src/plc/vsim/kernel/model.ts'
import { VSimConfig, type ConfigPlace } from '../src/plc/vsim/VSimConfig.tsx'

afterEach(cleanup)
const base = (): VSim => {
  const devices: Device[] = []
  for (const kind of ['cylinder', 'signal', 'cylinder'] as const) devices.push(newDevice(kind, devices))
  return { ...emptyVSim('aaaabbbbcccc'), devices, interlocks: [{ id: 'lock1', name: '门锁', never: '' }] }
}
let saved: VSim
function Page({ checked = null, frozen = false }: { checked?: CheckResult | null; frozen?: boolean }) {
  const [config, setConfig] = useState(base)
  const [place, setPlace] = useState<ConfigPlace>({ section: 'devices', index: 0 })
  saved = config
  return <VSimConfig config={config} sequence={null} sequences={[]} checked={checked} workspaceId="local" change={setConfig} disabled={frozen}
    place={place} setPlace={setPlace} />
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const list = () => within(screen.getByRole('navigation'))
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })

it('edits the device chosen in the list and keeps the others', () => {
  render(<Page />)
  expect(field('设备 ID').value).toBe('cylinder1')
  fireEvent.click(list().getByRole('button', { name: /cylinder2/ }))
  fireEvent.change(field('设备名称'), { target: { value: '推料缸' } })
  expect(saved.devices.map(d => d.name)).toEqual(['气缸 1', saved.devices[1]!.name, '推料缸'])
  expect(list().getByRole('button', { name: /推料缸/ }).getAttribute('aria-current')).toBe('true')
})

it('selects an added device and moves on after removing one', () => {
  render(<Page />)
  fireEvent.click(button('添加设备'))
  expect(field('设备 ID').value).toBe('cylinder3')
  fireEvent.click(button('移除设备'))
  expect(saved.devices).toHaveLength(3)
  expect(field('设备 ID').value).toBe('cylinder2')
})

it('shows the check result of a row and opens it from the check list', () => {
  const checked: CheckResult = { errors: 1, warnings: 1, issues: [
    { kind: 'reference', level: 'error', path: 'interlocks.lock1', text: '条件不能为空' },
    { kind: 'input_missing', level: 'warn', path: 'devices.cylinder2.extended', device: 'cylinder2', text: '没有到位信号' },
  ] }
  render(<Page checked={checked} />)
  expect(list().getByRole('img', { name: '有提醒' })).toBeTruthy()
  fireEvent.click(button('1 个错误，1 个提醒'))
  fireEvent.click(button(/没有到位信号/))
  expect(field('设备 ID').value).toBe('cylinder2')
  fireEvent.click(button(/条件不能为空/))
  expect(field('互锁名称').value).toBe('门锁')
  expect(list().getByRole('img', { name: '有错误' })).toBeTruthy()
})

it('can still be browsed while the simulation runs', () => {
  render(<Page frozen />)
  fireEvent.click(list().getByRole('button', { name: /signal1/ }))
  expect(field('设备 ID').value).toBe('signal1')
  expect(field('设备 ID').disabled).toBe(true)
  expect(button('移除设备').disabled).toBe(true)
})
