// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { createVSimApi } from '../src/plc/vsim/vsimApi.ts'
import { listDesigns, modelUrl, storeModel } from '../src/plc/vsim/assembly/files.ts'
import { createSequenceApi } from '../src/plc/sequence/sequenceApi.ts'
import { createMotionApi } from '../src/plc/motion/motionApi.ts'
import { createSizingApi } from '../src/plc/sizing/sizingApi.ts'
import { createPidApi } from '../src/plc/pid/pidApi.ts'
import { createTimingApi } from '../src/plc/timing/timingApi.ts'
import { createCamApi } from '../src/plc/cam/camApi.ts'
import { presets } from '../src/plc/cam/engine.ts'
import { VSimCamPicker } from '../src/plc/vsim/VSimCamPicker.tsx'
import { ProjectParameters } from '../src/tools/ProjectParameters.tsx'
import { ImportLocal } from '../src/ProjectData.tsx'
import type { Management } from '../src/ProjectManagement.tsx'

const a = '1'.repeat(32), b = '2'.repeat(32), id = 'f'.repeat(12)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('pins editors, GLB data and delayed saves to their original project, including URLs with queries', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  const saved = createSequenceApi(a)
  const other = createVSimApi(b)
  await other.references(id)
  await other.report(id)
  await other.create({} as never, 'pick-place')
  await saved.save(id, {} as never)
  await listDesigns(a)
  await storeModel(a, new Blob(), '双缸')
  for (const create of [createMotionApi, createSizingApi, createTimingApi, createPidApi, createCamApi]) await create(a).list()
  await createCamApi(b).save(id, {} as never)
  const urls = fetch.mock.calls.map(([path]) => new URL(path, 'http://localhost'))
  expect(urls.map(url => url.searchParams.getAll('workspaceId'))).toEqual([[b], [b], [b], [a], [a], [a], [a], [a], [a], [a], [a], [b]])
  expect(urls[0]!.searchParams.get('sequenceId')).toBe(id)
  expect(urls[2]!.searchParams.get('sample')).toBe('pick-place')
  expect(urls[5]!.searchParams.get('exportName')).toBe('双缸')
  expect(other.sceneUrl(id, 'R')).toContain('?rev=R&workspaceId=' + b)
  expect(modelUrl('custom', id, a)).toContain('?workspaceId=' + a)
  expect(createVSimApi('local').sceneUrl(id)).not.toContain('workspaceId')
})

it('uses the saved cam snapshot when its source is absent from the simulation project', async () => {
  const projectCam = 'a'.repeat(12)
  const profile = { ...presets[0]!.profile, name: '旧版凸轮' }
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, 'http://localhost')
    if (url.pathname.endsWith('/cams')) return Response.json({ cams: [{ id: projectCam, name: '项目凸轮', unit: 'mm' }] })
    if (url.pathname.endsWith('/' + projectCam)) return Response.json({ ...profile, id: projectCam, name: '项目凸轮' })
    return Response.json({ detail: '凸轮曲线不存在' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  const change = vi.fn()
  render(<VSimCamPicker workspaceId={a} snapshot={{ id, name: profile.name, profile }} change={change} disabled={false} />)
  await screen.findByText('当前项目无此曲线 · 使用已保存快照')
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /凸轮曲线/ }))
  fireEvent.click(await screen.findByRole('option', { name: '项目凸轮' }))
  await waitFor(() => expect(change).toHaveBeenCalledWith(expect.objectContaining({ id: projectCam, name: '项目凸轮' })))
  expect(fetch.mock.calls.every(([path]) => new URL(path, 'http://localhost').searchParams.get('workspaceId') === a)).toBe(true)
})

it('only stores motion inputs on request and discards the previous project revision on switch', async () => {
  const restore = vi.fn()
  const saved = { fields: { x: '19' }, rows: [], revision: 'r1' }
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    Response.json(url.endsWith(a) ? saved : init?.method === 'POST' ? saved : null))
  vi.stubGlobal('fetch', fetch)
  const form = (wid: string) => <WorkbenchContext module="plc-motion" workspaceId={wid}>
    <ProjectParameters kind="path" fields={{ x: '26' }} restore={restore} />
  </WorkbenchContext>
  const { rerender } = render(form(a))
  const load = screen.getByRole('button', { name: '载入项目参数' }) as HTMLButtonElement
  const save = screen.getByRole('button', { name: '保存项目参数' }) as HTMLButtonElement
  await waitFor(() => expect(load.disabled).toBe(false))
  fireEvent.click(load)
  await waitFor(() => expect(restore).toHaveBeenCalledWith(saved))
  rerender(form(b))
  await waitFor(() => expect(save.disabled).toBe(false))
  expect(load.disabled).toBe(true)
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  fireEvent.click(save)
  await screen.findByText('项目参数已保存')
  const [url, init] = fetch.mock.calls.find(([, req]) => req?.method === 'POST')!
  expect(url).toContain('workspaceId=' + b)
  expect(JSON.parse(String(init?.body))).toEqual({ fields: { x: '26' }, rows: [], revision: null })
})

it('preselects known legacy simulations, checks the dependencies and requires the reviewed selection', async () => {
  const items = [{ kind: 'vsims', id, name: '包装线' }, { kind: 'motions', id, name: '另一份规划' }]
  const fetch = vi.fn(async (_path: string, init?: RequestInit) => Response.json(init?.method === 'POST'
    ? { items: [{ ...items[0], copy: true }], notes: [], review: 'token', files: 3, size: 812 } : { items }))
  vi.stubGlobal('fetch', fetch)
  const inventory = { pending: [id], refresh: vi.fn() }
  const hub = { inventory, setBusy: vi.fn() } as unknown as Management
  const close = vi.fn()
  render(<ImportLocal hub={hub} row={{ id: a, path: 'P:/试验', name: '包装机', available: true }} close={close} />)
  fireEvent.click(await screen.findByRole('button', { name: '检查依赖' }))
  const confirm = await screen.findByRole('button', { name: '确认导入' })
  expect(close).not.toHaveBeenCalled()
  expect(screen.getByText(/另存副本/)).toBeTruthy()
  fireEvent.click(confirm)
  await waitFor(() => expect(inventory.refresh).toHaveBeenCalled())
  expect(close).toHaveBeenCalled()
  const selected = [{ kind: 'vsims', id }]
  expect(fetch.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body))))
    .toEqual([{ selected }, { selected, review: 'token' }])
})
