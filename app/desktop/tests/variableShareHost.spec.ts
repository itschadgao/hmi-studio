import { randomInt } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'

const { createGateway } = createRequire(import.meta.url)('../gateway.cjs')
const route = '/api/hmi/plc/variable-share/'
const configRoute = '/api/hmi/plc/project-variables'
const loopRoute = '/api/hmi/plc/closed-loop/runtime/publish'
const revision = 'a'.repeat(24)
const other = 'b'.repeat(32)
const timestamp = 1_797_140_000_000
const headers = { 'content-type': 'application/json', 'x-hmistudio-renderer': 'desktop-test-token' }
const real = { id: 'f'.repeat(12), name: '温度', type: 'real', unit: '℃', source: 'simulation',
  manual: 26, min: 0, max: 100, periodMs: 4000, targets: [{ address: 'private' }] }
const flag = { id: 'e'.repeat(12), name: '开关', type: 'bool', unit: '', source: 'manual', manual: false, targets: [] }
const integer = { id: 'd'.repeat(12), name: '计数', type: 'int', unit: '', source: 'manual', manual: 1, targets: [] }
const omitted = { ...real, id: 'c'.repeat(12), name: '未选变量' }
const startBody = { revision, name: '测试工程', ids: [integer.id, real.id, flag.id],
  values: [['good', 5, timestamp], ['good', 26.5, timestamp], ['bad', null, timestamp]] }
const loopBody = { revision, variablesRevision: revision, name: '测试闭环', faultId: '', code: 'LS3-' + 'a'.repeat(32) }

type Sample = [string, boolean | number | null, number]
type Write = [number, ...Sample]
type PublisherArgs = { project: unknown; variables: unknown[]; values: Sample[]; simulate: unknown }
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

async function fixture(options: { leaseMs?: number; renderer?: boolean; pair?: (code: string) => Promise<void> } = {}) {
  let licensed = true
  let reportedWorkspace = ''
  const definitions = [real, flag, omitted, integer]
  const backendCalls: { method: string; path: string; workspaceId: string | null; proxy: string | undefined; window: string | undefined }[] = []
  const gates = new Map<string, (response: ServerResponse) => Promise<void>>()
  const simulate = () => 50
  const publishers: ReturnType<typeof createPublisher>[] = []

  function createPublisher(args: PublisherArgs) {
    const values = structuredClone(args.values)
    let version = 0
    const snapshot = vi.fn(() => ({ status: 'waiting', syncs: 0, version, values }))
    const write = vi.fn((writes: Write[]) => {
      for (const [index, ...sample] of writes) values[index] = sample
      version++
      return snapshot()
    })
    const publisher = { args, snapshot, write, close: vi.fn(), code: 'LS4-' + 'a'.repeat(32) }
    publishers.push(publisher)
    return publisher
  }

  const backend = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const method = request.method ?? ''
    const workspaceId = url.searchParams.get('workspaceId')
    backendCalls.push({ method, path: url.pathname, workspaceId,
      proxy: request.headers['x-hmistudio-proxy'] as string | undefined,
      window: request.headers['x-hmistudio-window'] as string | undefined })
    for await (const _ of request) { /* Consume the complete request before processing it. */ }
    const key = method + ' ' + url.pathname
    const gate = gates.get(key)
    if (gate) {
      gates.delete(key)
      await gate(response)
    }
    if (response.destroyed) return
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ workspaceId: reportedWorkspace || workspaceId, revision, variables: definitions }))
  })
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>(resolve => {
    backend.close(() => resolve())
    backend.closeAllConnections()
  }))
  const address = backend.address()
  if (!address || typeof address === 'string') throw Error('Test backend did not open a TCP port')
  const gateway = createGateway({ port: randomInt(22000, 45000), instance: 'test-instance', proxyToken: 'test-proxy-token',
    rendererToken: options.renderer === false ? undefined : headers['x-hmistudio-renderer'],
    license: { assertFeature() { if (!licensed) throw Error('private license error') } },
    variableShareOptions: { simulate, createPublisher, leaseMs: options.leaseMs, ...(options.pair ? { pair: options.pair } : {}) } })
  gateway.setBackendPort(address.port)
  await gateway.listen()
  let closed = false
  const close = () => { if (!closed) { closed = true; gateway.close() } }
  cleanups.push(close)
  const call = (path: string, body: unknown, init?: RequestInit) => fetch(gateway.origin + path, {
    method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), ...init,
  })
  const post = (op: string, body: unknown, workspaceId = 'local', init?: RequestInit) =>
    call(route + op + '?workspaceId=' + workspaceId, body, init)
  const start = async (workspaceId = 'local') => {
    const result = await post('start', startBody, workspaceId)
    expect(result.status).toBe(200)
    return result.json()
  }

  function holdNext(method: string, path: string) {
    let arrive!: () => void
    let disconnect!: () => void
    let release!: () => void
    const arrived = new Promise<void>(resolve => { arrive = resolve })
    const disconnected = new Promise<void>(resolve => { disconnect = resolve })
    const waiting = new Promise<void>(resolve => { release = resolve })
    gates.set(method + ' ' + path, response => {
      response.once('close', disconnect)
      arrive()
      return waiting
    })
    cleanups.push(release)
    return { arrived, disconnected, release }
  }

  return { close, call, post, start, backendCalls, publishers, definitions, holdNext, simulate,
    setLicensed(value: boolean) { licensed = value }, setReportedWorkspace(value: string) { reportedWorkspace = value } }
}

it('keeps sharing desktop-only and validates the workspace, method, and body before loading configuration', async () => {
  const { call, post, backendCalls, publishers } = await fixture()
  for (const path of ['/api/plc/variable-share/start', '/api/plc/variable%2dshare/start']) {
    expect((await call(path + '?workspaceId=local', startBody)).status).toBe(403)
  }
  expect((await post('start', startBody, 'local', { headers: { 'content-type': 'application/json' } })).status).toBe(403)
  for (const query of ['', '?workspaceId=bad', '?workspaceId=local&workspaceId=' + other, '?workspaceId=local&pipe=bad']) {
    expect((await call(route + 'start' + query, startBody)).status).toBe(400)
  }
  const method = await post('start', undefined, 'local', { method: 'GET' })
  expect(method.status).toBe(405)
  expect(method.headers.get('allow')).toBe('POST')
  expect((await post('start', startBody, 'local', { headers: { ...headers, 'content-type': 'text/plain' } })).status).toBe(415)
  expect((await post('start', startBody, 'local', { body: '{"private":' })).status).toBe(422)
  expect((await post('start', { ...startBody, name: 'x'.repeat(256 * 1024) })).status).toBe(413)
  expect((await post('start', { ...startBody, ids: [real.id, real.id, flag.id] })).status).toBe(422)
  expect((await post('start', { ...startBody, code: 'client-supplied' })).status).toBe(422)
  expect(publishers).toHaveLength(0)
  expect(backendCalls).toHaveLength(0)
  const noRenderer = await fixture({ renderer: false })
  expect((await noRenderer.post('start', startBody, 'local', { headers: { 'content-type': 'application/json' } })).status).toBe(403)
})

it('loads a private, revision-checked catalog in selected order and isolates runtime values from project configuration', async () => {
  const { call, post, publishers, backendCalls, simulate, setReportedWorkspace, definitions, start } = await fixture()
  expect((await post('start', { ...startBody, revision: 'c'.repeat(24) })).status).toBe(409)
  setReportedWorkspace(other)
  expect((await post('start', startBody)).status).toBe(409)
  setReportedWorkspace('')
  expect((await post('start', { ...startBody, ids: ['0'.repeat(12), real.id, flag.id] })).status).toBe(409)
  definitions.push(flag)
  expect((await post('start', startBody)).status).toBe(409)
  definitions.pop()
  definitions[1] = { ...flag, type: 'unknown' }
  expect((await post('start', startBody)).status).toBe(409)
  definitions[1] = flag
  expect((await post('start', { ...startBody, values: [['good', true, timestamp], ...startBody.values.slice(1)] })).status).toBe(422)
  expect(publishers).toHaveLength(0)
  const shared = await start(other)
  const { handle } = shared
  expect(handle).toMatch(/^[a-f0-9]{48}$/)
  expect(shared).toEqual({ workspaceId: other, code: publishers[0].code, handle, status: 'waiting', syncs: 0, version: 0, values: startBody.values })
  expect(publishers[0].args).toMatchObject({ project: { id: other, name: startBody.name },
    variables: [{ id: integer.id }, { id: real.id, min: 0, max: 100, periodMs: 4000 }, { id: flag.id }], simulate })
  expect(JSON.stringify(publishers[0].args)).not.toContain('private')
  expect(JSON.stringify(publishers[0].args)).not.toContain(omitted.name)
  expect(backendCalls.at(-1)).toEqual({ method: 'GET', path: '/api/plc/project-variables', workspaceId: other,
    proxy: 'test-proxy-token', window: '1' })
  expect((await post('read', { handle }, 'local')).status).toBe(404)
  expect((await post('stop', { handle }, 'local')).status).toBe(404)
  expect((await post('write', { handle, writes: [[0, 'good', 1, timestamp], [1, 'bad', 3, timestamp]] }, other)).status).toBe(422)
  expect((await post('write', { handle, writes: [[0, 'good', 1, timestamp], [0, 'good', 2, timestamp]] }, other)).status).toBe(422)
  expect(publishers[0].write).not.toHaveBeenCalled()
  const beforeWrite = backendCalls.length
  const writes = [[0, 'good', 123, timestamp - 1], [1, 'stale', null, timestamp], [2, 'good', true, timestamp]]
  const written = await post('write', { handle, writes }, other)
  expect(written.status).toBe(200)
  expect(written.headers.get('cache-control')).toBe('no-store')
  expect(await written.json()).toEqual({ workspaceId: other, status: 'waiting', syncs: 0, version: 1, values: writes.map(row => row.slice(1)) })
  const reading = await post('read', { handle }, other)
  expect(await reading.json()).toMatchObject({ version: 1, values: writes.map(row => row.slice(1)) })
  expect(backendCalls).toHaveLength(beforeWrite)
  expect((await call(configRoute + '?workspaceId=' + other, {})).status).toBe(409)
  expect((await call(configRoute.replace('variables', 'vari%61bles') + '?workspaceId=' + other, {})).status).toBe(409)
  expect((await call(configRoute + '?workspaceId=local', {})).status).toBe(200)
  expect((await call(configRoute + '/captures?workspaceId=' + other, {})).status).toBe(200)
  expect((await call(configRoute + '?workspaceId=' + other, undefined, { method: 'GET' })).status).toBe(200)
  expect(await (await post('stop', { handle }, other)).json()).toEqual({ workspaceId: other })
  expect(publishers[0].close).toHaveBeenCalledOnce()
  expect((await post('read', { handle }, other)).status).toBe(404)
  expect((await call(configRoute + '?workspaceId=' + other, {})).status).toBe(200)
})

it('reserves a single session before reading the kernel and serializes V3, V4, and prior definition edits', async () => {
  const { call, post, start, holdNext, publishers } = await fixture()
  const edit = holdNext('POST', '/api/plc/project-variables')
  const abortEdit = new AbortController()
  const saving = call(configRoute + '?workspaceId=local', { definitions: [] }, { signal: abortEdit.signal }).catch(error => error.name)
  await edit.arrived
  abortEdit.abort()
  expect(await saving).toBe('AbortError')
  expect((await post('start', startBody)).status).toBe(409)
  edit.release()
  await edit.disconnected
  const gate = holdNext('GET', '/api/plc/project-variables')
  const abortStart = new AbortController()
  const starting = vi.waitFor(async () => {
    const response = await post('start', startBody, 'local', { signal: abortStart.signal }).catch(error => error.name)
    expect(response).toBe('AbortError')
  })
  await Promise.race([gate.arrived, starting])
  expect((await post('start', startBody, other)).status).toBe(409)
  expect((await call(loopRoute + '?workspaceId=' + other, loopBody)).status).toBe(409)
  expect((await call(configRoute + '?workspaceId=local', {})).status).toBe(409)
  abortStart.abort()
  await starting
  await gate.disconnected
  gate.release()
  expect(publishers).toHaveLength(0)
  const loop = holdNext('GET', '/api/plc/closed-loop')
  const publishing = call(loopRoute + '?workspaceId=' + other, loopBody)
  await Promise.race([loop.arrived, publishing.then(async reply => { throw Error(`Legacy publish ended early (${reply.status})`) })])
  expect((await post('start', startBody)).status).toBe(409)
  loop.release()
  expect((await publishing).status).toBe(409)
  const shared = await start()
  expect(shared.workspaceId).toBe('local')
  expect(publishers).toHaveLength(1)
})

it('stops sharing without a license and revokes sessions after denial, idle timeout, and gateway close', async () => {
  const state = await fixture()
  state.setLicensed(false)
  const denied = await state.post('start', startBody)
  expect(denied.status).toBe(403)
  expect(await denied.json()).toEqual({ detail: '需要 IO 点表授权。' })
  expect(state.backendCalls).toHaveLength(0)
  state.setLicensed(true)
  const first = await state.start()
  state.setLicensed(false)
  expect((await state.post('stop', { handle: first.handle })).status).toBe(200)
  expect(state.publishers[0].close).toHaveBeenCalledOnce()
  state.setLicensed(true)
  const second = await state.start()
  state.setLicensed(false)
  expect((await state.post('read', { handle: second.handle })).status).toBe(403)
  expect(state.publishers[1].close).toHaveBeenCalledOnce()
  const shortLease = await fixture({ leaseMs: 40 })
  const expired = await shortLease.start()
  await vi.waitFor(() => expect(shortLease.publishers[0].close).toHaveBeenCalledOnce())
  expect((await shortLease.post('read', { handle: expired.handle })).status).toBe(404)
  const last = await shortLease.start()
  expect(last.handle).not.toBe(expired.handle)
  shortLease.close()
  expect(shortLease.publishers[1].close).toHaveBeenCalledOnce()
})

it('hands the code to LinkScope only for the live session and hides unexpected failures', async () => {
  const pair = vi.fn<(code: string) => Promise<void>>().mockResolvedValueOnce()
    .mockRejectedValueOnce(Object.assign(Error('未找到 LinkScope。'), { linkScope: true }))
    .mockRejectedValueOnce(Error('private detail'))
  const { start, post } = await fixture({ pair })
  const { handle } = await start()
  const good = await post('pair', { handle })
  expect(good.status).toBe(200)
  expect(await good.json()).not.toHaveProperty('code')
  expect(pair).toHaveBeenCalledWith('LS4-' + 'a'.repeat(32))
  const missing = await post('pair', { handle })
  expect([missing.status, await missing.json()]).toEqual([409, { detail: '未找到 LinkScope。' }])
  expect(JSON.stringify(await (await post('pair', { handle })).json())).not.toContain('private')
  expect((await post('pair', { handle: 'f'.repeat(48) })).status).toBe(404)
  expect((await post('read', { handle })).status).toBe(200)
  expect(pair).toHaveBeenCalledTimes(3)
})
