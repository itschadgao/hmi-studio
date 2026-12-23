// @vitest-environment jsdom
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'
import type { ViewportProps } from '../src/plc/vsim/scene/SceneViewport.tsx'
import type { LiveView, Model, Plan } from '../src/line/types.ts'
import LiveMonitor from '../src/line/LiveMonitor.tsx'

const { inspectWebGL2 } = vi.hoisted(() => ({
  inspectWebGL2: vi.fn(() => ({ available: true, highQuality: false })),
}))
vi.mock('../src/plc/vsim/scene/webgl.ts', () => ({ inspectWebGL2 }))
vi.mock('../src/plc/vsim/scene/SceneViewport.tsx', () => ({
  default: function TestViewport({ url, ready, frame, playing, command, select }: ViewportProps) {
    useEffect(() => { ready(true); return () => ready(false) }, [ready])
    return <div>
      <output aria-label="场景源" data-playing={playing}>{url}</output>
      <output aria-label="场景帧">{frame.t}</output>
      <output aria-label="相机目标">{command ? command.selection?.device ?? '全部' : '初始'}</output>
      <button type="button" onClick={() => select({ device: 'Transfer', node: 'Rod' })}>滑台部件</button>
    </div>
  },
}))

const model: Model = {
  config: { ...checkingConfig('sequence'), id: 'inspection', updatedAt: 'config-v1',
    scene: { file: 'scene.glb', bindings: [] }, sceneInfo: { nodes: [], size: 0, triangles: 0, warnings: [], revision: 'scene-v1' } },
  sequence: { ...checkingSequence(), id: 'sequence', created_at: '', updated_at: 'sequence-v1' },
}
const plan: Plan = { periodMs: 20, stations: [{
  vsimId: model.config.id, configUpdatedAt: model.config.updatedAt, sceneRevision: 'scene-v1',
  sequenceId: model.sequence.id, sequenceUpdatedAt: model.sequence.updated_at,
  signals: [
    { id: 'box', name: '送料开关', type: 'bool', unit: '', port: 'FeedBox', direction: 'command' },
    { id: 'weight', name: '称重值', type: 'real', unit: 'kg', port: 'WeightKg', direction: 'feedback' },
    { id: 'count', name: '计数', type: 'int', unit: '', port: 'Count', direction: 'feedback' },
  ],
}] }
const live: LiveView = {
  timeMs: 240, ticks: 12, paused: false, reason: '',
  values: {
    box: { q: 'good', value: false, timeMs: 1000 },
    weight: { q: 'good', value: 2.5, timeMs: 1000 },
    count: { q: 'stale', value: null, timeMs: 1000 },
  },
  stations: [{
    id: model.config.id, cycles: 0, issues: ['称重台超时'],
    frame: { t: 240, states: {}, parts: [], step: '', cycles: 0, values: {}, readings: [{
      id: 'laser', name: '激光测距', kind: 'laser', raw: true, active: true, value: 12, unit: 'mm', hit: '样箱',
      input: '', analog: '', start: [0, 0, 0], end: [0, 0, 0], right: [0, 1, 0], direction: [0, 0, 1],
      width: 10, height: 10, range: 10,
    }] },
  }],
  events: [{ at: 0, text: '已启动仿真。' }, { at: 220, text: '送料启动' }],
  issues: [model.config.name + ' · 称重台超时'], forces: {}, faults: {}, breakpoint: null,
  meter: { lastMs: 3, p95: 4, maxMs: 8, skipped: 2, jitter: 2.5, overruns: 1 },
}

function multiStationFixture(count = 2) {
  const models = Array.from({ length: count }, (_, index) => ({
    ...model, config: { ...model.config, id: 'station-' + index, name: '工站 ' + (index + 1) },
  }))
  const stations = models.map((item, index) => ({
    ...plan.stations[0]!, vsimId: item.config.id,
    signals: index === 0 ? plan.stations[0]!.signals : [
      { ...plan.stations[0]!.signals[1]!, port: 'PriorWeight', direction: 'command' as const },
    ],
  }))
  const next: LiveView = { ...live, stations: models.map((item, index) => ({
    ...live.stations[0]!, id: item.config.id, cycles: 4, countable: index === 0,
    lastCycleMs: 1800, avgCycleMs: 2000,
    frame: { ...live.stations[0]!.frame, t: 240 - index * 20 },
  })), line: { cycles: 3, lastCycleMs: 2200, avgCycleMs: 2400,
    links: [{ id: 'weight', from: 'station-0', to: 'station-1', changes: 6, at: 220 }] } }
  return { models, plan: { ...plan, stations }, live: next }
}

afterEach(() => {
  cleanup()
  inspectWebGL2.mockClear()
})

describe('line runtime monitor', () => {
  it('renders live scenes and metrics, focuses selected parts, and freezes rendering on pause', async () => {
    const props = { plan, models: [model], stopped: false, assign: vi.fn() }
    const tree = render(<LiveMonitor {...props} live={live}/>)
    const asset = await screen.findByLabelText('场景源')
    expect(asset.textContent).toContain('/inspection/scene.glb?rev=scene-v1')
    expect(asset.dataset.playing).toBe('true')
    expect(screen.getByText('0.240 s')).toBeTruthy()
    expect(screen.getByText('2.5 ms')).toBeTruthy()
    expect(screen.getByText('12 mm')).toBeTruthy()
    expect(screen.getAllByText(/称重台超时/)).toHaveLength(1)
    expect(screen.getByText('送料启动')).toBeTruthy()
    expect(screen.getByText('0.220 s')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '运行事件' })).getAllByRole('listitem')[0]?.textContent)
      .toContain('送料启动')
    fireEvent.click(screen.getByRole('button', { name: '滑台部件' }))
    expect(screen.getByLabelText('相机目标').textContent).toBe('Transfer')
    fireEvent.click(screen.getByRole('button', { name: '适合全部' }))
    expect(screen.getByLabelText('相机目标').textContent).toBe('全部')

    tree.rerender(<LiveMonitor {...props} live={{ ...live, paused: true, reason: '已到断点' }}/>)
    expect(screen.getByText('已到断点')).toBeTruthy()
    expect(asset.dataset.playing).toBe('false')
    expect(screen.getByLabelText('场景帧').textContent).toBe('240')
  })

  it('sets bool, real and integer values in place, validates types, and keeps a draft across incoming samples', async () => {
    const assign = vi.fn<(id: string, value: boolean | number) => Promise<boolean>>().mockResolvedValue(true)
    const props = { plan, models: [model], stopped: false, assign }
    const tree = render(<LiveMonitor {...props} live={live}/>)
    await screen.findByLabelText('场景源')
    const input = screen.getByLabelText<HTMLInputElement>('称重值运行值')
    input.focus()
    fireEvent.change(input, { target: { value: '3.625' } })
    tree.rerender(<LiveMonitor {...props} live={{ ...live, values: {
      ...live.values, weight: { q: 'good', value: 2.75, timeMs: 1020 },
    } }}/>)
    expect(screen.getByText('2.75 kg')).toBeTruthy()
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('3.625')
    fireEvent.submit(input.form!)
    await waitFor(() => expect(input.value).toBe(''))
    expect(assign).toHaveBeenCalledWith('weight', 3.625)

    fireEvent.click(screen.getByRole('button', { name: '送料开关设为开' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('box', true))
    const count = screen.getByLabelText<HTMLInputElement>('计数运行值')
    const setCount = screen.getByRole<HTMLButtonElement>('button', { name: '设置计数运行值' })
    expect(screen.getByText('过期')).toBeTruthy()
    fireEvent.change(count, { target: { value: '1.5' } })
    expect(setCount.disabled).toBe(true)
    fireEvent.submit(count.form!)
    expect(assign).not.toHaveBeenCalledWith('count', 1.5)
    fireEvent.change(count, { target: { value: '9007199254740991' } })
    fireEvent.click(setCount)
    await waitFor(() => expect(count.value).toBe(''))
    expect(assign).toHaveBeenCalledWith('count', 9007199254740991)

    assign.mockResolvedValueOnce(false)
    fireEvent.change(count, { target: { value: '4' } })
    fireEvent.click(setCount)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(count.value).toBe('4')
  })

  it('keeps stopped readings visible without WebGL and limits long variable tables', () => {
    inspectWebGL2.mockReturnValueOnce({ available: false, highQuality: false })
    const first = plan.stations[0]!
    const large: Plan = { ...plan, stations: [{ ...first, signals: [
      ...first.signals,
      ...Array.from({ length: 200 }, (_, index) => ({ id: 'extra' + index, name: '变量' + index,
        type: 'int' as const, unit: '', port: 'Extra' + index, direction: 'feedback' as const })),
    ] }] }
    render(<LiveMonitor plan={large} models={[model]} live={live} stopped assign={vi.fn()}/>)
    expect(screen.getByText(/无法使用 WebGL/)).toBeTruthy()
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText('12 mm')).toBeTruthy()
    expect(screen.getByText('2.5 kg')).toBeTruthy()
    const vars = within(screen.getByRole('region', { name: '项目变量' }))
    expect(vars.getAllByRole('listitem')).toHaveLength(40)
    expect(vars.getByRole<HTMLButtonElement>('button', { name: '送料开关设为关' }).disabled).toBe(true)
    fireEvent.click(vars.getByRole('button', { name: '下一页' }))
    expect(vars.queryByText('送料开关')).toBeNull()
    fireEvent.change(vars.getByRole('searchbox'), { target: { value: '变量199' } })
    expect(vars.getAllByRole('listitem')).toHaveLength(1)
    expect(vars.getByText('变量199')).toBeTruthy()
  })

  it('shows two independent scenes, focuses one station, and limits eight stations to two active viewports', async () => {
    const data = multiStationFixture(8)
    render(<LiveMonitor {...data} stopped={false} assign={vi.fn()}/>)
    const getStation = (index: number) => within(screen.getByRole('region', { name: '工站 ' + index + ' · 实时 3D' }))
    const firstAsset = await getStation(1).findByLabelText('场景源')
    const secondAsset = await getStation(2).findByLabelText('场景源')
    expect(firstAsset.textContent).toContain('/station-0/scene.glb')
    expect(secondAsset.textContent).toContain('/station-1/scene.glb')
    expect(getStation(1).getByLabelText('场景帧').textContent).toBe('240')
    expect(getStation(2).getByLabelText('场景帧').textContent).toBe('220')
    fireEvent.click(getStation(1).getByRole('button', { name: '滑台部件' }))
    expect(getStation(1).getByLabelText('相机目标').textContent).toBe('Transfer')
    expect(getStation(2).getByLabelText('相机目标').textContent).toBe('初始')

    fireEvent.click(getStation(2).getByRole('button', { name: '聚焦工站 工站 2' }))
    expect(screen.getAllByLabelText('场景源')).toHaveLength(1)
    expect(screen.getByLabelText<HTMLSelectElement>('工站视图').value).toBe('station-1')
    fireEvent.change(screen.getByLabelText('工站视图'), { target: { value: '' } })
    expect(await screen.findAllByLabelText('场景源')).toHaveLength(2)

    for (let index = 1; index < 4; index++) {
      fireEvent.click(screen.getByRole('button', { name: '下一组工站' }))
      await waitFor(() => expect(screen.getAllByLabelText('场景源')).toHaveLength(2))
    }
    expect(screen.queryByRole('region', { name: '工站 1 · 实时 3D' })).toBeNull()
    expect(getStation(7).getByLabelText('场景源').textContent).toContain('/station-6/scene.glb')
    expect(getStation(8).getByLabelText('场景源').textContent).toContain('/station-7/scene.glb')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '下一组工站' }).disabled).toBe(true)
  })

  it('shows station and line timing and the live value on each handshake link', () => {
    inspectWebGL2.mockReturnValueOnce({ available: false, highQuality: false })
    const data = multiStationFixture()
    const props = { ...data, stopped: false, assign: vi.fn() }
    const tree = render(<LiveMonitor {...props}/>)
    const station = within(screen.getByRole('region', { name: '工站 1 · 实时 3D' }))
    expect(station.getByText('4')).toBeTruthy()
    expect(station.getByText('1.800 s')).toBeTruthy()
    expect(station.getByText('2.000 s')).toBeTruthy()
    expect(screen.getByText('该工站无往返计数信号')).toBeTruthy()
    const line = within(screen.getByRole('region', { name: '联合运行节拍与工站握手' }))
    expect(line.getByText('3')).toBeTruthy()
    expect(line.getByText('2.200 s')).toBeTruthy()
    expect(line.getByText('2.400 s')).toBeTruthy()
    const link = within(line.getByRole('row', { name: /称重值/ }))
    expect(link.getByText('工站 1 → 工站 2')).toBeTruthy()
    expect(link.getByText('2.5 kg')).toBeTruthy()
    expect(link.getByText('有效')).toBeTruthy()
    expect(link.getByText('6')).toBeTruthy()
    expect(link.getByText('0.220 s')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '项目变量' })).getAllByText('称重值')).toHaveLength(1)

    tree.rerender(<LiveMonitor {...props} stopped live={{ ...data.live, values: {
      ...live.values, weight: { q: 'stale', value: null, timeMs: 1001 },
    } }}/>)
    expect(link.getByText('过期')).toBeTruthy()
    expect(link.queryByText('2.5 kg')).toBeNull()
  })
})
