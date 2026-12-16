// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IoChecksPanel } from '../src/plc/IoChecks.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const BASE = '/api/hmi/plc/projects/0123456789ab'
const point = (key: string, address: string, signal: string, name: string, description: string, extra: Record<string, unknown> = {}) => ({
  key, id: key, address, signal, name, description, spare: false, device: '', cabinet: '', module: '', method: signal + ' 方法',
  status: '', value: '', note: '', at: '', by: '', ...extra,
})
const progress = (pass: number, fail: number, open: number) => ({
  total: pass + fail + open, pass, fail, skip: 0, open, done: pass + fail, percent: Math.round((pass + fail) / (pass + fail + open) * 1000) / 10, spare: 1,
  by_signal: { DI: { total: 2, pass, fail: 0, skip: 0, open: 2 - pass }, AI: { total: 1, pass: 0, fail, skip: 0, open: 1 - fail } },
})

function backend(fail = false) {
  const calls: { url: string; method: string; body: any }[] = []
  const points = [
    point('I:0:0:X', '%I0.0', 'DI', 'Pmp1_Run', '1#泵运行', { cabinet: '1AP' }),
    point('I:0:1:X', '%I0.1', 'DI', 'Spare', '备用', { spare: true, cabinet: '1AP' }),
    point('I:0:2:X', '%I0.2', 'DI', 'Pmp1_Flt', '1#泵故障', { cabinet: '1AP' }),
    point('I:64::W', '%IW64', 'AI', 'Prs1', '出口压力', { cabinet: '2AP' }),
  ]
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (input === BASE + '/workfiles') return reply({ workfiles: [{ filename: 'line1.points.json', points_count: 4 }] })
    if (input.startsWith(BASE + '/checks?')) return reply({ workfile: 'line1.points.json', tester: '张工', progress: progress(0, 0, 3), points })
    if (input === BASE + '/checks' && method === 'POST') {
      if (fail) return reply({ detail: '授权不可用' }, 403)
      if (!body.records) return reply({ tester: body.tester })
      const changed = body.records.map((r: any) => ({ ...points.find(p => p.key === r.key)!, ...r, at: '2026-12-11T17:05:00+08:00', by: '张工' }))
      const pass = changed.filter((c: any) => c.status === 'pass').length, failed = changed.filter((c: any) => c.status === 'fail').length
      return reply({ workfile: body.workfile, progress: progress(pass, failed, 3 - pass - failed), points: changed })
    }
    if (input === BASE + '/checks/export') return reply({ file: 'C:\\x\\line1-IO打点记录.xlsx', folder: 'C:\\x' })
    return reply({ detail: 'unexpected ' + input }, 404)
  }))
  return calls
}
const rows = () => within(screen.getByRole('table', { name: '打点记录' })).getAllByRole('row').slice(1)

describe('IO check sheet', () => {
  it('records a result per point and updates the progress', async () => {
    const calls = backend()
    render(<IoChecksPanel workspaceId="local" projectId="0123456789ab" locked="" />)
    await screen.findByText('Pmp1_Run')
    expect(rows().map(r => r.cells[0]!.textContent)).toEqual(['%I0.0', '%I0.2', '%IW64']) // spare hidden
    expect(screen.getByText(/3 点 · 已完成 0/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('group', { name: '%I0.0 结果' })).getByRole('button', { name: '通过' }))
    await waitFor(() => expect(screen.getByText(/已完成 1（33.3%）/)).toBeTruthy())
    expect(calls.find(c => c.method === 'POST')!.body).toEqual({ workfile: 'line1.points.json', records: [{ key: 'I:0:0:X', status: 'pass' }] })
    expect(rows()[0]!.textContent).toContain('12-11 17:05')

    const value = screen.getByRole('textbox', { name: '%IW64 实测值' })
    fireEvent.change(value, { target: { value: '12 mA → 4.9 bar' } })
    fireEvent.blur(value)
    await waitFor(() => expect(calls.filter(c => c.method === 'POST')).toHaveLength(2))
    expect(calls.at(-1)!.body.records).toEqual([{ key: 'I:64::W', value: '12 mA → 4.9 bar' }])
  })

  it('filters, groups and shows spares on request', async () => {
    backend()
    render(<IoChecksPanel workspaceId="local" projectId="0123456789ab" locked="" />)
    await screen.findByText('Pmp1_Run')
    fireEvent.click(screen.getByRole('checkbox', { name: '显示备用点' }))
    expect(rows()).toHaveLength(4)
    fireEvent.click(within(screen.getByRole('group', { name: '信号' })).getByRole('button', { name: 'AI' }))
    expect(rows().map(r => r.cells[0]!.textContent)).toEqual(['%IW64'])
  })

  it('reverts a result the backend refuses and exports the record', async () => {
    backend(true)
    render(<IoChecksPanel workspaceId="local" projectId="0123456789ab" locked="" />)
    await screen.findByText('Pmp1_Run')
    const pass = within(screen.getByRole('group', { name: '%I0.0 结果' })).getByRole('button', { name: '通过' })
    fireEvent.click(pass)
    expect((await screen.findByRole('alert')).textContent).toContain('授权不可用')
    expect(pass.getAttribute('aria-pressed')).toBe('false')
    vi.unstubAllGlobals()
    backend()
    fireEvent.click(screen.getByRole('button', { name: /导出 Excel 记录/ }))
    expect((await screen.findByText(/已导出/)).textContent).toContain('line1-IO打点记录.xlsx')
    expect(screen.getByRole('button', { name: /打开文件夹/ })).toBeTruthy()
  })

  it('stays read-only without the licence', async () => {
    backend()
    render(<IoChecksPanel workspaceId="local" projectId="0123456789ab" locked="当前授权不含 IO 点表模块" />)
    await screen.findByText('Pmp1_Run')
    expect((within(screen.getByRole('group', { name: '%I0.0 结果' })).getByRole('button', { name: '通过' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /导出 Excel 记录/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})
