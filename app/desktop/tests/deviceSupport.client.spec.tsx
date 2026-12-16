// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DeviceSupport, reportSummary } from '../src/DeviceSupport.tsx'
import { deviceArgs, deviceSource, verifySource } from '../src/deviceSupport.ts'
import type { Management } from '../src/ProjectManagement.tsx'
import type { Data, Device } from '../src/deviceRegistry.ts'
import type { StoredReport, VSimSummary } from '../src/plc/vsim/vsimApi.ts'

const workspaceId = 'a'.repeat(32)
const target = 'b'.repeat(32)
const project = { id: 'support:' + target, name: '华东售后', available: true, supportId: target, path: 'H:/服务' }
const row = { id: workspaceId, name: '包装线 A', available: true, path: 'H:/线' }
const device = { id: '1'.repeat(12), name: '进料输送', code: 'VFD-01', brand: '英威腾', model: 'GD350',
  address: 'omitted-address', notes: 'omitted-notes' } as Device
const data = { workspaceId, revision: 'c'.repeat(24), devices: [device] } as Data
const source = deviceSource(data, row, device, '内部仿真样例')
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('links an engineering workspace explicitly and opens the selected device without switching the runtime', async () => {
  const setDeviceVisit = vi.fn()
  const hub = { rows: [row, project], row, setBusy: vi.fn(), setDeviceVisit } as unknown as Management
  let supportId = ''
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (url.includes('device-registry')) return Response.json(data)
    expect(url).toBe('/api/hmi/project-tree/support/workspace/' + workspaceId)
    if (options.method === 'POST') {
      expect(JSON.parse(options.body as string)).toEqual({ workspaceId, supportId: target, previous: '' })
      supportId = target
    }
    return Response.json({ workspaceId, supportId })
  }))
  render(<DeviceSupport hub={hub} data={data} device={device} busy={false} />)
  const choices = screen.getByLabelText('关联技术支持项目') as HTMLSelectElement
  await waitFor(() => expect(choices.disabled).toBe(false))
  expect(screen.queryByText('查手册')).toBeNull()
  fireEvent.change(choices, { target: { value: target } })
  fireEvent.click(screen.getByText('关联本工程'))
  fireEvent.click(await screen.findByText('关联历史'))
  await waitFor(() => expect(setDeviceVisit).toHaveBeenCalledWith({
    project, route: { action: 'history', source: deviceSource(data, row, device, '') },
  }))
})

it('rejects a changed link, registry or source and never forwards client-supplied device metadata', async () => {
  let linked = target
  let snapshot = data
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.includes('device-registry') ? snapshot : { workspaceId, supportId: linked })))
  await verifySource(source, target)
  linked = 'd'.repeat(32)
  await expect(verifySource(source, target)).rejects.toThrow('关联已变化')
  linked = target
  snapshot = { ...data, revision: 'f'.repeat(24) }
  await expect(verifySource(source, target)).rejects.toThrow('台账已变化')
  const route = { source, action: 'new' as const }
  expect(() => deviceArgs(route, { source: { ...source, deviceId: '2'.repeat(12) } })).toThrow()
  expect(() => deviceArgs(route, { source: { ...source, evidence: '替换片段' } })).toThrow()
  expect(() => deviceSource(data, row, device, 'X'.repeat(4001))).toThrow()
  const payload = deviceArgs(route, { source: { ...source, name: '替换名称', reference: '出处' } })
  expect(payload.source).toEqual({ ...source, reference: '出处' })
  expect(JSON.stringify(payload)).not.toContain('omitted-')
})

it('accepts bounded virtual report counts but refuses a different configuration and omits free text', () => {
  const item = { id: 'e'.repeat(12), sequenceId: '1', updatedAt: 'new' } as VSimSummary
  const report = { sequenceId: '1', configUpdatedAt: 'new', savedAt: '2026-12-15T12:00:00+08:00',
    baseline: { outcome: 'passed' }, scenarios: [{ name: '客户名称', passed: false }] } as StoredReport
  const summary = reportSummary(item, report)
  expect(summary).toContain('未通过 1 个')
  expect(summary).not.toContain('客户名称')
  expect(() => reportSummary(item, { ...report, configUpdatedAt: 'old' })).toThrow()
})

