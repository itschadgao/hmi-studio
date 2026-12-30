import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import { exportSource, runStation } from '../src/agent/nodeAgent.ts'
import { generate, normalize } from '../src/plc/sequence/engine.ts'

const require = createRequire(import.meta.url)
const { createAgentTools } = require('../agent-tools.cjs')
const sample = (name: string) => JSON.parse(readFileSync(new URL('../../../hmi/plc_defaults/vsim/pick_place/' + name + '.json', import.meta.url), 'utf8'))
const servers: Server[] = []
afterEach(() => { for (const server of servers.splice(0)) { server.close(); server.closeAllConnections() } })

it('exports what the window exports and explains unusable input', () => {
  const sequence = sample('sequence')
  const output = exportSource('sequences', sequence, 'siemens_scl')
  expect(output).toEqual(generate(normalize(sequence), 'siemens_scl'))
  expect(output.content).toContain('FUNCTION_BLOCK')
  expect(() => exportSource('sequences', sequence, 'pdf')).toThrow('siemens_scl')
  expect(() => exportSource('unknown', sequence, 'json')).toThrow()
  const broken = { ...sequence, transitions: sequence.transitions.map((t: object, i: number) => i ? t : { ...t, condition: 'missing AND' }) }
  expect(() => exportSource('sequences', broken, 'codesys_st')).toThrow('错误')
})

it('runs a station with its own logic and every saved fault', async () => {
  const config = { ...sample('vsim'), sequenceId: 'a'.repeat(12) }
  const { report, summary } = await runStation(config, normalize(sample('sequence')), { cycles: 2, maxMs: 120_000 })
  expect(report.baseline?.outcome).toBe('passed')
  expect(summary.baseline).toMatchObject({ outcome: 'passed', cycles: 2 })
  expect(summary.scenarios).toHaveLength(config.faults.length)
  await expect(runStation({ ...config, devices: [] }, normalize(sample('sequence')), { cycles: 1, maxMs: 1000 })).rejects.toThrow('工站还不能运行')
})

type Work = { task: string; args: { config?: { faults: unknown[] }; options?: object } }
class FakeWorker extends EventEmitter { terminate = vi.fn() }

async function start(options: { canRun?: () => boolean; limitMs?: number } = {}) {
  const requests: { path: string; method?: string; window: unknown; body: string }[] = []
  const kernel = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ path: request.url!, method: request.method, window: request.headers['x-hmistudio-window'], body })
    const missing = request.url!.includes('bbbbbbbbbbbb')
    response.writeHead(missing ? 404 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(missing ? { detail: '不存在' } : request.method === 'POST' ? { file: 'D:/x.scl', savedAt: 'now' }
      : { sequenceId: 'c'.repeat(12), faults: [{ id: 'f' }] }))
  })
  await new Promise<void>(done => kernel.listen(0, '127.0.0.1', done))
  const workers: { data: Work; worker: FakeWorker }[] = []
  const tools = createAgentTools({ port: () => (kernel.address() as { port: number }).port, proxyToken: 'p', canRun: () => true, ...options,
    spawnWorker: (data: Work) => { const worker = new FakeWorker(); workers.push({ data, worker }); return worker } })
  const front = createServer((request, response) => void tools.serve(request.url!.slice(1), 'local', request, response,
    (reply: typeof response, status: number, data: unknown) => { reply.writeHead(status); reply.end(JSON.stringify(data)) }))
  await new Promise<void>(done => front.listen(0, '127.0.0.1', done))
  servers.push(kernel, front)
  const post = async (operation: string, body: unknown) => {
    const reply = await fetch('http://127.0.0.1:' + (front.address() as { port: number }).port + '/' + operation,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: reply.status, data: await reply.json() }
  }
  return { requests, workers, post }
}

it('saves results through the kernel, one calculation at a time', async () => {
  const { requests, workers, post } = await start()
  const id = 'a'.repeat(12)
  const first = post('export', { kind: 'sequences', id, format: 'siemens_scl' })
  await vi.waitFor(() => expect(workers).toHaveLength(1))
  expect((await post('run', { id })).status).toBe(409)
  workers[0]!.worker.emit('message', { result: { filename: 'a.scl', content: 'X', help: 'h' } })
  expect((await first).data).toMatchObject({ filename: 'a.scl', file: 'D:/x.scl' })
  expect(requests.at(-1)).toMatchObject({ path: `/api/plc/sequences/${id}/exports?workspaceId=local`, window: '0',
    body: JSON.stringify({ filename: 'a.scl', content: 'X' }) })
  expect(workers[0]!.worker.terminate).toHaveBeenCalled()

  const run = post('run', { id, faults: false, cycles: 3 })
  await vi.waitFor(() => expect(workers).toHaveLength(2))
  expect(workers[1]!.data.args).toMatchObject({ config: { faults: [] }, options: { cycles: 3, maxMs: 600_000 } })
  workers[1]!.worker.emit('message', { result: { report: { name: 'r' }, summary: { name: 's' } } })
  expect((await run).data).toEqual({ name: 's', saved: true, savedAt: 'now' })
  expect(requests.at(-1)).toMatchObject({ path: `/api/plc/vsims/${id}/report?workspaceId=local`, body: '{"name":"r"}' })
})

it('reports bad requests, missing records, failed work and timeouts, and is free afterwards', async () => {
  const { workers, post } = await start({ limitMs: 60 })
  expect((await post('export', { kind: 'projects', id: 'a'.repeat(12), format: 'x' })).status).toBe(422)
  expect((await post('run', { id: 'a'.repeat(12), cycles: 0 })).status).toBe(422)
  expect(await post('export', { kind: 'cams', id: 'b'.repeat(12), format: 'json' })).toEqual({ status: 404, data: { detail: '不存在' } })
  const failed = post('export', { kind: 'cams', id: 'a'.repeat(12), format: 'json' })
  await vi.waitFor(() => expect(workers).toHaveLength(1))
  workers[0]!.worker.emit('message', { error: '不支持格式' })
  expect(await failed).toEqual({ status: 422, data: { detail: '不支持格式' } })
  expect((await post('run', { id: 'a'.repeat(12) })).status).toBe(504)
  expect(workers[1]!.worker.terminate).toHaveBeenCalled()
  const { post: busy } = await start({ canRun: () => false })
  expect((await busy('run', { id: 'a'.repeat(12) })).status).toBe(409)
})
