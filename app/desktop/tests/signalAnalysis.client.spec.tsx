// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Frame, Profile, SourceState } from '../src/linkscope/source.ts'

const mockSource = vi.hoisted(() => ({ state: null as unknown, actions: { saveBindings: vi.fn(), useReplayBindings: vi.fn() } }))
vi.mock('../src/linkscope/source.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/linkscope/source.ts')>(),
  useDataSource: () => mockSource,
}))
vi.mock('../src/plc/PlcModule.tsx', () => ({ usePlcLicence: () => false }))
import SignalAnalysis from '../src/linkscope/SignalAnalysis.tsx'

const wid = 'a'.repeat(32)
const signals: Profile['signals'] = [
  { key: 'target', type: 'real', unit: 'mm', name: '目标位置' },
  { key: 'actual', type: 'real', unit: 'mm', name: '实际位置' },
  { key: 'speed', type: 'real', unit: 'mm/s', name: '速度' },
  { key: 'switch', type: 'bool', unit: '', name: '到位' },
]
const profile = (mode: 'demo' | 'live' = 'live'): Profile => ({
  info: { sourceId: 'src', revision: 'r1', name: '测试源', mode, periodMs: 100 }, signals, bindings: {},
})
const frames: Frame[] = [
  { seq: 1, timeMs: 1000, values: { target: { timeMs: 1000, q: 'good', value: 10 }, actual: { timeMs: 1000, q: 'good', value: 8 }, speed: { timeMs: 1000, q: 'good', value: 2 }, switch: { timeMs: 1000, q: 'good', value: true } } },
  { seq: 2, timeMs: 1100, values: { target: { timeMs: 1100, q: 'good', value: 12 }, actual: { timeMs: 1050, q: 'good', value: 9 }, speed: { timeMs: 1100, q: 'bad', value: null }, switch: { timeMs: 1100, q: 'stale', value: null } } },
]
const sourceState = (overrides: Partial<SourceState> = {}): SourceState => ({
  workspaceId: wid, status: 'idle', busy: false, error: '', profile: null, candidate: null, captures: [], replay: null,
  active: null, frames: [], receivedAt: null, capacity: 4096, ...overrides,
})
beforeEach(() => { mockSource.state = sourceState(); mockSource.actions.saveBindings.mockReset().mockResolvedValue(true); mockSource.actions.useReplayBindings.mockReset().mockResolvedValue(true) })
afterEach(cleanup)
const button = (name: string) => screen.getByRole('button', { name })

it('guides the user to choose a source when no profile is active', () => {
  render(<SignalAnalysis workspaceId={wid} />)
  expect(screen.getByText('从项目数据源选择信号')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '保存映射' })).toBeNull()
})

it('suggests only known demo signals and never guesses a live mapping', () => {
  const demo = profile('demo')
  demo.signals = [{ key: 'FeedBox', type: 'bool', name: '推料', unit: '' }, ...signals]
  mockSource.state = sourceState({ status: 'live', profile: demo, active: demo, frames })
  const { rerender } = render(<SignalAnalysis workspaceId={wid} />)
  expect((screen.getByLabelText('通道 A') as HTMLSelectElement).value).toBe('FeedBox')
  expect((screen.getByLabelText('通道 B') as HTMLSelectElement).value).toBe('')
  const live = { ...demo, info: { ...demo.info, mode: 'live' as const } }
  mockSource.state = sourceState({ status: 'live', profile: live, active: live, frames })
  rerender(<SignalAnalysis workspaceId={wid} />)
  expect((screen.getByLabelText('通道 A') as HTMLSelectElement).value).toBe('')
})

it('switches modes, saves only the selected mappings and reports asynchronous samples', async () => {
  const p = profile()
  mockSource.state = sourceState({ status: 'live', profile: p, active: p, frames })
  render(<SignalAnalysis workspaceId={wid} />)
  fireEvent.change(screen.getByLabelText('通道 A'), { target: { value: 'switch' } })
  fireEvent.click(button('保存映射'))
  expect(mockSource.actions.saveBindings).toHaveBeenCalledWith('scope:', { a: 'switch', b: '', c: '', d: '' })
  fireEvent.click(button('PID 分析'))
  fireEvent.change(screen.getByLabelText('设定值'), { target: { value: 'target' } })
  fireEvent.change(screen.getByLabelText('过程值'), { target: { value: 'actual' } })
  expect(screen.getByText(/不同步或不可配对/)).toBeTruthy()
  const metric = screen.getByText('末次同步偏差').parentElement!
  expect(within(metric).getByText('2')).toBeTruthy()
  fireEvent.click(button('运动分析'))
  expect(screen.getByLabelText('目标位置')).toBeTruthy()
  expect(screen.getByLabelText('实际位置')).toBeTruthy()
  expect(screen.getByLabelText('速度')).toBeTruthy()
  fireEvent.click(button('示波器'))
  expect((screen.getByLabelText('通道 A') as HTMLSelectElement).value).toBe('switch')
})

it('freezes displayed samples until follow is resumed', () => {
  const p = profile()
  mockSource.state = sourceState({ status: 'live', profile: p, active: p, frames })
  const { rerender } = render(<SignalAnalysis workspaceId={wid} />)
  expect(screen.getByText(/2 帧/)).toBeTruthy()
  fireEvent.click(button('冻结显示'))
  const newFrame: Frame = { ...frames[1]!, seq: 3, timeMs: 1200 }
  mockSource.state = sourceState({ status: 'live', profile: p, active: p, frames: [...frames, newFrame] })
  rerender(<SignalAnalysis workspaceId={wid} />)
  expect(screen.getByText(/2 帧/)).toBeTruthy()
  fireEvent.click(button('继续跟随'))
  expect(screen.getByText(/3 帧/)).toBeTruthy()
})

it('applies replay mappings only to the current replay and never persists them', () => {
  const p = profile()
  const replay = { id: '1'.repeat(12), name: '测试记录', count: 2, startMs: 1000, endMs: 1100,
    sourceId: 'src', revision: 'r1', mode: 'live' as const }
  mockSource.state = sourceState({ status: 'replay', profile: p, active: p, replay, frames })
  render(<SignalAnalysis workspaceId={wid} initial="motion" />)
  fireEvent.change(screen.getByLabelText('目标位置'), { target: { value: 'target' } })
  fireEvent.change(screen.getByLabelText('实际位置'), { target: { value: 'actual' } })
  fireEvent.click(button('用于本次回放'))
  expect(mockSource.actions.useReplayBindings).toHaveBeenCalledWith('motion:', { target: 'target', position: 'actual', speed: '' })
  expect(mockSource.actions.saveBindings).not.toHaveBeenCalled()
})
