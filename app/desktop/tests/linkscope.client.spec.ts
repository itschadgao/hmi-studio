import { createServer, type Socket } from 'node:net'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'

const { connectLinkScope } = createRequire(import.meta.url)('../linkscope.cjs')
const windowsIt = process.platform === 'win32' ? it : it.skip
const session = 's1', revision = 'r1'
type Request = { v: number; id: number; op: string; session?: string; revision?: string; after?: number; limit?: number; keys?: string[] }
type Handler = (request: Request, socket: Socket) => unknown | undefined
const clients: Array<{ close(): void }> = []
const servers: Array<{ close(): Promise<void> }> = []
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  for (const server of servers.splice(0)) await server.close()
})

const base = (r: Request) => ({ v: 1, id: r.id, ok: true })
const hello = (r: Request) => ({ ...base(r), session, sourceId: 'demo-weigh', revision, periodMs: 20, mode: 'demo', capabilities: ['catalog', 'read'] })
const catalog = (r: Request) => ({ ...base(r), session, revision, signals: [
  { key: 'FeedBox', type: 'bool', unit: '' }, { key: 'WeightKg', type: 'real', unit: 'kg' },
] })
const frame = (seq: number, values: Record<string, unknown>) => ({ seq, timeMs: 1797120000000 + (seq - 1) * 20, values })
const good = (value: unknown) => ({ q: 'good', value })
const normal: Handler = r => r.op === 'hello' ? hello(r) : r.op === 'catalog' ? catalog(r) :
  ({ ...base(r), session, revision, gap: false, frames: [] })

async function fake(handler: Handler = normal, fragmented = false) {
  const pipe = 'LinkScope.HMI.Test.' + randomBytes(16).toString('hex')
  const path = '\\\\.\\pipe\\' + pipe
  const requests: Request[] = []
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let pending = Buffer.alloc(0)
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 4) {
        const length = pending.readUInt32LE(0)
        if (pending.length < length + 4) return
        const req = JSON.parse(pending.subarray(4, length + 4).toString('utf8')) as Request
        pending = pending.subarray(length + 4)
        requests.push(req)
        const result = handler(req, socket)
        if (result === undefined) continue
        const data = Buffer.from(JSON.stringify(result))
        const prefix = Buffer.alloc(4); prefix.writeUInt32LE(data.length)
        const bytes = Buffer.concat([prefix, data])
        if (fragmented) { socket.write(bytes.subarray(0, 2)); socket.write(bytes.subarray(2, 9)); socket.write(bytes.subarray(9)) }
        else socket.write(bytes)
      }
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve) })
  servers.push({ close: () => new Promise(resolve => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()) }) })
  return { pipe, requests, sockets }
}
async function connect(pipe: string, timeoutMs = 1000) {
  const client = await connectLinkScope({ pipe, timeoutMs })
  clients.push(client)
  return client
}

windowsIt('handles fragmented frames and maintains the cursor through good, bad, stale and empty reads', async () => {
  const service = await fake(r => {
    if (r.op !== 'read') return normal(r, null as unknown as Socket)
    const frames = r.after === 0 ? [frame(1, { FeedBox: good(true), WeightKg: good(2.5) }),
      frame(2, { FeedBox: good(false), WeightKg: { q: 'bad', value: null } })]
      : r.after === 2 ? [frame(3, { FeedBox: good(true), WeightKg: { q: 'stale', value: null } })] : []
    return { ...base(r), session, revision, gap: false, frames }
  }, true)
  const client = await connect(service.pipe)
  expect(client.info).toMatchObject({ session, revision, sourceId: 'demo-weigh', periodMs: 20, mode: 'demo' })
  expect(client.signals).toEqual(catalog({ id: 2 } as Request).signals)
  const keys = ['FeedBox', 'WeightKg']
  expect(await client.read(keys, 2)).toEqual([
    frame(1, { FeedBox: good(true), WeightKg: good(2.5) }), frame(2, { FeedBox: good(false), WeightKg: { q: 'bad', value: null } }),
  ])
  expect(await client.read(keys)).toEqual([frame(3, { FeedBox: good(true), WeightKg: { q: 'stale', value: null } })])
  expect(await client.read(keys)).toEqual([])
  expect(service.requests.map(r => r.op)).toEqual(['hello', 'catalog', 'read', 'read', 'read'])
  expect(service.requests.map(r => r.id)).toEqual([1, 2, 3, 4, 5])
  expect(service.requests.slice(2).map(r => r.after)).toEqual([0, 2, 3])
  client.close(); client.close()
})

windowsIt.each([
  ['wrong id', (r: Request) => ({ ...base(r), id: r.id + 1, session, revision, gap: false, frames: [] })],
  ['wrong session', (r: Request) => ({ ...base(r), session: 'other', revision, gap: false, frames: [] })],
  ['wrong revision', (r: Request) => ({ ...base(r), session, revision: 'other', gap: false, frames: [] })],
  ['gap', (r: Request) => ({ ...base(r), session, revision, gap: true, frames: [] })],
  ['skipped sequence', (r: Request) => ({ ...base(r), session, revision, gap: false, frames: [frame(2, { FeedBox: good(true) })] })],
  ['wrong value type', (r: Request) => ({ ...base(r), session, revision, gap: false, frames: [frame(1, { FeedBox: good(1) })] })],
  ['bad non-null value', (r: Request) => ({ ...base(r), session, revision, gap: false, frames: [frame(1, { FeedBox: { q: 'bad', value: false } })] })],
  ['missing key', (r: Request) => ({ ...base(r), session, revision, gap: false, frames: [frame(1, {})] })],
  ['extra key', (r: Request) => ({ ...base(r), session, revision, gap: false, frames: [frame(1, { FeedBox: good(true), WeightKg: good(0) })] })],
  ['failure response', (r: Request) => ({ v: 1, id: r.id, ok: false, code: 'revision_changed', message: 'changed' })],
])('rejects %s and closes the failed connection', async (_name, response) => {
  const service = await fake((r, s) => r.op === 'read' ? response(r) : normal(r, s))
  const client = await connect(service.pipe)
  await expect(client.read(['FeedBox'])).rejects.toThrow()
  await expect(client.read(['FeedBox'])).rejects.toThrow()
  await new Promise<void>(resolve => setTimeout(resolve, 20))
  expect([...service.sockets].every(socket => socket.destroyed)).toBe(true)
})

windowsIt('rejects invalid input and pipe names without any write operation', async () => {
  await expect(connectLinkScope({ pipe: 'other-pipe', timeoutMs: 100 })).rejects.toThrow()
  const service = await fake()
  const client = await connect(service.pipe)
  for (const [keys, limit] of [[[], 1], [['FeedBox', 'FeedBox'], 1], [['unknown'], 1], [['FeedBox'], 0], [['FeedBox'], 65]] as Array<[string[], number]>)
    await expect(client.read(keys, limit)).rejects.toThrow()
  expect(service.requests.map(r => r.op)).toEqual(['hello', 'catalog'])
  expect((client as Record<string, unknown>).write).toBeUndefined()
})

windowsIt.each(['zero length', 'oversize', 'disconnect', 'timeout'])('closes on %s response', async mode => {
  const service = await fake((r, socket) => {
    if (r.op !== 'read') return normal(r, socket)
    if (mode === 'disconnect') socket.destroy()
    if (mode === 'zero length' || mode === 'oversize') {
      const prefix = Buffer.alloc(4); prefix.writeUInt32LE(mode === 'zero length' ? 0 : 1048577); socket.write(prefix)
    }
    return undefined
  })
  const client = await connect(service.pipe, 120)
  await expect(client.read(['FeedBox'])).rejects.toThrow()
  await expect(client.read(['FeedBox'])).rejects.toThrow()
})

windowsIt.each([
  ['bad hello source', 'hello', (r: Request) => ({ ...hello(r), sourceId: 'different' })],
  ['bad hello mode', 'hello', (r: Request) => ({ ...hello(r), mode: 'live' })],
  ['missing read capability', 'hello', (r: Request) => ({ ...hello(r), capabilities: ['catalog'] })],
  ['bad catalog session', 'catalog', (r: Request) => ({ ...catalog(r), session: 'another' })],
  ['duplicate catalog key', 'catalog', (r: Request) => ({ ...catalog(r), signals: [
    { key: 'FeedBox', type: 'bool', unit: '' }, { key: 'FeedBox', type: 'bool', unit: '' },
  ] })],
  ['invalid catalog type', 'catalog', (r: Request) => ({ ...catalog(r), signals: [{ key: 'FeedBox', type: 'string', unit: '' }] })],
])('rejects %s during setup', async (_name, stage, response) => {
  const service = await fake((r, socket) => r.op === stage ? response(r) : normal(r, socket))
  await expect(connect(service.pipe)).rejects.toThrow()
  await new Promise<void>(resolve => setTimeout(resolve, 20))
  expect([...service.sockets].every(socket => socket.destroyed)).toBe(true)
})

windowsIt('rejects a response containing more frames than requested', async () => {
  const service = await fake((r, socket) => r.op === 'read'
    ? { ...base(r), session, revision, gap: false, frames: [frame(1, { FeedBox: good(true) }), frame(2, { FeedBox: good(false) })] }
    : normal(r, socket))
  const client = await connect(service.pipe)
  await expect(client.read(['FeedBox'], 1)).rejects.toThrow()
  await expect(client.read(['FeedBox'])).rejects.toThrow()
})

windowsIt('rejects an inconsistent second timestamp even across two reads', async () => {
  const service = await fake((r, socket) => {
    if (r.op !== 'read') return normal(r, socket)
    const row = frame((r.after ?? 0) + 1, { FeedBox: good(true) })
    if (row.seq === 2) row.timeMs -= 20
    return { ...base(r), session, revision, gap: false, frames: [row] }
  })
  const client = await connect(service.pipe)
  expect((await client.read(['FeedBox']))[0].seq).toBe(1)
  await expect(client.read(['FeedBox'])).rejects.toThrow()
  await expect(client.read(['FeedBox'])).rejects.toThrow()
})

windowsIt('never pipelines concurrent reads or revives a pending call after close', async () => {
  const service = await fake((r, socket) => r.op === 'read' ? undefined : normal(r, socket))
  const client = await connect(service.pipe)
  const pending = client.read(['FeedBox'])
  await expect(client.read(['WeightKg'])).rejects.toThrow()
  client.close()
  await expect(pending).rejects.toThrow()
  expect(service.requests.filter(r => r.op === 'read').length).toBeLessThanOrEqual(1)
})

windowsIt.each(['malformed-utf8','malformed-json'])('terminates on %s',async mode=>{
  const service = await fake((r,socket) => {
    if (r.op !== 'read') return normal(r,socket)
    const bad = mode === 'malformed-json' ? Buffer.from('{') : Buffer.from([0xc1,0x80])
    const header = Buffer.alloc(4)
    header.writeUInt32LE(bad.length)
    socket.write(Buffer.concat([header,bad]))
  })
  const client = await connect(service.pipe)
  await expect(client.read(['FeedBox'])).rejects.toThrow()
  await expect(client.read(['FeedBox'])).rejects.toThrow()
})
