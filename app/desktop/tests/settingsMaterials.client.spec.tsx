// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProjectTools, { type MaterialCatalog } from '../pm-module/components/project-tools.js'
import { ProjectContext, type Management } from '../src/ProjectManagement.tsx'
import type { ProjectPage } from '../src/projectCatalog.ts'
import { SettingsPage } from '../src/settings.tsx'
import { Dialog } from '../src/ui-kit/index.tsx'
import type { SupportClient } from '../support/src/preferences.ts'

const fixture: MaterialCatalog = {
  files: [
    { path: 'preset/isolated.json', category: '预设', content: '{"fixture":"isolated"}' },
    { path: 'prompts/example.md', category: '提示词模板', content: '个人提示词旧版内容' },
  ],
  errors: [], stacks: [], stack_issues: [],
  updates: [{ path: 'prompts/example.md', default_content: '软件提示词新版内容' }],
}

const materialCalls = vi.fn()
const clipboard = vi.fn(async () => {})

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
  vi.stubGlobal('hmiDesktop', { getMcpConfig: async () => ({ command: 'isolated', args: [] }) })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/hmi/management/call') materialCalls(JSON.parse(String(init.body)))
    return Response.json({ value: null, state: 'trial', machineId: 'HMIS-TEST' })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  materialCalls.mockClear()
  clipboard.mockClear()
  Reflect.deleteProperty(navigator, 'clipboard')
  document.body.removeAttribute('data-studio-dark-theme')
})

function catalog(reload = vi.fn(async () => {})) {
  return { data: { projects: [], warnings: [], resources: fixture }, busy: false, reload } as unknown as Management
}

it('opens the full library within Settings and only invokes existing local folder actions', async () => {
  const hub = catalog()
  render(<ProjectContext.Provider value={hub}>
    <SettingsPage appearance="light" onAppearance={vi.fn()} />
  </ProjectContext.Provider>)
  const library = within(screen.getByRole('region', { name: '素材库' }))
  expect(library.queryByRole('tab', { name: /预设/ })).toBeNull()
  fireEvent.click(library.getByRole('button', { name: '打开素材库' }))
  await library.findByRole('tab', { name: /预设/ })
  fireEvent.click(library.getByRole('button', { name: /打开素材目录$/ }))
  await waitFor(() => expect(materialCalls).toHaveBeenCalledWith({ method: 'OpenResourcesFolder', args: [] }))
  fireEvent.click(library.getByRole('tab', { name: /提示词模板/ }))
  fireEvent.click(library.getByRole('button', { name: '查看' }))
  expect(library.getByText('个人提示词旧版内容')).toBeTruthy()
  fireEvent.click(library.getByRole('button', { name: '查看新版默认内容' }))
  expect(library.getByText('软件提示词新版内容')).toBeTruthy()
  fireEvent.click(library.getByRole('button', { name: /复制$/ }))
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith('软件提示词新版内容'))
  fireEvent.click(library.getByRole('button', { name: /定位文件$/ }))
  await waitFor(() => expect(materialCalls).toHaveBeenLastCalledWith({ method: 'LocateResource', args: ['prompts/example.md'] }))
  expect(materialCalls).toHaveBeenCalledTimes(2)
  fireEvent.click(library.getByRole('button', { name: /返回$/ }))
  expect(library.getByText('example.md')).toBeTruthy()
  fireEvent.click(library.getByRole('button', { name: '刷新素材库' }))
  await waitFor(() => expect(hub.reload).toHaveBeenCalledOnce())
  fireEvent.click(library.getByRole('button', { name: '收起素材库' }))
  expect(library.queryByRole('tab', { name: /提示词模板/ })).toBeNull()
})

it('keeps the library separate from the support project and return action', async () => {
  const back = vi.fn(), change = vi.fn()
  const client = { read: vi.fn(async () => ({ settings: { 'ui.zoom': '1.1' }, slots: [], recent: [] })), change } as unknown as SupportClient
  const hub = catalog()
  render(<ProjectContext.Provider value={hub}>
    <SettingsPage appearance="dark" onAppearance={vi.fn()} focus="resources" support={{
      id: 'support:isolated', name: '隔离技术支持项目', client, initialTab: 'general', busy: false, back,
    }} />
  </ProjectContext.Provider>)
  const library = within(screen.getByRole('region', { name: '素材库' }))
  fireEvent.click(await library.findByRole('button', { name: '查看' }))
  expect(library.getByText('{"fixture":"isolated"}')).toBeTruthy()
  fireEvent.click(library.getByRole('button', { name: /返回$/ }))
  const zoom = await screen.findByLabelText('技术支持界面缩放')
  fireEvent.change(zoom, { target: { value: '1.25' } })
  expect(change).toHaveBeenCalledWith('ui.zoom', '1.25')
  expect(materialCalls).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '返回技术支持' }))
  expect(back).toHaveBeenCalledOnce()
})

it('renders in the settings dialog and gates refresh while project operations are pending', async () => {
  const reload = vi.fn(async () => {})
  document.body.setAttribute('data-studio-dark-theme', '')
  const ui = render(<ProjectContext.Provider value={{ ...catalog(reload), busy: true }}>
    <Dialog open hideActions title="设置" onOpenChange={vi.fn()}>
      <SettingsPage appearance="dark" onAppearance={vi.fn()} focus="resources" />
    </Dialog>
  </ProjectContext.Provider>)
  const dialog = within(await screen.findByRole('dialog', { name: '设置' }))
  const library = within(dialog.getByRole('region', { name: '素材库' }))
  fireEvent.click(await library.findByRole('button', { name: '查看' }))
  expect(library.getByText('{"fixture":"isolated"}')).toBeTruthy()
  const refresh = library.getByRole('button', { name: '刷新素材库' }) as HTMLButtonElement
  expect(refresh.disabled).toBe(true)
  fireEvent.click(refresh)
  expect(reload).not.toHaveBeenCalled()
  await act(async () => ui.unmount())
})

it('leaves only the genuine creation and local folder actions in the PM project forms', () => {
  const resources = { ...fixture, presets: [{ id: 'isolated', name: '隔离模板', config: { components: ['docs_only'] } }] }
  const props = { data: { projects: [], warnings: [], resources }, path: '', workspaceName: '', counts: [null, null] as [null, null],
    refreshKey: 0, dark: false, accent: '', busy: false, setBusy: vi.fn(), draft: vi.fn(), reload: vi.fn(async () => {}),
    assignRegistered: vi.fn(async () => {}), publish: vi.fn(), navigate: vi.fn() }
  const ui = render(<ProjectTools {...props} page="templates" />)
  expect(screen.getAllByRole('button', { name: '下一步' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /新建项目|本地素材|登记已有|全部执行记录/ })).toBeNull()

  ui.rerender(<ProjectTools {...props} page="register" />)
  expect(screen.getAllByRole('button', { name: '选择已有项目文件夹' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /新建项目|本地素材|登记已有|全部执行记录/ })).toBeNull()

  for (const oldPage of ['records', 'executionRecords', 'resources']) {
    ui.rerender(<ProjectTools {...props} page={oldPage as ProjectPage} />)
    expect(screen.queryByRole('button')).toBeNull()
  }
  expect(materialCalls.mock.calls.map(([entry]) => entry.method)).toEqual(['GetTemplateOutline'])
})
