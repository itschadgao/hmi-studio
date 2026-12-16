import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'

type Signal = { id: string; name: string; type: 'real' | 'bool' | 'int'; unit: string }
type Variable = Signal & { source?: 'manual' | 'simulation' }
type Sample = [
  quality: 'good' | 'bad' | 'stale',
  value: boolean | number | null,
  timeMs: number,
]
type Write = [index: number, ...sample: Sample]
type Project = { id: string; name: string }
type Options = {
  project: Project
  variables: Variable[]
  values: Sample[]
  onWrites?: (values: unknown) => void | Promise<void>
  simulate?: (variable: Variable, elapsedMs: number) => number
}
type Snapshot = { status: string; syncs: number; version: number; values: Sample[] }
type Publisher = {
  snapshot(): Snapshot
  setForces(rows: [number,{q:string; value:Sample[1]; timeMs:number}][]):void
  write(writes: Write[]): Snapshot
  close(): void
}
type Reply = {
  v: number
  id: number
  ok: boolean
  session?: string
  proof?: string
  project?: Project
  signals?: Signal[]
  forced?: Write[]
  values?: Sample[]
  code?: string
  message?: string
}

const { createVariablePublisher } = createRequire(import.meta.url)('../variable-publisher.cjs') as {
  createVariablePublisher(options: Options & { code?: string }): Publisher
}
const windowsIt = process.platform === 'win32' ? it : it.skip
const maxBody = 2 * 1024 * 1024
const sampleTime = 1797120000000
const project = { id: 'local', name: '变量交换测试' }
const signals: Signal[] = [
  { id: '000000000001', name: '温度', type: 'real', unit: '°C' },
  { id: '000000000002', name: '开关', type: 'bool', unit: '' },
  { id: '000000000003', name: '计数', type: 'int', unit: '' },
]
const values: Sample[] = [
  ['good', 23.5, sampleTime],
  ['good', false, sampleTime],
  ['good', 7, sampleTime],
]
const publishers: Publisher[] = []
const closeServers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const publisher of publishers.splice(0)) publisher.close()
  await Promise.all(closeServers.splice(0).map(close => close()))
})

function header(size: number) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(size)
  return bytes
}

function frame(body: Buffer) {
  return Buffer.concat([header(body.length), body])
}

function encode(request: object) {
  return frame(Buffer.from(JSON.stringify(request), 'utf8'))
}

class Peer {
  readonly closed: Promise<void>
  private buffered = Buffer.alloc(0)
  private pending: string[] = []
  private id = 3

  constructor(readonly socket: Socket, private readonly code: string) {
    this.closed = new Promise(resolve => socket.once('close', () => resolve()))
    socket.on('error', () => socket.destroy())
    socket.on('data', chunk => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      this.buffered = Buffer.concat([this.buffered, bytes])
      while (this.buffered.length >= 4) {
        const size = this.buffered.readUInt32LE()
        if (this.buffered.length < 4 + size) return
        this.pending.push(this.buffered.subarray(4, 4 + size).toString('utf8'))
        this.buffered = this.buffered.subarray(4 + size)
      }
    })
  }

  async exchange(request: Buffer, fragment = false): Promise<Reply> {
    const parts = fragment ? [request.subarray(0, 2), request.subarray(2, 11), request.subarray(11)] : [request]
    for (const part of parts) {
      await new Promise<void>((resolve, reject) => {
        this.socket.write(part, error => error ? reject(error) : resolve())
      })
      if (fragment) await delay(5)
    }
    await vi.waitFor(() => expect(this.pending.length).toBe(1), { interval: 5, timeout: 2500 })
    const response = this.pending.shift()!
    expect(response.includes(this.code)).toBe(false)
    return JSON.parse(response)
  }

  proof(role: 'HMI' | 'LS', nonce: string, session: string) {
    return createHmac('sha256', this.code)
      .update(`${role}:${nonce}:${session}`, 'ascii')
      .digest('hex')
  }

  async hello(fragment = false) {
    const nonce = randomBytes(16).toString('hex')
    const response = await this.exchange(encode({ v: 4, id: 1, op: 'hello', nonce }), fragment)
    expect(response.session).toMatch(/^[0-9a-f]{32}$/)
    const session = response.session!
    expect(response).toEqual({ v: 4, id: 1, ok: true, session, proof: this.proof('HMI', nonce, session) })
    return { session, proof: this.proof('LS', nonce, session) }
  }

  async catalog() {
    const credentials = await this.hello(true)
    const response = await this.exchange(encode({ v: 4, id: 2, op: 'catalog', ...credentials }))
    expect(response).toMatchObject({ v: 4, id: 2, ok: true, session: credentials.session })
    return { session: credentials.session, response }
  }

  async sync(session: string, writes: Write[] = []) {
    const id = this.id++
    const response = await this.exchange(encode({ v: 4, id, op: 'sync', session, writes }))
    expect(response).toMatchObject({ v: 4, id, ok: true, session })
    return response.values
  }

  async expectRejection(request: Buffer, id: number) {
    const reply = await this.exchange(request)
    expect(reply).toEqual({
      v: 4, id, ok: false, code: expect.any(String), message: expect.any(String),
    })
    await vi.waitFor(() => expect(this.socket.destroyed).toBe(true))
  }
}

async function open(options: Partial<Options> = {}, startBeforeListen = false) {
  const code = 'LS4-' + randomBytes(16).toString('hex')
  const pipeName = 'LinkScope.HMI.Vars.' + createHash('sha256').update(code, 'ascii').digest('hex')
  const sockets = new Set<Socket>()
  const arrivals: Peer[] = []
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    arrivals.push(new Peer(socket, code))
  })
  closeServers.push(async () => {
    for (const socket of sockets) socket.destroy()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const start = () => {
    const publisher = createVariablePublisher({ project, variables: signals, values, ...options, code })
    publishers.push(publisher)
    return publisher
  }
  const earlyPublisher = startBeforeListen ? start() : undefined
  if (earlyPublisher) {
    expect(earlyPublisher.snapshot().status).toBe('waiting')
    await delay(20)
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen('\\\\.\\pipe\\' + pipeName, resolve)
  })
  const publisher = earlyPublisher ?? start()
  return {
    publisher,
    arrivals,
    async accept() {
      await vi.waitFor(() => expect(arrivals.length).toBeGreaterThan(0), { interval: 5, timeout: 2000 })
      return arrivals.shift()!
    },
  }
}

windowsIt('waits for the hashed pipe and exchanges all three native types in catalog order', async () => {
  const service = await open({ variables: signals.map(signal => ({ ...signal, source: 'manual' })) }, true)
  const peer = await service.accept()
  const { session, response } = await peer.catalog()
  expect(response).toEqual({ v: 4, id: 2, ok: true, session, project, signals })
  expect(service.publisher.snapshot().status).toBe('connected')
  expect(await peer.sync(session)).toEqual(values)

  const writes: Write[] = [
    [1, 'good', true, sampleTime + 1],
    [2, 'good', Number.MIN_SAFE_INTEGER, sampleTime + 3],
    [0, 'good', -12.25, sampleTime + 2],
  ]
  const expected = [
    ['good', -12.25, sampleTime + 2],
    ['good', true, sampleTime + 1],
    ['good', Number.MIN_SAFE_INTEGER, sampleTime + 3],
  ]
  expect(await peer.sync(session, writes)).toEqual(expected)
  expect(service.publisher.snapshot().values).toEqual(expected)

  service.publisher.write([[0, 'good', 24.75, sampleTime + 4]])
  expect(await peer.sync(session, [[1, 'bad', null, sampleTime + 5], [2, 'stale', null, sampleTime + 6]])).toEqual([
    ['good', 24.75, sampleTime + 4],
    ['bad', null, sampleTime + 5],
    ['stale', null, sampleTime + 6],
  ])
  const view = service.publisher.snapshot()
  view.values[0]![1] = -2
  expect(await peer.sync(session)).toEqual([
    ['good', 24.75, sampleTime + 4],
    ['bad', null, sampleTime + 5],
    ['stale', null, sampleTime + 6],
  ])
  expect(service.publisher.snapshot().syncs).toBe(4)
})

windowsIt('counts idle syncs without advancing the sample bank or publishing events', async () => {
  const onWrites = vi.fn()
  const service = await open({onWrites})
  const peer = await service.accept()
  const {session} = await peer.catalog()
  const before = service.publisher.snapshot()
  for (let i=0; i<20; i++) expect(await peer.sync(session)).toEqual(values)
  expect(service.publisher.snapshot()).toMatchObject({version:before.version, syncs:20, values})
  expect(onWrites).not.toHaveBeenCalled()
  // An explicit equal-valued write still changes ownership and must be reported.
  await peer.sync(session, [[0,...values[0]!]])
  expect(onWrites).toHaveBeenCalledTimes(1)
  expect(service.publisher.snapshot().version).toBeGreaterThan(before.version)
})

windowsIt('sends the current receipt but waits for a slow consumer before the next write', async () => {
  let resume!:()=>void
  const blocked = new Promise<void>(resolve => {resume=resolve})
  const onWrites = vi.fn().mockReturnValueOnce(blocked)
  const service = await open({onWrites})
  const peer = await service.accept()
  const {session} = await peer.catalog()
  const first:Sample = ['good',true,sampleTime+1]
  const second:Sample = ['good',false,sampleTime+2]
  expect((await peer.sync(session, [[1,...first]]))?.[1]).toEqual(first)
  const next = peer.sync(session, [[1,...second]])
  await delay(35)
  expect(onWrites).toHaveBeenCalledTimes(1)
  expect(service.publisher.snapshot().values[1]).toEqual(first)
  resume()
  expect((await next)?.[1]).toEqual(second)
  expect(onWrites).toHaveBeenCalledTimes(2)
})

windowsIt('echoes bad and stale underlying samples while a force remains effective', async () => {
  const service = await open()
  const peer = await service.accept()
  const {session} = await peer.catalog()
  service.publisher.setForces([[0,{q:'good',value:20,timeMs:sampleTime}]])
  for (const [id,q] of [[3,'bad'],[4,'stale']] as const) {
    const write:Write=[0,q,null,sampleTime+id]
    const result = await peer.exchange(encode({v:4,id,op:'sync',session,writes:[write]}))
    expect(result.values?.[0]).toEqual(write.slice(1))
    expect(result.forced).toEqual([[0,'good',20,sampleTime]])
  }
  service.publisher.setForces([])
  expect(service.publisher.snapshot().values[0]).toEqual(['stale',null,sampleTime+4])
})

windowsIt('returns exact write acknowledgements separately from effective forced values',async()=>{
  const service=await open()
  const peer=await service.accept()
  const {session}=await peer.catalog()
  service.publisher.setForces([[1,{q:'good',value:false,timeMs:sampleTime}],[0,{q:'good',value:24.5,timeMs:sampleTime}]])
  const packet=(id:number,writes:Write[]=[])=>peer.exchange(encode({v:4,id,op:'sync',session,writes}))
  const receipt=await packet(3,[[1,'good',true,sampleTime+3],[2,'good',42,sampleTime+1]])
  expect(receipt.values).toEqual([['good',24.5,sampleTime],['good',true,sampleTime+3],['good',42,sampleTime+1]])
  expect(receipt.forced).toEqual([[1,'good',false,sampleTime],[0,'good',24.5,sampleTime]])
  expect(service.publisher.snapshot().values[1]).toEqual(['good',false,sampleTime])
  const next=await packet(4)
  expect(next.values).toEqual(service.publisher.snapshot().values)
  expect(next.forced).toEqual(receipt.forced)
  expect(()=>service.publisher.setForces([[0,{q:'stale',value:null,timeMs:sampleTime}]])).toThrow()
  service.publisher.setForces([])
  const normal=await packet(5)
  expect(normal.forced).toBeUndefined()
  expect(normal.values?.[1]).toEqual(['good',true,sampleTime+3])
  expect(normal.values?.[0]).toEqual(values[0])
})

windowsIt('keeps the latest write over simulation ticks and invalidates only remote readings on disconnect', async () => {
  const service = await open({
    variables: [{ ...signals[0]!, source: 'simulation' }, signals[1]!, signals[2]!],
    simulate: () => 99.5,
  })
  const peer = await service.accept()
  const first = await peer.catalog()
  expect((await peer.sync(first.session))?.[0]).toEqual(['good', 99.5, expect.any(Number)])

  const remoteTemperature: Sample = ['good', -10.25, sampleTime + 2]
  const localSwitch: Sample = ['good', false, sampleTime + 4]
  const localTemperature: Sample = ['good', 28.5, sampleTime + 5]
  const laterExternalEvent: Sample = ['good', 26.5, sampleTime + 1]
  await peer.sync(first.session, [[0, ...remoteTemperature], [1, 'good', true, sampleTime + 3]])
  expect((await peer.sync(first.session))?.[0]).toEqual(remoteTemperature)
  service.publisher.write([[0, ...localTemperature], [1, ...localSwitch]])
  expect(await peer.sync(first.session)).toEqual([localTemperature, localSwitch, values[2]])
  expect(await peer.sync(first.session, [[0, ...laterExternalEvent]])).toEqual([laterExternalEvent, localSwitch, values[2]])

  peer.socket.destroy()
  const expired: Sample[] = [['stale', null, laterExternalEvent[2]], localSwitch, values[2]!]
  await vi.waitFor(() => expect(service.publisher.snapshot()).toMatchObject({ status: 'disconnected', values: expired }))

  const reconnected = await service.accept()
  const second = await reconnected.catalog()
  expect(second.session).not.toBe(first.session)
  expect(second.response.signals).toEqual(first.response.signals)
  expect(await reconnected.sync(second.session)).toEqual(expired)
  expect((await reconnected.sync(second.session, [[0, ...remoteTemperature]]))?.[0]).toEqual(remoteTemperature)

  service.publisher.close()
  await reconnected.closed
  await delay(400)
  expect(service.arrivals).toHaveLength(0)
})

windowsIt('round trips 2,000 full-duplex values with stable indices and a real project id', async () => {
  const expandedProject = { id: 'a'.repeat(32), name: '点表容量测试' }
  const directory = Array.from({ length: 2000 }, (_, index) => ({
    ...signals[index % signals.length]!,
    id: (index + 1).toString(16).padStart(12, '0'),
    name: `测试变量 ${index}`,
  }))
  const startingValues = directory.map((_signal, index) => values[index % values.length]!)
  const expected: Sample[] = directory.map(({ type }, index) => [
    'good', type === 'bool' ? true : type === 'int' ? -index : index + 0.125, sampleTime + index,
  ])
  const service = await open({ project: expandedProject, variables: directory, values: startingValues })
  const peer = await service.accept()
  const { session, response } = await peer.catalog()
  expect(response.project).toEqual(expandedProject)
  expect(response.signals).toEqual(directory)
  expect(await peer.sync(session)).toEqual(startingValues)
  const writes: Write[] = expected.map((sample, index) => [index, ...sample])
  expect(await peer.sync(session, writes.reverse())).toEqual(expected)
  expect(service.publisher.snapshot().values).toEqual(expected)
})

windowsIt.each(['wrong proof', 'wrong session', 'unexpected field'] as const)('rejects %s before releasing the catalog', async mode => {
  const service = await open()
  const peer = await service.accept()
  const credentials = await peer.hello()
  const request = { v: 4, id: 2, op: 'catalog', ...credentials }
  if (mode === 'wrong proof') request.proof = '0'.repeat(64)
  if (mode === 'wrong session') request.session = '0'.repeat(32)
  await peer.expectRejection(encode(mode === 'unexpected field' ? { ...request, extra: true } : request), 2)
  expect(service.publisher.snapshot()).toMatchObject({ status: 'waiting', values })
})

windowsIt.each([
  ['zero length', header(0)],
  ['oversized', header(maxBody + 1)],
  ['invalid UTF-8', frame(Buffer.from([0xc1, 0x80]))],
  ['invalid JSON', frame(Buffer.from('{'))],
  ['out of order', encode({ v: 4, id: 2, op: 'hello', nonce: '0'.repeat(32) })],
  ['wrong version', encode({ v: 3, id: 1, op: 'hello', nonce: '0'.repeat(32) })],
  ['pipelined', Buffer.concat([
    encode({ v: 4, id: 1, op: 'hello', nonce: '0'.repeat(32) }),
    encode({ v: 4, id: 2, op: 'catalog', session: '', proof: '' }),
  ])],
] as const)('rejects a %s first request and closes the connection', async (name, bytes) => {
  const peer = await (await open()).accept()
  await peer.expectRejection(bytes, name === 'out of order' ? 2 : 1)
})

windowsIt.each([
  ['duplicate index', [0, 'good', 80, sampleTime]],
  ['out of range index', [3, 'good', true, sampleTime]],
  ['fractional index', [1.5, 'good', true, sampleTime]],
  ['unknown quality', [1, 'uncertain', null, sampleTime]],
  ['bad quality with value', [1, 'bad', false, sampleTime]],
  ['wrong boolean type', [1, 'good', 1, sampleTime]],
  ['fractional integer', [2, 'good', 1.5, sampleTime]],
  ['unsafe integer', [2, 'good', Number.MAX_SAFE_INTEGER + 1, sampleTime]],
  ['non-positive time', [1, 'good', true, 0]],
  ['unsafe sample time', [1, 'good', true, Number.MAX_SAFE_INTEGER + 1]],
] as const)('rejects %s without applying any part of the batch', async (_name, invalidWrite) => {
  const service = await open()
  const peer = await service.accept()
  const { session } = await peer.catalog()
  await peer.expectRejection(encode({
    v: 4, id: 3, op: 'sync', session, writes: [[0, 'good', 31.5, sampleTime + 1], invalidWrite],
  }), 3)
  await vi.waitFor(() => expect(service.publisher.snapshot()).toMatchObject({ status: 'disconnected', values, syncs: 0 }))
})

windowsIt('expires a partial request within the session deadline and waits for the same code again', async () => {
  const service = await open()
  const peer = await service.accept()
  const { session } = await peer.catalog()
  const request = encode({ v: 4, id: 3, op: 'sync', session, writes: [[1, 'good', true, sampleTime + 1]] })
  peer.socket.write(request.subarray(0, request.length - 1))
  await vi.waitFor(() => expect(peer.socket.destroyed).toBe(true), { timeout: 4000 })
  expect(service.publisher.snapshot().values).toEqual(values)
  const next = await service.accept()
  const newSession = await next.catalog()
  expect(newSession.session).not.toEqual(session)
  await next.expectRejection(encode({ v: 4, id: 3, op: 'sync', session, writes: [] }), 3)
}, 8000)

it.each([
  ['empty directory', [], []],
  ['duplicate signal id', [signals[0]!, signals[0]!], [values[0]!, values[0]!]],
  ['missing starting sample', signals, []],
  ['nonfinite sample', [signals[0]!], [['good', Infinity, sampleTime]]],
  ['excess count', Array<Signal>(2001).fill(signals[0]!), Array<Sample>(2001).fill(values[0]!)],
] as Array<[string, Variable[], Sample[]]>)('rejects %s when starting publication', (_name, variables, invalidValues) => {
  expect(() => createVariablePublisher({ project, variables, values: invalidValues })).toThrow()
})
