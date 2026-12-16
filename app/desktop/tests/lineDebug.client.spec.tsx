// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import DebugPanel from '../src/line/DebugPanel.tsx'
import type { LineControl, LiveView, Model, Plan, Slot } from '../src/line/types.ts'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'

const model = (id: string, name: string, faultId: string, faultName: string): Model => ({
  config: { ...checkingConfig('sequence'), id, name, updatedAt: 'config-v1',
    faults: [{ id: faultId, name: faultName, kind: 'stuck_off', target: 'Seen', expect: 'alarm' }] },
  sequence: { ...checkingSequence(), id: 'sequence', created_at: '', updated_at: 'sequence-v1' },
})
const models = [model('weigh', '检重工位', 'camera', '相机漏检'), model('photo', '定位工位', 'sensor', '光电失效')]
const signals: Slot[] = [
  { id: 'box', name: '送料', type: 'bool', unit: '', port: 'Feed', direction: 'command' },
  { id: 'count', name: '计数', type: 'int', unit: '', port: 'Count', direction: 'feedback' },
  { id: 'weight', name: '称重值', type: 'real', unit: 'kg', port: 'WeightKg', direction: 'feedback' },
]
const plan: Plan = { periodMs: 20, stations: models.map(({ config, sequence }, index) => ({
  vsimId: config.id, configUpdatedAt: config.updatedAt, sceneRevision: '',
  sequenceId: sequence.id, sequenceUpdatedAt: sequence.updated_at,
  signals: index === 0 ? signals : [{ ...signals[0]!, port: 'Upstream', direction: 'command' }],
})) }
const live: LiveView = {
  timeMs: 280, ticks: 14, paused: false, reason: '',
  stations: [{ id: 'weigh', cycles: 0, issues: ['检测超时'],
    frame: { t: 280, states: {}, parts: [], step: '', cycles: 0, values: {} } }],
  issues: ['检重工位 · 检测超时'], events: [{ at: 0, text: '启动仿真' }, { at: 220, text: '暂停检查' }],
  forces: {}, faults: {}, breakpoint: null,
  values: {
    box: { q: 'good', value: false, timeMs: 1000 },
    count: { q: 'stale', value: null, timeMs: 1000 },
    weight: { q: 'good', value: 2.5, timeMs: 1000 },
  },
  meter: { lastMs: 1, p95: 1, maxMs: 1, skipped: 0, jitter: 1, overruns: 0 },
}

const setup = (overrides: Partial<LiveView> = {}) => ({
  live: { ...live, ...overrides }, plan, models, stopped: false, busy: false,
  control: vi.fn<(command: LineControl) => Promise<boolean>>().mockResolvedValue(true),
})
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

afterEach(cleanup)

describe('line debug panel', () => {
  it('injects and clears one station fault while showing other active stations', async () => {
    const props = setup({ faults: { photo: 'sensor' } })
    const tree = render(<DebugPanel {...props}/>)
    expect(button('注入故障').disabled).toBe(true)
    expect(button('解除故障').disabled).toBe(true)
    pick('已配置故障', 'camera')
    fireEvent.click(button('注入故障'))
    await waitFor(() => expect(props.control).toHaveBeenCalledWith({ op: 'fault', station: 'weigh', faultId: 'camera' }))
    tree.rerender(<DebugPanel {...props} live={{ ...props.live, faults: { photo: 'sensor', weigh: 'camera' } }}/>)
    const state = within(screen.getByRole('region', { name: '故障注入' }))
    expect(state.getByText('相机漏检')).toBeTruthy()
    expect(state.getByText('光电失效')).toBeTruthy()
    pick('工位', 'photo')
    expect(screen.getByLabelText<HTMLSelectElement>('已配置故障').value).toBe('')
    fireEvent.click(button('解除故障'))
    await waitFor(() => expect(props.control).toHaveBeenLastCalledWith({ op: 'fault', station: 'photo', faultId: '' }))
  })

  it('keeps an in-progress force value through polling and sends typed values', async () => {
    const props = setup()
    const tree = render(<DebugPanel {...props}/>)
    pick('强制变量', 'weight')
    const input = screen.getByLabelText<HTMLInputElement>('强制值')
    input.focus()
    fireEvent.change(input, { target: { value: '3.75' } })
    tree.rerender(<DebugPanel {...props} live={{ ...live, values: { ...live.values,
      weight: { q: 'good', value: 2.8, timeMs: 1060 },
    } }}/>)
    expect(screen.getByText('2.8 kg')).toBeTruthy()
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('3.75')
    fireEvent.click(button('应用强制'))
    await waitFor(() => expect(button('应用强制').disabled).toBe(false))
    expect(props.control).toHaveBeenLastCalledWith({ op: 'force', id: 'weight', value: 3.75 })

    pick('强制变量', 'count')
    expect(screen.getByText('整数 · 过期')).toBeTruthy()
    pick('强制值', '4.5')
    expect(button('应用强制').disabled).toBe(true)
    pick('强制值', '9007199254740992')
    expect(button('应用强制').disabled).toBe(true)
    pick('强制值', '9007199254740991')
    fireEvent.click(button('应用强制'))
    await waitFor(() => expect(button('应用强制').disabled).toBe(false))
    expect(props.control).toHaveBeenLastCalledWith({ op: 'force', id: 'count', value: 9007199254740991 })

    pick('强制变量', 'box')
    pick('强制值', 'off')
    fireEvent.click(button('应用强制'))
    await waitFor(() => expect(button('应用强制').disabled).toBe(false))
    expect(props.control).toHaveBeenLastCalledWith({ op: 'force', id: 'box', value: false })
    tree.rerender(<DebugPanel {...props} live={{ ...live, forces: { box: false } }}/>)
    fireEvent.click(button('解除强制'))
    await waitFor(() => expect(props.control).toHaveBeenLastCalledWith({ op: 'force', id: 'box', value: null }))
  })

  it('offers the appropriate breakpoint conditions, preserves drafts and removes the active breakpoint', async () => {
    const props = setup({ breakpoint: { id: 'box', test: 'rise' } })
    const tree = render(<DebugPanel {...props}/>)
    const test = screen.getByLabelText<HTMLSelectElement>('触发条件')
    expect(test.value).toBe('rise')
    expect([...test.options].map(option => option.value)).toEqual(['change', 'rise', 'fall'])
    pick('触发条件', 'fall')
    fireEvent.click(button('设置断点'))
    await waitFor(() => expect(button('设置断点').disabled).toBe(false))
    expect(props.control).toHaveBeenLastCalledWith({ op: 'breakpoint', point: { id: 'box', test: 'fall' } })

    pick('断点变量', 'count')
    expect([...test.options].map(option => option.value)).toEqual(['change', 'gte', 'lte'])
    pick('触发条件', 'gte')
    expect(button('设置断点').disabled).toBe(true)
    pick('比较值', 'Infinity')
    expect(button('设置断点').disabled).toBe(true)
    pick('比较值', '2.5')
    props.control.mockResolvedValueOnce(false)
    fireEvent.click(button('设置断点'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(props.control).toHaveBeenLastCalledWith({ op: 'breakpoint', point: { id: 'count', test: 'gte', value: 2.5 } })
    tree.rerender(<DebugPanel {...props} live={{ ...props.live, timeMs: 300, ticks: 15 }}/>)
    expect(screen.getByLabelText<HTMLInputElement>('比较值').value).toBe('2.5')
    fireEvent.click(button('清除断点'))
    await waitFor(() => expect(props.control).toHaveBeenLastCalledWith({ op: 'breakpoint', point: null }))
  })

  it('shows retained debug state and local diagnostics without accepting stopped or busy commands', () => {
    const props = setup({ faults: { weigh: 'camera' }, forces: { weight: 3 },
      paused: true, reason: '已触发断点', breakpoint: { id: 'box', test: 'rise' },
    })
    const tree = render(<DebugPanel {...props} busy/>)
    expect(screen.getByText('已暂停')).toBeTruthy()
    expect(screen.getByText('已触发断点')).toBeTruthy()
    expect(screen.getAllByText(/检测超时/)).toHaveLength(1)
    fireEvent.click(button('解除故障'))
    expect(props.control).not.toHaveBeenCalled()

    tree.rerender(<DebugPanel {...props} stopped/>)
    expect(screen.getByText('已停止 · 历史记录')).toBeTruthy()
    expect(screen.getByText('相机漏检')).toBeTruthy()
    expect(screen.getByText('3 kg')).toBeTruthy()
    expect(screen.getAllByText('上升沿（关 → 开）')).toHaveLength(2)
    expect(screen.getByText('0.220 s')).toBeTruthy()
    expect(screen.getAllByRole<HTMLButtonElement>('button').every(item => item.disabled)).toBe(true)
    fireEvent.click(button('清除断点'))
    expect(props.control).not.toHaveBeenCalled()
  })
})
