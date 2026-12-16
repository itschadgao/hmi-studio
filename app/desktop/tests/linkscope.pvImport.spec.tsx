// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PvImport from '../src/linkscope/PvImport.tsx'
import type { Frame, Profile, SourceState } from '../src/linkscope/source.ts'

const context = vi.hoisted(() => ({ workspaceId: 'local', state: {} as SourceState, read: vi.fn() }))
vi.mock('../src/WorkbenchContext.tsx', () => ({ useWorkspaceId: () => context.workspaceId }))
vi.mock('../src/linkscope/source.ts', async load => ({ ...await load<typeof import('../src/linkscope/source.ts')>(),
  useDataSource: (workspaceId: string) => { context.read(workspaceId); return { state: context.state } } }))

const epoch = 1797120000000
const precise = 18.1234567890123
const profile: Profile = {
  info: { sourceId: 'station', revision: 'r1', periodMs: 100, name: '试验线', mode: 'live' },
  signals: [{ key: 'ProcessValue', type: 'real', unit: '°C', name: '演示 PV' },
    { key: 'Thermocouple', type: 'real', unit: '℃', name: '热电偶' }, { key: 'Busy', type: 'bool', unit: '', name: '运行' }],
  bindings: { 'pid:pv': 'Thermocouple' },
}

function capture(): Frame[] {
  return [0, 0, 175, 275, 420, 525, 600, 700, 800, 900, 1000, 1120].map((timeMs, index) => ({
    seq: 800 + index, timeMs: epoch + 50 + index * 100, values: {
      Thermocouple: { q: 'good', timeMs: epoch + timeMs, value: timeMs ? 15 + index / 1000 : precise },
      ProcessValue: { q: 'good', timeMs: epoch + timeMs, value: timeMs ? 9 + index / 1000 : 9 },
      Busy: { q: 'good', timeMs: epoch + timeMs, value: true },
    },
  }))
}

function mount(onImport = vi.fn(), unit = '°C', disabled = false) {
  const view = render(<PvImport onImport={onImport} unit={unit} disabled={disabled} />)
  fireEvent.click(screen.getByText('从 LinkScope 导入 PV'))
  const button = () => screen.getByRole('button', { name: '导入到试验数据' }) as HTMLButtonElement
  const select = () => screen.getByRole('combobox', { name: 'PV 信号' }) as HTMLSelectElement
  return { ...view, onImport, button, select }
}

beforeEach(() => {
  context.workspaceId = 'local'
  context.state = { workspaceId: 'local', status: 'live', profile, active: profile, replay: null,
    frames: capture(), busy: false, candidate: null, captures: [], capacity: 4096, receivedAt: null, error: '' }
  context.read.mockClear()
})
afterEach(cleanup)

it('imports only an explicitly chosen snapshot and preserves numeric precision and source time', () => {
  context.state.status = 'replay'
  context.state.replay = { ...profile.info, id: 'c'.repeat(12), name: '开环试验 1', count: 12, startMs: epoch, endMs: epoch + 1150 }
  const { onImport, button, select } = mount()
  expect(select().value).toBe('Thermocouple')
  expect(screen.getByText('留存回放 · 开环试验 1')).toBeTruthy()
  expect(screen.getByText(/手动核对阶跃时刻和输出变化量/)).toBeTruthy()
  expect(select().options.length).toBe(3)
  expect(onImport).not.toHaveBeenCalled()
  fireEvent.click(button())
  const lines = (onImport.mock.calls[0]?.[0] as string).split('\n')
  expect(lines).toHaveLength(11)
  expect(lines.slice(0, 2)).toEqual([`0,${precise}`, '0.175,15.002'])
  expect(lines.at(-1)).toBe('1.12,15.011')
  expect(screen.getByRole('status').textContent).toContain('11 行')
  expect(context.read).toHaveBeenLastCalledWith('local')
})

it('requires an explicit real-source selection, but preselects the named demo point for a demo source', () => {
  context.state.active = { ...profile, bindings: {} }
  const { onImport, button, select, rerender } = mount()
  expect(select().value).toBe('')
  expect(button().disabled).toBe(true)
  fireEvent.change(select(), { target: { value: 'Thermocouple' } })
  expect(button().disabled).toBe(false)
  expect(onImport).not.toHaveBeenCalled()

  context.state.active = { ...profile, info: { ...profile.info, mode: 'demo' }, bindings: {} }
  rerender(<PvImport onImport={onImport} unit="°C" disabled={false} />)
  fireEvent.click(screen.getByText('从 LinkScope 导入 PV'))
  expect(select().value).toBe('ProcessValue')
})

it('leaves the paste workflow alone when the selected project has no usable capture', () => {
  const renderPv = () => <PvImport onImport={vi.fn()} unit="°C" disabled={false} />
  context.workspaceId = 'd'.repeat(32)
  const { rerender } = render(renderPv())
  expect(screen.queryByText('从 LinkScope 导入 PV')).toBeNull()
  expect(context.read).toHaveBeenLastCalledWith(context.workspaceId)
  context.state.workspaceId = context.workspaceId
  context.state.frames = []
  rerender(renderPv())
  expect(screen.queryByText('从 LinkScope 导入 PV')).toBeNull()
  context.state.frames = capture()
  context.state.active = null
  rerender(renderPv())
  expect(screen.queryByText('从 LinkScope 导入 PV')).toBeNull()
})

it('blocks incompatible units and respects the existing dialog lock', () => {
  const { button, onImport, rerender } = mount(vi.fn(), 'bar')
  expect(button().disabled).toBe(true)
  expect(screen.getByText(/与回路单位 bar 不符/)).toBeTruthy()
  rerender(<PvImport onImport={onImport} unit="°C" disabled />)
  expect(button().disabled).toBe(true)
  fireEvent.click(button())
  expect(onImport).not.toHaveBeenCalled()
})

it.each([
  ['bad', (frames: Frame[]) => { frames[5]!.values.Thermocouple!.q = 'bad' }, /无效的 PV 数值/],
  ['stale', (frames: Frame[]) => { frames[5]!.values.Thermocouple!.q = 'stale' }, /过期的 PV 样本/],
  ['missing', (frames: Frame[]) => { frames.splice(3, 1) }, /缺帧/],
  ['frame gap', (frames: Frame[]) => { frames[5]!.timeMs += 300 }, /片段帧间隔超过/],
  ['conflict', (frames: Frame[]) => { frames[1]!.values.Thermocouple!.value = 83 }, /同一 PV 采样时刻出现不同值/],
  ['backward point', (frames: Frame[]) => { frames[5]!.values.Thermocouple!.timeMs -= 250 }, /PV 采样时间回退/],
  ['point gap', (frames: Frame[]) => {
    for (const i of [3, 4]) frames[i]!.values.Thermocouple = { ...frames[2]!.values.Thermocouple! }
  }, /PV 采样间隔超过/],
] as const)('blocks imports for %s', (_type, change, notice) => {
  change(context.state.frames)
  const { button, onImport } = mount()
  expect(screen.getByText(notice)).toBeTruthy()
  expect(button().disabled).toBe(true)
  fireEvent.click(button())
  expect(onImport).not.toHaveBeenCalled()
})
