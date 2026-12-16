import { randomBytes, randomInt } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { createServer as createPipeServer, type Socket } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const runtime = '/api/hmi/plc/closed-loop/runtime/'
const local = 'local'
const other = 'a'.repeat(32)
const configId = 'b'.repeat(12)
const sequenceId = 'c'.repeat(12)
const signalId = 'd'.repeat(12)
const revision = 'a'.repeat(24)
const variablesRevision = 'b'.repeat(24)
const signal = { id: signalId, name: '送料命令', port: 'FeedBox', type: 'bool', unit: '', direction: 'command' }
const variable = { id: signalId, name: '送料命令', type: 'bool', unit: '', source: 'manual', manual: false }
const key = 'test-window'
const headers = { 'x-hmistudio-renderer': key, 'content-type': 'application/json' }
const cleanup: Array<() => void | Promise<void>> = []

type Message = { id: number; op: string; data: Record<string, unknown> }
type Answer = { id: number; value?: Record<string, unknown>; error?: string }
type WorkerPlan = { project: { id: string; name: string }; variables: typeof variable[] }
type BackendRequest = { route: string; wid: string | null; method: string | undefined; proxy: string | string[] | undefined;
  window: string | string[] | undefined }

function normalWorkerReply(message: Message): Answer {
  const value = {
    publish: { name: '隔离软 PLC', commands: 1, feedbacks: 0 },
    trial: { passed: true },
    status: { ready: true, mapping: '送料命令' },
    start: { running: true },
    read: { rows: [], lost: false, fault: '' },
    stop: { rows: [], lost: false, fault: '' },
  }[message.op]
  return { id: message.id, value }
}

class FakeWorker extends EventEmitter {
  static instances: FakeWorker[] = []
  static answer = normalWorkerReply as (message: Message) => Answer | undefined
  readonly messages: Message[] = []
  readonly data: WorkerPlan
  terminated = false

  constructor(file: string, options: { workerData: WorkerPlan }) {
    super()
    expect(file).toMatch(/closed-loop-worker\.cjs$/)
    this.data = structuredClone(options.workerData)
    FakeWorker.instances.push(this)
  }

  postMessage(message: Message) {
    this.messages.push(structuredClone(message))
    const answer = FakeWorker.answer(message)
    if (answer) queueMicrotask(() => { if (!this.terminated) this.emit('message', answer) })
  }

  async terminate() {
    this.terminated = true
    queueMicrotask(() => this.emit('exit', 1))
    return 1
  }
}

function loadGateway() {
  const modules = ['../gateway.cjs', '../closed-loop-host.cjs'].map(path => require.resolve(path))
  const loaded = modules.map(path => require.cache[path])
  const workerThreads = require('node:worker_threads')
  const actual = workerThreads.Worker
  try {
    for (const path of modules) delete require.cache[path]
    workerThreads.Worker = FakeWorker
    return require('../gateway.cjs').createGateway
  } finally {
    workerThreads.Worker = actual
    modules.forEach((path, index) => {
      delete require.cache[path]
      if (loaded[index]) require.cache[path] = loaded[index]
    })
  }
}

const createGateway = loadGateway()

beforeEach(() => {
  FakeWorker.instances.length = 0
  FakeWorker.answer = normalWorkerReply
})

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

function json(response: ServerResponse, data: unknown) {
  if (response.destroyed) return
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(data))
}

async function backend() {
  const requests: BackendRequest[] = []
  const revisions = { setup: revision, variables: variablesRevision }
  const state = { configUpdatedAt: 42, sequenceUpdatedAt: '2026-12-13T02:00:00Z', sceneRevision: 'scene-1', owner: '', withPlant: false }
  let hold: ((response: ServerResponse) => Promise<void>) | undefined
  async function reply(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url!, 'http://127.0.0.1')
    const wid = url.searchParams.get('workspaceId')
    const workspaceId = state.owner || wid
    requests.push({ route: url.pathname, wid, method: request.method, proxy: request.headers['x-hmistudio-proxy'],
      window: request.headers['x-hmistudio-window'] })
    request.resume()
    if (request.method !== 'GET') return json(response, { written: true })
    if (url.pathname === '/api/plc/closed-loop') {
      const setup = { periodMs: 20, signals: [signal], ...(state.withPlant ? { vsimId: configId, sequenceId,
        configUpdatedAt: 42, sequenceUpdatedAt: '2026-12-13T02:00:00Z', sceneRevision: 'scene-1' } : {}) }
      const result = { workspaceId, revision: revisions.setup, setup }
      if (hold) await hold(response)
      return json(response, result)
    }
    if (url.pathname === '/api/plc/project-variables') {
      return json(response, { workspaceId, revision: revisions.variables, variables: [
        { ...variable, privateDescription: 'excluded-selected-description' },
        { ...variable, id: 'f'.repeat(12), name: 'excluded-unselected-point' },
      ] })
    }
    if (url.pathname === '/api/plc/vsims/' + configId) return json(response, { id: configId, sequenceId,
      updatedAt: state.configUpdatedAt, sceneInfo: { revision: state.sceneRevision } })
    if (url.pathname === '/api/plc/sequences/' + sequenceId) return json(response, { id: sequenceId, updated_at: state.sequenceUpdatedAt })
    response.writeHead(404).end()
  }
  const server = createServer((request, response) => { void reply(request, response) })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  cleanup.push(() => new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected an ephemeral loopback port')
  return { port: address.port, requests, revisions, state,
    holdNextSetup(callback: typeof hold) { hold = callback } }
}

function publishData(code = 'LS3-' + 'e'.repeat(32)) {
  return { code, name: '包装演示', revision, variablesRevision, faultId: '' }
}

async function launch(service: Awaited<ReturnType<typeof backend>>, rendererToken: string | null = key) {
  let licensed = true
  const licenseChecks: string[] = []
  const gateway = createGateway({ port: randomInt(20000, 45000), instance: 'test-instance', proxyToken: 'test-private-proxy',
    rendererToken: rendererToken ?? undefined, license: { assertFeature(feature: string) {
      licenseChecks.push(feature)
      if (!licensed) throw new Error('excluded-license-detail')
    } } })
  gateway.setBackendPort(service.port)
  await gateway.listen()
  cleanup.push(() => gateway.close())
  const call = (path: string, body: unknown, init: RequestInit = {}) => fetch(gateway.origin + path, {
    method: 'POST', headers, body: JSON.stringify(body), ...init,
  })
  const post = (op: string, body: unknown, wid = local, init?: RequestInit) => call(runtime + op + '?workspaceId=' + wid, body, init)
  const publish = async (wid = local) => {
    const response = await post('publish', publishData(), wid)
    const result = await response.json()
    expect([response.status, result.detail]).toEqual([200, undefined])
    expect(result.handle).toMatch(/^[a-f0-9]{48}$/)
    return result.handle as string
  }
  return { gateway, post, call, publish, licenseChecks, setLicensed(value: boolean) { licensed = value } }
}

it('requires the renderer and exactly one valid project id before starting the loop host', async () => {
  const service = await backend()
  const { call, post } = await launch(service)
  const body = publishData()
  const route = runtime + 'publish'
  expect((await call(route.replace('/hmi/', '/') + '?workspaceId=local', body)).status).toBe(403)
  expect((await post('publish', body, local, { headers: { 'content-type': 'application/json' } })).status).toBe(403)
  expect((await post('publish', body, local, { headers: { ...headers, 'x-hmistudio-instance': 'stale' } })).status).toBe(409)
  expect((await post('publish', body, local, { headers: { ...headers, origin: 'http://127.0.0.1:53' } })).status).toBe(403)
  const unconfigured = await launch(service, null)
  expect((await unconfigured.post('publish', body)).status).toBe(403)
  for (const query of ['', '?workspaceId=other', '?workspaceId=local&workspaceId=' + other, '?workspaceId=local&pipe=foo']) {
    expect((await call(route + query, body)).status).toBe(400)
  }
  expect(service.requests).toEqual([])
  expect(FakeWorker.instances).toEqual([])
})

it('limits worker startup data, keeps the handle project-local and gates configuration writes during a session', async () => {
  const service = await backend()
  const { call, post, publish } = await launch(service)
  const handle = await publish(other)
  const worker = FakeWorker.instances[0]
  expect(worker.data.project).toEqual({ id: other, name: '包装演示' })
  expect(worker.data.variables).toEqual([{ ...variable, min: undefined, max: undefined, periodMs: undefined }])
  expect(JSON.stringify(worker.data)).not.toContain(publishData().code)
  expect(worker.messages).toEqual([{ op: 'publish', id: 1, data: { code: publishData().code } }])
  expect(service.requests).toHaveLength(2)
  expect(service.requests.every(request => request.wid === other && request.method === 'GET'
    && request.proxy === 'test-private-proxy' && request.window === '1')).toBe(true)
  expect((await post('status', { handle }, local)).status).toBe(404)
  expect((await post('stop', { handle, after: 0 }, local)).status).toBe(404)
  expect((await post('status', { handle }, other)).status).toBe(200)
  expect((await post('read', { handle, after: 0 }, other)).status).toBe(409)
  expect((await call('/api/hmi/plc/project-variables?workspaceId=' + other, {})).status).toBe(409)
  expect((await call('/api/hmi/plc/project-variables?workspaceId=' + local, {})).status).toBe(200)
  const requestsBeforeDuplicates = service.requests.length
  for (const ids of [[local, other], [other, local]]) {
    const query = ids.map(wid => 'workspaceId=' + wid).join('&')
    expect((await call('/api/hmi/plc/project-variables?' + query, {})).status).toBe(400)
  }
  expect(service.requests).toHaveLength(requestsBeforeDuplicates)
  expect((await post('start', { handle }, other)).status).toBe(200)
  const result = await post('read', { handle, after: 0 }, other)
  expect(result.headers.get('cache-control')).toBe('no-store')
  expect(await result.json()).toEqual({ workspaceId: other, rows: [], lost: false, fault: '' })
  expect((await post('stop', { handle, after: 0 }, other)).status).toBe(200)
  expect(worker.terminated).toBe(true)
  expect((await call('/api/hmi/plc/project-variables?workspaceId=' + other, {})).status).toBe(200)
  expect((await post('status', { handle }, other)).status).toBe(404)
})

it('requires the IO license for work, releases a revoked owner, and allows stopping without it', async () => {
  const service = await backend()
  const { post, publish, setLicensed, licenseChecks } = await launch(service)
  setLicensed(false)
  const denied = await post('publish', publishData())
  expect(denied.status).toBe(403)
  expect(await denied.json()).toEqual({ detail: '需要 IO 点表授权。' })
  expect(service.requests).toEqual([])
  expect(FakeWorker.instances).toEqual([])
  setLicensed(true)
  const firstHandle = await publish()
  setLicensed(false)
  expect((await post('status', { handle: firstHandle }, other)).status).toBe(403)
  expect(FakeWorker.instances[0].terminated).toBe(false)
  expect((await post('status', { handle: firstHandle })).status).toBe(403)
  expect(FakeWorker.instances[0].terminated).toBe(true)
  setLicensed(true)
  expect((await post('status', { handle: firstHandle })).status).toBe(404)
  const secondHandle = await publish()
  setLicensed(false)
  const checkCount = licenseChecks.length
  expect((await post('stop', { handle: secondHandle, after: 0 })).status).toBe(200)
  expect(licenseChecks).toHaveLength(checkCount)
  expect(licenseChecks.every(item => item === 'plc')).toBe(true)
  expect(FakeWorker.instances[1].terminated).toBe(true)
})

it('validates method, body limits, allowed fields and operations without disturbing a valid session', async () => {
  const service = await backend()
  const { post, publish } = await launch(service)
  const body = publishData()
  expect((await post('publish', body, local, { method: 'GET', body: undefined })).status).toBe(405)
  expect((await post('publish', body, local, { headers: { ...headers, 'content-type': 'text/plain' } })).status).toBe(415)
  expect((await post('publish', body, local, { body: '{' })).status).toBe(422)
  expect((await post('publish', { ...body, name: 'x'.repeat(5000) })).status).toBe(413)
  expect((await post('publish', { ...body, name: body.code })).status).toBe(422)
  expect((await post('publish', { ...body, pipe: 'arbitrary' })).status).toBe(422)
  expect((await post('trial', body)).status).toBe(422)
  expect((await post('write', body)).status).toBe(404)
  expect(service.requests).toEqual([])
  const handle = await publish()
  expect((await post('start', { handle, commands: [] })).status).toBe(422)
  expect((await post('read', { handle, after: -1 })).status).toBe(422)
  expect((await post('stop', { handle, after: 0, force: true })).status).toBe(422)
  expect((await post('status', { handle })).status).toBe(200)
})

it('releases a stale setup or variable revision and never starts a mismatched workspace', async () => {
  const service = await backend()
  const { post, publish } = await launch(service)
  expect((await post('publish', { ...publishData(), revision: 'f'.repeat(24) })).status).toBe(409)
  expect((await post('publish', { ...publishData(), variablesRevision: 'f'.repeat(24) })).status).toBe(409)
  service.state.owner = other
  expect((await post('publish', publishData())).status).toBe(409)
  expect(FakeWorker.instances).toEqual([])
  service.state.owner = ''
  const handle = await publish()
  service.revisions.variables = 'd'.repeat(24)
  expect((await post('start', { handle })).status).toBe(409)
  expect(FakeWorker.instances[0].messages.map(message => message.op)).toEqual(['publish'])
  expect(FakeWorker.instances[0].terminated).toBe(true)
  expect((await post('status', { handle })).status).toBe(404)
})

it.each(['configUpdatedAt', 'sequenceUpdatedAt', 'sceneRevision'] as const)('revalidates plant %s at start', async field => {
  const service = await backend()
  service.state.withPlant = true
  const api = await launch(service)
  const handle = await api.publish()
  if (field === 'configUpdatedAt') service.state.configUpdatedAt++
  else service.state[field] += 'changed'
  expect((await api.post('start', { handle })).status).toBe(409)
  const instance = FakeWorker.instances[0]
  expect(instance.messages.map(message => message.op)).toEqual(['publish'])
  expect(instance.terminated).toBe(true)
})

it('reserves one pending session and ignores the old backend reply after the window cancels', async () => {
  const service = await backend()
  const { post } = await launch(service)
  let resolveSetup!: () => void
  const hold = new Promise<void>(resolve => { resolveSetup = resolve })
  let delayed = false
  let backendClosed = false
  service.holdNextSetup(async response => {
    service.holdNextSetup(undefined)
    response.once('close', () => { backendClosed = !response.writableEnded })
    delayed = true
    await hold
  })
  const cancel = new AbortController()
  const first = post('publish', publishData(), local, { signal: cancel.signal }).catch(() => null)
  try {
    await vi.waitFor(() => expect(delayed).toBe(true))
    expect((await post('publish', publishData())).status).toBe(409)
    expect((await post('publish', publishData(), other)).status).toBe(409)
    expect(FakeWorker.instances).toEqual([])
    cancel.abort()
    expect(await first).toBeNull()
    await vi.waitFor(() => expect(backendClosed).toBe(true))
    let replacement: Response | undefined
    await vi.waitFor(async () => {
      replacement = await post('publish', publishData(), other)
      expect(replacement.status).toBe(200)
    })
    const { handle } = await replacement!.json()
    resolveSetup()
    expect((await post('status', { handle }, other)).status).toBe(200)
    expect(FakeWorker.instances.map(worker => worker.data.project.id)).toEqual([other])
    expect((await post('trial', { revision, variablesRevision, faultId: '' })).status).toBe(409)
  } finally { resolveSetup() }
})

it('releases a hung worker request and ignores its reply after a replacement session starts', async () => {
  const service = await backend()
  const { post, publish } = await launch(service)
  const nativeTimeout = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms: number, ...args: unknown[]) =>
    nativeTimeout(callback, ms === 12000 ? 125 : ms, ...args)) as typeof setTimeout)
  const firstHandle = await publish()
  FakeWorker.answer = message => message.op === 'status' ? undefined : normalWorkerReply(message)
  const waiting = post('status', { handle: firstHandle })
  await vi.waitFor(() => expect(FakeWorker.instances[0].messages.at(-1)?.op).toBe('status'), { interval: 10 })
  expect((await waiting).status).toBe(504)
  const previous = FakeWorker.instances[0]
  expect(previous.terminated).toBe(true)
  FakeWorker.answer = normalWorkerReply
  const nextHandle = await publish()
  previous.emit('message', { id: previous.messages.at(-1)!.id, error: 'stale worker answer' })
  expect(nextHandle).not.toBe(firstHandle)
  expect((await post('status', { handle: firstHandle })).status).toBe(404)
  expect((await post('status', { handle: nextHandle })).status).toBe(200)
})

it('rejects duplicate reads and lets the owner stop a read that is still pending', async () => {
  const service = await backend()
  const { post, publish, setLicensed } = await launch(service)
  const handle = await publish()
  expect((await post('start', { handle })).status).toBe(200)
  FakeWorker.answer = message => message.op === 'read' ? undefined : normalWorkerReply(message)
  const waiting = post('read', { handle, after: 0 })
  const worker = FakeWorker.instances[0]
  await vi.waitFor(() => expect(worker.messages.at(-1)?.op).toBe('read'))
  expect((await post('read', { handle, after: 0 })).status).toBe(409)
  expect((await post('stop', { handle, after: 0 }, other)).status).toBe(404)
  expect(worker.terminated).toBe(false)
  setLicensed(false)
  const stopped = await post('stop', { handle, after: 0 })
  expect(stopped.status).toBe(200)
  expect(await stopped.json()).toMatchObject({ workspaceId: local, rows: [], lost: false, fault: '已强制结束在途请求。' })
  expect((await waiting).ok).toBe(false)
  expect(worker.terminated).toBe(true)
  expect(worker.messages.map(message => message.op)).toEqual(['publish', 'start', 'read'])
  setLicensed(true)
  expect((await post('stop', { handle, after: 0 })).status).toBe(404)
})

it('releases a worker and cancels its pending response when the gateway closes', async () => {
  const service = await backend()
  const { gateway, post, publish } = await launch(service)
  const handle = await publish()
  FakeWorker.answer = () => undefined
  const pending = post('status', { handle }).catch(() => null)
  await vi.waitFor(() => expect(FakeWorker.instances[0].messages.at(-1)?.op).toBe('status'))
  gateway.close()
  expect(FakeWorker.instances[0].terminated).toBe(true)
  expect(await pending).toBeNull()
})

async function v2Pipe() {
  const suffix = randomBytes(16).toString('hex')
  const sockets = new Set<Socket>()
  const ops: string[] = []
  const server = createPipeServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let buffered = Buffer.alloc(0)
    socket.on('data', part => {
      buffered = Buffer.concat([buffered, part])
      while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32LE()) {
        const end = 4 + buffered.readUInt32LE()
        const message = JSON.parse(buffered.subarray(4, end).toString('utf8'))
        buffered = buffered.subarray(end)
        ops.push(message.op)
        const base = { v: 2, id: message.id, ok: true, session: 'test-session', revision: 'r1' }
        const hello = { sourceId: 'test-demo', periodMs: 100, mode: 'demo', name: '只读示例', capabilities: ['catalog', 'read'] }
        const catalog = { signals: [{ key: 'FeedBox', type: 'bool', unit: '', name: '送料' }] }
        const reply = message.op === 'hello' ? hello : message.op === 'catalog' ? catalog : { gap: false, frames: [] }
        const body = Buffer.from(JSON.stringify({ ...base, ...reply }))
        const packet = Buffer.alloc(4 + body.length)
        packet.writeUInt32LE(body.length)
        body.copy(packet, 4)
        socket.write(packet)
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen('\\\\.\\pipe\\LinkScope.HMI.Live.' + suffix, resolve)
  })
  cleanup.push(() => new Promise<void>(resolve => {
    for (const socket of sockets) socket.destroy()
    server.close(() => resolve())
  }))
  return { code: 'LS2-' + suffix, sockets, ops }
}

const windowsIt = process.platform === 'win32' ? it : it.skip
windowsIt('keeps the V2 read-only namespace independent while the V3 worker is active', async () => {
  const service = await backend()
  const source = await v2Pipe()
  const { call, post, publish } = await launch(service)
  const v2 = (op: string, body: unknown) => call('/api/hmi/plc/linkscope/pipe/' + op + '?workspaceId=local', body)
  expect((await post('publish', publishData(source.code))).status).toBe(422)
  expect((await v2('connect', { code: publishData().code })).status).toBe(422)
  const handle = await publish()
  const connected = await v2('connect', { code: source.code })
  expect(connected.status).toBe(200)
  const v2Handle = (await connected.json()).handle
  expect((await v2('read', { handle: v2Handle, keys: ['FeedBox'] })).status).toBe(200)
  expect((await v2('write', { handle: v2Handle })).status).toBe(404)
  expect((await v2('close', { handle: v2Handle })).status).toBe(200)
  await vi.waitFor(() => expect(source.sockets.size).toBe(0))
  expect(source.ops).toEqual(['hello', 'catalog', 'read'])
  expect((await post('status', { handle })).status).toBe(200)
})
