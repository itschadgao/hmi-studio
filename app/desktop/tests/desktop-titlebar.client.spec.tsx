// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-dom/client', { spy: true })

afterEach(() => {
  act(() => { vi.mocked(createRoot).mock.results[0]?.value?.unmount() })
  document.getElementById('app')?.remove()
  vi.unstubAllGlobals()
})

it('keeps the window controls, command palette shortcut and sidebar settings without a title bar menu', async () => {
  const app = document.createElement('div')
  app.id = 'app'
  document.body.append(app)
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/hmi/workspaces') {
      return Response.json([{ id: 'local', name: '本机工作区', path: '', available: true }])
    }
    if (url === '/api/hmi/project-tree') return Response.json({ groups: [], assignments: {} })
    if (url.endsWith('/projects')) return Response.json([])
    if (url === '/api/hmi/updates') return Response.json({ current: '0.4.4', supported: false })
    return Response.json({ detail: '未配置的测试接口' }, { status: 404 })
  })
  const windowControl = vi.fn(async () => false)
  vi.stubGlobal('hmiDesktop', {
    windowControl, onPrepareClose: () => () => {}, getMcpConfig: async () => ({ command: 'test', args: [] }),
  })
  await act(async () => { await import('../src/main.tsx') })
  await screen.findByTestId('hmi-workbench-root')

  expect(screen.queryByRole('button', { name: '授权状态' })).toBeNull()
  expect(screen.queryByRole('contentinfo')).toBeNull()
  const titlebar = app.querySelector<HTMLElement>('.desktop-header')!
  expect(within(titlebar).getAllByRole('button').map(button => button.getAttribute('aria-label')))
    .toEqual(['最小化', '最大化', '关闭'])
  fireEvent.mouseDown(titlebar, { button: 0, detail: 1 })
  expect(windowControl).toHaveBeenLastCalledWith('drag')
  fireEvent.click(within(titlebar).getByRole('button', { name: '最小化' }))
  expect(windowControl).toHaveBeenLastCalledWith('minimize')

  fireEvent.keyDown(window, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
  const palette = await screen.findByRole('dialog', { name: '搜索命令' })
  fireEvent.keyDown(palette, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: '设置', exact: true }))
  expect(await screen.findByRole('heading', { name: '软件更新' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '软件授权' })).toBeTruthy()
}, 20_000) // Loads the whole app, which can exceed the default 5 s when every spec runs in parallel.
