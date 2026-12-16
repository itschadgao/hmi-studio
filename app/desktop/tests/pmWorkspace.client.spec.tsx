// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PmRequest, PmSummary } from '../src/PmWorkspace.tsx'
import { hmiFetch } from '../src/workbench/api/hmiApi.ts'

vi.mock('../src/workbench/api/hmiApi.ts', () => ({ hmiFetch: vi.fn() }))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })
const req = { workspaceId: 'a'.repeat(32), token: 'b'.repeat(32), name: '输送线', path: '客户甲/hmi', remainingMs: 2000 }
const api = vi.mocked(hmiFetch)

it('pauses autosave during the request and never switches on timeout', async () => {
  vi.useFakeTimers()
  const pause = vi.fn(), accept = vi.fn()
  api.mockResolvedValueOnce(req).mockResolvedValue(null)
  render(<PmRequest disabled={false} pause={pause} fail={vi.fn()} accept={accept} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(screen.getByText('客户甲/hmi')).toBeTruthy()
  expect(pause).toHaveBeenLastCalledWith(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(2300) })
  expect(pause).toHaveBeenLastCalledWith(false)
  expect(accept).not.toHaveBeenCalled()
  expect(screen.queryByText('客户甲/hmi')).toBeNull()
})

it('does not switch when the kernel no longer recognises the link', async () => {
  api.mockResolvedValueOnce(req).mockRejectedValueOnce(new Error('关联已变化')).mockResolvedValue(null)
  const pause = vi.fn(), accept = vi.fn(), fail = vi.fn()
  render(<PmRequest disabled={false} pause={pause} fail={fail} accept={accept} />)
  fireEvent.click(await screen.findByText('打开工作区'))
  await act(async () => { await Promise.resolve() })
  expect(fail).toHaveBeenCalledWith('关联已变化')
  expect(accept).not.toHaveBeenCalled()
  expect(pause).toHaveBeenLastCalledWith(false)
})

it('sends only explicitly selected simulations with the confirmed workspace', async () => {
  api.mockResolvedValueOnce({ name: '输送线', linkId: req.token, plcs: [], screens: [{ name: '主屏', id: 'screen' }],
    simulations: [{ id: 'first', name: '客户甲' }, { id: 'second', name: '客户乙' }] }).mockResolvedValueOnce({ retest: 1 })
  render(<PmSummary workspace={{ name: 'hmi', id: req.workspaceId, path: req.path, available: true }} close={vi.fn()} />)
  fireEvent.click(await screen.findByRole('checkbox', { name: /客户甲/ }))
  fireEvent.click(screen.getByText('确认更新摘要'))
  expect(await screen.findByText(/1 份需复测/)).toBeTruthy()
  expect(api).toHaveBeenLastCalledWith('/pm/summary?workspaceId=' + req.workspaceId, 'POST',
    { linkId: req.token, vsimIds: ['first'], confirmed: true })
})
