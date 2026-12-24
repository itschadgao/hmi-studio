// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { newProjects, OpenIndexDialog, parentFolder, registerProjects, useIndexRequests, type FolderIdentity, type FoundProject } from '../src/OpenIndex.tsx'
import type { ProjectRow } from '../src/projectCatalog.ts'

beforeAll(() => { Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value } }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const found = (kind: FoundProject['kind'], name: string, copyOf = ''): FoundProject => ({ kind, name, path: 'D:\\工厂\\' + name, id: '', copyOf })
const folder = (extra: Partial<FolderIdentity>): FolderIdentity => ({ kind: 'several', path: 'D:\\工厂', name: '工厂', id: '', copyOf: '',
  projects: [], partial: false, ...extra })
const listed = { id: 'a'.repeat(32), name: '已有', path: 'd:\\工厂\\已有', available: true } as ProjectRow
const show = (identity: FolderIdentity) => {
  const actions = { close: vi.fn(), addAll: vi.fn(), asCopy: vi.fn() }
  render(<OpenIndexDialog identity={identity} rows={[listed]} busy={false} {...actions} />)
  return actions
}

it('lists what a folder adds and leaves listed projects and copies out', () => {
  const identity = folder({ projects: [found('hmi', '新线'), found('hmi', '已有'), found('hmi', '备份', 'D:\\原件')] })
  expect(newProjects(identity, [listed]).add.map(item => item.name)).toEqual(['新线'])
  const actions = show(identity)
  expect(screen.getByText('另有 1 个项目已在列表中。')).toBeTruthy()
  expect(screen.getByText(/备份.*编号相同/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '添加 1 个项目' }))
  expect(actions.addAll).toHaveBeenCalledOnce()
})

it('only closes when every project in the folder is listed', () => {
  show(folder({ projects: [found('hmi', '已有')] }))
  expect(screen.getByText('1 个项目已在列表中。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /添加/ })).toBeNull()
})

it('offers a copied project as a new one', () => {
  const actions = show(folder({ kind: 'hmi', copyOf: 'D:\\原件' }))
  fireEvent.click(screen.getByRole('button', { name: '作为新项目打开' }))
  expect(actions.asCopy).toHaveBeenCalledOnce()
})

it('registers each kind through its own entry and continues after a failure', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = String(init.body)
    calls.push(url)
    if (body.includes('坏')) return Response.json({ detail: '无法读取' }, { status: 422 })
    return Response.json({})
  }))
  const result = await registerProjects(folder({ projects: [found('hmi', '坏'), found('support', '售后'), found('managed', '联合')] }), [])
  expect(calls).toEqual(['/api/hmi/workspaces/attach', '/api/hmi/project-tree/support/attach', '/api/hmi/management/call'])
  expect(result).toEqual(['坏：无法读取'])
})

it('names a single project once and says which projects left the folder', () => {
  show({ ...folder({ projects: [{ ...found('hmi', '新线'), path: 'D:\\工厂' }] }), missing: ['旧线'] })
  expect(screen.getByText('自动化项目')).toBeTruthy()
  expect(screen.getByRole('button', { name: '添加 1 个项目' })).toBeTruthy()
  expect(screen.getByText(/旧线.*不在这个文件夹里/)).toBeTruthy()
})

it('takes a double-clicked index from the local service only while the window is free', async () => {
  const fetch = vi.fn(async () => Response.json({ path: fetch.mock.calls.length === 1 ? 'D:\\工厂\\工厂.hmistudio' : '' }))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  const { rerender, unmount } = renderHook(({ disabled }) => useIndexRequests(disabled, open), { initialProps: { disabled: true } })
  expect(fetch).not.toHaveBeenCalled()
  rerender({ disabled: false })
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith('D:\\工厂\\工厂.hmistudio'))
  unmount()
  expect(parentFolder('D:\\工厂\\新线\\')).toBe('D:\\工厂')
})
