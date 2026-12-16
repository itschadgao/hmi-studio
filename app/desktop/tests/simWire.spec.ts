import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'

const { connectSim, encodeExchange, decodeExchange } = createRequire(import.meta.url)('../sim-wire.cjs')
const windowsIt = process.platform === 'win32' ? it : it.skip
const revision = 'e'.repeat(64)
const session = '1'.repeat(32)
const run = 0xfaceace1
const project = { id: 'local', name: '包装演示' }
type PointType = 'bool' | 'int' | 'real'
type Direction = 'command' | 'feedback'
type Point = { id: string; name: string; port: string; type: PointType; unit: string; direction: Direction }
type Control = { id: number; v: number; op: string; revision?: string; periodMs?: number; signals?: Point[] }
type Handler = (request: Control | Buffer, socket: Socket) => Buffer | ControlReply | undefined
type ControlReply = Record<string, unknown>

const clients: Array<{ close(): void }> = []
const servers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await Promise.all(servers.splice(0).map(close => close()))
})

function point(index: number, direction: Direction, type: PointType): Point {
  return { id: index.toString(16).padStart(12, '0'), name: '仿真点', port: `Port_${index}`, type, unit: '', direction }
}

const signals = [point(1, 'feedback', 'real'), point(2, 'command', 'bool'), point(3, 'feedback', 'bool'), point(4, 'command', 'int')]
const directory = (selected = signals) => ({ project, revision, periodMs: 20, signals: selected })

function encodeReply(values: number[], seq: number, timeMs = Date.now()) {
  const frame = Buffer.alloc(24 + 9 * values.length)
  frame.write('LSX3', 0, 'ascii')
  frame.writeUInt32LE(run, 4)
  frame.writeUInt32LE(seq, 8)
  frame.writeUInt32LE(values.length, 12)
  frame.writeBigInt64LE(BigInt(timeMs), 16)
  values.forEach((value, index) => frame.writeDoubleLE(value, 25 + 9 * index))
  return frame
}

function framePacket(body: Buffer) {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32LE(body.length)
  return Buffer.concat([prefix, body])
}

function normal(request: Control | Buffer): Buffer | ControlReply {
  if (Buffer.isBuffer(request)) return encodeReply([1, -12], request.readUInt32LE(8))
  const base = { v: 3, id: request.id, ok: true, session }
  switch (request.op) {
    case 'hello': return { ...base, mode: 'softplc', name: '隔离软 PLC', capabilities: ['publish', 'exchange', 'binary'] }
    case 'publish': return { ...base, revision, commands: request.signals?.filter(row => row.direction === 'command').length,
      feedbacks: request.signals?.filter(row => row.direction === 'feedback').length }
    case 'status': return { ...base, revision, ready: true, mapping: '称重信号已核对' }
    case 'start': return { ...base, revision, run, periodMs: 20 }
    case 'stop': return { ...base, revision, run }
    default: throw new Error('Unexpected request')
  }
}

async function fake(handler: Handler = normal, fragmented = false) {
  const token = randomBytes(16).toString('hex')
  const code = 'LS3-' + token
  const path = '\\\\.\\pipe\\LinkScope.HMI.Sim.' + token
  const requests: Array<Control | Buffer> = []
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let pending = Buffer.alloc(0)
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 4) {
        const size = pending.readUInt32LE(0)
        if (pending.length < size + 4) return
        const body = pending.subarray(4, size + 4)
        pending = pending.subarray(size + 4)
        const request = body.subarray(0, 4).toString('ascii') === 'LSX3' ? body : JSON.parse(body.toString('utf8')) as Control
        requests.push(request)
        const reply = handler(request, socket)
        if (reply === undefined) continue
        const packet = framePacket(Buffer.isBuffer(reply) ? reply : Buffer.from(JSON.stringify(reply)))
        if (!fragmented) socket.write(packet)
        else {
          socket.write(packet.subarray(0, 2))
          setImmediate(() => {
            if (socket.destroyed) return
            socket.write(packet.subarray(2, 9))
            setImmediate(() => { if (!socket.destroyed) socket.write(packet.subarray(9)) })
          })
        }
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  servers.push(() => new Promise<void>(resolve => {
    for (const socket of sockets) socket.destroy()
    server.close(() => resolve())
  }))
  return { token, code, requests, sockets }
}

async function connect(code: string, options = {}) {
  const client = await connectSim({ code, ...options })
  clients.push(client)
  return client
}

async function running(code: string, selected = signals) {
  const client = await connect(code)
  await client.publish(directory(selected))
  await client.start()
  return client
}

it('encodes feedback and decodes validated command values including safe integer boundaries', () => {
  const time = 1797120000000
  const values = [false, Number.MAX_SAFE_INTEGER, -12.25, true, Number.MIN_SAFE_INTEGER]
  const types = ['bool', 'int', 'real', 'bool', 'int']
  const reply = encodeReply([0, Number.MAX_SAFE_INTEGER, -12.25, 1, Number.MIN_SAFE_INTEGER], 17, time)
  expect(encodeExchange(values, types, run, 17, time)).toEqual(reply)
  expect(decodeExchange(reply, types, run, 17, 20, time + 500)).toEqual(values)
  expect(decodeExchange(reply, types, run, 17, 100, time - 1000)).toEqual(values)
  expect(() => decodeExchange(reply, types, run, 17, 20, time + 501)).toThrow('时钟')
  expect(() => decodeExchange(reply, types, run, 17, 100, time - 1001)).toThrow('时钟')
  expect(encodeExchange([], [], run, 1, time)).toEqual(encodeReply([], 1, time))
})

it.each([
  [undefined, 'bool'], [1, 'bool'], [true, 'int'], [1.1, 'int'], [Number.MAX_SAFE_INTEGER + 1, 'int'],
  [Infinity, 'real'], [NaN, 'real'], ['3', 'real'],
])('rejects invalid feedback %s of type %s', (value, type) => {
  expect(() => encodeExchange([value], [type], run, 1, Date.now())).toThrow('反馈值')
})

windowsIt('negotiates, exchanges ordered directional values, then stops and closes across fragmented pipe messages', async () => {
  const service = await fake(normal, true)
  const client = await connect(service.code)
  expect(client.name).toBe('隔离软 PLC')
  expect(await client.publish(directory())).toEqual({ commands: 2, feedbacks: 2 })
  expect(await client.status()).toEqual({ ready: true, mapping: '称重信号已核对' })
  expect(await client.status()).toEqual({ ready: true, mapping: '称重信号已核对' })
  expect(await client.start()).toEqual({ run, periodMs: 20 })
  expect(await client.exchange([2.75, false], 1)).toEqual([true, -12])
  expect(await client.exchange([-1.5, true], 2)).toEqual([true, -12])
  await client.stop()
  expect(service.requests.filter(request => !Buffer.isBuffer(request)).map(request => [request.id, request.op])).toEqual([
    [1, 'hello'], [2, 'publish'], [3, 'status'], [4, 'status'], [5, 'start'], [6, 'stop'],
  ])
  const feedback = service.requests.filter(Buffer.isBuffer)
  expect(feedback.map(row => row.readUInt32LE(4))).toEqual([run, run])
  expect(feedback.map(row => row.readUInt32LE(8))).toEqual([1, 2])
  expect(feedback.map(row => row.readUInt32LE(12))).toEqual([2, 2])
  expect(feedback.map(row => [row[24], row.readDoubleLE(25), row[33], row.readDoubleLE(34)])).toEqual([[0, 2.75, 0, 0], [0, -1.5, 0, 1]])
  await expect(client.start()).rejects.toThrow('重新配对')
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  client.close()
})

windowsIt.each(['command', 'feedback'] as const)('accepts an empty opposing direction with %s points', async direction => {
  const service = await fake(request => Buffer.isBuffer(request) ? encodeReply(direction === 'command' ? [0.25] : [], 1) : normal(request))
  const client = await running(service.code, [point(1, direction, 'real')])
  expect(await client.exchange(direction === 'command' ? [] : [9.5], 1)).toEqual(direction === 'command' ? [0.25] : [])
  await client.stop()
})

windowsIt('validates a full pipe frame with 1000 points in each direction', async () => {
  const types = ['int', 'bool', 'real'] as const
  const large = Array.from({ length: 1000 }, (_, index) => [point(index * 2, 'command', types[index % 3]), point(index * 2 + 1, 'feedback', types[index % 3])]).flat()
  const expected = Array.from({ length: 1000 }, (_, index) => index % 3 === 0 ? -index : index % 3 === 1 ? index % 2 : index + 0.25)
  const values = expected.map((value, index) => index % 3 === 1 ? !!value : value)
  const service = await fake(request => Buffer.isBuffer(request) ? encodeReply(expected, 1) : normal(request))
  const client = await running(service.code, large)
  expect(await client.exchange(values, 1)).toEqual(values)
  const actual = service.requests.find(Buffer.isBuffer)!
  expect(actual.readUInt32LE(12)).toBe(1000)
  expect(expected.every((value, index) => actual[24 + 9 * index] === 0 && actual.readDoubleLE(25 + 9 * index) === value)).toBe(true)
  await client.stop()
})

windowsIt.each([
  ['duplicate id', [signals[0], { ...signals[1], id: signals[0].id }]],
  ['duplicate port', [signals[0], { ...signals[1], port: signals[0].port.toUpperCase() }]],
  ['invalid port', [{ ...signals[0], port: '%Q0.1' }]],
  ['invalid direction', [{ ...signals[0], direction: 'write' }]],
  ['too many commands', Array.from({ length: 1001 }, (_, index) => point(index, 'command', 'real'))],
  ['sparse array', new Array(3)],
])('rejects a %s directory before writing it and closes the session', async (_label, invalidSignals) => {
  const service = await fake()
  const client = await connect(service.code)
  await expect(client.publish({ ...directory(), signals: invalidSignals })).rejects.toThrow()
  expect(service.requests).toHaveLength(1)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

type Mutation = (frame: Buffer) => void
const malformed: Array<[string, Mutation]> = [
  ['signature', frame => { frame.write('LSX2') }],
  ['run', frame => { frame.writeUInt32LE(run - 1, 4) }],
  ['sequence', frame => { frame.writeUInt32LE(2, 8) }],
  ['count', frame => { frame.writeUInt32LE(1, 12) }],
  ['old timestamp', frame => { frame.writeBigInt64LE(BigInt(Date.now() - 1000), 16) }],
  ['future timestamp', frame => { frame.writeBigInt64LE(BigInt(Date.now() + 1000), 16) }],
  ['unsafe timestamp', frame => { frame.writeBigInt64LE(1n << 62n, 16) }],
  ['bad quality', frame => { frame[24] = 1; frame.writeDoubleLE(0, 25) }],
  ['stale quality', frame => { frame[24] = 2; frame.writeDoubleLE(0, 25) }],
  ['bad quality with nonzero value', frame => { frame[24] = 1 }],
  ['unknown quality', frame => { frame[24] = 3 }],
  ['boolean', frame => { frame.writeDoubleLE(-1, 25) }],
  ['fractional integer', frame => { frame.writeDoubleLE(-1.5, 34) }],
  ['unsafe integer', frame => { frame.writeDoubleLE(2 ** 53, 34) }],
  ['nonfinite value', frame => { frame.writeDoubleLE(Infinity, 34) }],
]

windowsIt.each(malformed)('stops the session on malformed command %s', async (_label, mutate) => {
  const service = await fake(request => {
    if (!Buffer.isBuffer(request)) return normal(request)
    const frame = encodeReply([1, 2], 1)
    mutate(frame)
    return frame
  })
  const client = await running(service.code)
  await expect(client.exchange([7, true], 1)).rejects.toThrow()
  await expect(client.exchange([7, true], 2)).rejects.toThrow()
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt.each(['wrong version', 'wrong id', 'wrong session', 'wrong revision', 'error', 'wrong ready', 'wrong mapping'])('rejects unsafe control response %s', async label => {
  const service = await fake(request => {
    if (Buffer.isBuffer(request) || request.op !== 'status') return normal(request)
    const reply = normal(request) as ControlReply
    if (label === 'wrong version') reply.v = 2
    if (label === 'wrong id') reply.id = request.id + 1
    if (label === 'wrong session') reply.session = '3'.repeat(32)
    if (label === 'wrong revision') reply.revision = '2'.repeat(64)
    if (label === 'error') Object.assign(reply, { ok: false, code: 'MESSAGE_FROM_PEER', message: 'MESSAGE_FROM_PEER' })
    if (label === 'wrong ready') reply.ready = 1
    if (label === 'wrong mapping') reply.mapping = 'MESSAGE_FROM_PEER\0'
    return reply
  })
  const client = await connect(service.code)
  await client.publish(directory())
  await expect(client.status()).rejects.toSatisfy((error: Error) => !error.message.includes('MESSAGE_FROM_PEER'))
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt.each(['wrong mode', 'missing capability', 'missing session', 'too long', 'versioned token', 'raw token', 'full pipe', 'short pipe', 'bidi control'])('rejects an invalid hello %s', async label => {
  const service = await fake(request => {
    const reply = normal(request) as ControlReply
    if (label === 'wrong mode') reply.mode = 'live'
    if (label === 'missing capability') reply.capabilities = ['publish', 'exchange']
    if (label === 'missing session') reply.session = undefined
    if (label === 'too long') reply.name = 'a'.repeat(101)
    if (label === 'versioned token') reply.name = service.code
    if (label === 'raw token') reply.name = service.token
    if (label === 'full pipe') reply.name = '\\\\.\\pipe\\an-unrelated-pipe'
    if (label === 'short pipe') reply.name = 'LinkScope.HMI.Sim.' + service.token
    if (label === 'bidi control') reply.name = '仿真\u202E'
    return reply
  })
  await expect(connect(service.code)).rejects.toSatisfy((error: Error) => !error.message.includes(service.token))
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt.each(['oversize', 'zero length', 'extra bytes', 'malformed UTF-8', 'malformed JSON', 'disconnect'])('closes on %s in the pipe', async mode => {
  const service = await fake((request, socket) => {
    if (Buffer.isBuffer(request) || request.op !== 'status') return normal(request)
    if (mode === 'malformed UTF-8') return Buffer.from([0xc1, 0x80])
    if (mode === 'malformed JSON') return Buffer.from('{')
    if (mode === 'disconnect') socket.destroy()
    else if (mode === 'extra bytes') socket.write(Buffer.concat([framePacket(Buffer.from(JSON.stringify(normal(request)))), Buffer.from([0])]))
    else {
      const prefix = Buffer.alloc(4)
      prefix.writeUInt32LE(mode === 'zero length' ? 0 : 1048577)
      socket.write(prefix)
    }
    return undefined
  })
  const client = await connect(service.code)
  await client.publish(directory())
  await expect(client.status()).rejects.toThrow()
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt('ends on a sequence gap or duplicate and cannot send concurrent binary requests', async () => {
  const service = await fake(request => Buffer.isBuffer(request) ? undefined : normal(request))
  const client = await running(service.code)
  const pending = client.exchange([1, true], 1)
  const rejected = expect(pending).rejects.toThrow('重叠')
  await expect(client.exchange([1, true], 1)).rejects.toThrow('重叠')
  await rejected
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  expect(service.requests.filter(Buffer.isBuffer).length).toBeLessThanOrEqual(1)
  const next = await running(service.code)
  await expect(next.exchange([1, true], 2)).rejects.toThrow('重复、缺失')
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt('uses a two-second first-beat deadline and shorter subsequent deadlines', async () => {
  const service = await fake((request, socket) => {
    if (!Buffer.isBuffer(request)) return normal(request)
    if (request.readUInt32LE(8) === 1) setTimeout(() => {
      if (!socket.destroyed) socket.write(framePacket(encodeReply([0, 11], 1)))
    }, 600)
    return undefined
  })
  const client = await running(service.code)
  expect(await client.exchange([1, true], 1)).toEqual([false, 11])
  await expect(client.exchange([1, true], 2)).rejects.toMatchObject({ status: 504 })
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
})

windowsIt('closes an idle running pipe before any first beat', async () => {
  const service = await fake()
  const client = await running(service.code)
  await delay(650)
  expect(service.sockets.size).toBe(1)
  await vi.waitFor(() => expect(service.sockets.size).toBe(0), { timeout: 2000 })
  await expect(client.exchange([1, true], 1)).rejects.toMatchObject({ status: 504 })
  expect(service.requests.filter(Buffer.isBuffer)).toHaveLength(0)
})

windowsIt('cancels a hung control response and does not send replies after abort', async () => {
  const service = await fake(request => !Buffer.isBuffer(request) && request.op === 'status' ? undefined : normal(request))
  const controller = new AbortController()
  const client = await connect(service.code, { signal: controller.signal })
  await client.publish(directory())
  const pending = client.status()
  const rejected = expect(pending).rejects.toThrow('已关闭')
  controller.abort('MESSAGE_FROM_PEER')
  await rejected
  await vi.waitFor(() => expect(service.sockets.size).toBe(0))
  await expect(connect(service.code, { signal: controller.signal })).rejects.toThrow('已关闭')
})

windowsIt('rejects a V2 code and cannot expose a missing pipe name on error', async () => {
  const token = randomBytes(16).toString('hex')
  await expect(connect('LS2-' + token)).rejects.toThrow('码格式')
  await expect(connect('LS3-' + token)).rejects.toSatisfy((error: Error) => !error.message.includes(token))
})

windowsIt('rejects invalid cancellation input without opening a pipe', async () => {
  const service = await fake()
  await expect(connect(service.code, { signal: { aborted: false } })).rejects.toMatchObject({ status: 422 })
  expect(service.sockets.size).toBe(0)
})
