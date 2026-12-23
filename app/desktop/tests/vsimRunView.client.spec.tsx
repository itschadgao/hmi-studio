// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { RunStatus, VSim } from '../src/plc/vsim/kernel/model.ts'
import type { Sequence } from '../src/plc/sequence/kernel/model.ts'
import { VSimRun, type RunSettings } from '../src/plc/vsim/VSimRun.tsx'

afterEach(cleanup)

const sequence = { name: '测试', initial: 's1', variables: [], transitions: [],
  steps: [{ id: 's1', no: 1, name: '启动', timeout: 0, actions: [] }] } as unknown as Sequence
const device = { id: 'start', name: '启动信号', kind: 'signal', params: { mode: 'manual', output: 'Start' } }
const station = { ...emptyVSim('aaaabbbbcccc'), devices: [device] } as unknown as VSim

function open(status: Partial<RunStatus> | null, settings: Partial<RunSettings> = {}, config = station) {
  const action = vi.fn()
  const full = status && { t: 1000, states: {}, parts: [], values: {}, step: 's1', stepNo: 1, stepTime: 0, scans: 1, cycles: 0,
    issues: [], stop: null, faultName: null, waiting: [], dropped: 0, recentEvents: [], ...status } as unknown as RunStatus
  render(<VSimRun config={config} sequence={sequence} status={full} playing={false} ready busy={false} action={action} reset={vi.fn()}
    settings={{ cycles: 10, maxMs: 600_000, faultId: '', speed: 1, ...settings }} setSettings={vi.fn()} wave={[]} manual={{}} />)
  return action
}

describe('run view', () => {
  it('keeps the limits folded until they are asked for or out of range', () => {
    open(null)
    expect(screen.queryByText('循环上限')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '运行设置' }))
    expect(screen.getByText('循环上限')).toBeTruthy()
    cleanup()
    open(null, { cycles: 0 })
    expect(screen.getByText('循环上限')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('循环上限')
  })

  it('sets a manual signal from the device list', () => {
    const action = open({})
    fireEvent.click(within(screen.getByRole('list', { name: '设备与工件' })).getByRole('button', { name: '切换手动信号 启动信号' }))
    expect(action).toHaveBeenCalledWith({ type: 'manual', id: 'start', value: true })
  })

  it('labels a push button as a press', () => {
    const button = { ...station, devices: [{ ...device, params: { mode: 'manual', release: 500 } }] } as unknown as VSim
    open({ operator: [{ id: 'start', name: '启动信号' }] }, {}, button)
    expect(screen.getByRole('button', { name: '按下 启动信号' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '切换手动信号 启动信号' }).textContent).toBe('按下')
  })

  it('opens the issues when a run stops on a fault', () => {
    open({ stop: 'deadlock', issues: [{ kind: 'deadlock', level: 'error', t: 1000, step: 's1', stepNo: 1, text: '没有可推进的动作' }] as unknown as RunStatus['issues'] })
    expect(screen.getByRole('button', { name: /^问题/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByRole('list', { name: '运行问题' })).getByText(/没有可推进的动作/)).toBeTruthy()
  })
})
