// @vitest-environment jsdom
import type { SupportClient } from '../src/preferences'
import { afterAll, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'

const element = (selector: string) => {
  const node = document.querySelector<HTMLElement>(selector)
  if (!node) throw new Error('Missing ' + selector)
  return node
}
const click = (selector: string) => fireEvent.click(element(selector))
const type = (selector: string, value: string) => fireEvent.input(element(selector), { target: { value } })

afterAll(() => {
  window.dispatchEvent(new Event('pagehide'))
  vi.unstubAllGlobals()
})

it('protects intake, unsent follow-ups and documents while keeping support MCP disconnected', { timeout: 15_000 }, async () => {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  // jsdom supplies the dialog element but does not implement modal opening.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')) }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const ready = vi.fn<(source: Window, client: SupportClient) => void>()
  const settings = vi.fn()
  let packVersion = ''
  let scope = 'all'
  const members = ['vfd', 'servo', 'plc'].map(line => ({
    line, pack_id: 'invt-' + line, pack_version: '1', product_series: [line], title: line, demo: false, sha256: 'sha-' + line,
  }))
  const current = () => ({
    members, filter: scope, demo: false, pack_version: 'digest', pack_id: 'multi-pack', title: '全部产品',
    product_series: members.filter(m => scope === 'all' || m.line === scope).map(m => m.line),
  })
  let dirty = false
  let ticket: { id: number; kind: string; title: string; project_id: null } | undefined
  const symptoms: string[] = []
  const exports: string[] = []
  const invoke = vi.fn(async (source: Window, command: string, args: { title: string; kind: string; req: { symptom: string }; id: number }) => {
    expect(source).toBe(window)
    switch (command) {
      case 'get_settings': return { 'ui.startup': 'toolbox' }
      case 'restore_recent_pack': packVersion = 'multi'; return current()
      case 'select_pack_line': scope = (args as unknown as { line: string }).line; return current()
      case 'remove_pack': packVersion = ''; return null
      case 'current_pack': return packVersion === 'multi' ? current() : packVersion ? {
        pack_id: 'test', pack_version: packVersion, title: '演示', demo: true, product_series: [],
      } : null
      case 'list_documents': case 'list_pack_cases': case 'list_fault_codes': return []
      case 'restore_last_pack': return { info: null }
      case 'list_projects': case 'list_recent_packs': return []
      case 'list_sessions': return ticket ? [ticket] : []
      case 'create_session': return ticket = { id: 1, title: args.title, kind: args.kind, project_id: null, updated_at: '2026-12-15', turn_count: 1 }
      case 'get_session': return { session: ticket, turns: [] }
      case 'session_troubleshoot': {
        const record_id = symptoms.push(args.req.symptom)
        return { turn: { kind: 'troubleshoot', seq: record_id, record_id } }
      }
      case 'get_record': return {
        id: args.id, pack_id: null, symptom: symptoms[args.id - 1], created_at: '2026-12-15',
        result_json: JSON.stringify({ no_material: true, materials: [], fault_codes: [], similar_cases: [] }),
      }
      case 'export_report': case 'export_ppt': exports.push(command); return 'test'
      default: return null
    }
  })
  vi.stubGlobal('hmiSupport', {
    invoke, ready, settings, dirty: (_: Window, state: boolean) => { dirty = state },
  })
  const app = document.createElement('div')
  app.id = 'app'
  document.body.append(app)
  await import('../src/main.ts')
  await waitFor(() => expect(ready).toHaveBeenCalledOnce())
  expect(document.querySelectorAll('[data-nav-view]')).toHaveLength(5)
  expect(document.querySelector('.side-nav, .cp-panel, [data-nav-view=toolbox]')).toBeNull()
  expect(element('[data-view=intake]').hidden).toBe(false)
  expect(app.textContent).not.toMatch(/命令面板|工程工具/)
  expect([...app.querySelectorAll('button')].some(button => /打开资源包|加载资源包|切换资源包/.test(button.textContent))).toBe(false)
  fireEvent.keyDown(window, { ctrlKey: true, key: 'k' })
  fireEvent.keyDown(window, { ctrlKey: true, key: 'o' })
  expect(document.querySelector('.cp-panel')).toBeNull()
  expect(settings).not.toHaveBeenCalled()
  click('.ticket-preset:nth-child(2)')
  expect(element('.record-head h2').textContent).toContain('调试目标')
  expect((element('.ticket-description') as HTMLTextAreaElement).value).toBe('')
  click('.ticket-intake button[type=submit]')
  expect(element('.ticket-error').textContent).toContain('请填写')
  type('.ticket-description', '演示工单')
  await waitFor(() => expect(dirty).toBe(true))
  click('[data-nav-view="library"]')
  expect(element('.nav-new-ticket').textContent).toBe('继续受理')
  click('.nav-new-ticket')
  expect(document.querySelector('.settings-overlay, .topbar, .menu-bar, .mcp-indicator')).toBeNull()
  const client = ready.mock.calls[0]![1]
  client.resume()
  expect(element('.support-scope').hidden).toBe(true)
  await client.choosePack('servo', { path: 'D:/sample.tskb', exists: true, opened_at: '2026-12-15', title: '样本', pack_id: 'invt-servo', pack_version: '2' })
  expect(invoke).toHaveBeenCalledWith(window, 'restore_recent_pack', { line: 'servo', packId: 'invt-servo', packVersion: '2', path: 'D:/sample.tskb' })
  expect(element('.support-scope').hidden).toBe(false)
  expect(element('.support-scope').textContent).toContain('全部产品（3）')
  type('.intake-lookup input', 'P00.00')
  fireEvent.change(element('.support-scope'), { target: { value: 'servo' } })
  await waitFor(() => expect(element('.ticket-fields').textContent).toContain('servo'))
  await waitFor(() => expect(element('.ticket-fields').textContent).not.toContain('vfd'))
  expect((element('.ticket-description') as HTMLTextAreaElement).value).toBe('演示工单')
  expect((element('.intake-lookup input') as HTMLInputElement).value).toBe('P00.00')
  expect(symptoms).toEqual([])
  await client.removePack('servo')
  expect(element('.support-scope').hidden).toBe(true)
  const draftTarget = client.toolTarget()
  expect(draftTarget?.append('量程换算')).toBe(true)
  expect((element('.ticket-description') as HTMLTextAreaElement).value).toContain('量程换算')
  type('.ticket-description', '演示工单')
  expect((element('.ticket-description') as HTMLTextAreaElement).value).toBe('演示工单')
  await waitFor(() => expect(element('.ticket-intake button[type=submit]').hasAttribute('disabled')).toBe(false))
  click('.ticket-intake button[type=submit]')
  await waitFor(() => expect(element('.turn-troubleshoot').textContent).toContain('无手册依据'))
  expect(dirty).toBe(false)
  expect(draftTarget?.append('stale')).toBe(false)
  await waitFor(() => expect(element('.ticket-row').textContent).toContain('演示工单'))
  type('.ticket-queue input', '不存在的标题')
  expect(element('.ticket-queue-list').textContent).toContain('没有匹配')
  type('.ticket-queue input', '#1')
  expect(element('.ticket-row').textContent).toContain('演示工单')
  expect(client.toolTarget()?.append('三相电机换算')).toBe(true)
  expect((element('.cmp-textarea') as HTMLTextAreaElement).value).toContain('三相电机换算')
  expect(symptoms).toEqual(['调试目标：演示工单\n发生阶段：待确认　出现规律：待确认'])
  expect(invoke.mock.calls.find(([,cmd]) => cmd === 'session_troubleshoot')?.[2]).toMatchObject({ searchSymptom: '演示工单' })
  type('.cmp-textarea', '演示追加')
  await waitFor(() => expect(dirty).toBe(true))
  click('.cmp-send')
  await waitFor(() => expect(dirty).toBe(false))
  expect(symptoms).toEqual(['调试目标：演示工单\n发生阶段：待确认　出现规律：待确认', '演示追加'])
  expect(element('.nav-new-ticket').hidden).toBe(false)
  const pick = (label: string) => fireEvent.click([...app.querySelectorAll('button')].find(node => node.querySelector('strong')?.textContent === label)!)
  click('[data-nav-view="docs"]')
  expect(element('.nav-new-ticket').hidden).toBe(true)
  await waitFor(() => expect(element('.docs-start-intro').textContent).toContain('#1'))
  for (const [name, field] of [['故障排查报告', 'title'], ['故障复盘 8D', 'ppt-title']]) {
    pick(name!)
    await waitFor(() => expect(element('.docs-editor-name').textContent).toBe(name))
    type('input[name="' + field + '"]', '演示文稿标题')
    expect(dirty).toBe(true)
    click('.studio-actions:not([hidden]) button.btn-primary')
    await waitFor(() => expect(dirty).toBe(false))
    click('.docs-back')
    expect(element('.docs-start').hidden).toBe(false)
  }
  expect(app.querySelectorAll('.docs-draft')).toHaveLength(2)
  expect(exports).toEqual(['export_report', 'export_ppt'])
  // Manually switching to a newer local pack with the same ID must invalidate the old index.
  for (packVersion of ['1', '2']) {
    click('[data-nav-view="library"]')
    await waitFor(() => expect(element('.kb-ov-ver').textContent).toBe('版本 ' + packVersion))
  }
  fireEvent.keyDown(window, { ctrlKey: true, key: ',' })
  expect(settings).toHaveBeenLastCalledWith(window, 'general')
  await client.change('ui.zoom', '1.1')
  expect(document.documentElement.style.zoom).toBe('1.1')
  expect(invoke.mock.calls.some(([, command]) => command.includes('mcp'))).toBe(false)
  click('[data-nav-view=project]')
  await waitFor(() => expect(element('.site-start').hidden).toBe(false))
  click('.site-start button')
  type('.project-dialog-input', '演示现场')
  await waitFor(() => expect(dirty).toBe(true))
  click('.project-dialog-header button')
  await waitFor(() => expect(dirty).toBe(false))
})
