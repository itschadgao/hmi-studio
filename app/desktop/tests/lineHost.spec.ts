import { randomInt } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, expect, it } from 'vitest'
import { findBindings, plannedStation, scenePorts } from '../src/line/binding.ts'
import { createLineEngine } from '../src/line/engine.ts'
import type { LineControl, LiveView, Model, Plan, Values } from '../src/line/types.ts'
import { validateLine } from '../src/line/validate.ts'
import { normalize } from '../src/plc/sequence/engine.ts'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import { newVariable } from '../src/projectVariables/model.ts'

const require = createRequire(import.meta.url)
const { createGateway } = require('../gateway.cjs')
const { createVariablePublisher } = require('../variable-publisher.cjs')
const local = 'local'
const other = 'a'.repeat(32)
const configId = 'b'.repeat(12)
const sequenceId = 'c'.repeat(12)
const revision = 'd'.repeat(24)
const variablesRevision = 'e'.repeat(24)
const omittedId = 'f'.repeat(12)
const stamp = '2026-12-14T00:10:00Z'
const timeMs = 1_797_140_000_000
const headers = { 'x-hmistudio-renderer': 'line-desktop-test', 'content-type': 'application/json' }
const runtime = '/api/hmi/plc/line/runtime/'
const sharing = '/api/hmi/plc/variable-share/'
const meter = { lastMs: 0, maxMs: 0, p95: 0, jitter: 0, skipped: 0, overruns: 0 }
const cleanups: Array<() => void | Promise<void>> = []

type WorkerData = { plan: Plan; models: Model[]; initial: Values }
type Message = { id?: number; op: string; changes?: Values; serial?: number; control?: LineControl }
type RunReply = { workspaceId: string; handle?: string; live: LiveView; detail?: string }

const good = (value: boolean, time = timeMs): Values[string] => ({ q: 'good', value, timeMs: time })
const sample = ({ q, value, timeMs }: Values[string]) => [q, value, timeMs]

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

function modelFixture() {
  const sequence = { ...normalize({ initial: 'idle', steps: [{ id: 'idle', no: 10 }], variables: [
    { name: 'Extend', type: 'Bool', dir: 'output' },
    { name: 'Home', type: 'Bool', dir: 'input' },
    { name: 'AtEnd', type: 'Bool', dir: 'input' },
  ] }), id: sequenceId, created_at: stamp, updated_at: stamp }
  const config = { ...emptyVSim(sequenceId), id: configId, updatedAt: stamp, name: '送料工站' }
  config.devices.push({ kind: 'cylinder', id: 'Slide', name: '滑台', extend: 'Extend', retracted: 'Home', extended: 'AtEnd',
    params: { solenoid: 'single', stroke: 100, tExtend: 80, tRetract: 80, sensorBand: 0 } })
  const model: Model = { config, sequence }
  const { ports } = scenePorts(model)
  const { add, signals } = findBindings(ports, [], new Map(), true)
  const plan: Plan = { periodMs: 20, stations: [plannedStation(model, signals)] }
  const omitted = { ...newVariable('未绑定', 'bool'), id: omittedId }
  return { model, plan, signals, definitions: [...add, omitted], id: (port: string) => signals.find(s => s.port === port)!.id }
}

async function fixture() {
  let licensed = true
  const data = modelFixture()
  const values = Object.fromEntries(data.signals.map(s => [s.id, good(false)]))
  const startBody = { revision, variablesRevision, values, station: '' }
  const saved = { revision, plan: data.plan, warnings: [] as string[] }
  const variables = { revision: variablesRevision, variables: data.definitions }
  const state = { reportedWorkspace: '', workers: [] as FakeWorker[],
    deliver: undefined as ((values: Values) => Promise<void>|undefined)|undefined }
  const backendCalls: { method: string; path: string; workspaceId: string | null; proxy: unknown; window: unknown }[] = []
  const backendDelays = new Map<string, () => Promise<void>>()

  class FakeWorker extends EventEmitter {
    readonly data: WorkerData
    readonly messages: Message[] = []
    readonly engine: ReturnType<typeof createLineEngine>
    terminated = false
    accepted = 0

    constructor(data: WorkerData) {
      super()
      this.data = structuredClone(data)
      this.engine = createLineEngine(this.data.plan, this.data.models, this.data.initial)
      state.workers.push(this)
    }

    postMessage(message: Message) {
      this.messages.push(structuredClone(message))
      queueMicrotask(() => {
        if (this.terminated) return
        try {
          const previous = this.engine.snapshot()
          if (message.op === 'update') {
            this.accepted = message.serial ?? 0
            this.engine.update(message.changes ?? {})
          }
          if (message.op === 'control') {
            const next = this.engine.control(message.control!)
            const changes = Object.fromEntries(Object.entries(next.values).filter(([id, point]) => {
              const before = previous.values[id]
              return !before || point.q !== before.q || point.value !== before.value || point.timeMs !== before.timeMs
            }))
            if (Object.keys(changes).length) this.emit('message', { changes, accepted: this.accepted })
          }
          if (message.id !== undefined) this.emit('message', {
            id: message.id, accepted: this.accepted, live: { ...this.engine.snapshot(), meter },
          })
        } catch (error) {
          this.emit('message', { id: message.id, refused: (error as Error).message })
        }
      })
    }

    async terminate() {
      this.terminated = true
      queueMicrotask(() => this.emit('exit', 1))
      return 1
    }
  }

  const backend = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const workspaceId = url.searchParams.get('workspaceId')
    const method = request.method ?? ''
    backendCalls.push({ method, path: url.pathname, workspaceId, proxy: request.headers['x-hmistudio-proxy'],
      window: request.headers['x-hmistudio-window'] })
    for await (const _ of request) { /* Consume the request before replying. */ }
    await backendDelays.get(method + ' ' + url.pathname)?.()
    response.setHeader('content-type', 'application/json')
    if (method !== 'GET') return response.end(JSON.stringify({ saved: true }))
    const owner = state.reportedWorkspace || workspaceId
    const file = {
      '/api/plc/line': { workspaceId: owner, ...saved },
      '/api/plc/project-variables': { workspaceId: owner, ...variables },
      ['/api/plc/vsims/' + configId]: data.model.config,
      ['/api/plc/sequences/' + sequenceId]: data.model.sequence,
    }[url.pathname]
    if (!file) return response.writeHead(404).end()
    return response.end(JSON.stringify(file))
  })
  await new Promise<void>((resolve, reject) => {
    backend.once('error', reject)
    backend.listen(0, '127.0.0.1', resolve)
  })
  cleanups.push(() => new Promise<void>(resolve => {
    backend.close(() => resolve())
    backend.closeAllConnections()
  }))
  const address = backend.address()
  if (!address || typeof address === 'string') throw Error('Expected a loopback test port')
  const gateway = createGateway({ port: randomInt(22000, 45000), instance: 'line-test-instance', proxyToken: 'line-proxy-token',
    rendererToken: headers['x-hmistudio-renderer'], license: { assertFeature() { if (!licensed) throw Error('license denied') } },
    lineOptions: { spawnWorker: (data: WorkerData) => new FakeWorker(data), validate: validateLine },
    variableShareOptions: { simulate: () => 0, createPublisher: (args: {onWrites?: (values: Values)=>Promise<void>|undefined}) => {
      state.deliver=args.onWrites
      return createVariablePublisher({ ...args,
        dial() {
          const socket = new EventEmitter()
          return Object.assign(socket, { destroy: () => socket.emit('close') })
        },
      })
    } } })
  gateway.setBackendPort(address.port)
  await gateway.listen()
  cleanups.push(() => gateway.close())
  const call = (path: string, body?: unknown, init?: RequestInit) => fetch(gateway.origin + path, {
    headers, method: 'POST', body: body === undefined ? null : JSON.stringify(body), ...init,
  })
  const post = (op: string, body?: unknown, workspaceId = local, init?: RequestInit) =>
    call(runtime + op + '?workspaceId=' + workspaceId, body, init)
  const start = async (workspaceId = local) => {
    const response = await post('start', startBody, workspaceId)
    const result: RunReply = await response.json()
    expect([response.status, result.detail]).toEqual([200, undefined])
    expect(result.handle).toMatch(/^[a-f0-9]{48}$/)
    return { ...result, handle: result.handle! }
  }
  function holdPost(path: string) {
    const arrived = Promise.withResolvers<void>(), wait = Promise.withResolvers<void>()
    const key = 'POST ' + path
    backendDelays.set(key, () => {
      backendDelays.delete(key)
      arrived.resolve()
      return wait.promise
    })
    cleanups.push(wait.resolve)
    return { arrived: arrived.promise, release: wait.resolve }
  }
  return { data, startBody, saved, variables, state, backendCalls, call, post, start, holdPost,
    setLicensed(value: boolean) { licensed = value } }
}

it('admits only the licensed desktop renderer and validates the project before reading data', async () => {
  const { startBody, backendCalls, state, call, post, setLicensed } = await fixture()
  for (const route of ['/api/plc/line/runtime/start', '/api/plc/l%69ne/runtime/start']) {
    expect((await call(route + '?workspaceId=local', startBody)).status).toBe(403)
  }
  expect((await post('start', startBody, local, { headers: { 'content-type': 'application/json' } })).status).toBe(403)
  for (const query of ['', '?workspaceId=bad', '?workspaceId=local&workspaceId=' + other, '?workspaceId=local&extra=1']) {
    expect((await call(runtime + 'start' + query, startBody)).status).toBe(400)
  }
  expect((await post('start', undefined, local, { method: 'GET' })).status).toBe(405)
  setLicensed(false)
  expect((await post('start', startBody)).status).toBe(403)
  expect(backendCalls).toHaveLength(0)
  expect(state.workers).toHaveLength(0)
})

it('revalidates source revisions and model port bindings before starting a worker', async () => {
  const { data, startBody, saved, variables, state, post, start } = await fixture()
  expect((await post('start', { ...startBody, revision: '0'.repeat(24) })).status).toBe(409)
  expect((await post('start', { ...startBody, variablesRevision: '0'.repeat(24) })).status).toBe(409)
  state.reportedWorkspace = other
  expect((await post('start', startBody)).status).toBe(409)
  state.reportedWorkspace = ''
  saved.warnings.push('项目变量已变化')
  expect((await post('start', startBody)).status).toBe(409)
  saved.warnings.length = 0
  data.model.config.updatedAt = 'changed model configuration'
  expect((await post('start', startBody)).status).toBe(409)
  data.model.config.updatedAt = stamp
  data.model.sequence.updated_at = 'changed sequence'
  expect((await post('start', startBody)).status).toBe(409)
  data.model.sequence.updated_at = stamp
  const original = variables.variables[0]!
  variables.variables[0] = { ...original, unit: 'mm' }
  expect((await post('start', startBody)).status).toBe(409)
  variables.variables[0] = original
  const station = data.plan.stations[0]!
  const at = station.signals.findIndex(slot => slot.direction === 'command')
  const [removed] = station.signals.splice(at, 1)
  expect((await post('start', startBody)).status).toBe(409)
  station.signals.splice(at, 0, removed!)
  expect(state.workers).toHaveLength(0)
  await start()
  expect(state.workers).toHaveLength(1)
})

it('scans a bound station and keeps its readings and edit lock in the owner project', async () => {
  const { data, startBody, state, backendCalls, call, post, start } = await fixture()
  const { handle, live } = await start(other)
  const worker = state.workers[0]!
  const command = data.id('Extend'), home = data.id('Home')
  expect(live).toMatchObject({ ticks: 0, paused: false, values: { [home]: { q: 'good', value: true } } })
  expect(worker.data.initial).toEqual(startBody.values)
  expect(Object.keys(live.values).sort()).toEqual(Object.keys(startBody.values).sort())
  expect(backendCalls.map(call => call.path).sort()).toEqual([
    '/api/plc/line', '/api/plc/project-variables', '/api/plc/sequences/' + sequenceId, '/api/plc/vsims/' + configId,
  ])
  expect(backendCalls.every(call => call.method === 'GET' && call.workspaceId === other &&
    call.proxy === 'line-proxy-token' && call.window === '1')).toBe(true)
  const before = backendCalls.length
  for (const op of ['read', 'stop']) expect((await post(op, { handle })).status).toBe(404)
  expect((await post('start', startBody)).status).toBe(409)
  const control = (op: string) => post('control', { handle, control: { op } }, other)
  expect((await control('pause')).status).toBe(200)
  const updated = { [command]: good(true, timeMs + 1) }
  const write = await post('write', { handle, values: updated }, other)
  expect(write.status).toBe(200)
  expect((await write.json()).live).toMatchObject({ ticks: 0, paused: true, values: updated })
  expect((await post('write', { handle, values: { [omittedId]: good(true) } }, other)).status).toBe(422)
  const step = await control('step')
  expect(step.status).toBe(200)
  expect((await step.json()).live).toMatchObject({ ticks: 1, timeMs: 20, paused: true,
    values: { [home]: { q: 'good', value: false } }, stations: [{ id: configId, frame: { t: 20 } }] })
  expect((await control('resume')).status).toBe(200)
  const read = await post('read', { handle }, other)
  expect(read.headers.get('cache-control')).toBe('no-store')
  expect(await read.json()).toMatchObject({ workspaceId: other, live: { ticks: 1, paused: false, values: updated } })
  for (const path of ['/api/hmi/plc/line', '/api/hmi/plc/l%69ne', '/api/hmi/plc/project-variables',
    '/api/hmi/plc/vsims/' + configId, '/api/hmi/plc/sequences/' + sequenceId]) {
    expect((await call(path + '?workspaceId=' + other, {})).status).toBe(409)
  }
  expect(backendCalls).toHaveLength(before)
  expect((await call('/api/hmi/plc/line?workspaceId=local', {})).status).toBe(200)
  expect((await post('stop', { handle }, other)).status).toBe(200)
  expect(worker.terminated).toBe(true)
  expect((await post('read', { handle }, other)).status).toBe(404)
  expect((await call('/api/hmi/plc/line?workspaceId=' + other, {})).status).toBe(200)
})

it('waits for a pending configuration edit before starting the same project', async () => {
  const { startBody, state, call, post, start, holdPost } = await fixture()
  for (const path of ['/api/plc/line', '/api/plc/project-variables', '/api/plc/vsims/' + configId,
    '/api/plc/sequences/' + sequenceId]) {
    const edit = holdPost(path)
    const saving = call(path.replace('/api/', '/api/hmi/') + '?workspaceId=local', {})
    await edit.arrived
    expect((await post('start', startBody)).status).toBe(409)
    expect(state.workers).toHaveLength(0)
    edit.release()
    expect((await saving).status).toBe(200)
  }
  await start()
  expect(state.workers).toHaveLength(1)
})

it('paces shared input only when the worker falls behind and preserves every edge',async()=>{
  const {data,state,call,post,start,backendCalls}=await fixture()
  const key=data.id('Extend')
  const result=await call(sharing+'start?workspaceId=local',{revision:variablesRevision,name:'产线',ids:[key],values:[sample(good(false))]})
  expect(result.status).toBe(200)
  const {handle}=await start()
  const worker=state.workers[0]!
  const before=backendCalls.length
  const burst=Array.from({length:16},(_,i)=>({[key]:good(i%2===0,timeMs+i)}))
  const pending=burst.map(batch=>state.deliver!(batch))
  expect(pending.slice(0,15)).toEqual(Array(15).fill(undefined))
  expect(pending.at(-1)).toBeInstanceOf(Promise)
  expect(worker.messages.filter(m=>m.op==='update').map(m=>m.changes)).toEqual(burst)
  worker.emit('message',{accepted:16})
  await pending.at(-1)
  expect(state.deliver!(burst[0]!)).toBeUndefined()
  expect(backendCalls).toHaveLength(before)
  const last=burst.map(batch=>state.deliver!(batch)).at(-1)
  expect(last).toBeInstanceOf(Promise)
  expect((await post('stop',{handle})).status).toBe(200)
  await last
})

it('uses existing LS4 runtime inputs and returns model feedback to the same shared points', async () => {
  const { data, state, backendCalls, call, post, start } = await fixture()
  const command = data.id('Extend'), home = data.id('Home')
  const ids = [command, home, data.id('AtEnd'), omittedId]
  const share = (op: string, body: unknown) => call(sharing + op + '?workspaceId=local', body)
  const connected = await share('start', { revision: variablesRevision, name: '本机产线', ids,
    values: [sample(good(true)), sample(good(false)), sample(good(false)), sample(good(false))] })
  expect(connected.status).toBe(200)
  const sharedHandle = (await connected.json()).handle
  const { handle, live } = await start()
  const worker = state.workers[0]!
  expect(worker.data.initial[command]).toEqual(good(true))
  expect(live.values).not.toHaveProperty(omittedId)
  const before = backendCalls.length
  expect((await (await share('read', { handle: sharedHandle })).json()).values[1].slice(0, 2)).toEqual(['good', true])
  const writes = [[0, ...sample(good(false, timeMs + 1))], [3, ...sample(good(true, timeMs + 1))]]
  expect((await share('write', { handle: sharedHandle, writes })).status).toBe(200)
  const read = await post('read', { handle })
  expect((await read.json()).live.values[command]).toEqual(good(false, timeMs + 1))
  expect(worker.messages.filter(m => m.op === 'update').at(-1)?.changes).toEqual({ [command]: good(false, timeMs + 1) })
  expect((await share('write', { handle: sharedHandle, writes: [[0, ...sample(good(true, timeMs + 2))]] })).status).toBe(200)
  expect((await post('control', { handle, control: { op: 'pause' } })).status).toBe(200)
  expect((await post('control', { handle, control: { op: 'step' } })).status).toBe(200)
  expect((await (await share('read', { handle: sharedHandle })).json()).values[1].slice(0, 2)).toEqual(['good', false])
  expect((await post('stop', { handle })).status).toBe(200)
  const after = await (await share('read', { handle: sharedHandle })).json()
  expect(after.values[0]).toEqual(sample(good(true, timeMs + 2)))
  expect(after.values[1].slice(0, 2)).toEqual(['stale', null])
  expect(backendCalls).toHaveLength(before)
})
