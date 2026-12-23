// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Management } from '../src/ProjectManagement.tsx'
import { PlanMap, spread } from '../src/plans/PlanMap.tsx'
import { PlanPage } from '../src/plans/PlanPage.tsx'
import { agentPrompt, type Beat, type PlanView } from '../src/plans/plansApi.ts'

const agent = vi.hoisted(() => ({ wrote: () => {} }))
vi.mock('../src/workbenchNavigation.ts', () => ({ onAgentWrite: (listener: () => void) => { agent.wrote = listener; return () => {} } }))
vi.mock('../src/plc/PlcModule.tsx', () => ({ usePlcLicence: () => '' }))

const id = 'a'.repeat(12), owner = 'b'.repeat(12)
const beat = (ident: string, name: string, station: string): Beat => ({ id: ident, name, station,
  see: { text: name + '的条件', signals: ['Port1Pe', 'Unknown'] }, act: { text: '推杆伸出', signals: [] }, done: { text: '到位', signals: [] },
  fault: { text: '停带', signals: [] }, blocks: ['FB_SortControl'], note: '' })
function plan(): PlanView {
  return { id, updated_at: 'v1', answers: {}, notes: {}, status: 'waiting', open: ['d1'], changes: [], approved_at: '',
    signals: { points: 28, items: [
      { name: 'Port1Pe', beats: ['b1'], found: true, kind: 'io', owner, scope: '分拣线PLC / IO', address: '%I1.0', detail: 'DI' },
      { name: 'Unknown', beats: ['b1'], found: false, kind: '', owner: '', scope: '', address: '', detail: '' }] },
    plan: { name: '分拣线', summary: '按去向分拣', facts: [{ label: 'CPU', value: '1214C' }],
      layout: { kind: 'line', length: 3000, speed: 500, part: '箱', stations: [
        { id: 'scan', name: '扫码', type: 'sensor', at: 500 }, { id: 'p1', name: '推杆 1', type: 'actuator', at: 1500 }] },
      beats: [beat('b1', '扫码排队', 'scan'), beat('b2', '1 号口推出', 'p1')],
      decisions: [{ id: 'd1', question: '末端怎么判断？', why: '会错位', beats: ['b2'], options: [
        { id: 'pe', label: '加光电', detail: '多 1 个 DI', recommended: true }, { id: 'time', label: '按时间', detail: '', recommended: false }] }] } }
}

let state: PlanView | undefined, conflict: boolean
const posts: { url: string; body: Record<string, unknown> }[] = []
beforeEach(() => {
  state = plan(); conflict = false; posts.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0]!, method = init?.method ?? 'GET'
    if (method === 'GET') {
      return Response.json(path.endsWith(id) ? state : { plans: state ? [{ id, name: state.plan.name, status: state.status, beats: 2, open: 1, updated_at: '' }] : [] })
    }
    if (method === 'DELETE') { state = undefined; return Response.json({}) }
    const body = JSON.parse(String(init!.body)) as Record<string, any>
    posts.push({ url: path, body })
    if (conflict) { conflict = false; state = { ...state!, updated_at: 'agent' }; return Response.json({ detail: '已更新' }, { status: 409 }) }
    expect(body.base).toBe(state!.updated_at)
    const next = { ...state!, updated_at: 'v' + (posts.length + 1) }
    if (path.endsWith('/answer')) Object.assign(next, { answers: body.answer ? { d1: body.answer } : {}, open: body.answer ? [] : ['d1'] })
    if (path.endsWith('/note')) next.notes = body.text ? { [body.beat]: { text: body.text, at: '' } } : {}
    next.status = path.endsWith('/approve') ? 'confirmed' : next.open.length || Object.keys(next.notes).length ? 'waiting' : 'ready'
    return Response.json(state = next)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); Reflect.deleteProperty(window, 'hmiDesktop') })

const open = async () => {
  const hub = { openLinked: vi.fn(), refreshKey: 0, visit: 0, row: { name: '示例项目' } }
  render(<PlanPage hub={hub as unknown as Management} workspaceId="local" />)
  await screen.findByRole('heading', { name: '分拣线' })
  return hub
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

it('walks through the beats and opens the project behind a signal', async () => {
  const hub = await open()
  expect(screen.getByText('扫码排队的条件')).toBeTruthy()
  expect(screen.getAllByText('500 mm · 1.0 s').length).toBeGreaterThan(0)
  expect(screen.getByText('未找到')).toBeTruthy()
  fireEvent.click(button('打开 Port1Pe 所在工程'))
  expect(hub.openLinked).toHaveBeenCalledWith('local', 'io', owner)
  fireEvent.click(button('第 2 拍'))
  expect(screen.getByText('1 号口推出的条件')).toBeTruthy()
})

it('confirms only after questions are answered and notes are resolved', async () => {
  await open()
  expect(button('确认方案').disabled).toBe(true)
  const note = screen.getByRole('textbox', { name: '对「扫码排队」的意见' })
  fireEvent.change(note, { target: { value: '扫码太晚' } })
  fireEvent.blur(note)
  fireEvent.click(screen.getByRole('radio', { name: /加光电/ }))
  await screen.findByText('待你处理 · 1 条意见未解决')
  expect(posts.map(item => item.body.base)).toEqual(['v1', 'v2'])
  expect(button('确认方案').disabled).toBe(true)
  fireEvent.click(button('已解决'))
  await waitFor(() => expect(button('确认方案').disabled).toBe(false))
  fireEvent.click(button('确认方案'))
  await screen.findByText('已确认')
  expect(screen.queryByRole('button', { name: '确认方案' })).toBeNull()
})

it('keeps typed text when the agent saved first, and follows later agent changes', async () => {
  await open()
  conflict = true
  const note = screen.getByRole('textbox', { name: '对「扫码排队」的意见' }) as HTMLTextAreaElement
  fireEvent.change(note, { target: { value: '扫码太晚' } })
  fireEvent.blur(note)
  await screen.findByText(/方案刚被 Agent 更新/)
  expect(note.value).toBe('扫码太晚')
  state = { ...state!, status: 'changed', changes: [{ kind: 'beat', id: 'b2', name: '1 号口推出', change: 'changed' }] }
  act(() => agent.wrote())
  expect(await screen.findByText(/确认后有改动：1 号口推出（修改）/)).toBeTruthy()
  expect(screen.getByText('有改动')).toBeTruthy()
})

it('exports the print layout and removes it afterwards', async () => {
  let printed = ''
  window.hmiDesktop = { savePdf: vi.fn(async () => { printed = document.querySelector('.plan-print')!.textContent!; return 'D:\\方案.pdf' }) } as never
  await open()
  fireEvent.click(button('导出 PDF'))
  await screen.findByText('PDF 已保存到 D:\\方案.pdf')
  expect(window.hmiDesktop.savePdf).toHaveBeenCalledWith('分拣线 实施方案')
  for (const part of ['示例项目 · 实施方案', '1 号口推出的条件', '末端怎么判断？', '未定', '%I1.0', '客户确认']) expect(printed).toContain(part)
  expect(document.querySelector('.plan-print')).toBeNull()
})

it('offers a prompt when the project has no plan', async () => {
  state = undefined
  const write = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
  render(<PlanPage hub={{ row: {} } as Management} workspaceId="local" />)
  fireEvent.click(await screen.findByRole('button', { name: '复制给 Agent 的提示词' }))
  await waitFor(() => expect(write).toHaveBeenCalledWith(expect.stringContaining('hmi_save_plan')))
  expect(agentPrompt('local', { ...plan(), status: 'confirmed' })).toContain('开始编程')
  expect(agentPrompt('local', plan())).toContain('先不要编程')
})

it('keeps labels apart without leaving the drawing', () => {
  const xs = spread([100, 110, 900, 905], 100, 50, 910)
  expect(xs[1]! - xs[0]!).toBeGreaterThanOrEqual(100)
  expect(xs[3]! - xs[2]!).toBeGreaterThanOrEqual(100)
  expect(Math.max(...xs)).toBeLessThanOrEqual(910)
  const { container } = render(<PlanMap layout={{ ...plan().plan.layout, kind: 'cell' }} />)
  expect(within(container).getByRole('img', { name: /扫码、推杆 1围绕箱/ })).toBeTruthy()
  cleanup()
  expect(render(<PlanMap layout={{ ...plan().plan.layout, kind: 'none' }} />).container.innerHTML).toBe('')
})
