// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MonitorPanel } from '../src/plc/monitor/MonitorPanel.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const HMI = 'a'.repeat(32)
const summary = {
  hmi_project: { id: HMI, name: '配送中心', platform: 'siemens', screen: '800×480' }, group_by: 'module', per_page: 26, capacity: 26, points: 30,
  skipped: [{ point: 'DI_X（重复）', workfile: 'line1.points.json', reason: '名称重复' }], skipped_count: 1, pages_replaced: 0,
  variables_added: 30, variables_updated: 0, notes: ['模拟量显示原始值'],
  pages: [{ id: 'iomon-index', name: 'IO总览', group: '总览', points: 0 }, { id: 'iomon-1', name: 'IO_1AP_SM1', group: '1AP SM1', points: 16, signals: { DI: 16 } },
    { id: 'iomon-2', name: 'IO_1AP_SM2', group: '1AP SM2', points: 14, signals: { DO: 14 } }],
}

function backend(draft: { proposalId: string } | null = null) {
  const calls: { url: string; method: string; body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: input, method, body })
    const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (input === '/api/hmi/projects') return reply([{ id: HMI, name: '配送中心', pages: 2, updated: 0, targetPlatform: 'siemens' }])
    if (input === '/api/hmi/plc/projects/0123456789ab/workfiles') {
      return reply({ workfiles: [{ filename: 'line1.points.json', points_count: 30 }, { filename: 'line2.points.json', points_count: 8 }] })
    }
    if (input.startsWith(`/api/hmi/projects/${HMI}/io-monitor?`)) return reply({ summary, project: { id: HMI } })
    if (input === `/api/hmi/projects/${HMI}/ai-edit` && method === 'GET') return reply({ mode: 'preview', draft })
    if (input === `/api/hmi/projects/${HMI}/ai-edit/draft`) return reply({ proposalId: 'new', baseRevision: 1, changes: [] })
    return reply({ detail: 'unexpected' })
  }))
  return calls
}

describe('IO monitor panel', () => {
  it('previews the pages and stages them as a draft of the HMI project', async () => {
    const calls = backend()
    const open = vi.fn()
    render(<MonitorPanel workspaceId="local" projectId="0123456789ab" onOpenHmi={open} />)
    const preview = await screen.findByLabelText('生成预览')
    expect(preview.textContent).toContain('2 页监控画面 + 1 页总览')
    expect(within(preview).getByText('IO_1AP_SM1')).toBeTruthy()
    expect(preview.textContent).toContain('1 个点未生成')
    const first = new URL(calls.find(c => c.url.includes('/io-monitor?'))!.url, 'http://x').searchParams
    expect(first.get('workfiles')).toBe('line1.points.json,line2.points.json')
    expect(first.get('signals')).toBe('DI,DO,AI,AO')

    fireEvent.click(screen.getByRole('checkbox', { name: /line2/ }))
    fireEvent.click(screen.getByRole('button', { name: '按信号' }))
    await waitFor(() => {
      const last = new URL(calls.filter(c => c.url.includes('/io-monitor?')).at(-1)!.url, 'http://x').searchParams
      expect([last.get('workfiles'), last.get('group_by')]).toEqual(['line1.points.json', 'signal'])
    })
    fireEvent.click(screen.getByRole('button', { name: '生成草案' }))
    expect((await screen.findByText(/已为“配送中心”生成草案/)).textContent).toContain('3 页、30 个点')
    expect(calls.find(c => c.method === 'PUT')!.body).toEqual({ project: { id: HMI }, proposalId: null })
    fireEvent.click(screen.getByRole('button', { name: '打开画面工程查看' }))
    expect(open).toHaveBeenCalledWith(HMI)
  })

  it('replaces a pending draft only with its proposal id', async () => {
    const calls = backend({ proposalId: 'old' })
    render(<MonitorPanel workspaceId="local" projectId="0123456789ab" />)
    expect(await screen.findByText('这个画面工程已有待审草案，生成会替换它。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '替换草案' }))
    await waitFor(() => expect(calls.some(c => c.method === 'PUT')).toBe(true))
    expect(calls.find(c => c.method === 'PUT')!.body.proposalId).toBe('old')
  })
})
