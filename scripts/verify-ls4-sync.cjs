'use strict'

const { spawn } = require('node:child_process')
const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto')
const { join } = require('node:path')
const { performance } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')
const { TextDecoder } = require('node:util')
const { createVariablePublisher } = require('../app/desktop/variable-publisher.cjs')

const frameLimit = 2 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
const usage = 'node .\\scripts\\verify-ls4-sync.cjs [--period 20|50] [--points 3..2000] [--seconds 1..300] [--clock model|timer]'

class CheckError extends Error {}

function check(condition, message) {
  if (!condition) throw new CheckError(message)
}

function getOptions(args) {
  const options = { period: 50, points: 3, seconds: 10, clock: 'model' }
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--clock') {
      check(['model', 'timer'].includes(args[i + 1]), usage)
      options.clock = args[i + 1]
      continue
    }
    const key = args[i].slice(2)
    check(args[i].startsWith('--') && key !== 'clock' && Object.hasOwn(options, key) && /^\d+$/.test(args[i + 1] ?? ''), usage)
    options[key] = Number(args[i + 1])
  }
  check([20, 50].includes(options.period) && options.points >= 3 && options.points <= 2000 &&
    options.seconds >= 1 && options.seconds <= 300, usage)
  return options
}

function createPeer(hash) {
  const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(__dirname, 'verify-ls4-pipe.ps1')], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  })
  child.on('error', () => child.stdout.destroy())
  child.stdin.on('error', () => child.stdout.destroy())
  const exit = new Promise(resolve => child.once('close', resolve))
  const source = child.stdout[Symbol.asyncIterator]()
  let remaining = Buffer.alloc(0)

  async function read(count) {
    const bytes = Buffer.allocUnsafe(count)
    let used = 0
    while (used < count) {
      if (!remaining.length) {
        const chunk = await source.next()
        check(!chunk.done, '隔离管道已关闭。')
        remaining = chunk.value
      }
      const copied = remaining.copy(bytes, used, 0, Math.min(count - used, remaining.length))
      remaining = remaining.subarray(copied)
      used += copied
    }
    return bytes
  }

  async function withDeadline(operation, waitMs) {
    const timeout = setTimeout(() => child.stdout.destroy(new CheckError('LS4 隔离请求超时。')), waitMs)
    try {
      return await operation()
    } finally {
      clearTimeout(timeout)
    }
  }

  child.stdin.write(hash, 'ascii')
  return {
    ready: () => withDeadline(async () => check((await read(1))[0] === 1, '隔离管道未就绪。'), 10000),
    request: message => withDeadline(async () => {
      const body = Buffer.from(JSON.stringify(message), 'utf8')
      check(body.length > 0 && body.length <= frameLimit, '请求帧长度无效。')
      const packet = Buffer.allocUnsafe(body.length + 4)
      packet.writeUInt32LE(body.length)
      body.copy(packet, 4)
      child.stdin.write(packet)
      const count = (await read(4)).readUInt32LE()
      check(count > 0 && count <= frameLimit, '应答帧长度无效。')
      const result = JSON.parse(utf8.decode(await read(count)))
      check(!remaining.length, '收到多余的应答字节。')
      check(result?.v === 4 && result.id === message.id && result.ok === true, `LS4 ${message.op} 应答失败。`)
      return result
    }, 3000),
    async close() {
      child.stdin.end()
      child.stdout.destroy()
      const timeout = setTimeout(() => child.kill(), 1000)
      try {
        await exit
      } finally {
        clearTimeout(timeout)
      }
    },
  }
}

function createFixture(pointCount) {
  const format = (i) => (i + 1).toString(16).padStart(12, '0')
  const signals = [
    { name: '温度', type: 'real', unit: '°C', value: 23.5 },
    { name: '开关', type: 'bool', unit: '', value: false },
    { name: '计数', type: 'int', unit: '', value: 7 },
  ]
  const synthesis = Array.from({ length: pointCount }, (_, i) => {
    const { name, type, unit, value } = signals[i % signals.length]
    return { variable: { id: format(i), name: i < 3 ? name : `${name} ${i + 1}`, type, unit, source: 'manual' }, value }
  })
  const time = Date.now()
  return {
    project: { id: 'local', name: 'HMI Studio LS4 隔离基准' },
    variables: synthesis.map(({ variable }) => variable),
    values: synthesis.map(({ value }) => ['good', value, time]),
  }
}

function match(actual, expected, message) {
  check(Array.isArray(actual) && actual.length === expected.length && actual.every((value, i) => value === expected[i]), message)
}

async function authenticate(peer, code, project, variables) {
  const nonce = randomBytes(16).toString('hex')
  const hello = await peer.request({ v: 4, id: 1, op: 'hello', nonce })
  const { session, proof } = hello
  check(typeof session === 'string' && /^[0-9a-f]{32}$/.test(session) &&
    typeof proof === 'string' && /^[0-9a-f]{64}$/.test(proof), '握手格式无效。')
  const digest = role => createHmac('sha256', code).update(`${role}:${nonce}:${session}`, 'ascii').digest()
  check(timingSafeEqual(Buffer.from(proof, 'hex'), digest('HMI')), 'HMI 身份验证失败。')
  const catalog = await peer.request({ v: 4, id: 2, op: 'catalog', session, proof: digest('LS').toString('hex') })
  check(catalog.session === session && catalog.project?.id === project.id && catalog.project?.name === project.name &&
    Array.isArray(catalog.signals) && catalog.signals.length === variables.length, '共享目录无效。')
  for (const [index, signal] of catalog.signals.entries()) {
    const { id, name, type, unit } = variables[index]
    check(signal?.id === id && signal.name === name && signal.type === type && signal.unit === unit &&
      Object.keys(signal).length === 4, '共享目录与测试变量不符。')
  }
  let id = 2
  return async (writes = []) => {
    const result = await peer.request({ v: 4, id: ++id, op: 'sync', session, writes })
    check(result.session === session && Array.isArray(result.values) && result.values.length === variables.length, '同步应答目录错误。')
    for (const [index, ...reading] of writes) match(result.values[index], reading, '同步应答未准确回显写入。')
    return result
  }
}

async function verifyValues(publisher, sync, fixture, writeEvents) {
  const initial = await sync()
  initial.values.forEach((reading, i) => match(reading, fixture.values[i], '初始快照不符。'))

  const at = Date.now()
  const manual = ['good', 26, at]
  publisher.write([[0, ...manual]])
  const events = writeEvents()
  for (let i = 0; i < 3; i++) match((await sync()).values[0], manual, '空写轮询覆盖了手动值。')
  check(writeEvents() === events, '空写轮询触发了写入通知。')

  const forced = ['good', 39.5, at + 1]
  publisher.setForces([[0, { q: forced[0], value: forced[1], timeMs: forced[2] }]])
  const remote = ['good', 31.75, at + 2]
  const response = await sync([[0, ...remote], [1, 'good', true, at + 2], [2, 'good', 120, at + 2]])
  check(response.forced?.length === 1, '强制列表无效。')
  match(response.forced[0], [0, ...forced], '底层回执没有并列保留强制值。')
  match((await sync()).values[0], forced, '空写读取未提供有效强制值。')
  match(publisher.snapshot().values[0], forced, '发布器快照未应用强制覆盖。')

  publisher.setForces([])
  const released = await sync()
  check(!Object.hasOwn(released, 'forced'), '解除后仍返回强制覆盖。')
  match(released.values[0], remote, '解除后未恢复最后一次底层写入。')

  const bad = ['bad', null, at + 3]
  const stale = ['stale', null, at + 4]
  await sync([[1, ...bad], [2, ...stale]])
  const quality = await sync()
  match(quality.values[1], bad, '后续读取未保留坏值和样本时间。')
  match(quality.values[2], stale, '后续读取未保留过期状态和样本时间。')

  const model = ['good', 8, Date.now()]
  publisher.reflect([[2, ...model]])
  match((await sync()).values[2], model, '同步读取未提供最新模型样本。')
}

function stats(values) {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const at = fraction => Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(3))
  const mean = Number((values.reduce((total, value) => total + value, 0) / values.length).toFixed(3))
  return { mean, p50: at(0.5), p95: at(0.95), max: at(1) }
}

// Use the same monotonic pulse source as the line worker unless comparing Node timer jitter.
async function* schedule({ clock, targetPeriodMs: period, expectedRequests }) {
  if (clock === 'timer') {
    const first = performance.now() + period
    for (let tick = 0; tick < expectedRequests; tick++) {
      const due = first + tick * period
      while (performance.now() < due) await delay(due - performance.now())
      tick += Math.floor((performance.now() - due) / period)
      yield tick
    }
    return
  }
  const home = join(__dirname, '..', 'hmi')
  const pulse = spawn(process.env.HMI_STUDIO_PYTHON || join(home, '.venv', 'Scripts', 'python.exe'),
    ['-I', '-B', '-S', '-u', join(home, 'backend', 'closed_loop_clock.py'), String(period)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  pulse.on('error', () => pulse.stdout.destroy())
  let tail = Buffer.alloc(0)
  try {
    for await (const chunk of pulse.stdout) {
      const packet = tail.length ? Buffer.concat([tail, chunk]) : chunk
      const complete = packet.length - packet.length % 8
      tail = packet.subarray(complete)
      if (complete) yield Number(packet.readBigUInt64LE(complete - 8))
    }
    throw new CheckError('模型时钟未能持续运行，请检查本机已有的 Python 环境。')
  } finally {
    pulse.kill()
  }
}

async function measure(sync, publisher, report) {
  const sentGaps = []
  const responseTimes = []
  let next = 0
  let previous
  let model
  let remote
  try {
    for await (const tick of schedule(report)) {
      report.missedBeats += Math.min(tick, report.expectedRequests) - next
      if (tick >= report.expectedRequests) break
      next = tick + 1

      const writes = []
      if (report.requests % 4 === 0) {
        model = ['good', 9 + report.requests, Date.now()]
        publisher.reflect([[2, ...model]])
      }
      if (report.requests % 11 === 0) {
        remote = ['good', report.requests % 2 === 0, Date.now()]
        writes.push([1, ...remote])
        report.writeRequests++
      }
      const started = performance.now()
      if (previous !== undefined) sentGaps.push(started - previous)
      previous = started
      report.requests++
      const result = await sync(writes)
      responseTimes.push(performance.now() - started)
      match(result.values[2], model, '连续同步未读到最新模型样本。')
      match(result.values[1], remote, '连续空写轮询覆盖了底层写入。')
      if (next === report.expectedRequests) break
    }
  } finally {
    report.sendIntervalMs = stats(sentGaps)
    report.roundTripMs = stats(responseTimes)
    report.responses = responseTimes.length
    report.overPeriod = responseTimes.filter(ms => ms > report.targetPeriodMs).length
  }
  check(report.requests > 0, '计时期间没有完成 Sync 请求。')
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(usage)
    return
  }
  const options = getOptions(process.argv.slice(2))
  check(process.platform === 'win32', '此基准需要 Windows 和 PowerShell 7。')
  const report = {
    targetPeriodMs: options.period, points: options.points, seconds: options.seconds, clock: options.clock,
    expectedRequests: options.seconds * 1000 / options.period, requests: 0, writeRequests: 0,
    missedBeats: 0, errors: 0, sendIntervalMs: null, roundTripMs: null,
    transport: 'Windows named pipe via local test relay', hardRealtime: false,
  }
  const fixture = createFixture(options.points)
  const code = `LS4-${randomBytes(16).toString('hex')}`
  const hash = createHash('sha256').update(code, 'ascii').digest('hex')
  const peer = createPeer(hash)
  let publisher
  try {
    await peer.ready()
    let writeEvents = 0
    publisher = createVariablePublisher({ ...fixture, code, onWrites: () => { writeEvents++ } })
    const sync = await authenticate(peer, code, fixture.project, fixture.variables)
    await verifyValues(publisher, sync, fixture, () => writeEvents)
    await measure(sync, publisher, report)
  } catch (error) {
    report.errors++
    report.error = error instanceof CheckError ? error.message : 'LS4 隔离验证失败。'
    process.exitCode = 1
  } finally {
    publisher?.close()
    await peer.close()
    console.log(JSON.stringify(report))
  }
}

module.exports = { createPeer, authenticate, stats }
if (require.main === module) main().catch(error => {
  console.error(error instanceof CheckError ? error.message : 'LS4 隔离验证无法启动。')
  process.exitCode = 1
})
