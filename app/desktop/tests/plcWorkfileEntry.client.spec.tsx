// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { CamModule } from '../src/plc/cam/CamModule.tsx'
import { presets } from '../src/plc/cam/engine.ts'
import { MotionModule } from '../src/plc/motion/MotionModule.tsx'
import { templates as motionTemplates } from '../src/plc/motion/engine.ts'
import { PidModule } from '../src/plc/pid/PidModule.tsx'
import { templates as pidTemplates } from '../src/plc/pid/engine.ts'
import { SequenceModule } from '../src/plc/sequence/SequenceModule.tsx'
import { templates as sequenceTemplates } from '../src/plc/sequence/engine.ts'
import { TimingModule } from '../src/plc/timing/TimingModule.tsx'
import { templates as timingTemplates } from '../src/plc/timing/engine.ts'
import type { PlcWorkfileEntry } from '../src/plc/usePlcWorkfiles.ts'

const workspaceId = '11111111111111111111111111111111'
const firstId = 'a1a1a1a1a1a1', secondId = 'b2b2b2b2b2b2', newId = 'c3c3c3c3c3c3'
const firstName = '已有第一文件', secondName = '已有第二文件', newName = '由向导新建文件'
const editors = [
  { module: 'plc-pid', path: 'pid-loops', key: 'loops', nav: '回路列表', dialog: '新建 PID 回路',
    create: '新建回路', remove: '删除回路', template: pidTemplates[0]!.loop,
    metrics: { kind: 'fopdt', kp: 1 }, editor: (props: PlcWorkfileEntry) => <PidModule {...props} /> },
  { module: 'plc-timing', path: 'timings', key: 'timings', nav: '时序图列表', dialog: '新建时序图',
    create: '新建时序图', remove: '删除时序图', template: timingTemplates[0]!.chart,
    metrics: { cycle: 400, actions: 1 }, editor: (props: PlcWorkfileEntry) => <TimingModule {...props} /> },
  { module: 'plc-sequence', path: 'sequences', key: 'sequences', nav: '', dialog: '新建逻辑',
    create: '新建逻辑', remove: '删除逻辑', template: sequenceTemplates[0]!.seq,
    metrics: { steps: 1, variables: 0, errors: 0 }, editor: (props: PlcWorkfileEntry) => <SequenceModule workspaceId={workspaceId} {...props} /> },
  { module: 'plc-cam', path: 'cams', key: 'cams', nav: '凸轮列表', dialog: '新建凸轮',
    create: '新建凸轮', remove: '删除凸轮', template: presets[0]!.profile,
    metrics: { segments: 5, rpm: 60 }, editor: (props: PlcWorkfileEntry) => <CamModule {...props} /> },
  { module: 'plc-motion', path: 'motions', key: 'motions', nav: '规划列表', dialog: '新建运动规划',
    create: '新建规划', remove: '删除规划', template: motionTemplates[0]!.motion,
    metrics: { mode: 'sync', axes: 1, time: 0.75 }, editor: (props: PlcWorkfileEntry) => <MotionModule {...props} /> },
] as const

type Editor = typeof editors[number]
type StoredWorkfile = { id: string; name: string; updated_at: string } & Record<string, unknown>
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function backend(entry: Editor, licence = Promise.resolve(reply({ valid: true, products: ['hmi', 'plc'] }))) {
  const { path, key, template, metrics } = entry
  const files = new Map<string, StoredWorkfile>()
  const updated_at = '2026-12-15T10:45:00'
  files.set(firstId, { ...structuredClone(template), id: firstId, name: firstName, updated_at })
  files.set(secondId, { ...structuredClone(template), id: secondId, name: secondName, updated_at })
  const calls: { method: string; pathname: string; project: string | null }[] = []
  const collection = '/api/hmi/plc/' + path
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(input, 'http://localhost')
    const method = init.method ?? 'GET'
    if (pathname === '/api/hmi/license/status') return licence
    if (pathname === '/api/hmi/plc/vsims') return reply({ vsims: [] })
    if (pathname === '/api/hmi/plc/projects') return reply({ projects: [] })
    if (!pathname.startsWith(collection)) return reply({})
    calls.push({ method, pathname, project: searchParams.get('workspaceId') })
    if (pathname.endsWith('/exports')) return reply({ file: '导出文件', folder: '导出目录' })
    if (pathname.endsWith('/exports/reveal')) return reply({})
    const id = pathname.slice(collection.length + 1) || (method === 'POST' ? newId : '')
    if (!id) return reply({ [key]: [...files.values()].map(file => ({ ...file, ...metrics })) })
    if (method === 'POST') {
      const saved = { ...JSON.parse(String(init.body)), id, updated_at } as StoredWorkfile
      files.set(id, saved)
      return reply(saved)
    }
    if (method === 'DELETE') { files.delete(id); return reply({ deleted: id }) }
    return files.has(id) ? reply(files.get(id)) : reply({ error: '文件已删除' }, 404)
  }))
  return { calls, collection, files }
}

function inProject(entry: Editor, props: PlcWorkfileEntry) {
  return <WorkbenchContext module={entry.module} workspaceId={workspaceId}>{entry.editor(props)}</WorkbenchContext>
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe.each(editors)('$module 工程文件入口', entry => {
  it('直接读取指定文件，编辑器选中项变化只回报一次', async () => {
    const { calls, collection } = backend(entry)
    const onActive = vi.fn()
    const inventory = vi.fn()
    const rendered = render(inProject(entry, { initialId: secondId, onActive, onInventoryChange: inventory }))
    await screen.findByRole('heading', { name: secondName })
    expect(calls.filter(call => call.pathname === `${collection}/${firstId}`)).toHaveLength(0)
    expect(onActive.mock.calls).toEqual([[secondId]])

    const select = vi.fn()
    rendered.rerender(inProject(entry, { initialId: secondId, onActive: select, onInventoryChange: vi.fn() }))
    expect(select).not.toHaveBeenCalled()
    // The project tree lists the logic, so its page has no list of its own.
    if (entry.nav) {
      const nav = screen.getByRole('navigation', { name: entry.nav })
      fireEvent.click(within(nav).getByRole('button', { name: new RegExp(firstName) }))
      await screen.findByRole('heading', { name: firstName })
      expect(select.mock.calls).toEqual([[firstId]])
    } else expect(screen.queryByRole('navigation')).toBeNull()
    expect(inventory).not.toHaveBeenCalled()
    expect(calls.every(call => call.project === workspaceId)).toBe(true)
  })

  it('进入向导无需打开旧文件，取消不重开，创建和删除回报给项目树', async () => {
    const { calls, collection, files } = backend(entry)
    const onActive = vi.fn()
    const onInventoryChange = vi.fn()
    const props = { initialCreate: true, onActive, onInventoryChange }
    const rendered = render(inProject(entry, props))
    const first = await screen.findByRole('dialog', { name: entry.dialog })
    fireEvent.click(within(first).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    rendered.rerender(inProject(entry, props))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls.every(call => call.pathname === collection && call.method === 'GET')).toBe(true)
    expect(onActive.mock.calls).toEqual([['']])

    fireEvent.click(screen.getByRole('button', { name: entry.create, exact: true }))
    const create = await screen.findByRole('dialog', { name: entry.dialog })
    fireEvent.change(within(create).getByRole('textbox', { name: '名称' }), { target: { value: newName } })
    fireEvent.click(within(create).getByRole('button', { name: '创建' }))
    await screen.findByRole('heading', { name: newName })
    expect(files.get(newId)?.name).toBe(newName)
    expect(onActive.mock.calls).toEqual([[''], [newId]])
    expect(onInventoryChange).toHaveBeenCalledTimes(1)

    fireEvent.click(await screen.findByRole('button', { name: entry.remove, exact: true }))
    const remove = await screen.findByRole('dialog', { name: `删除“${newName}”？` })
    const confirm = within(remove).getByRole('button', { name: '删除', exact: true }) as HTMLButtonElement
    await waitFor(() => expect(confirm.disabled).toBe(false))
    fireEvent.click(confirm)
    await screen.findByRole('heading', { name: firstName })
    expect(onActive.mock.calls).toEqual([[''], [newId], [firstId]])
    expect(onInventoryChange).toHaveBeenCalledTimes(2)
    expect(files.has(newId)).toBe(false)
    expect(calls.every(call => call.project === workspaceId)).toBe(true)
  })
})

it('授权检查完成前以及受限时不打开向导，仍可显式打开旧文件', async () => {
  const cam = editors[3]
  const licence = Promise.withResolvers<Response>()
  const { calls } = backend(cam, licence.promise)
  render(inProject(cam, { initialCreate: true }))
  const nav = await screen.findByRole('navigation', { name: cam.nav })
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => licence.resolve(reply({ valid: true, products: ['hmi'] })))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect((screen.getByRole('button', { name: cam.create }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(within(nav).getByRole('button', { name: new RegExp(secondName) }))
  await screen.findByRole('heading', { name: secondName })
  expect(calls.every(call => call.method === 'GET')).toBe(true)
})

it('凸轮仅在保存新名称后刷新项目树，导出也使用当前工程', async () => {
  const cam = editors[3]
  const { calls, collection, files } = backend(cam)
  const onInventoryChange = vi.fn()
  render(inProject(cam, { initialId: secondId, onInventoryChange }))
  await screen.findByRole('heading', { name: secondName })
  fireEvent.click(screen.getByRole('tab', { name: '参数' }))
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const change = async (label: string, value: string) => {
    const textbox = screen.getByRole('textbox', { name: label })
    fireEvent.change(textbox, { target: { value } })
    fireEvent.blur(textbox)
    await act(async () => { vi.advanceTimersByTime(700) })
  }
  await change('说明', '测试说明')
  expect(files.get(secondId)?.description).toBe('测试说明')
  expect(onInventoryChange).not.toHaveBeenCalled()
  await change('名称', '重命名后的凸轮')
  expect(files.get(secondId)?.name).toBe('重命名后的凸轮')
  expect(onInventoryChange).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: /导出/ }))
  const dialog = await screen.findByRole('dialog', { name: '导出凸轮' })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存文件' }))
  const reveal = await within(dialog).findByRole('button', { name: '打开文件夹' })
  fireEvent.click(reveal)
  expect(calls).toEqual(expect.arrayContaining([
    { method: 'POST', pathname: `${collection}/${secondId}/exports`, project: workspaceId },
    { method: 'POST', pathname: `${collection}/exports/reveal`, project: workspaceId },
  ]))
})
