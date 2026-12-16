// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlcModule } from '../src/plc/PlcModule.tsx'
import { createPlcApi, PlcApiContext, type Point } from '../src/plc/api.ts'
import { SequenceModule } from '../src/plc/sequence/SequenceModule.tsx'
import type { Sequence } from '../src/plc/sequence/engine.ts'
import type { VariableLink } from '../src/projectVariables/useVariables.ts'

const publish = vi.fn()
const sequenceId = 'abc123abc123'
const projectId = 'abc321abc321'
const sheet = 'line1.points.json'
const secondSheet = 'line2.points.json'
const sequence: Sequence = {
  name: '项目变量试运行', description: '', blockName: 'FB_LinkedTest', initial: 'wait',
  variables: [
    { name: 'Gate', type: 'Bool', dir: 'input', address: '', comment: '' },
    { name: 'Batch', type: 'Int', dir: 'input', address: '', comment: '' },
    { name: 'Temperature', type: 'Real', dir: 'input', address: '', comment: '' },
    { name: 'Delay', type: 'Time', dir: 'input', address: '', comment: '' },
    { name: 'Count', type: 'DInt', dir: 'input', address: '', comment: '' },
    { name: 'Done', type: 'Bool', dir: 'output', address: '', comment: '' },
    { name: 'Captured', type: 'DInt', dir: 'static', address: '', comment: '' },
  ],
  steps: [
    { id: 'wait', no: 10, name: '等待', timeout: 0, comment: '', actions: [{ qualifier: 'P', target: 'Captured', value: 'Batch' }] },
    { id: 'advance', no: 20, name: '完成', timeout: 0, comment: '', actions: [{ qualifier: 'N', target: 'Done', value: '' }] },
  ],
  transitions: [{ id: 't1', from: 'wait', to: 'advance', condition: 'Gate AND Batch = 7', comment: '' }],
}

const point: Point = {
  id: 'P1', source: { sheet: 'IO', row: 2 }, description: '启动', signal: 'DI',
  address: { area: 'I', width: 'X', byte: 0, bit: 1, raw: 'E0.1' }, data_type: 'Bool',
  spare: false, name: 'Start', name_status: 'confirmed', issues: [],
}

function newLink(target: Partial<VariableLink['target']>, value: boolean | number | null, overrides: Partial<VariableLink> = {}): VariableLink {
  const id = `${target.owner}:${target.ref}:${target.point ?? ''}`
  const type = typeof value === 'number' ? (Number.isInteger(value) ? 'int' : 'real') : 'bool'
  const resolved: VariableLink['target'] = { id, stamp: 'saved', kind: 'seq', owner: sequenceId, ref: 'gate', name: 'Gate', nativeType: 'Bool',
    address: '', type, direction: 'input', disabled: false, scope: '试运行', detail: '', ...target }
  return {
    target: resolved,
    variable: { id, name: resolved.name, type: resolved.type, unit: '', source: 'manual', manual: false, min: 0, max: 10, periodMs: 1000, signal: null, targets: [] },
    value, quality: 'good', label: '手动赋值', ...overrides,
  }
}

function sequenceLink(name: string, value: boolean | number | null, source: VariableLink['variable']['source'] = 'manual', label = '手动赋值') {
  const variable = sequence.variables.find(v => v.name === name)!
  const link = newLink({ owner: sequenceId, ref: name.toLowerCase(), name, nativeType: variable.type, direction: variable.dir }, value, { label })
  return { ...link, variable: { ...link.variable, source } }
}

type LinkView = ReturnType<typeof import('../src/projectVariables/useVariables.ts')['useVariableLinks']>
let view: LinkView
function setLinks(...links: VariableLink[]) { view = { links, ready: true, error: '', publish } }
vi.mock('../src/projectVariables/useVariables.ts', () => ({ useVariableLinks: () => view }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  publish.mockReset()
  setLinks()
})

function backend(overrides: Record<string, Point[]> = {}) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (url === '/api/hmi/license/status') return reply({ valid: true, products: ['hmi', 'plc'] })
    if (url.endsWith('/plc/sequences')) return reply({ sequences: [{ id: sequenceId, name: sequence.name, steps: 2, variables: 7, errors: 0 }] })
    if (url.endsWith('/plc/sequences/' + sequenceId)) return reply({ ...sequence, id: sequenceId, updated_at: '2026-12-13T03:00:00' })
    if (url.endsWith('/workfiles')) return reply({ workfiles: [sheet, secondSheet].map(filename => ({ filename, points_count: 1 })) })
    const filename = url.split('/').pop() ?? ''
    if (filename === sheet || filename === secondSheet) return reply({ source: {}, points: overrides[filename] ?? [point], pending_terms: [] })
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const sequencePage = () => <SequenceModule workspaceId="local" />
async function openSimulation() {
  const rendered = render(sequencePage())
  await screen.findByRole('list', { name: '步序图' })
  fireEvent.click(screen.getByRole('tab', { name: '试运行' }))
  return { update: () => rendered.rerender(sequencePage()) }
}

describe('step sequence project variables', () => {
  it('scans the selected source, preserves manual inputs and publishes one output group per explicit action', async () => {
    backend()
    const done = sequenceLink('Done', null, 'sequence')
    const captured = sequenceLink('Captured', null, 'sequence')
    const otherOwner = { ...done, target: { ...done.target, owner: 'another' } }
    setLinks(sequenceLink('Gate', false), sequenceLink('Batch', 7, 'simulation', '内部仿真'), done, captured, otherOwner)
    const { update } = await openSimulation()
    const mode = () => screen.getByRole('checkbox', { name: '使用项目变量输入' })
    const scan = () => fireEvent.click(screen.getByRole('button', { name: '单周期' }))

    expect(screen.getByText('Gate · FALSE · 手动赋值 · 有效')).toBeTruthy()
    expect(publish).not.toHaveBeenCalled()
    fireEvent.click(mode())
    fireEvent.click(screen.getByRole('button', { name: 'Gate' }))
    fireEvent.click(mode())
    expect(publish).not.toHaveBeenCalled()
    scan()
    expect(screen.getByRole('heading', { name: '10 等待' })).toBeTruthy()
    expect(publish).toHaveBeenNthCalledWith(1, sequenceId, { done: false, captured: 7 })

    fireEvent.click(mode())
    expect(screen.getByRole('button', { name: 'Gate' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(mode())
    setLinks(sequenceLink('Gate', true, 'replay', '历史回放'), sequenceLink('Batch', 7), done, captured)
    update()
    expect(screen.getByText('Gate · TRUE · 历史回放 · 有效')).toBeTruthy()
    expect(publish).toHaveBeenCalledTimes(1)
    scan()
    expect(screen.getByRole('heading', { name: '20 完成' })).toBeTruthy()
    expect(publish).toHaveBeenNthCalledWith(2, sequenceId, { done: true, captured: 7 })
    fireEvent.click(screen.getByRole('button', { name: '复位' }))
    expect(publish).toHaveBeenNthCalledWith(3, sequenceId, { done: false, captured: 0 })
  })

  it('pauses continuous scanning when an input goes stale and waits for another explicit start', async () => {
    backend()
    const gate = sequenceLink('Gate', false, 'linkscope', 'LinkScope')
    const done = sequenceLink('Done', null, 'sequence')
    setLinks(gate, done)
    const { update } = await openSimulation()
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '运行' }))
    act(() => vi.advanceTimersByTime(100))
    expect(publish).toHaveBeenCalledTimes(1)
    setLinks({ ...gate, quality: 'stale' }, done)
    update()
    expect(screen.getByText('Gate · — · LinkScope · 已过期')).toBeTruthy()
    act(() => vi.advanceTimersByTime(300))
    expect(publish).toHaveBeenCalledTimes(1)
    expect((screen.getByRole('button', { name: '运行' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '单周期' }) as HTMLButtonElement).disabled).toBe(true)
    setLinks(gate, done)
    update()
    act(() => vi.advanceTimersByTime(300))
    expect(publish).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '运行' }))
    act(() => vi.advanceTimersByTime(100))
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Gate', 1, 'Bool'], ['Batch', -32769, 'Int'], ['Batch', 1.25, 'Int'],
    ['Temperature', 3.5e38, 'Real'], ['Delay', 2147483648, 'Time'], ['Count', -2147483649, 'DInt'],
  ])('blocks a malformed or out-of-range %s input', async (name, value, type) => {
    backend()
    setLinks(sequenceLink(name, value))
    await openSimulation()
    expect(screen.getByText(new RegExp(`值超出 ${type} 范围或类型不符`))).toBeTruthy()
    expect((screen.getByRole('button', { name: '单周期' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '使用项目变量输入' }))
    expect((screen.getByRole('button', { name: '单周期' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('blocks renamed bindings and a link from this sequence back into itself', async () => {
    backend()
    const gate = sequenceLink('Gate', true, 'sequence')
    const done = { ...sequenceLink('Done', true, 'sequence'), variable: gate.variable }
    setLinks(gate, done)
    const { update } = await openSimulation()
    expect(screen.getByText(/来源为本步序的输出/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '单周期' }) as HTMLButtonElement).disabled).toBe(true)
    setLinks({ ...gate, target: { ...gate.target, name: 'PreviousGate', ref: 'previousgate' }, quality: 'missing' })
    update()
    expect(screen.getByRole('alert').textContent).toContain('绑定的输入声明已变更：PreviousGate')
    expect((screen.getByRole('button', { name: '单周期' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('PLC point table project variables', () => {
  const pointsPage = () => <PlcApiContext.Provider value={createPlcApi('local', projectId)}>
    <PlcModule projectId={projectId} title="包装线" header={<h1>包装线</h1>} />
  </PlcApiContext.Provider>
  const io = { kind: 'io', owner: projectId, ref: sheet, point: point.id, name: 'Start', nativeType: 'DI', address: '%IX0.1' } as const

  it('shows a value only in its PLC and workfile, labels missing data and performs no writes', async () => {
    const fetch = backend()
    const value = newLink(io, false)
    setLinks(value, newLink({ ...io, owner: 'other-control' }, true))
    const rendered = render(pointsPage())
    const table = await screen.findByRole('table', { name: '点位' })
    expect(within(table).getByRole('columnheader', { name: '项目变量值' })).toBeTruthy()
    expect(within(table).getByText('FALSE')).toBeTruthy()
    expect(within(table).queryByText('TRUE')).toBeNull()

    setLinks({ ...value, value: true, quality: 'bad', label: 'LinkScope' })
    rendered.rerender(pointsPage())
    expect(within(table).queryByText('TRUE')).toBeNull()
    expect(within(table).getByText(/LinkScope · 坏值/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /line2/ }))
    const second = await screen.findByRole('table', { name: '点位' })
    expect(within(second).queryByRole('columnheader', { name: '项目变量值' })).toBeNull()
    expect(fetch.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  })

  it.each([
    { ...point, name: 'NewName' },
    { ...point, address: { ...point.address!, raw: 'I1.2', byte: 1, bit: 2 } },
  ])('hides the old value when a saved point is renamed or moved', async current => {
    backend({ [sheet]: [current] })
    setLinks(newLink(io, true))
    render(pointsPage())
    const table = await screen.findByRole('table', { name: '点位' })
    expect(within(table).queryByText('TRUE')).toBeNull()
    expect(within(table).getByText(/点位已变更，需重新核对/)).toBeTruthy()
  })

  it('requires review if another point is added on the same address', async () => {
    backend({ [sheet]: [point, { ...point, id: 'P2', name: 'Duplicate', address: { ...point.address!, raw: '%I0.1' } }] })
    setLinks(newLink(io, true))
    render(pointsPage())
    const table = await screen.findByRole('table', { name: '点位' })
    expect(within(table).queryByText('TRUE')).toBeNull()
    expect(within(table).getByText(/点号或地址重复，需重新核对/)).toBeTruthy()
  })
})
