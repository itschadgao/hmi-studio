import { EventEmitter, once } from 'node:events'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const file = require.resolve('../management.cjs')
const processes: Engine[] = []

class Engine extends EventEmitter {
  pid: number | undefined = 123
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly kill = vi.fn()

  constructor() {
    super()
    processes.push(this)
  }
}

function fixture(engine = new Engine()) {
  const spawn = vi.spyOn(require('node:child_process'), 'spawn').mockReturnValue(engine)
  delete require.cache[file]
  const { createManagement } = require(file)
  const management = createManagement({ directory: tmpdir(), dataDir: tmpdir(), port: 18878 })
  const call = () => {
    const request = Object.assign(Readable.from([Buffer.from('{"method":"Overview","args":[]}')]), {
      method: 'POST', headers: { 'content-type': 'application/json' },
    })
    return management.serve('call', request, {}, (_response: object, status: number, body: unknown) => ({ status, body }))
  }
  return { engine, management, spawn, call }
}

afterEach(() => {
  delete require.cache[file]
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const engine of processes.splice(0)) {
    engine.stdin.destroy()
    engine.stdout.destroy()
  }
})

it('reports clean close without spawning an unused engine', async () => {
  const { management, spawn, call } = fixture()
  const closing = management.close()
  expect(management.close()).toBe(closing)
  await expect(closing).resolves.toBe(true)
  expect((await call()).status).toBe(422)
  expect(spawn).not.toHaveBeenCalled()
})

it('closes the input once and waits for the in-flight call and a clean engine exit', async () => {
  const { engine, management, call } = fixture()
  const written = once(engine.stdin, 'data')
  const reply = call()
  await written
  const end = vi.spyOn(engine.stdin, 'end')
  const closing = management.close()
  expect(management.close()).toBe(closing)
  expect(end).toHaveBeenCalledOnce()
  engine.stdout.write('{"id":1,"value":"finished"}\n')
  await expect(reply).resolves.toMatchObject({ status: 200, body: { value: 'finished' } })
  engine.emit('exit', 0, null)
  await expect(closing).resolves.toBe(true)
  expect(engine.kill).not.toHaveBeenCalled()
})

it.each([
  [1, null],
  [null, 'SIGTERM'],
])('reports an abnormal engine exit with code %s and signal %s', async (code, signal) => {
  const { engine, management, call } = fixture()
  const written = once(engine.stdin, 'data')
  const reply = call()
  await written
  engine.emit('exit', code, signal)
  expect((await reply).status).toBe(422)
  await expect(management.close()).resolves.toBe(false)
})

it('reports an incomplete close when the engine exits with a request unanswered', async () => {
  const { engine, management, call } = fixture()
  const written = once(engine.stdin, 'data')
  const reply = call()
  await written
  const closing = management.close()
  engine.emit('exit', 0, null)
  expect((await reply).status).toBe(422)
  await expect(closing).resolves.toBe(false)
})

it('finishes closing if the engine fails to spawn without an exit event', async () => {
  const { engine, management, call } = fixture()
  engine.pid = undefined
  const written = once(engine.stdin, 'data')
  const reply = call()
  await written
  const closing = management.close()
  engine.emit('error', new Error('spawn failed'))
  expect((await reply).status).toBe(422)
  await expect(closing).resolves.toBe(false)
})

it('times out a still-running engine and leaves it alone after its input fails', async () => {
  vi.useFakeTimers()
  const { engine, management, spawn, call } = fixture()
  const written = once(engine.stdin, 'data')
  const reply = call()
  await written
  engine.stdin.emit('error', new Error('broken pipe'))
  expect((await reply).status).toBe(422)
  expect((await call()).status).toBe(422)
  expect(spawn).toHaveBeenCalledOnce()

  const closing = management.close()
  const completed = vi.fn()
  void closing.then(completed)
  await vi.advanceTimersByTimeAsync(19_999)
  expect(completed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await expect(closing).resolves.toBe(false)
  expect(engine.kill).not.toHaveBeenCalled()
  engine.emit('exit', 0, null)
  expect(management.close()).toBe(closing)
})
