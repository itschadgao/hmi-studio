// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SequenceModule } from '../src/plc/sequence/SequenceModule.tsx'
import { templates, type Sequence } from '../src/plc/sequence/engine.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import type { RunStatus } from '../src/plc/vsim/kernel/model.ts'
import { VSimRun } from '../src/plc/vsim/VSimRun.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

const logic = templates.find(t => t.key === 'logic')!.seq
const fill = templates.find(t => t.key === 'fill')!.seq
const id = 'abc123abc123'

function backend(source: Sequence) {
  const saved: Sequence[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    const stored = { ...source, id, created_at: '', updated_at: '2026-12-11T10:00:00' }
    if (url === '/api/hmi/license/status') return reply({ valid: true, products: ['hmi', 'plc'] })
    if (url === '/api/hmi/plc/sequences') return reply({ folder: '', sequences: [{ id, name: source.name, steps: source.steps.length, transitions: source.transitions.length,
      rules: source.rules?.length ?? 0, variables: 11, errors: 0, description: '', updated_at: '' }] })
    if (url.startsWith('/api/hmi/plc/sequences/') && init.method === 'POST') { const body = JSON.parse(init.body as string); saved.push(body); return reply({ ...stored, ...body }) }
    if (url.startsWith('/api/hmi/plc/sequences/')) return reply(stored)
    return reply({ projects: [] })
  }))
  return saved
}
const row = (name: RegExp) => screen.getByRole('button', { name }).closest('tr')!

describe('always-on logic editor', () => {
  it('opens a program without steps on its rules, in the words of the variables', async () => {
    backend(logic)
    render(<SequenceModule workspaceId="local" />)
    await screen.findByRole('table', { name: '常驻逻辑' })
    expect(row(/^第 1 条 故障/).cells[2]!.textContent).toBe('非 急停正常 或 变频器故障')
    expect(row(/^第 5 条 缺料黄灯/).cells[1]!.textContent).toBe('延时 10 s')
    fireEvent.click(screen.getByRole('button', { name: '程序' }))
    const code = screen.getByLabelText('SCL 代码')
    expect(code.textContent).toContain('#Faulted := TRUE;')
    // Newer WebViews return a promise from scrollIntoView, which an effect must not hand to React.
    const scrolled = vi.fn(() => Promise.resolve())
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrolled })
    fireEvent.click(screen.getByRole('button', { name: /^第 4 条 故障红灯/ }))
    fireEvent.click(screen.getByRole('button', { name: /^第 5 条 缺料黄灯/ }))
    expect(scrolled).toHaveBeenCalled()
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    expect(screen.getByLabelText('SCL 代码').textContent).toContain('#YellowLamp_Timer')
    fireEvent.click(screen.getByRole('button', { name: '完整程序' }))
    expect(screen.getByLabelText('SCL 代码').textContent).toContain('#RedLamp := #Faulted;')
    expect(screen.getByLabelText('SCL 代码').textContent).not.toContain('CASE')
  })

  it('adds a rule beside a chart, reports the double write and saves it', async () => {
    const saved = backend(fill)
    render(<SequenceModule workspaceId="local" />)
    // The page a program was left on is kept for the session, here from the test before.
    fireEvent.click(await screen.findByRole('button', { name: '总览' }))
    await screen.findByRole('list', { name: '状态图' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('button', { name: '常驻逻辑' }))
    fireEvent.click(screen.getByRole('button', { name: '添加规则' }))
    expect(screen.getAllByText(/没有选择输出/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '编辑接通条件' }))
    const input = screen.getByRole('combobox', { name: '接通条件' })
    fireEvent.change(input, { target: { value: 'StepTime > T#1S' } })
    expect(screen.getByText(/StepTime 只用于步的转移/)).toBeTruthy()
    fireEvent.change(input, { target: { value: 'Start AND BottleIn' } })
    fireEvent.click(screen.getByRole('button', { name: '保存条件' }))
    const table = screen.getByRole('table', { name: '常驻逻辑' })
    expect(table.textContent).toContain('自动运行 且 瓶到位')
    fireEvent.click(within(screen.getByRole('group', { name: '方式' })).getByRole('button', { name: '延时' }))
    expect((screen.getByRole('textbox', { name: '延时' }) as HTMLInputElement).value).toBe('1')
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(saved.at(-1)?.rules).toMatchObject([{ id: 'r1', mode: 'delay', on: 'Start AND BottleIn', time: 1000 }]))
  })

  it('lists the rules above the state map and opens the chosen one', async () => {
    backend({ ...fill, rules: [{ id: 'r1', output: 'Alarm', mode: 'direct', on: 'Start', off: '', time: 0, limit: 0, comment: '' }] })
    render(<SequenceModule workspaceId="local" />)
    // The page a program was left on is kept for the session, here from the test before.
    fireEvent.click(await screen.findByRole('button', { name: '总览' }))
    await screen.findByRole('list', { name: '状态图' })
    fireEvent.click(within(screen.getByRole('region', { name: '常驻逻辑概览' })).getByRole('button'))
    expect(screen.getByRole('table', { name: '常驻逻辑' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '第 1 条' })).toBeTruthy()
  })

  it('goes from a double write in the checks to its rule', async () => {
    backend({ ...fill, rules: [{ id: 'r1', output: 'Clamp', mode: 'direct', on: 'Start', off: '', time: 0, limit: 0, comment: '' }] })
    render(<SequenceModule workspaceId="local" />)
    // The page a program was left on is kept for the session, here from the test before.
    fireEvent.click(await screen.findByRole('button', { name: '总览' }))
    await screen.findByRole('list', { name: '状态图' })
    fireEvent.click(screen.getByRole('button', { name: '1 个错误' }))
    fireEvent.click(screen.getByRole('button', { name: /重复写输出：「夹紧阀」同时由常驻逻辑第 1 条和步 20 夹紧 写入/ }))
    expect(screen.getByRole('button', { name: /^第 1 条 夹紧阀，有错误/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '程序' }))
    expect(screen.getByText('有错误，改正后显示程序。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除规则' }))
    expect(screen.getByText('还没有常驻逻辑')).toBeTruthy()
    expect(screen.getByText('无问题')).toBeTruthy()
  })

  it('shows which outputs are on while a station runs', () => {
    const status = { t: 1000, states: {}, parts: [], values: { startpb: false, motorrun: true, greenlamp: true }, step: 's1', stepNo: 10, stepTime: 0, scans: 9, cycles: 0,
      issues: [], stop: null, faultName: null, waiting: [], dropped: 0 } as unknown as RunStatus
    render(<VSimRun config={emptyVSim('aaaabbbbcccc')} sequence={logic} status={status} playing={false} ready busy={false} action={vi.fn()} reset={vi.fn()}
      settings={{ cycles: 10, maxMs: 600_000, faultId: '', speed: 1 }} setSettings={vi.fn()} wave={[]} manual={{}} />)
    expect(screen.getByRole('img', { name: '第 2 条 电机运行，接通' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '第 4 条 故障红灯，断开' })).toBeTruthy()
    expect(screen.getByText('5 条常驻逻辑')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '步序' })).toBeNull()
    expect((screen.getByRole('button', { name: '单步' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
