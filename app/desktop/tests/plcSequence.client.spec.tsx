// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SequenceModule } from '../src/plc/sequence/SequenceModule.tsx'
import { templates, type Sequence } from '../src/plc/sequence/engine.ts'
import { jumpRoutes } from '../src/plc/sequence/SequenceChartEditor.tsx'
import { insertStepAfter } from '../src/plc/sequence/sequenceEdits.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

const fill = templates.find(t => t.key === 'fill')!.seq
const stored = { id: 'abc123abc123', ...structuredClone(fill), created_at: '', updated_at: '2026-12-11T10:00:00' }
const summary = { id: stored.id, name: stored.name, steps: 7, transitions: 8, variables: 13, errors: 0, description: '', updated_at: stored.updated_at }
const blank = templates.find(t => t.key === 'blank')!.seq
const stepButton = (chart: HTMLElement, id: string) => chart.querySelector<HTMLButtonElement>(`[data-row-key="step:${id}"]`)!
const points = [
  { id: 'p1', source: { sheet: 'IO', row: 2 }, description: '急停', signal: 'DI', address: { area: 'I', width: 'X', byte: 0, bit: 5, raw: '%I0.5' }, data_type: 'Bool', spare: false, name: 'EStop', name_status: 'confirmed', issues: [] },
  { id: 'p2', source: { sheet: 'IO', row: 3 }, description: '压力', signal: 'AI', address: { area: 'IW', width: 'W', byte: 64, bit: null, raw: '%IW64' }, data_type: null, spare: false, name: 'Pressure', name_status: 'confirmed', issues: [] },
  { id: 'p3', source: { sheet: 'IO', row: 4 }, description: '启动', signal: 'DI', address: null, data_type: 'Bool', spare: false, name: 'Start', name_status: 'confirmed', issues: [] },
  { id: 'p4', source: { sheet: 'IO', row: 5 }, description: '备用', signal: 'DO', address: null, data_type: 'Bool', spare: true, name: 'Spare1', name_status: 'auto', issues: [] },
]

function backend(licence: Record<string, unknown> = { valid: true, products: ['hmi', 'plc'] }, source = fill) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/license/status') return reply(licence)
    if (input === '/api/hmi/plc/sequences' && method === 'GET') return reply({ sequences: [{ ...summary, name: source.name }], folder: 'C:\\data\\plc\\sequences' })
    if (input.includes('/plc/projects') && input.endsWith('/workfiles')) return reply({ workfiles: [{ filename: 'io.points.json', path: '', source_file: '', points_count: 4 }] })
    if (input.includes('/workfiles/')) return reply({ source: { path: '', sheet_names: [] }, points, pending_terms: [] })
    if (input.includes('/plc/projects')) return reply({ projects: [{ id: 'aaaaaaaaaaaa', name: '灌装线', platform: 'tia' }] })
    if (input.endsWith('/exports')) return reply({ file: 'C:\\data\\plc\\exports\\sequences\\x\\' + body.filename, folder: 'x' })
    if (input.startsWith('/api/hmi/plc/sequences/') && method === 'GET') return reply({ ...stored, ...source })
    if (input.startsWith('/api/hmi/plc/sequences/') && method === 'POST') return reply({ ...body, id: stored.id, created_at: '', updated_at: '2026-12-11T10:01:00' })
    return reply({})
  }))
  return calls
}

/** A program opens on its overview; the step chart is one click away. */
const openChart = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '步序' }))
  return screen.findByRole('list', { name: '步序图' })
}

describe('step sequence editor', () => {
  it('opens on the overview, explains the selected step and leads to its editor', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const map = await screen.findByRole('list', { name: '状态图' })
    expect(within(map).getAllByRole('button')).toHaveLength(fill.steps.length)
    expect(within(map).getByRole('button', { name: /，初始步/, current: true })).toBeTruthy()
    const second = [...fill.steps].sort((a, b) => a.no - b.no)[1]!
    fireEvent.click(within(map).getByRole('button', { name: new RegExp(`^${second.no} `) }))
    const panel = screen.getByRole('tabpanel')
    for (const heading of ['做什么', '怎样进来', '怎样离开', '超时']) expect(within(panel).getByRole('heading', { name: heading })).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: '编辑这一步' }))
    expect(within(screen.getByRole('list', { name: '步序图' })).getByRole('button', { name: new RegExp(`^${second.no} `), current: true })).toBeTruthy()
  })

  it('shows the program of the selected step below any page and follows its edits', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    await openChart()
    expect(screen.queryByRole('region', { name: '程序' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '程序' }))
    const code = screen.getByLabelText('SCL 代码')
    expect(code.textContent).toMatch(/10: \/\//)
    expect(code.textContent).not.toContain('CASE')
    const name = screen.getByRole('textbox', { name: /^说明/ })
    fireEvent.change(name, { target: { value: '等待新瓶' } })
    fireEvent.blur(name)
    await waitFor(() => expect(code.textContent).toMatch(/10: \/\/ .*等待新瓶/))
    fireEvent.click(screen.getByRole('button', { name: '完整程序' }))
    expect(code.textContent).toContain('CASE #Step OF')
    expect(code.querySelector('[data-focus]')!.textContent).toContain('10:')
    fireEvent.click(screen.getByRole('button', { name: 'ST' }))
    expect(screen.getByLabelText('ST 代码').textContent).toContain('CASE Step OF')
    fireEvent.click(screen.getByRole('button', { name: '总览' }))
    expect(screen.getByLabelText('ST 代码')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '程序' }))
    expect(screen.queryByLabelText('ST 代码')).toBeNull()
  })

  it('opens a sequence as a step chart with transitions and jumps', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const steps = [...chart.querySelectorAll('[data-row-key^="step:"]')]
    expect(steps.map(s => s.getAttribute('aria-label')?.slice(0, 2))).toEqual(['10', '20', '30', '40', '50', '60', '90'])
    expect(screen.getByText('无问题')).toBeTruthy()
    expect(within(chart).getByText('Start AND BottleIn AND NOT BottleOK')).toBeTruthy()
    // Branch to the reject step is a jump, the normal flow continues down.
    expect(within(chart).getByRole('button', { name: '↪ 90 剔除' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '步 10 等待来瓶' })).toBeTruthy()
    fireEvent.click(within(chart).getByRole('button', { name: '↪ 90 剔除' }))
    expect(screen.getByRole('heading', { name: '步 90 剔除' })).toBeTruthy()
  })

  it('edits a condition, reports an undefined name and saves', async () => {
    const calls = backend()
    render(<SequenceModule workspaceId="local" />)
    await openChart()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const condition = screen.getByRole('textbox', { name: '转移 1 条件' })
    fireEvent.change(condition, { target: { value: 'Start AND Ghost' } })
    fireEvent.keyDown(condition, { key: 'Enter' })
    expect(screen.getByText('1 个错误')).toBeTruthy()
    expect(screen.getByText(/“Ghost”未定义/)).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/abc123abc123'))!.body.transitions[0].condition).toBe('Start AND Ghost')
  })

  it('renames a variable everywhere and adds variables from a point table', async () => {
    const calls = backend()
    render(<SequenceModule workspaceId="local" />)
    await openChart()
    fireEvent.click(screen.getByRole('tab', { name: '变量' }))
    const name = screen.getByRole('textbox', { name: '变量 2 名称' })
    fireEvent.change(name, { target: { value: 'BottleHere' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(screen.getByText('Start AND BottleHere AND BottleOK')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /从点表添加/ }))
    const list = await screen.findByRole('list', { name: '点' })
    await waitFor(() => expect(within(list).getAllByRole('checkbox')).toHaveLength(3))
    expect((within(list).getAllByRole('checkbox')[2] as HTMLInputElement).disabled).toBe(true) // Start already exists
    fireEvent.click(within(list).getAllByRole('checkbox')[0]!)
    fireEvent.click(within(list).getAllByRole('checkbox')[1]!)
    fireEvent.click(screen.getByRole('button', { name: '添加 2 个' }))
    expect((screen.getByRole('textbox', { name: '变量 15 名称' }) as HTMLInputElement).value).toBe('Pressure')
    expect(calls.some(c => c.url.includes('/workspaces/local/') || c.url.includes('/plc/projects'))).toBe(true)
  })

  it('simulates steps from the inspector and lights the active step', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    fireEvent.click(screen.getByRole('tab', { name: '试运行' }))
    fireEvent.click(screen.getByRole('button', { name: '单周期' }))
    expect(within(chart).getByRole('button', { name: '10 等待来瓶，初始步，活动' }).dataset.active).toBe('true')
    for (const input of ['Start', 'BottleIn']) fireEvent.click(screen.getByRole('button', { name: input }))
    fireEvent.click(screen.getByRole('button', { name: '单周期' }))
    expect(within(chart).getByRole('button', { name: '90 剔除，活动' }).dataset.active).toBe('true')
    expect(screen.getByText('10 等待来瓶 → 90 剔除')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /复位/ }))
    expect(screen.getByRole('heading', { name: '10 等待来瓶' })).toBeTruthy()
  })

  it('exports SCL and refuses edits without the plc licence', async () => {
    const calls = backend({ valid: true, products: ['hmi'] })
    render(<SequenceModule workspaceId="local" />)
    await openChart()
    expect(await screen.findByText(/当前授权不含 IO 点表模块/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '第 10 步添加动作' })).toBeNull()
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    fireEvent.doubleClick(stepButton(screen.getByRole('list', { name: '步序图' }), 's1'))
    expect(screen.queryByRole('textbox', { name: '第 10 步名称' })).toBeNull()
    expect((screen.getByRole('button', { name: '新建逻辑' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /导出/ }))
    expect(screen.getByLabelText('导出预览').textContent).toContain('CASE #Step OF')
    expect((screen.getByRole('button', { name: /保存文件/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })

  it('edits a step name where it is drawn, cancels Escape and moves the keyboard focus between rows', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const first = () => stepButton(chart, 's1')
    fireEvent.doubleClick(first())
    const textbox = () => within(chart).getByRole('textbox', { name: '第 10 步名称' })
    fireEvent.change(textbox(), { target: { value: '临时' } })
    fireEvent.keyDown(textbox(), { key: 'Escape' })
    expect(first().textContent).toBe('等待来瓶')
    expect(document.activeElement).toBe(first())
    fireEvent.keyDown(first(), { key: 'Enter' })
    fireEvent.change(textbox(), { target: { value: '等待来料' } })
    fireEvent.keyDown(textbox(), { key: 'Enter' })
    expect(first().textContent).toBe('等待来料')
    fireEvent.keyDown(first(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(chart.querySelector('[data-row-key="transition:t1"]'))
  })

  it('marks syntax and unknown names on input, stages a variable and undoes the entire condition edit', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const condition = () => within(chart).getByRole('button', { name: /^编辑第 10 步转移 1 条件/ })
    fireEvent.click(condition())
    const field = within(chart).getByRole('combobox', { name: '转移条件' })
    fireEvent.change(field, { target: { value: 'Start @' } })
    expect(within(chart).getByText('第 7 列 · 不认识的字符“@”')).toBeTruthy()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(chart.querySelector('mark')?.textContent).toBe('@')
    fireEvent.change(field, { target: { value: 'Start AND SensorOk' } })
    expect(within(chart).getByText('第 11 列 · 变量 SensorOk 尚未定义')).toBeTruthy()
    expect(within(chart).getAllByRole('option').map(option => option.textContent)).toEqual(['新建输入变量 SensorOkBool', '新建内部变量 SensorOkBool'])
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'Tab' })
    expect(within(chart).queryByRole('listbox')).toBeNull()
    expect(field.getAttribute('aria-invalid')).toBe('false')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(condition().textContent).toBe('Start AND SensorOk')
    fireEvent.click(screen.getByRole('tab', { name: '变量' }))
    expect(screen.getByDisplayValue('SensorOk')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(screen.queryByDisplayValue('SensorOk')).toBeNull()
    expect(condition().textContent).toBe('Start AND BottleIn AND BottleOK')
    fireEvent.keyDown(condition(), { key: 'z', ctrlKey: true, shiftKey: true })
    expect(condition().textContent).toBe('Start AND SensorOk')
    expect(screen.getByDisplayValue('SensorOk')).toBeTruthy()
    fireEvent.click(condition())
    const updated = within(chart).getByRole('combobox', { name: '转移条件' })
    fireEvent.change(updated, { target: { value: 'Start AND TRUE' } })
    const save = within(chart).getByRole('button', { name: '保存条件' })
    fireEvent.blur(updated, { relatedTarget: save })
    expect(within(chart).getByRole('option', { name: /^TRUE/ })).toBeTruthy()
    fireEvent.click(save)
    expect(condition().textContent).toBe('Start AND TRUE')
  })

  it('creates an output in an inline action, changes the qualifier and removes the chip', async () => {
    const calls = backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    fireEvent.click(within(chart).getByRole('button', { name: '第 10 步添加动作' }))
    const target = within(chart).getByRole('combobox', { name: '动作变量' })
    fireEvent.change(target, { target: { value: 'ValveOpen' } })
    fireEvent.click(within(chart).getByRole('option', { name: /^新建输出变量 ValveOpen/ }))
    fireEvent.click(within(chart).getByRole('radio', { name: 'P 赋值' }))
    fireEvent.change(within(chart).getByRole('textbox', { name: '赋值表达式' }), { target: { value: 'TRUE' } })
    fireEvent.click(within(chart).getByRole('button', { name: '保存动作' }))
    const chip = within(chart).getByRole('button', { name: /P ValveOpen := TRUE/ })
    fireEvent.click(chip)
    fireEvent.click(within(chart).getByRole('radio', { name: 'S 置位' }))
    fireEvent.click(within(chart).getByRole('button', { name: '保存动作' }))
    expect(within(chart).getByRole('button', { name: /S ValveOpen/ })).toBeTruthy()
    await waitFor(() => expect(calls.findLast(call => call.method === 'POST')?.body.variables).toContainEqual(
      { name: 'ValveOpen', type: 'Bool', dir: 'output', address: '', comment: '' }))
    fireEvent.click(within(chart).getByRole('button', { name: '删除第 10 步动作 1' }))
    expect(within(chart).queryByRole('button', { name: /S ValveOpen/ })).toBeNull()
  })

  it('splits the selected edge, inherits only N and confirms deletion with incoming transitions', async () => {
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    fireEvent.click(within(chart).getByRole('button', { name: '在第 20 步和第 30 步之间插入步' }))
    const name = within(chart).getByRole('textbox', { name: '第 21 步名称' })
    fireEvent.change(name, { target: { value: '检查气压' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(within(chart).getByRole('button', { name: /^编辑第 20 步转移 1 条件，ClampClosed/ })).toBeTruthy()
    const added = within(chart).getByRole('button', { name: '21 检查气压' })
    expect(within(chart).getByText('沿用上一步')).toBeTruthy()
    fireEvent.click(within(chart).getByRole('button', { name: '清除沿用动作' }))
    expect(within(chart).queryByText('沿用上一步')).toBeNull()
    fireEvent.keyDown(added, { key: 'Delete' })
    const confirm = screen.getByRole('alertdialog', { name: '删除第 21 步？' })
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(added.isConnected).toBe(true)
    fireEvent.keyDown(added, { key: 'Delete' })
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '删除步' }))
    expect(added.isConnected).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(within(chart).getByRole('button', { name: '21 检查气压' })).toBeTruthy()
  })

  it('retains 100 undoable commits and auto-saves keyboard undo and redo', async () => {
    const calls = backend(undefined, blank)
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const step = () => stepButton(chart, blank.steps[0]!.id)
    const note = screen.getByRole('textbox', { name: '说明（导出到步序文本表）' })
    for (let i = 1; i <= 103; i++) {
      fireEvent.change(note, { target: { value: `说明 ${i}` } })
      fireEvent.keyDown(note, { key: 'Enter' })
    }
    act(() => { for (let i = 0; i < 100; i++) fireEvent.keyDown(step(), { key: 'z', ctrlKey: true }) })
    expect((note as HTMLInputElement).value).toBe('说明 3')
    act(() => { for (let i = 0; i < 5; i++) fireEvent.keyDown(step(), { key: 'y', ctrlKey: true }) })
    expect((note as HTMLInputElement).value).toBe('说明 8')
    await waitFor(() => expect(calls.findLast(call => call.method === 'POST')?.body.steps[0].comment).toBe('说明 8'))
  }, 12_000)

  it('keeps keyboard focus in the editor when undo removes the focused transition', async () => {
    backend(undefined, blank)
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const step = () => stepButton(chart, blank.steps[0]!.id)
    fireEvent.keyDown(step(), { key: 'Enter' })
    const name = within(chart).getByRole('textbox', { name: '第 10 步名称' })
    fireEvent.change(name, { target: { value: '等待工件' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    fireEvent.click(within(chart).getByRole('button', { name: '第 10 步添加转移' }))
    const transition = within(chart).getByRole('button', { name: /^编辑第 10 步转移 1 条件/ })
    expect(document.activeElement).toBe(transition)
    fireEvent.keyDown(transition, { key: 'z', ctrlKey: true })
    expect(document.activeElement).toBe(step())
    fireEvent.keyDown(step(), { key: 'z', ctrlKey: true })
    expect(step().textContent).toBe(blank.steps[0]!.name)
  })

  it('proposes the smallest renumbering and preserves the original edge when splitting', () => {
    const source: Sequence = { ...structuredClone(fill), steps: fill.steps.slice(0, 2).map((step, index) => ({ ...step, no: 10 + index })),
      transitions: [{ ...fill.transitions[0]!, comment: 'published' }] }
    const original = source.transitions[0]!
    const proposal = insertStepAfter(source, original.from, true, original.id)!
    expect(proposal.shifted.size).toBe(1)
    expect(proposal.result.transitions[0]).toEqual({ ...original, to: proposal.added.id })
    expect(proposal.result.transitions[1]).toMatchObject({ from: proposal.added.id, to: original.to, condition: '' })
    expect(source.steps.map(step => step.no)).toEqual([10, 11])
  })

  it('lays out a nearby jump, offers fallback space for distant targets and reorders branches by keyboard', async () => {
    const rects = new Map([['transition:t1', { top: 100, right: 530, height: 30 }], ['step:s2', { top: 300, right: 530, height: 40 }],
      ['transition:t2', { top: 160, right: 530, height: 30 }], ['step:s7', { top: 900, right: 530, height: 40 }]])
    const jumps = [{ id: 't1', to: 's2', toNo: 20 }, { id: 't1', to: 's7', toNo: 90 }]
    expect(jumpRoutes(600, jumps, id => rects.get(id))).toEqual([
      { id: 't1', no: 20, path: 'M 530 115 H 554 V 320 H 530 m 5 -3 l -5 3 l 5 3', labelX: 554, labelY: 315 },
    ])
    expect(jumpRoutes(400, jumps, id => rects.get(id))).toEqual([])
    expect(jumpRoutes(600, [jumps[0]!, { id: 't2', to: 's2', toNo: 20 }], id => rects.get(id)).map(route => route.labelY)).toEqual([315, 323])
    backend()
    render(<SequenceModule workspaceId="local" />)
    const chart = await openChart()
    const first = () => within(chart).getByRole('button', { name: /^编辑第 10 步转移 1 条件/ })
    fireEvent.keyDown(first(), { key: 'ArrowDown', altKey: true })
    expect(first().textContent).toBe('Start AND BottleIn AND NOT BottleOK')
  })
})
