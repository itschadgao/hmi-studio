import { randomBytes, randomInt } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, type Socket } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'

const { createGateway } = createRequire(import.meta.url)('../gateway.cjs')
const windowsIt = process.platform === 'win32' ? it : it.skip
const base = '/api/hmi/plc/linkscope/pipe'
const renderer = { 'x-hmistudio-renderer': 'test-window', 'content-type': 'application/json' }
const local = 'local', other = 'a'.repeat(32)
const epoch = 1797120000000
const signals = [
  { key: 'FeedBox', type: 'bool', unit: '', name: '送箱' },
  { key: 'WeightKg', type: 'real', unit: 'kg', name: '称重' },
]
const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const stop of cleanups.splice(0).reverse()) await stop() })

type PipeRequest = { v: number; id: number; op: string; client?: string; session?: string; revision?: string;
  after?: number; keys?: string[]; limit?: number }

function packet(data: unknown) {
  const body = Buffer.from(JSON.stringify(data), 'utf8')
  const bytes = Buffer.alloc(4 + body.length)
  bytes.writeUInt32LE(body.length)
  body.copy(bytes, 4)
  return bytes
}

function reply(request: PipeRequest) {
  return { v: 2, id: request.id, ok: true, session: 'pipe-session-private', revision: 'rev-1' }
}

function normal(request: PipeRequest) {
  if (request.op === 'hello') return { ...reply(request), sourceId: 'bench.demo', periodMs: 100, mode: 'live',
    name: '本机检重台', capabilities: ['catalog', 'read'] }
  if (request.op === 'catalog') return { ...reply(request), signals }
  return { ...reply(request), gap: false, frames: [] }
}

function batch(request: PipeRequest, frames: unknown[] = []) {
  return { ...reply(request), gap: false, frames }
}

const sample = (seq: number, timeMs: number) => ({ seq, timeMs,
  values: { FeedBox: { q: 'good', value: true, timeMs: timeMs - 9 } } })

async function fake(handler: (request: PipeRequest, socket: Socket) => unknown = normal, split = false) {
  const suffix = randomBytes(16).toString('hex')
  const code = 'LS2-' + suffix
  const requests: PipeRequest[] = []
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let received = Buffer.alloc(0)
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk])
      while (received.length >= 4) {
        const length = received.readUInt32LE(0)
        if (received.length < 4 + length) break
        const message = JSON.parse(received.subarray(4, 4 + length).toString('utf8')) as PipeRequest
        received = received.subarray(4 + length)
        requests.push(message)
        const result = handler(message, socket)
        if (result === undefined) continue
        const bytes = packet(result)
        if (!split) socket.write(bytes)
        else {
          socket.write(bytes.subarray(0, 2))
          setImmediate(() => { if (!socket.destroyed) socket.write(bytes.subarray(2)) })
        }
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen('\\\\.\\pipe\\LinkScope.HMI.Live.' + suffix, resolve)
  })
  cleanups.push(() => new Promise<void>(resolve => {
    for (const socket of sockets) socket.destroy()
    server.close(() => resolve())
  }))
  return { code, requests, sockets }
}

async function launch(options: { idleMs?: number; timeoutMs?: number; token?: string | null } = {}) {
  let licensed = true
  const checked: string[] = []
  const gateway = createGateway({ port: randomInt(20000, 45000), instance: 'test-instance', proxyToken: 'private',
    rendererToken: options.token === null ? undefined : options.token ?? renderer['x-hmistudio-renderer'],
    linkScopeOptions: options,
    license: { assertFeature(feature: string) { checked.push(feature); if (!licensed) throw new Error('licence expired') } },
  })
  await gateway.listen()
  cleanups.push(() => gateway.close())
  const post = (action: string, body: unknown, workspace = local, signal?: AbortSignal) => fetch(
    `${gateway.origin}${base}/${action}?workspaceId=${workspace}`, {
      method: 'POST', headers: renderer, body: JSON.stringify(body), ...(signal ? { signal } : {}),
    })
  const connect = async (code: string, workspace = local) => {
    const response = await post('connect', { code }, workspace)
    const result = await response.json()
    expect([response.status, result.detail]).toEqual([200, undefined])
    return result
  }
  return { gateway, post, connect, checked, setLicensed(value: boolean) { licensed = value } }
}

windowsIt.each(['live', 'demo'])('reads %s snapshots from the latest first sequence and preserves asynchronous point times', async mode => {
  const service = await fake(request => {
    if (request.op === 'hello') return { ...normal(request), mode }
    if (request.op !== 'read') return normal(request)
    if (request.id === 3 || request.after === 75) return batch(request)
    const seq = request.after === 0 ? 74 : request.after! + 1
    const first = seq === 74
    const timeMs = first ? epoch : epoch + 217
    return batch(request, [{ seq, timeMs, values: {
      FeedBox: { q: 'good', value: first, timeMs: timeMs - 7 },
      WeightKg: { q: first ? 'bad' : 'stale', value: null, timeMs: epoch - 31 },
    } }])
  }, true)
  const { post, connect } = await launch()
  const { handle, ...catalog } = await connect(service.code)
  expect(handle).toMatch(/^[a-f0-9]{48}$/)
  expect(catalog).toEqual({ workspaceId: local, info: { sourceId: 'bench.demo', revision: 'rev-1', periodMs: 100,
    name: '本机检重台', mode }, signals })
  const read = async () => {
    const response = await post('read', { handle, keys: ['FeedBox', 'WeightKg'], limit: 1 })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return response.json()
  }
  expect(await read()).toEqual({ workspaceId: local, handle, frames: [] })
  expect(await read()).toEqual({ workspaceId: local, handle, frames: [{ seq: 74, timeMs: epoch, values: {
    FeedBox: { q: 'good', value: true, timeMs: epoch - 7 }, WeightKg: { q: 'bad', value: null, timeMs: epoch - 31 },
  } }] })
  expect(await read()).toMatchObject({ frames: [{ seq: 75, timeMs: epoch + 217, values: {
    WeightKg: { q: 'stale', value: null, timeMs: epoch - 31 },
  } }] })
  expect(await read()).toEqual({ workspaceId: local, handle, frames: [] })
  expect(service.requests[0]).toEqual({ v: 2, id: 1, op: 'hello', client: 'HMIStudio' })
  expect(service.requests.map(request => request.op)).toEqual(['hello', 'catalog', 'read', 'read', 'read', 'read'])
  expect(service.requests.slice(2).map(request => request.after)).toEqual([0, 0, 74, 75])
  expect(await (await post('close', { handle })).json()).toEqual({ closed: true })
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  expect((await post('read', { handle, keys: ['FeedBox'] })).status).toBe(404)
})

windowsIt('rejects MCP paths, missing window secrets, parameters and arbitrary pipe operations before connecting', async () => {
  const service = await fake()
  const { gateway, post } = await launch()
  const body = JSON.stringify({ code: service.code })
  const route = `${base}/connect?workspaceId=local`
  const call = (path: string, headers: Record<string, string> = renderer, data = body) => fetch(gateway.origin + path,
    { method: 'POST', headers, body: data })
  expect((await call('/api/plc/linkscope/pipe/connect?workspaceId=local')).status).toBe(403)
  expect((await call(route, { 'x-hmistudio-instance': 'test-instance', 'content-type': 'application/json' })).status).toBe(403)
  expect((await call(route, { ...renderer, 'x-hmistudio-instance': 'old' })).status).toBe(409)
  expect((await call(route, { ...renderer, origin: 'http://localhost:4567' })).status).toBe(403)
  expect((await fetch(gateway.origin + route, { headers: renderer })).status).toBe(405)
  expect((await call(base + '/connect')).status).toBe(400)
  for (const params of ['workspaceId=local&workspaceId=local', 'workspaceId=bad', 'workspaceId=local&pipe=other']) {
    expect((await call(`${base}/connect?${params}`)).status).toBe(400)
  }
  expect((await call(`${base}/write?workspaceId=local`)).status).toBe(404)
  expect((await call(route, { ...renderer, 'content-type': 'text/plain' })).status).toBe(415)
  expect((await call(route, renderer, '{')).status).toBe(400)
  expect((await call(route, renderer, JSON.stringify({ code: 'x'.repeat(18000) }))).status).toBe(413)
  expect((await post('connect', { code: '\\\\.\\pipe\\other' })).status).toBe(422)
  expect((await post('connect', { code: service.code, pipe: 'explicit-path' })).status).toBe(422)
  const unconfigured = await launch({ token: null })
  expect((await fetch(unconfigured.gateway.origin + route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  })).status).toBe(403)
  expect(service.requests).toEqual([])
})

windowsIt('releases a revoked project and always lets a window close its own handle', async () => {
  const service = await fake()
  const { connect, post, checked, setLicensed } = await launch()
  setLicensed(false)
  expect((await post('connect', { code: service.code })).status).toBe(403)
  expect(service.requests).toEqual([])
  setLicensed(true)
  const first = await connect(service.code)
  setLicensed(false)
  const checksBeforeClose = checked.length
  expect(await (await post('close', { handle: first.handle })).json()).toEqual({ closed: true })
  expect(checked.length).toBe(checksBeforeClose)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  setLicensed(true)
  const second = await connect(service.code)
  setLicensed(false)
  expect((await post('read', { handle: second.handle, keys: ['FeedBox'] })).status).toBe(403)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  setLicensed(true)
  expect((await post('read', { handle: second.handle, keys: ['FeedBox'] })).status).toBe(404)
})

windowsIt('rejects reentry and cross-project use, then releases the old handle when switching projects', async () => {
  let pending: (() => void) | undefined
  const from = await fake((request, socket) => {
    if (request.op !== 'read') return normal(request)
    pending = () => socket.write(packet(batch(request, [sample(28, epoch)])))
    return undefined
  })
  const to = await fake()
  const { connect, post } = await launch()
  const { handle } = await connect(from.code)
  const args = { handle, keys: ['FeedBox'] }
  expect((await post('read', args, other)).status).toBe(404)
  expect((await post('close', { handle }, other)).status).toBe(404)
  for (const invalid of [{ keys: [] }, { keys: ['no-key'] }, { keys: ['FeedBox', 'FeedBox'] }, { limit: 65 }, { after: 50 }]) {
    expect((await post('read', { ...args, ...invalid })).status).toBe(422)
  }
  const reading = post('read', args)
  await vi.waitFor(() => expect(pending).toBeTypeOf('function'))
  expect((await post('read', args)).status).toBe(409)
  pending!()
  expect(await (await reading).json()).toMatchObject({ frames: [sample(28, epoch)] })
  expect(from.requests.filter(request => request.op === 'read')).toHaveLength(1)
  const switched = await connect(to.code, other)
  expect(switched.workspaceId).toBe(other)
  await vi.waitFor(() => expect(from.sockets.size).toBe(0))
  expect((await post('read', args)).status).toBe(404)
  expect((await post('read', { handle: switched.handle, keys: ['FeedBox'] }, other)).status).toBe(200)
})

windowsIt.each([
  ['gap', 409], ['session', 409], ['revision', 409], ['time', 502], ['skipped', 502], ['quality', 502],
  ['extra key', 502], ['remote error', 502], ['timeout', 504], ['disconnect', 502],
] as const)('releases an invalid %s stream without exposing source errors or old frames', async (problem, status) => {
  const service = await fake((request, socket) => {
    if (request.op !== 'read') return normal(request)
    if (request.after === 0) return batch(request, [sample(80, epoch)])
    switch (problem) {
      case 'gap': return { ...batch(request), gap: true }
      case 'session': return { ...batch(request), session: 'new-session' }
      case 'revision': return { ...batch(request), revision: 'new-revision' }
      case 'time': return batch(request, [sample(81, epoch)])
      case 'skipped': return batch(request, [sample(82, epoch + 100)])
      case 'quality': return batch(request, [{ ...sample(81, epoch + 100), values: { FeedBox: { q: 'bad', value: true, timeMs: epoch } } }])
      case 'extra key': return batch(request, [{ ...sample(81, epoch + 100), values: {
        ...sample(81, epoch + 100).values, WeightKg: { q: 'good', value: 100, timeMs: epoch },
      } }])
      case 'remote error': return { v: 2, id: request.id, ok: false, code: 'private-pairing-code', message: 'private source detail' }
      case 'disconnect': socket.destroy(); return undefined
      case 'timeout': return undefined
    }
  })
  const { connect, post } = await launch({ timeoutMs: 160 })
  const { handle } = await connect(service.code)
  expect((await post('read', { handle, keys: ['FeedBox'] })).status).toBe(200)
  const second = await post('read', { handle, keys: ['FeedBox'] })
  expect(second.status).toBe(status)
  const result = await second.json()
  expect(Object.keys(result)).toEqual(['detail'])
  expect(result.detail).not.toMatch(/private|LS2-/)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  expect((await post('read', { handle, keys: ['FeedBox'] })).status).toBe(404)
})

windowsIt('expires idle previews, cancels abandoned reads and releases the pipe when the gateway stops', async () => {
  const service = await fake(request => request.op === 'read' ? undefined : normal(request))
  const { connect, post, gateway } = await launch({ idleMs: 130 })
  const first = await connect(service.code)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  expect((await post('read', { handle: first.handle, keys: ['FeedBox'] })).status).toBe(404)

  const second = await connect(service.code)
  const abort = new AbortController()
  const pending = post('read', { handle: second.handle, keys: ['FeedBox'] }, local, abort.signal).catch(() => null)
  await vi.waitFor(() => expect(service.requests.some(request => request.op === 'read')).toBe(true))
  abort.abort()
  await pending
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  expect((await post('read', { handle: second.handle, keys: ['FeedBox'] })).status).toBe(404)

  await connect(service.code)
  gateway.close()
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})
