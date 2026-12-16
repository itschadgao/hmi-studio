// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DebugPackages } from '../src/plc/vsim/DebugPackages.tsx'
import { hmiFetch } from '../src/workbench/api/hmiApi.ts'

vi.mock('../src/workbench/api/hmiApi.ts', () => ({ hmiFetch: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const api = vi.mocked(hmiFetch)
const workspaceId = 'a'.repeat(32)
const scenario = { name: '送料', id: '0123456789ab', sequenceName: '工序', sequenceId: '0123456789ac', hasScene: true, updatedAt: '' }
const catalog = { project: '客户甲', linkId: 'b'.repeat(32), folder: 'hmi/调试包',
  assemblies: [], packages: [{ file: '调试-20261212-171717-0123456789ab.zip', size: 5678 }] }
const review = { review: 'e'.repeat(64), size: 7200, models: 0, files: 3, notes: [], reuse: 0,
  items: [{ kind: 'vsims', name: '送料', id: scenario.id, revision: '2026-12-12T09:00:00', report: 'stale', scene: true, sensors: 3 }] }

it('requires a linked customer workspace and never silently uses local data', () => {
  render(<DebugPackages workspaceId="local" items={[scenario]} locked={false} close={vi.fn()} restored={vi.fn()} />)
  expect(screen.getByText(/请先打开已关联/)).toBeTruthy()
  expect(api).not.toHaveBeenCalled()
})

it('exports only explicit selections after review, without including other customer data', async () => {
  api.mockResolvedValueOnce(catalog).mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ ...review, checksum: 'abc', file: 'bundle.zip', packedSize: 678 })
  render(<DebugPackages workspaceId={workspaceId} items={[scenario, { ...scenario, name: '客户乙', id: '111111111111' }]}
    locked={false} close={vi.fn()} restored={vi.fn()} />)
  const check = await screen.findByText('检查依赖')
  expect(check.closest('button')?.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: /送料/ }))
  fireEvent.click(check)
  expect(await screen.findByText(/报告已过期/)).toBeTruthy()
  expect(api).toHaveBeenLastCalledWith('/plc/debug-packages/export?workspaceId=' + workspaceId, 'POST',
    { linkId: catalog.linkId, vsimIds: [scenario.id], assemblyIds: [], review: undefined })
  fireEvent.click(screen.getByText('确认导出'))
  expect(await screen.findByText('调试包已导出')).toBeTruthy()
  expect(api.mock.calls[2]?.[2]).toMatchObject({ review: review.review })
  expect(screen.getByText('打开目录')).toBeTruthy()
})

it('checks conflicts first, then opens the new simulation id after import', async () => {
  const restored = vi.fn()
  api.mockResolvedValueOnce(catalog).mockResolvedValueOnce({ ...review, items: [{ ...review.items[0], copy: true }] })
    .mockResolvedValueOnce({ ...review, vsimIds: ['new'] })
  render(<DebugPackages workspaceId={workspaceId} items={[]} locked={false} close={vi.fn()} restored={restored} />)
  fireEvent.click(await screen.findByRole('radio'))
  fireEvent.click(screen.getByText('校验调试包'))
  expect(await screen.findByText('另存副本')).toBeTruthy()
  expect(restored).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('确认恢复'))
  fireEvent.click(await screen.findByText('打开恢复的仿真'))
  expect(restored).toHaveBeenCalledWith('new')
})
