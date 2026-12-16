// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SoftwareUpdateCloseGuard, SoftwareUpdateNotice, SoftwareUpdateSettings, SoftwareUpdatesProvider } from '../src/softwareUpdates.tsx'
import { ApiError, hmiFetch } from '../src/workbench/api/hmiApi.ts'

vi.mock('../src/workbench/api/hmiApi.ts', { spy: true })
const fetchStatus = vi.mocked(hmiFetch)
const release = { version: '0.4.4', notes: '修复启动入口。', size: 2_000_000 }
const initial = {
  current: '0.4.3', repository: 'itschadgao/hmi-studio-releases', supported: true,
  configured: true, automatic: false, channel: 'test', phase: 'idle', lastCheck: null, message: '',
}
type State = typeof initial & { release?: typeof release & { cached?: boolean }; received?: number;
  installBlocked?: boolean; installing?: boolean; installedVersion?: string }

function mount(state: Partial<State>, hidden = true) {
  let latest: State = { ...initial, ...state }
  const setStatus = (next: Partial<State>) => { latest = { ...initial, ...next } }
  fetchStatus.mockImplementation(async <T,>(_path: string, method?: string) => {
    if (method === 'POST') throw new Error('测试未安排此写请求')
    return latest as T
  })
  let prepareClose: (() => void) | undefined
  const finishClose = vi.fn()
  const windowControl = vi.fn(async (action: string) => {
    if (action === 'close') prepareClose?.()
    return false
  })
  vi.stubGlobal('hmiDesktop', {
    onPrepareClose: (listener: () => void) => { prepareClose = listener; return () => { prepareClose = undefined } },
    finishClose, windowControl,
  })
  const closeWorkbench = vi.fn(() => finishClose(false))
  render(<SoftwareUpdatesProvider>
    <SoftwareUpdateNotice hidden={hidden} onOpen={vi.fn()} />
    <SoftwareUpdateSettings />
    <SoftwareUpdateCloseGuard onClose={closeWorkbench} />
  </SoftwareUpdatesProvider>)
  return { setStatus, prepareClose: () => prepareClose?.(), finishClose, windowControl, closeWorkbench }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('software updates during normal window close', () => {
  it('lets the user wait without canceling the download or leaving the workbench', async () => {
    const desktop = mount({ phase: 'downloading', release, received: 32 })
    await screen.findByRole('progressbar', { name: '更新下载进度' })
    act(desktop.prepareClose)
    const dialog = await screen.findByRole('dialog', { name: '更新正在下载' })
    fireEvent.click(within(dialog).getByRole('button', { name: '继续等待' }))
    expect(desktop.finishClose).toHaveBeenCalledWith(false)
    expect(desktop.closeWorkbench).not.toHaveBeenCalled()
    expect(fetchStatus.mock.calls.every(([, method]) => method === 'GET')).toBe(true)
  })

  it('keeps the window open when cancellation fails and invokes the existing close protection after a retry', async () => {
    const desktop = mount({ phase: 'downloading', release })
    await screen.findByText('正在下载并验证更新…')
    act(desktop.prepareClose)
    const dialog = await screen.findByRole('dialog', { name: '更新正在下载' })
    fetchStatus.mockRejectedValueOnce(new ApiError('暂时无法取消，请重试。', 422))
    fireEvent.click(within(dialog).getByRole('button', { name: '取消下载并退出' }))
    await within(dialog).findByText('暂时无法取消，请重试。')
    expect(desktop.closeWorkbench).not.toHaveBeenCalled()
    expect(desktop.finishClose).not.toHaveBeenCalled()
    fetchStatus.mockResolvedValueOnce({ ...initial, phase: 'available', release })
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: '取消下载并退出' })))
    expect(fetchStatus).toHaveBeenLastCalledWith('/updates', 'POST', { action: 'cancel' })
    expect(desktop.closeWorkbench).toHaveBeenCalledOnce()
    expect(desktop.finishClose.mock.calls).toEqual([[false]])
  })

  it('does not close while the download approval request is still in flight', async () => {
    const desktop = mount({ phase: 'available', release })
    const start = await screen.findByRole('button', { name: '下载并在退出后安装' })
    let acceptDownload!: (response: State) => void
    fetchStatus.mockImplementationOnce(() => new Promise(resolve => { acceptDownload = resolve }))
    fireEvent.click(start)
    act(desktop.prepareClose)
    const dialog = await screen.findByRole('dialog', { name: '更新正在下载' })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: '取消下载并退出' }).disabled).toBe(true)
    expect(desktop.closeWorkbench).not.toHaveBeenCalled()
    await act(async () => acceptDownload({ ...initial, phase: 'downloading', release }))
    fireEvent.click(within(dialog).getByRole('button', { name: '继续等待' }))
    expect(desktop.finishClose).toHaveBeenCalledWith(false)
  })

  it('rechecks the gateway before either ready close path and keeps the staged package when blocked', async () => {
    const desktop = mount({ phase: 'ready', release })
    const install = await screen.findByRole('button', { name: '立即退出并安装' })
    expect(screen.getByText('退出后将显示安装进度。请等更新完成，再从开始菜单打开 HMI Studio。')).toBeTruthy()
    desktop.setStatus({ phase: 'ready', release, installBlocked: true })
    fireEvent.click(install)
    expect(desktop.windowControl).toHaveBeenCalledWith('close')
    const blocked = await screen.findByRole('dialog', { name: '暂时无法退出并安装' })
    expect(within(blocked).getByText(/安装包已保留/)).toBeTruthy()
    expect(desktop.closeWorkbench).not.toHaveBeenCalled()
    fireEvent.click(within(blocked).getByRole('button', { name: '返回工作台' }))
    expect(desktop.finishClose).toHaveBeenCalledWith(false)
    expect(fetchStatus.mock.calls.every(([, method]) => method === 'GET')).toBe(true)

    desktop.setStatus({ phase: 'ready', release, installBlocked: false })
    await act(async () => desktop.prepareClose())
    expect(desktop.closeWorkbench).toHaveBeenCalledOnce()
    expect(desktop.finishClose.mock.calls).toEqual([[false], [false]])
  })

  it('shows a retry for a previously staged package and schedules it without closing the window', async () => {
    const previous = '上次更新未安装，当前版本仍可用。'
    const { windowControl, closeWorkbench } = mount({ phase: 'available', message: previous, release: { ...release, cached: true } })
    expect(await screen.findByText(previous)).toBeTruthy()
    const retry = screen.getByRole('button', { name: '重新安排安装' })
    fetchStatus.mockResolvedValueOnce({ ...initial, phase: 'ready', release })
    fireEvent.click(retry)
    expect(await screen.findByRole('button', { name: '立即退出并安装' })).toBeTruthy()
    expect(fetchStatus).toHaveBeenLastCalledWith('/updates', 'POST', { action: 'download' })
    expect(windowControl).not.toHaveBeenCalled()
    expect(closeWorkbench).not.toHaveBeenCalled()
  })

  it('shows an earlier failure on the project home and keeps update notices out of the editor', async () => {
    const message = '上次自动安装失败，当前版本仍可用。'
    mount({ phase: 'error', message }, false)
    await screen.findByRole('button', { name: '查看更新' })
    expect(screen.getAllByText(message)).toHaveLength(2)
    cleanup()

    mount({ phase: 'ready', release })
    await screen.findByRole('button', { name: '立即退出并安装' })
    expect(screen.queryByRole('button', { name: '查看更新' })).toBeNull()
  })

  it('polls during background installation with automatic checks off and directs the old window to the new version', async () => {
    vi.useFakeTimers()
    const installation = '正在安装 0.4.4。'
    const installed = '已安装 0.4.4，当前窗口仍是旧版，请从开始菜单打开新版。'
    const { setStatus } = mount({ installing: true, message: installation }, false)
    await act(async () => {})
    expect(screen.getAllByText(installation)).toHaveLength(2)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '检查更新' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '更新通道' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '自动检查更新' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    setStatus({ installedVersion: '0.4.4', message: installed })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(screen.getAllByText(installed)).toHaveLength(2)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '检查更新' }).disabled).toBe(false)
    expect(fetchStatus.mock.calls.every(([, method]) => method === 'GET')).toBe(true)
  })
})
