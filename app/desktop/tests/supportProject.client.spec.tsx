// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProjectSection } from '../src/ProjectSections.tsx'
import { SupportWorkbench } from '../src/SupportProject.tsx'
import { groupProjects, projectKey } from '../src/projectTree.ts'
import { supportRow, workspaceDirectory } from '../src/projectCatalog.ts'
import type { Management } from '../src/ProjectManagement.tsx'
import type { RegisterPlcLeave } from '../src/plc/navigation.tsx'

vi.mock('../pm-module/components/project-tools.js', () => ({ default: () => <p>常规模板向导</p> }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const group = { id: 'factory', path: 'E:/工厂', name: '工厂' }
const a = supportRow({ id: 'a'.repeat(32), path: 'E:/工厂/支持', name: '支持', available: true })
const b = supportRow({ id: 'b'.repeat(32), path: 'F:/支持', name: '支持', available: true })

it('keeps like-named support projects distinct from automation and PM workspaces', () => {
  expect(a.projectOnly).toBe(true)
  expect(workspaceDirectory(a)).toBe('')
  expect(projectKey(a)).toBe('support:' + a.supportId)
  expect(groupProjects({ groups: [group], assignments: {} }, [a, b]).map(g => g.projects)).toEqual([[b], [a]])
  expect(() => supportRow({ ...a, id: '../local' })).toThrow()
})

it('lets the user select the support category in the unified wizard and keeps the selected factory', async () => {
  const registerSupport = vi.fn()
  const hub = { row: a, tree: { selected: group, owner: group, groups: [group] }, data: { projects: [] },
    projectOnly: true, setBusy: vi.fn(), registerSupport } as unknown as Management
  render(<ProjectSection hub={hub} page="templates" counts={[null, null]} />)
  expect(await screen.findByText('常规模板向导')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '技术支持' }))
  expect(screen.queryByText('常规模板向导')).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: '技术支持项目名称' }), { target: { value: ' 售后服务 ' } })
  fireEvent.click(screen.getByRole('button', { name: '创建并打开' }))
  await waitFor(() => expect(registerSupport).toHaveBeenCalledWith({ parent: group.path, name: '售后服务' }))
})

it('binds commands to the current project, protects drafts and rejects stale documents', async () => {
  const supportCall = vi.fn(async () => null)
  vi.stubGlobal('hmiDesktop', { supportCall })
  const setDraft = vi.fn(), setBusy = vi.fn(), next = vi.fn()
  let leave: Parameters<RegisterPlcLeave>[0]
  const registerLeave: RegisterPlcLeave = request => { leave = request; return () => {} }
  const props = { setDraft, setBusy, registerLeave, openSettings: vi.fn(), bindClient: vi.fn() }
  const ui = render(<SupportWorkbench key={a.id} row={a} {...props} />)
  await waitFor(() => expect(window.hmiSupport).toBeTruthy())
  const first = window.hmiSupport!
  const frame = document.querySelector('iframe')!.contentWindow!
  const client = { resume: vi.fn() } as unknown as import('../support/src/preferences.ts').SupportClient
  act(() => { first.ready(frame, client); first.settings(frame, 'pack'); first.dirty(frame, true); leave(next) })
  expect(props.openSettings).toHaveBeenCalledWith('pack')
  expect(props.bindClient).toHaveBeenCalledWith(client)
  expect(setDraft).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect(next).not.toHaveBeenCalled()
  await first.invoke(frame, 'list_sessions', { projectId: 12 })
  expect(supportCall).toHaveBeenLastCalledWith(a.supportId, 'list_sessions', { projectId: 12 })
  expect(setBusy).toHaveBeenLastCalledWith(false)
  act(() => leave(next))
  fireEvent.click(screen.getByRole('button', { name: '放弃并离开' }))
  expect(next).toHaveBeenCalledOnce()
  ui.rerender(<SupportWorkbench key={b.id} row={b} {...props} />)
  await waitFor(() => expect(supportCall).toHaveBeenLastCalledWith(b.supportId, 'open_project'))
  expect(supportCall).toHaveBeenCalledWith(a.supportId, 'close_project')
  first.settings(frame, 'general')
  expect(props.openSettings).toHaveBeenCalledTimes(1)
  expect(props.bindClient).toHaveBeenLastCalledWith(undefined)
  first.dirty(frame, true)
  expect(setDraft).toHaveBeenLastCalledWith(false)
  await expect(first.invoke(frame, 'create_session')).rejects.toThrow('已切换')
  await expect(window.hmiSupport!.invoke(frame, 'list_sessions')).rejects.toThrow('已切换')
})

it('loads a new client when moving from a device to its own support project', async () => {
  const supportCall = vi.fn(async () => null)
  vi.stubGlobal('hmiDesktop', { supportCall })
  const props = { row: a, setDraft: vi.fn(), setBusy: vi.fn(), openSettings: vi.fn(), bindClient: vi.fn(),
    registerLeave: () => () => {} }
  const source = { workspaceId: 'line', workspaceName: '包装线', deviceId: 'feed', revision: '1',
    name: '进料', code: 'VFD-01', brand: '英威腾', model: 'GD350' }
  const ui = render(<SupportWorkbench {...props} device={{ source, action: 'history' }} />)
  await waitFor(() => expect(window.hmiSupport).toBeTruthy())
  const oldClient = window.hmiSupport!
  const previous = document.querySelector('iframe')!.contentWindow!
  expect(oldClient.device(previous)?.source.code).toBe('VFD-01')
  ui.rerender(<SupportWorkbench {...props} />)
  await waitFor(() => expect(window.hmiSupport).toBeTruthy())
  const active = document.querySelector('iframe')!.contentWindow!
  // A detached jsdom Window no longer has a readable location. Compare identity only.
  expect(active === previous).toBe(false)
  expect(window.hmiSupport!.device(active)).toBeNull()
  await expect(oldClient.invoke(previous, 'list_sessions')).rejects.toThrow('已切换')
  await expect(window.hmiSupport!.invoke(previous, 'list_sessions')).rejects.toThrow('已切换')
  await window.hmiSupport!.invoke(active, 'pack_slots')
  expect(supportCall).toHaveBeenLastCalledWith(a.supportId, 'pack_slots', undefined)
})
