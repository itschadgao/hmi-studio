// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import './ariaEnvironment.client.ts'
import { SettingsPage } from '../src/settings.tsx'
import { FileField, Select } from '../src/ui-kit/index.tsx'
import { ReleaseNotes } from '../src/releaseNotes.tsx'
import { version } from '../package.json'
import type { SupportClient } from '../support/src/preferences.ts'
import type { PackSlot } from '../support/src/types.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('settings page', () => {
  it('holds appearance, MCP access and licensing in one place', async () => {
    Object.defineProperty(window, 'hmiDesktop', {
      configurable: true,
      value: { getMcpConfig: () => Promise.resolve({ command: 'python.exe', args: ['mcp_stdio.py'] }) },
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      state: 'unlimited', valid: true, products: ['hmi', 'plc'],
      message: '画面组态、IO 点表及相关工程功能已开放，无需激活。',
    })))
    const onAppearance = vi.fn()
    render(<SettingsPage appearance="system" onAppearance={onAppearance} />)
    const options = screen.getByRole('radiogroup', { name: '外观' })
    expect(screen.getByRole('radio', { name: '跟随系统' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: '深色' }))
    expect(onAppearance).toHaveBeenCalledWith('dark')
    expect(options).toBeTruthy()
    expect(screen.getByRole('heading', { name: '资源包' })).toBeTruthy()
    expect(screen.getByText(/请在画面工坊桌面程序中加载资源包/)).toBeTruthy()
    expect(screen.queryByText('添加本地版本…')).toBeNull()
    for (const name of ['外观', '软件更新', '更新说明', 'MCP 接入', '软件授权']) expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy()
    await waitFor(() => expect((screen.getByLabelText('MCP 服务配置') as HTMLTextAreaElement).value).toContain('hmi-studio'))
    expect(await screen.findByText('无限期使用')).toBeTruthy()
    expect(screen.queryByText('离线激活')).toBeNull()
    expect(screen.queryByRole('button', { name: '复制机器码' })).toBeNull()
  })
  it('uses the current support project for preferences and recent packs on the same HMI settings page', async () => {
    Object.defineProperty(window, 'hmiDesktop', {
      configurable: true, value: { getMcpConfig: async () => ({ command: 'local', args: [] }), supportCall: vi.fn(async () => null) },
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'trial', machineId: 'HMIS-TEST' })))
    const back = vi.fn(), change = vi.fn(), choosePack = vi.fn(), removeRecent = vi.fn()
    const client = {
      change, choosePack, removeRecent,
      read: async () => ({
        settings: { 'ui.zoom': '1.1', 'ui.startup': 'toolbox' }, path: 'D:/demo.tskb',
        slots: [{ line: 'vfd', path: 'D:/demo.tskb', sha256: 'test', error: null,
          stats: { documents: 3, manuals: 2, fault_tables: 0, app_notes: 0, faqs: 1, case_documents: 0, cases: 0, fault_codes: 0, chunks: 225 },
          info: { title: '验证包', demo: true, pack_id: 'demo', pack_version: '2', format_version: 2,
            built_at: '2026-12-10', product_series: [] } }],
        recent: [{ title: '旧版本', path: 'D:/old.tskb', exists: true, pack_id: 'demo', pack_version: '1', opened_at: '2026-12-09' }],
        stats: null, week: { troubleshoot_count: 2, useful_rate: null, pending_confirm: 0 },
        info: { counts: { sessions: 3, projects: 1, rated: 1, records: 2, case_drafts: 0 }, userdb_path: 'D:/sample/userdata.db',
          userdb_bytes: 40960, userdb_schema_version: 2, version: 'test' },
      }),
    } as unknown as SupportClient
    render(<SettingsPage appearance="light" onAppearance={vi.fn()} focus="support"
      support={{ id: 'support:service', name: '服务中心', client, initialTab: 'general', busy: false, back }} />)
    const zoom = await screen.findByLabelText('技术支持界面缩放') as HTMLSelectElement
    expect(zoom.value).toBe('1.1')
    expect((screen.getByLabelText('打开项目时显示') as HTMLSelectElement).value).toBe('home')
    expect(screen.queryByRole('option', { name: /工具箱|命令面板/ })).toBeNull()
    fireEvent.change(zoom, { target: { value: '1.25' } })
    expect(change).toHaveBeenCalledWith('ui.zoom', '1.25')
    await waitFor(() => expect(zoom.disabled).toBe(false))
    expect(screen.getByText(/内容为虚构示例/)).toBeTruthy()
    expect(screen.getByText(/3 份资料.*2 份手册.*1 份常见问题.*225 段原文.*可查资料全文/)).toBeTruthy()
    fireEvent.click(screen.getByText('未分类的最近版本（1）'))
    const restore = screen.getByRole('button', { name: '恢复此版本 旧版本 v1' }) as HTMLButtonElement
    expect(restore.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('为 旧版本 v1 指定产品线'), { target: { value: 'vfd' } })
    fireEvent.click(restore)
    await waitFor(() => expect(choosePack).toHaveBeenCalledWith('vfd', expect.objectContaining({ path: 'D:/old.tskb', pack_id: 'demo', pack_version: '1' })))
    await waitFor(() => expect(restore.disabled).toBe(false))
    fireEvent.click(screen.getByText('从列表移除'))
    await waitFor(() => expect(removeRecent).toHaveBeenCalledWith('D:/old.tskb'))
    fireEvent.click(screen.getByText('数据与关于'))
    expect(screen.getByText('D:/sample/userdata.db')).toBeTruthy()
    expect(screen.getByText(/技术支持项目的 MCP 连接已关闭/)).toBeTruthy()
    fireEvent.click(screen.getByText('返回技术支持'))
    expect(back).toHaveBeenCalledOnce()
  })
  it('selects a registered project by identity and keeps the shared packs visible throughout', async () => {
    Object.defineProperty(window, 'hmiDesktop', {
      configurable: true, value: { getMcpConfig: async () => ({ command: 'local', args: [] }), supportCall: vi.fn(async () => null) },
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'trial', machineId: 'HMIS-TEST' })))
    const openProject = vi.fn()
    const projects = [
      { id: 'support:central', name: '服务中心', path: 'D:/central', available: true },
      { id: 'support:regional', name: '服务中心', path: 'D:/regional', available: true },
      { id: 'support:unavailable', name: '旧项目', path: 'D:/retired', available: false },
    ]
    const supportProjects = { projects, openProject, busy: false }
    const page = { appearance: 'system', onAppearance: vi.fn(), supportProjects } as const
    const client = {
      read: vi.fn(async () => ({ settings: {}, slots: [], recent: [] })),
      choosePack: vi.fn(),
    } as unknown as SupportClient
    const renderActive = () => <SettingsPage {...page} support={{
      id: 'support:regional', name: '服务中心', client, initialTab: 'pack', busy: false, back: vi.fn(),
    }} />
    const { rerender } = render(<SettingsPage {...page} />)
    const enter = screen.getByRole('button', { name: '进入项目设置' }) as HTMLButtonElement
    expect(enter.disabled).toBe(true)
    expect((screen.getByRole('option', { name: /旧项目.*不可用/ }) as HTMLOptionElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('技术支持项目'), { target: { value: 'support:regional' } })
    expect(openProject).not.toHaveBeenCalled()
    expect(screen.getByLabelText('技术支持项目').getAttribute('title')).toBe('D:/regional')
    expect(screen.getByRole('option', { name: '服务中心 · D:/regional' })).toBeTruthy()
    fireEvent.click(enter)
    expect(openProject).toHaveBeenCalledWith('support:regional')
    expect(client.read).not.toHaveBeenCalled()

    rerender(renderActive())
    const openPack = await screen.findByRole('button', { name: '变频器 添加本地版本…' })
    fireEvent.click(openPack)
    expect(client.choosePack).toHaveBeenCalledWith('vfd')
    await waitFor(() => expect((openPack as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('技术支持项目'), { target: { value: 'support:central' } })
    expect(screen.getByRole('button', { name: '变频器 添加本地版本…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '进入项目设置' }))
    expect(openProject).toHaveBeenLastCalledWith('support:central')
    expect(client.choosePack).toHaveBeenCalledOnce()
  })

  it('shows independent resource statuses and routes version and removal requests to the displayed product line', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'trial', machineId: 'HMIS-TEST' })))
    let slots: PackSlot[] = [
      { line: 'vfd', path: 'D:/vfd-2.tskb', sha256: 'vfd', error: null,
        info: { title: '英威腾变频器', demo: false, pack_id: 'invt-vfd', pack_version: '2.10', format_version: 3,
          built_at: '2026-12-15', product_series: ['GD350'] },
        stats: { documents: 3, manuals: 3, fault_tables: 0, app_notes: 0, faqs: 0, case_documents: 0, cases: 2, fault_codes: 5, chunks: 9 } },
      { line: 'servo', path: 'D:/unavailable.tskb', sha256: 'servo', error: '文件无法打开', info: null, stats: null },
    ]
    const choosePack = vi.fn(async () => {})
    const removePack = vi.fn(async (line: PackSlot['line']) => { slots = slots.filter(slot => slot.line !== line) })
    const client = {
      read: vi.fn(async () => ({ settings: {}, slots, recent: [
        { title: '变频器上一版', path: 'D:/vfd-1.tskb', exists: true, pack_id: 'invt-vfd', pack_version: '2.9', opened_at: '2026-12-10' },
        { title: '变频器新版', path: 'D:/vfd-3.tskb', exists: true, pack_id: 'invt-vfd', pack_version: '2.11', opened_at: '2026-12-16' },
        { title: '旧 GD 包', path: 'D:/gd.tskb', exists: true, pack_id: 'invt-gd', pack_version: '1', opened_at: '2026-12-10' },
        { title: 'PLC 上一版', path: 'D:/plc-1.tskb', exists: false, pack_id: 'invt-plc', pack_version: '1', opened_at: '2026-12-10' },
      ] })),
      choosePack, removePack,
    } as unknown as SupportClient

    render(<SettingsPage appearance="dark" onAppearance={vi.fn()} focus="support"
      support={{ id: 'support:three-packs', name: '工程服务', client, initialTab: 'pack', busy: false, back: vi.fn() }} />)
    const vfd = within(await screen.findByRole('region', { name: '变频器' }))
    const servo = within(screen.getByRole('region', { name: '伺服' }))
    const plc = within(screen.getByRole('region', { name: 'PLC' }))
    expect(vfd.getByText('在用')).toBeTruthy()
    expect(vfd.getByText('英威腾变频器 · v2.10')).toBeTruthy()
    expect(vfd.getByText('D:/vfd-2.tskb')).toBeTruthy()
    expect(vfd.getByText(/3 份手册.*5 条故障码.*9 段原文/)).toBeTruthy()
    expect(servo.getByText('失效')).toBeTruthy()
    expect(servo.getByText('文件无法打开')).toBeTruthy()
    expect(servo.getByText('D:/unavailable.tskb')).toBeTruthy()
    expect(plc.getByText('未加载')).toBeTruthy()
    const addPlc = plc.getByRole('button', { name: 'PLC 添加本地版本…' }) as HTMLButtonElement
    fireEvent.click(addPlc)
    expect(choosePack).toHaveBeenCalledWith('plc')
    await waitFor(() => expect(addPlc.disabled).toBe(false))

    fireEvent.click(vfd.getByLabelText('变频器 最近版本'))
    expect(vfd.getByText('较早版')).toBeTruthy()
    expect(vfd.getByText('较新版')).toBeTruthy()
    expect(vfd.getByRole('button', { name: '变频器 恢复此版本 旧 GD 包 v1' })).toBeTruthy()
    const match = vfd.getByRole('button', { name: '变频器 恢复此版本 变频器上一版 v2.9' }) as HTMLButtonElement
    fireEvent.click(match)
    expect(choosePack).toHaveBeenLastCalledWith('vfd', expect.objectContaining({ path: 'D:/vfd-1.tskb', pack_id: 'invt-vfd', pack_version: '2.9' }))
    await waitFor(() => expect(match.disabled).toBe(false))
    fireEvent.click(plc.getByLabelText('PLC 最近版本'))
    expect((plc.getByRole('button', { name: 'PLC 恢复此版本 PLC 上一版 v1' }) as HTMLButtonElement).disabled).toBe(true)

    const remove = servo.getByRole('button', { name: '伺服 移除登记' })
    fireEvent.click(remove)
    const confirm = within(await screen.findByRole('alertdialog', { name: '移除伺服资源包登记？' }))
    expect(confirm.getByText(/本地文件保留/)).toBeTruthy()
    fireEvent.click(confirm.getByRole('button', { name: '取消' }))
    expect(removePack).not.toHaveBeenCalled()
    fireEvent.click(remove)
    fireEvent.click(await screen.findByRole('button', { name: '确认移除登记' }))
    expect(removePack).toHaveBeenCalledExactlyOnceWith('servo')
    expect(await servo.findByText('未加载')).toBeTruthy()
    expect(vfd.getByText('在用')).toBeTruthy()
  })

  it('loads packs without any support project and releases the library on leaving', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'trial', machineId: 'HMIS-TEST' })))
    let slots: unknown[] = []
    const supportCall = vi.fn(async (_id: string, command: string, args?: Record<string, unknown>) => {
      if (command === 'pack_slots') return slots
      if (command === 'list_recent_packs') return []
      if (command === 'pick_pack') return 'D:/servo.tskb'
      if (command === 'install_pack') slots = [{ line: args!.line, path: args!.path, sha256: 'x', error: null, stats: null,
        info: { title: '英威腾伺服', demo: false, pack_id: 'invt-servo', pack_version: '1', format_version: 3, built_at: '2026-12-15', product_series: [] } }]
      return null
    })
    Object.defineProperty(window, 'hmiDesktop', {
      configurable: true, value: { getMcpConfig: async () => ({ command: 'local', args: [] }), supportCall },
    })
    const { unmount } = render(<SettingsPage appearance="system" onAppearance={vi.fn()} />)
    expect(screen.queryByRole('heading', { level: 2, name: '技术支持' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '伺服 添加本地版本…' }))
    expect(await screen.findByText('英威腾伺服 · v1')).toBeTruthy()
    expect(supportCall).toHaveBeenCalledWith('', 'install_pack', { line: 'servo', path: 'D:/servo.tskb' })
    expect(supportCall.mock.calls.every(([id]) => id === '')).toBe(true)
    unmount()
    await waitFor(() => expect(supportCall).toHaveBeenLastCalledWith('', 'close_project'))
  })

  it('ignores a delayed resource change after the settings binding switches projects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'trial', machineId: 'HMIS-TEST' })))
    let finish = () => {}
    const pending = new Promise<void>(resolve => { finish = resolve })
    const readFirst = vi.fn(async () => ({ settings: {}, slots: [], recent: [] }))
    const first = { read: readFirst, choosePack: vi.fn(() => pending) } as unknown as SupportClient
    const second = { read: vi.fn(async () => ({ settings: {}, slots: [{ line: 'plc', path: 'D:/project-b.tskb',
      info: null, sha256: 'test', stats: null, error: '文件无法打开' }], recent: [] })) } as unknown as SupportClient
    const page = (id: string, client: SupportClient) => <SettingsPage appearance="dark" onAppearance={vi.fn()} focus="support"
      support={{ id, name: '同名项目', client, initialTab: 'pack', busy: false, back: vi.fn() }} />
    const { rerender } = render(page('support:a', first))
    fireEvent.click(await screen.findByRole('button', { name: '变频器 添加本地版本…' }))
    rerender(page('support:b', second))
    expect(await screen.findByText('D:/project-b.tskb')).toBeTruthy()
    const reads = readFirst.mock.calls.length
    await act(async () => { finish(); await pending })
    expect(readFirst).toHaveBeenCalledTimes(reads)
    expect(screen.getByText('D:/project-b.tskb')).toBeTruthy()
  })
})

describe('release notes', () => {
  it('shows the current installer history offline without exposing internal planning notes', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    render(<ReleaseNotes />)
    const current = screen.getByText(version).closest('details')!
    expect(current.open).toBe(true)
    expect(current.querySelectorAll('li').length).toBeGreaterThan(0)
    expect(screen.getByText('当前版本').closest('details')).toBe(current)
    const previous = document.querySelectorAll('summary')[1]!
    expect(previous.closest('details')?.open).toBe(false)
    fireEvent.click(previous)
    expect(previous.closest('details')?.open).toBe(true)
    expect(document.body.textContent).not.toMatch(/未发布|docs\/design\//)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('shared select', () => {
  it('keeps the full selected label accessible, with a separate decorative arrow', () => {
    const long = '包装线伺服工位' + 'long_station_name_'.repeat(10)
    const options = [{ value: 'first', label: long }, { value: 'second', label: '短名称' }]
    const view = (value: string) => <Select label="选择工位" options={options} value={value} onChange={() => {}} />
    const { rerender } = render(view('first'))
    const control = screen.getByRole('button', { name: /选择工位/ })
    expect(control.querySelector('.hmi-select-value > span')?.getAttribute('title')).toBe(long)
    expect(control.querySelector('.hmi-select-arrow')?.getAttribute('aria-hidden')).toBe('true')
    rerender(view('second'))
    expect(control.querySelector('.hmi-select-value > span')?.getAttribute('title')).toBe('短名称')
  })
})

describe('file field', () => {
  it('shows a push button and the chosen file name instead of the native control', () => {
    const onSelect = vi.fn()
    render(<FileField label="导入授权文件" accept=".hmilic" onSelect={onSelect} />)
    expect(screen.getByText('未选择文件')).toBeTruthy()
    const file = new File(['token'], 'site.hmilic')
    fireEvent.change(screen.getByLabelText('导入授权文件'), { target: { files: [file] } })
    expect(onSelect).toHaveBeenCalledWith(file)
    expect(screen.getByText('site.hmilic')).toBeTruthy()
  })
})
