// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createPublisher, WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { dialogOpen, listenForNavigation, observeNavigation, onAgentWrite, opened } from '../src/workbenchNavigation.ts'
import { createPart, drive, rotatingMount } from '../src/plc/vsim/assembly/engine.ts'
import { MotionModule } from '../src/plc/motion/MotionModule.tsx'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('coalesces window changes, serialises slow sends and drops the previous module selection', async () => {
  vi.useFakeTimers()
  let release = () => {}
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>(done => { release = done }))
  const publisher = createPublisher(send)
  const close = publisher.start({ module: 'plc-vsim', workspaceId: 'local' })
  const page = Symbol(), node = Symbol()
  publisher.update(page, { tab: '3d', vsimId: 'aaaabbbbcccc' })
  publisher.update(node, { selectedNode: 'first' })
  publisher.update(node, { selectedNode: 'second' })
  await vi.advanceTimersByTimeAsync(210)
  expect(send.mock.calls[0]?.[0]).toMatchObject({ tab: '3d', selectedNode: 'second' })
  publisher.update(node)
  publisher.update(page, { tab: 'report' })
  await vi.advanceTimersByTimeAsync(500)
  expect(send).toHaveBeenCalledTimes(1)
  release()
  await vi.advanceTimersByTimeAsync(250)
  expect(send.mock.calls[1]?.[0]).toMatchObject({ module: 'plc-vsim', workspaceId: 'local', tab: 'report',
    navigationWindow: send.mock.calls[0]?.[0].navigationWindow })
  expect(send.mock.calls[1]?.[0]).not.toHaveProperty('selectedNode')
  expect(send.mock.calls[1]?.[0].navigationRevision).not.toBe(send.mock.calls[0]?.[0].navigationRevision)
  publisher.update(page, { tab: 'report' })
  await vi.advanceTimersByTimeAsync(200)
  expect(send).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(15000)
  expect(send).toHaveBeenCalledTimes(3)
  close()
  await vi.advanceTimersByTimeAsync(20000)
  expect(send).toHaveBeenCalledTimes(3)
})

it('tells a modal dialog from the 3D view, which is an open dialog element in the page', () => {
  const view = document.createElement('dialog')
  view.setAttribute('open', '')
  view.setAttribute('role', 'region')
  let modal = false
  view.matches = () => modal
  document.body.append(view)
  try {
    expect(dialogOpen()).toBe(false)
    modal = true
    expect(dialogOpen()).toBe(true)
    modal = false
    const question = document.createElement('section')
    question.setAttribute('role', 'alertdialog')
    view.append(question)
    expect(dialogOpen()).toBe(true)
  } finally { view.remove() }
})

it('confirms the loaded object in the specified project and merges protection from nested views', async () => {
  vi.useFakeTimers()
  const publisher = createPublisher(vi.fn())
  const objectId = 'b'.repeat(12)
  const workspaceId = 'a'.repeat(32)
  const command = { id: 'a'.repeat(32), target: 'plc' as const, objectId, workspaceId,
    revision: 'c'.repeat(32), expiresAt: Date.now() + 5000 }
  const stop = publisher.start({ module: 'projects', workspaceId: 'local', dirty: true })
  const child = Symbol()
  const detail = Symbol()
  publisher.update(child, { homeKind: 'plc', plcDetailOpen: true, busy: true })
  publisher.update(detail, { plcProjectId: objectId, dirty: false, busy: false })
  expect(publisher.snapshot()).toMatchObject({ dirty: true, busy: true })
  expect(opened(command, publisher.snapshot())).toBe(false)
  const pending = observeNavigation(command, publisher, new AbortController().signal)
  stop()
  publisher.update(detail)
  const end = publisher.start({ module: 'projects', workspaceId })
  expect(opened(command, publisher.snapshot())).toBe(false)
  publisher.update(detail, { plcProjectId: objectId })
  await expect(pending).resolves.toBe(true)
  end()
})

it('confirms the requested page, table, tab or step, not only the object', () => {
  const at = (target: string, objectId: string, place: string | null) =>
    ({ id: 'a'.repeat(32), target, objectId, place, workspaceId: 'local', revision: 'c'.repeat(32), expiresAt: 0 }) as Parameters<typeof opened>[0]
  const hmi = { module: 'editor' as const, workspaceId: 'local', hmiProjectId: 'p', pageId: 'page-1' }
  expect(opened(at('hmi', 'p', 'page-1'), hmi)).toBe(true)
  expect(opened(at('hmi', 'p', 'page-2'), hmi)).toBe(false)
  expect(opened(at('hmi', 'p', null), hmi)).toBe(true)
  const logic = { module: 'plc-sequence' as const, workspaceId: 'local', sequenceId: 's', stepId: 's10' }
  expect(opened(at('sequence', 's', 's10'), logic)).toBe(true)
  expect(opened(at('sequence', 's', 's20'), logic)).toBe(false)
  const plc = { module: 'projects' as const, workspaceId: 'local', homeKind: 'plc' as const, plcDetailOpen: true, plcProjectId: 'x' }
  expect(opened(at('plc', 'x', 'io.points.json'), { ...plc, workfile: 'io.points.json' })).toBe(true)
  expect(opened(at('plc', 'x', '#devices'), { ...plc, tab: 'devices' })).toBe(true)
  expect(opened(at('plc', 'x', '#devices'), { ...plc, workfile: 'io.points.json' })).toBe(false)
})

it('reports the new position before a navigation is answered', async () => {
  vi.useFakeTimers()
  const send = vi.fn().mockResolvedValue({})
  const publisher = createPublisher(send)
  const stop = publisher.start({ module: 'editor', workspaceId: 'local' })
  await vi.advanceTimersByTimeAsync(300)
  publisher.update(Symbol(), { hmiProjectId: 'b'.repeat(32) })
  const settled = vi.fn()
  void publisher.settle().then(settled)
  await vi.advanceTimersByTimeAsync(100)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ hmiProjectId: 'b'.repeat(32) })
  expect(settled).toHaveBeenCalledOnce()
  stop()
})

it('holds one navigation claim and closes it with the window', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn((_url: string, options: RequestInit) =>
    new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(options.signal?.reason))))
  vi.stubGlobal('fetch', fetch)
  const run = vi.fn()
  const stop = listenForNavigation('a'.repeat(32), run)
  await vi.advanceTimersByTimeAsync(15000)
  expect(fetch).toHaveBeenCalledOnce()
  const request = fetch.mock.calls[0]?.[1]
  expect(request?.signal?.aborted).toBe(false)
  window.dispatchEvent(new Event('pagehide'))
  expect(request?.signal?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(15000)
  expect(fetch).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
  stop()
})

it('tells the window about each agent write once and reports what it has seen', async () => {
  vi.useFakeTimers()
  const answers = [{ command: null, writes: 3 }, { command: null, writes: 4 }, { command: null, writes: 4 }]
  const fetch = vi.fn((_url: string, options: RequestInit) => {
    const body = answers.shift()
    return body ? Promise.resolve(new Response(JSON.stringify(body)))
      : new Promise<Response>((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(options.signal?.reason)))
  })
  vi.stubGlobal('fetch', fetch)
  const wrote = vi.fn()
  const off = onAgentWrite(wrote)
  const stop = listenForNavigation('a'.repeat(32), vi.fn())
  await vi.advanceTimersByTimeAsync(500)
  expect(wrote).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(4000)
  expect(wrote).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options.body)).seen)).toEqual([0, 3, 4, 4])
  stop(); off()
})

it('identifies shared rotating ancestors without warning on an independent base', () => {
  const motor = createPart('servo', undefined, { stroke: 720 })
  const mount = createPart('box', undefined, { parent: motor.id })
  const slide = createPart('slide', undefined, { source: motor.id, ratio: -10, parent: mount.id })
  const parts = [motor, mount, slide]
  expect(rotatingMount(parts, slide)).toBe(motor)
  expect(drive(parts, slide).amount).toBe(-20)
  mount.parent = ''
  expect(rotatingMount(parts, slide)).toBeUndefined()
  mount.parent = motor.id
  slide.source = ''
  expect(rotatingMount(parts, slide)).toBeUndefined()
})

it('opens project path and multi-axis tabs, keeping inputs and explicit parameter saves independent of point-to-point files', async () => {
  const workspaceId = 'a'.repeat(32)
  const otherWorkspaceId = 'b'.repeat(32)
  const stored = new Map<string, unknown>()
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname, search } = new URL(input, 'http://localhost')
    if (pathname.endsWith('/license/status')) return Response.json({ valid: true, products: ['hmi'] })
    if (pathname.includes('/project-data/parameters/')) {
      const key = pathname + search
      if (init?.method === 'POST') stored.set(key, { ...JSON.parse(String(init.body)), revision: 'current' })
      return Response.json(stored.get(key) ?? null)
    }
    return Response.json({})
  })
  vi.stubGlobal('fetch', fetch)
  const planning = (id: string, initial: 'path' | 'axes') =>
    <WorkbenchContext module="plc-motion" workspaceId={id}><MotionModule key={id + initial} initial={initial} /></WorkbenchContext>
  const view = render(planning(workspaceId, 'path'))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const input = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
  const edit = (name: string, value: string) => fireEvent.change(input(name), { target: { value } })
  const save = async () => {
    await waitFor(() => expect((screen.getByRole('button', { name: '保存项目参数' }) as HTMLButtonElement).disabled).toBe(false))
    click('保存项目参数')
    await screen.findByText('项目参数已保存')
  }
  const load = async () => {
    await waitFor(() => expect((screen.getByRole('button', { name: '载入项目参数' }) as HTMLButtonElement).disabled).toBe(false))
    click('载入项目参数')
    await screen.findByText('已载入项目参数')
  }
  click('添加一段')
  edit('第 9 段终点 Y', '52')
  click('多轴协同')
  edit('主轴行程', '629')
  expect(stored.size).toBe(0)
  await save()
  click('平面轨迹')
  expect(input('第 9 段终点 Y').value).toBe('52')
  await save()
  click('多轴协同')
  expect(input('主轴行程').value).toBe('629')

  view.rerender(planning(otherWorkspaceId, 'axes'))
  await waitFor(() => expect((screen.getByRole('button', { name: '保存项目参数' }) as HTMLButtonElement).disabled).toBe(false))
  expect((screen.getByRole('button', { name: '载入项目参数' }) as HTMLButtonElement).disabled).toBe(true)
  view.rerender(planning(workspaceId, 'axes'))
  await load()
  await waitFor(() => expect(input('主轴行程').value).toBe('629'))
  click('平面轨迹')
  await load()
  await waitFor(() => expect(input('第 9 段终点 Y').value).toBe('52'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetch.mock.calls.some(([url]) => url.includes('/plc/motions'))).toBe(false)
  expect([...stored.keys()]).toEqual([
    '/api/hmi/plc/project-data/parameters/axes?workspaceId=' + workspaceId,
    '/api/hmi/plc/project-data/parameters/path?workspaceId=' + workspaceId,
  ])
})
