// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SupportEvidence } from '../src/projectVariables/SupportEvidence.tsx'
import { newVariable, type Recording, type Variable } from '../src/projectVariables/model.ts'

const workspaceId = 'd'.repeat(32)
const t = 1_797_300_000_000
const request = { ...newVariable('运行请求', 'bool'), id: 'a'.repeat(12), source: 'simulation' } satisfies Variable
const feedback = { ...newVariable('频率反馈'), id: 'b'.repeat(12), source: 'simulation', unit: 'Hz' } satisfies Variable
const third = { ...newVariable('不选取的变量'), id: 'c'.repeat(12), source: 'manual' } satisfies Variable

function recording(): Recording {
  return {
    workspaceId, routes: { 'scope:a': request.id }, variables: [request, feedback, third],
    summary: { id: '1'.repeat(12), name: '演示片段', count: 4, startMs: t, endMs: t + 300 },
    frames: [0, 1, 2, 3].map(i => ({
      seq: i + 1, timeMs: t + i * 100,
      values: {
        [request.id]: { timeMs: t + i * 100, value: i >= 2, q: 'good' },
        [feedback.id]: { timeMs: t + i * 100 - 5, value: 0, q: 'good' },
        [third.id]: { timeMs: t + i * 100, value: 12345, q: 'good' },
      },
    })),
  }
}

function expose(data: Recording) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => Response.json(url.includes('/captures/') ? data :
    { workspaceId: data.workspaceId, captures: [data.summary] }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }))
const change = (text: string, value: string) => fireEvent.change(screen.getByLabelText(text), { target: { value } })
async function open(data: Recording) {
  const onChange = vi.fn()
  const view = render(<SupportEvidence workspaceId={data.workspaceId} onChange={onChange} />)
  click('附加变量片段')
  await screen.findByLabelText('已存片段')
  change('已存片段', data.summary.id)
  await screen.findByRole('group', { name: '片段信号' })
  return { onChange, view }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('technical support evidence from immutable variable captures', () => {
  it('requests only the saved capture by project and sends exactly the confirmed preview', async () => {
    const data = recording()
    const fetch = expose(data)
    const { onChange } = await open(data)
    const url = '/api/hmi/plc/project-variables'
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      url + '?workspaceId=' + workspaceId, url + '/captures/' + data.summary.id + '?workspaceId=' + workspaceId,
    ])
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
    fireEvent.click(screen.getByLabelText('运行请求'))
    fireEvent.click(screen.getByLabelText('频率反馈'))
    change('采样场景', '仿真')
    expect(onChange).not.toHaveBeenCalled()
    const preview = screen.getByLabelText('内部证据预览').textContent!
    for (const token of ['内部仿真', '采样场景 仿真', '强制状态 待核对', '+0 ms 关', '+200 ms 开', '0 Hz', '有效 4 帧', '点时间早 5 ms']) {
      expect(preview).toContain(token)
    }
    expect(preview).not.toMatch(/不选取的变量|12345|scope:a/)
    click('确认附加证据')
    expect(onChange).toHaveBeenCalledExactlyOnceWith(preview)
    change('起始时间', '2')
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(screen.getByLabelText('内部证据预览').textContent).not.toContain('关（有效）')
    click('确认附加证据')
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('共 2 帧')
    change('结束时间', '2')
    expect(onChange).toHaveBeenLastCalledWith('')
    click('确认附加证据')
    fireEvent.click(screen.getByLabelText('频率反馈'))
    expect(onChange).toHaveBeenLastCalledWith('')
    click('确认附加证据')
    change('强制状态', '含强制值')
    expect(onChange).toHaveBeenLastCalledWith('')
    click('确认附加证据')
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('含强制值')
    change('已存片段', '')
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(screen.queryByLabelText('内部证据预览')).toBeNull()
  })

  it('reports abnormal quality without borrowing invalid numbers, credentials, routes or private fields', async () => {
    const data = recording()
    const code = 'LS4-' + '5'.repeat(32)
    data.summary.name = '客户电话 13800001111'
    data.variables = [{
      ...feedback, name: '反馈 ' + code, unit: 'LS2-' + '6'.repeat(32),
      targets: [{ id: 'contact', label: '客户资料', stamp: 'P' }], source: 'replay',
      signal: { sourceId: 'private-name', key: 'private-key', unit: '', mode: 'demo', revision: 'private-version', type: 'real' },
    }]
    data.frames[1]!.values[feedback.id] = { timeMs: t, value: 12345, q: 'bad' }
    data.frames[2]!.values[feedback.id] = { timeMs: t, value: null, q: 'stale' }
    delete data.frames[3]!.values[feedback.id]
    expose(data)
    const { onChange } = await open(data)
    fireEvent.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('option', { name: '现场采集' }) as HTMLOptionElement).disabled).toBe(true)
    expect(document.body.textContent).not.toMatch(/客户电话|客户资料|1380000|LS4-|LS2-/)
    click('确认附加证据')
    const text = onChange.mock.calls[0]![0]
    expect(text).toMatch(/演示数据回放/)
    expect(text).toMatch(/有效 1 帧，坏值 1 帧，过期 1 帧，无数据 1 帧/)
    expect(text).not.toMatch(/LS4-|LS2-|客户|1380000|12345|private-|scope:|contact/)
  })

  it('keeps external acquisition, replay and simulation separate and revokes evidence across projects', async () => {
    const data = recording()
    data.workspaceId = 'local'
    data.variables[0] = { ...request, source: 'linkscope', signal: {
      key: 'key', sourceId: 'source', mode: 'live', revision: 'r1', type: 'bool', unit: '',
    } }
    data.loop = { periodMs: 100, vsimId: '', signals: [{ id: feedback.id, port: 'Feedback', direction: 'feedback' }] }
    const fetch = expose(data)
    const { view, onChange } = await open(data)
    expect(fetch.mock.calls[0]?.[0]).toContain('?workspaceId=local')
    fireEvent.click(screen.getByLabelText('运行请求'))
    fireEvent.click(screen.getByLabelText('频率反馈'))
    click('确认附加证据')
    const text = onChange.mock.calls[0]?.[0]
    expect(text).toContain('闭环仿真反馈')
    expect(text).toContain('LinkScope 采集配置')
    expect(text).toContain('采样场景 待核对')
    view.rerender(<SupportEvidence workspaceId={workspaceId} onChange={onChange} />)
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(screen.queryByLabelText('内部证据预览')).toBeNull()
  })

  it('ignores a late reply and refuses a mismatched revision', async () => {
    const data = recording()
    let finish!: (value: Response) => void
    const late = new Promise<Response>(resolve => { finish = resolve })
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ workspaceId, captures: [data.summary] }))
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce(Response.json({ ...data, summary: { ...data.summary, count: 2 } }))
    vi.stubGlobal('fetch', fetch)
    const onChange = vi.fn()
    render(<SupportEvidence workspaceId={workspaceId} onChange={onChange} />)
    click('附加变量片段')
    await screen.findByLabelText('已存片段')
    change('已存片段', data.summary.id)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    change('已存片段', '')
    await act(async () => { finish(Response.json(data)); await late })
    expect(screen.queryByRole('checkbox')).toBeNull()
    change('已存片段', data.summary.id)
    await screen.findByRole('alert')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('summarizes long clips within 4000 characters and keeps meaningful extremes', async () => {
    const data = recording()
    data.variables = Array.from({ length: 7 }, (_, i) => ({ ...feedback, id: String(i + 1).repeat(12), name: '反馈' + i }))
    data.frames = Array.from({ length: 4096 }, (_, i) => ({
      seq: i + 1, timeMs: t + 10 * i,
      values: Object.fromEntries(data.variables.map(v => [v.id, { timeMs: t + i * 10, q: 'good', value: i === 3999 ? 5000 : i }])),
    }))
    data.summary = { ...data.summary, count: 4096, endMs: data.frames.at(-1)!.timeMs }
    expose(data)
    const { onChange } = await open(data)
    for (const box of screen.getAllByRole('checkbox').slice(0, 6)) fireEvent.click(box)
    expect((screen.getByLabelText('反馈6') as HTMLInputElement).disabled).toBe(true)
    click('确认附加证据')
    expect(onChange.mock.calls[0]?.[0].length).toBeLessThanOrEqual(4000)
    expect(onChange.mock.calls[0]?.[0]).toContain('+39990 ms 5000 Hz')
    click('撤下证据')
    expect(onChange).toHaveBeenLastCalledWith('')
  })
})
