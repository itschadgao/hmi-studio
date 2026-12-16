// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import DeviceRegistry from '../src/DeviceRegistry.tsx'
import type { Management } from '../src/ProjectManagement.tsx'
import type { Data, Device } from '../src/deviceRegistry.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const wid = 'a'.repeat(32), otherWid = 'b'.repeat(32)
const sourceId = '1'.repeat(24), deviceId = '2'.repeat(12)
const hub = () => ({ refreshKey: 1, busy: false, setBusy: vi.fn(), setDraft: vi.fn(),
  openLinked: vi.fn(), openConnection: vi.fn() } as unknown as Management)
const source = {
  id: sourceId, kind: 'equipment', owner: 'controller', scope: '主控 / 点表', name: '提升电机', detail: 'Q0.1',
  stamp: 'new-source-stamp', issues: [], links: [], suggestion: { name: '提升电机', model: 'M100' },
}
const device: Device = {
  id: deviceId, code: 'M-01', name: '提升电机', category: '电机', brand: '品牌', model: 'M100',
  location: '一号工位', protocol: 'Modbus', network: '总线1', address: '2', notes: '', parameters: [],
  bindings: [{ id: sourceId, stamp: 'old-source-stamp', role: '控制对象', label: '主控 / 提升电机', kind: 'equipment', state: 'changed' }],
  issues: [], updatedAt: '2026-12-13T00:00:00',
}
const data = (workspaceId = wid, devices: Device[] = [device]): Data => ({
  workspaceId, revision: 'revision-1', kinds: { equipment: 'PLC 设备' }, objects: [source], devices, issues: [],
})
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))


it('reviews an engineering source before creating a device and saves its version', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ id: deviceId }) : Response.json(data(wid, [])))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '从工程添加' }))
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('radio', { name: /提升电机/ }))
  click('填写设备资料')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect((screen.getByLabelText(/设备名称/) as HTMLInputElement).value).toBe('提升电机')
  fireEvent.change(screen.getByLabelText(/设备编号/), { target: { value: 'M-01' } })
  fireEvent.change(screen.getByPlaceholderText('选择或输入类型'), { target: { value: '电机' } })
  click('创建设备')
  await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1))
  const [path, init] = fetch.mock.calls.find(([, call]) => call?.method === 'POST')!
  expect(path).toBe('/api/hmi/plc/device-registry?workspaceId=' + wid)
  expect(JSON.parse(String(init?.body))).toMatchObject({ action: 'save', id: '', revision: 'revision-1',
    device: { code: 'M-01', name: '提升电机', bindings: [{ id: sourceId, stamp: 'new-source-stamp' }] } })
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
})

it('keeps the old source version when editing unless the user reviews and confirms it', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ id: deviceId }) : Response.json(data()))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  fireEvent.change(screen.getByLabelText('品牌'), { target: { value: '更新品牌' } })
  click('保存修改')
  await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true))
  let posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(JSON.parse(String(posts[0]![1]?.body))).toMatchObject({ revision: 'revision-1', id: deviceId,
    device: { brand: '更新品牌', bindings: [{ id: sourceId, stamp: 'old-source-stamp' }] } })
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  fireEvent.click(screen.getByRole('tab', { name: '对象映射' }))
  expect(screen.getByText('来源有变更')).toBeTruthy()
  click('核对来源')
  expect(screen.getByText('原映射')).toBeTruthy()
  expect(screen.getByText('当前来源')).toBeTruthy()
  click('确认当前对象')
  click('保存修改')
  await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2))
  posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(JSON.parse(String(posts[1]![1]?.body)).device.bindings[0].stamp).toBe('new-source-stamp')
})

it('requires removal confirmation and reports stale revision errors without silently retrying', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ detail: '来源已变化，请刷新后重试' }, { status: 409 }) : Response.json(data()))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '移除设备' }))
  click('取消')
  expect(fetch).toHaveBeenCalledTimes(1)
  click('移除设备')
  click('确认移除')
  expect((await screen.findByRole('alert')).textContent).toContain('来源已变化')
  const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(JSON.parse(String(posts[0]![1]?.body))).toEqual({ action: 'remove', id: deviceId, revision: 'revision-1' })
})

it('discards the prior project editor when switching and never posts it into the new project', async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => Response.json(data(url.includes(otherWid) ? otherWid : wid,
    url.includes(otherWid) ? [] : [device])))
  vi.stubGlobal('fetch', fetch)
  const management = hub()
  const { rerender } = render(<DeviceRegistry hub={management} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  fireEvent.change(screen.getByLabelText(/设备名称/), { target: { value: '未保存草稿' } })
  rerender(<DeviceRegistry hub={management} workspaceId={otherWid} />)
  await screen.findByText('建立项目设备台账')
  expect(screen.queryByDisplayValue('未保存草稿')).toBeNull()
  expect(fetch.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true)
  expect(fetch.mock.calls.at(-1)?.[0]).toContain('workspaceId=' + otherWid)
})


it('blocks incomplete and duplicate device data before sending a request', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(data()))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '新建设备' }))
  click('创建设备')
  expect(screen.getByRole('alert').textContent).toContain('请输入设备编号')
  fireEvent.change(screen.getByLabelText(/设备编号/), { target: { value: ' m-01 ' } })
  fireEvent.change(screen.getByLabelText(/设备名称/), { target: { value: '另一台电机' } })
  fireEvent.change(screen.getByPlaceholderText('选择或输入类型'), { target: { value: '电机' } })
  click('创建设备')
  expect(screen.getByRole('alert').textContent).toContain('已使用此设备编号')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('leaves an edited draft open when the server rejects its revision', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ detail: '设备台账已变化，请刷新' }, { status: 409 }) : Response.json(data()))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  fireEvent.change(screen.getByLabelText('品牌'), { target: { value: '待保存' } })
  click('保存修改')
  expect((await screen.findByRole('alert')).textContent).toContain('设备台账已变化')
  expect((screen.getByLabelText('品牌') as HTMLInputElement).value).toBe('待保存')
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('rejects a response belonging to another project', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data(otherWid))))
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  expect((await screen.findByRole('alert')).textContent).toContain('项目已变化')
  expect(screen.queryByRole('button', { name: '编辑设备' })).toBeNull()
})



it('ignores a late response from the previous project', async () => {
  let resolveOld!: (response: Response) => void
  const fetch = vi.fn((url: string, _init?: RequestInit) => url.includes(otherWid)
    ? Promise.resolve(Response.json(data(otherWid, [])))
    : new Promise<Response>(resolve => { resolveOld = resolve }))
  vi.stubGlobal('fetch', fetch)
  const management = hub()
  const { rerender } = render(<DeviceRegistry hub={management} workspaceId={wid} />)
  rerender(<DeviceRegistry hub={management} workspaceId={otherWid} />)
  await screen.findByText('建立项目设备台账')
  await act(async () => { resolveOld(Response.json(data())) })
  expect(screen.queryByRole('button', { name: '编辑设备' })).toBeNull()
  expect(screen.getByText('建立项目设备台账')).toBeTruthy()
})

it('compares changed engineering parameters without replacing the registered value', async () => {
  const recorded = { name: '行程', value: '175', unit: 'mm' }
  const frame = data(wid, [{ ...device, parameters: [recorded] }])
  frame.objects[0]!.suggestion = { parameters: [{ ...recorded, value: '200' }] }
  const fetch = vi.fn(async (_: string, init?: RequestInit) => Response.json(init?.method === 'POST' ? { id: deviceId } : frame))
  vi.stubGlobal('fetch', fetch)
  render(<DeviceRegistry hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  fireEvent.click(screen.getByRole('tab', { name: '对象映射' }))
  click('核对来源')
  const table = screen.getByRole('table', { name: '来源参数对照' })
  expect(table.textContent).toContain('175 mm')
  expect(table.textContent).toContain('200 mm')
  click('确认当前对象')
  click('保存修改')
  await waitFor(() => expect(fetch.mock.calls.some(([, req]) => req?.method === 'POST')).toBe(true))
  const req = fetch.mock.calls.find(([, r]) => r?.method === 'POST')![1]!
  expect(JSON.parse(String(req.body)).device.parameters).toEqual([recorded])
})

it('pins the editor revision when the project list refreshes in the background', async () => {
  let revision = 'revision-1'
  const fetch = vi.fn(async (_: string, init?: RequestInit) => Response.json(init?.method === 'POST' ? { id: deviceId } : { ...data(), revision }))
  vi.stubGlobal('fetch', fetch)
  const management = hub()
  const { rerender } = render(<DeviceRegistry hub={management} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '编辑设备' }))
  expect(management.setDraft).toHaveBeenCalledWith(true)
  revision = 'revision-2'
  rerender(<DeviceRegistry hub={{ ...management, refreshKey: 2 }} workspaceId={wid} />)
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  click('保存修改')
  const req = fetch.mock.calls.find(([, r]) => r?.method === 'POST')![1]!
  expect(JSON.parse(String(req.body)).revision).toBe('revision-1')
})
