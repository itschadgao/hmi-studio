const net = require('node:net')
const { performance } = require('node:perf_hooks')
const { TextDecoder } = require('node:util')

const MAX_BODY = 1024 * 1024
const EXCHANGE_HEADER = 24
const POINT_BYTES = 9
const FIRST_BEAT_MS = 2000
const MAGIC = Buffer.from('LSX3')
const PERIODS = new Set([10, 20, 50, 100])
const TYPES = new Set(['bool', 'int', 'real'])
const CAPABILITIES = ['publish', 'exchange', 'binary']
const PAIRING_CODE = /^LS3-[0-9a-f]{32}$/
const SESSION_ID = /^[0-9a-f]{32}$/
const REVISION_ID = /^[0-9a-f]{64}$/
const SIGNAL_ID = /^[0-9a-f]{12}$/
const PORT = /^[A-Za-z_][A-Za-z0-9_]{0,95}$/
const SENSITIVE_TEXT = /\p{Cc}|\p{Cf}|LS[123]-[0-9a-f]{32}|LinkScope\.HMI\.|\\[^\\\s]+\\pipe\\/iu

class SimWireError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

function requireValid(condition, message, status) {
  if (!condition) throw new SimWireError(message, status)
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const string = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
const uint32 = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff
const bodySize = count => EXCHANGE_HEADER + POINT_BYTES * count
const cycleLimit = periodMs => Math.max(500, 10 * periodMs)
const timeoutError = () => new SimWireError('LinkScope 仿真交换超时，联动已结束', 504)
const closedError = () => new SimWireError('LinkScope 仿真会话已关闭，请重新配对', 409)

function checkPeerText(value, min, max, tokens) {
  requireValid(string(value, min, max) && !SENSITIVE_TEXT.test(value)
    && !tokens.some(token => value.toLowerCase().includes(token)), 'LinkScope 返回的仿真说明无效')
  return value
}

function validatePublish(input) {
  requireValid(object(input), '仿真目录无效', 422)
  const { project, revision, periodMs, signals } = input
  requireValid(object(project) && (project.id === 'local' || matches(project.id, SESSION_ID))
    && string(project.name, 1, 120) && matches(revision, REVISION_ID) && PERIODS.has(periodMs), '仿真项目、修订或周期无效', 422)
  requireValid(Array.isArray(signals) && signals.length >= 1 && signals.length <= 2000, '仿真目录需要 1 至 2000 个点', 422)
  const ids = new Set()
  const ports = new Set()
  const commands = []
  const feedbacks = []
  const rows = []
  for (const row of signals) {
    requireValid(object(row), '仿真信号定义无效', 422)
    const { id, name, port, type, unit, direction } = row
    requireValid(matches(id, SIGNAL_ID) && !ids.has(id) && string(name, 1, 96)
      && matches(port, PORT) && !ports.has(port.toLowerCase()) && TYPES.has(type)
      && string(unit, 0, 64) && (direction === 'command' || direction === 'feedback'), '仿真信号定义无效或重复', 422)
    ids.add(id)
    ports.add(port.toLowerCase())
    rows.push({ id, name, port, type, unit, direction })
    const group = direction === 'command' ? commands : feedbacks
    group.push(type)
    requireValid(group.length <= 1000, '每个仿真方向最多 1000 个点', 422)
  }
  return { request: { project: { id: project.id, name: project.name }, revision, periodMs, signals: rows }, commands, feedbacks }
}

function encodeExchange(values, types, run, seq, timeMs) {
  requireValid(uint32(run) && uint32(seq) && Number.isSafeInteger(timeMs) && timeMs > 0, '仿真反馈帧标识无效', 422)
  requireValid(Array.isArray(values) && values.length === types.length, '仿真反馈点数与目录不符', 422)
  const body = Buffer.allocUnsafe(bodySize(types.length))
  MAGIC.copy(body)
  body.writeUInt32LE(run, 4)
  body.writeUInt32LE(seq, 8)
  body.writeUInt32LE(types.length, 12)
  body.writeBigInt64LE(BigInt(timeMs), 16)
  for (let index = 0; index < types.length; index++) {
    const type = types[index]
    const value = values[index]
    const valid = type === 'bool' ? typeof value === 'boolean' : type === 'int' ? Number.isSafeInteger(value) : Number.isFinite(value)
    requireValid(valid, '仿真反馈值类型或范围无效', 422)
    const offset = EXCHANGE_HEADER + POINT_BYTES * index
    body[offset] = 0
    body.writeDoubleLE(type === 'bool' ? Number(value) : value, offset + 1)
  }
  return body
}

function decodeExchange(body, types, run, seq, periodMs, now) {
  requireValid(body.length === bodySize(types.length) && body.subarray(0, 4).equals(MAGIC)
    && body.readUInt32LE(4) === run && body.readUInt32LE(8) === seq
    && body.readUInt32LE(12) === types.length, 'LinkScope 命令帧标识或点数不一致')
  const timeMs = Number(body.readBigInt64LE(16))
  requireValid(Number.isSafeInteger(timeMs) && timeMs > 0 && Math.abs(timeMs - now) <= cycleLimit(periodMs), 'LinkScope 命令帧时钟超出容差')
  return types.map((type, index) => {
    const offset = EXCHANGE_HEADER + POINT_BYTES * index
    const quality = body[offset]
    const value = body.readDoubleLE(offset + 1)
    requireValid(quality === 0 || ((quality === 1 || quality === 2) && value === 0), 'LinkScope 命令点质量编码无效')
    requireValid(quality === 0, 'LinkScope 命令点质量异常，联动已结束')
    const valid = type === 'bool' ? value === 0 || value === 1 : type === 'int' ? Number.isSafeInteger(value) : Number.isFinite(value)
    requireValid(valid, 'LinkScope 命令点类型或范围无效')
    return type === 'bool' ? value === 1 : value
  })
}

// Read one length-delimited response at a time and reject any unsolicited bytes.
function openPipe(path, signal, onClose) {
  const socket = net.createConnection({ path })
  const header = Buffer.alloc(4)
  let pending
  let failure
  const abort = () => close()

  function close(error = closedError()) {
    if (failure) return
    failure = error
    signal?.removeEventListener('abort', abort)
    socket.destroy()
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      pending = undefined
    }
    onClose()
  }

  const disconnected = () => close(new SimWireError('LinkScope 本机仿真通道已断开或不可用'))
  socket.on('error', disconnected)
  socket.on('end', disconnected)
  socket.on('close', disconnected)
  socket.on('data', chunk => {
    try {
      const response = pending
      requireValid(response, '收到未经请求的 LinkScope 仿真响应')
      if (performance.now() > response.deadline) throw timeoutError()
      let offset = 0
      if (!response.body) {
        offset = chunk.copy(header, response.received, 0, 4 - response.received)
        response.received += offset
        if (response.received < 4) return
        const length = header.readUInt32LE()
        requireValid(length > 0 && length <= MAX_BODY && (response.size === undefined || length === response.size), 'LinkScope 仿真帧长度无效')
        response.body = Buffer.alloc(length)
        response.received = 0
      }
      requireValid(response.received + chunk.length - offset <= response.body.length, '同一 LinkScope 请求收到额外数据')
      response.received += chunk.copy(response.body, response.received, offset)
      if (response.received !== response.body.length) return
      const result = response.decode(response.body)
      clearTimeout(response.timer)
      pending = undefined
      response.resolve(result)
    } catch (error) {
      close(error instanceof SimWireError ? error : new SimWireError('LinkScope 仿真响应无法解析'))
    }
  })
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })

  async function request(body, timeoutMs, decode, size) {
    if (failure) throw failure
    requireValid(!pending && body.length > 0 && body.length <= MAX_BODY, '仿真通道请求冲突或过大', 409)
    const packet = Buffer.allocUnsafe(body.length + 4)
    packet.writeUInt32LE(body.length)
    body.copy(packet, 4)
    return new Promise((resolve, reject) => {
      const deadline = performance.now() + timeoutMs
      const timer = setTimeout(() => close(timeoutError()), timeoutMs)
      pending = { resolve, reject, received: 0, size, decode, deadline, timer }
      try { socket.write(packet) }
      catch { disconnected() }
    })
  }

  return { request, close, check: () => { if (failure) throw failure } }
}

async function connectSim({ code, timeoutMs = 3000, signal } = {}) {
  requireValid(process.platform === 'win32', 'LinkScope 仿真本机通道需要 Windows', 503)
  requireValid(matches(code, PAIRING_CODE), 'LinkScope 仿真配对码格式无效', 422)
  requireValid(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000, '仿真请求超时时间无效', 422)
  requireValid(signal === undefined || signal instanceof AbortSignal, '仿真取消信号无效', 422)
  if (signal?.aborted) throw closedError()

  const token = code.slice(4)
  let watchdog
  let deadline
  let channel
  try { channel = openPipe('\\\\.\\pipe\\LinkScope.HMI.Sim.' + token, signal, () => clearTimeout(watchdog)) }
  catch { throw new SimWireError('LinkScope 本机仿真通道不可用') }

  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let serial = 0
  let session
  let publication
  let run
  let lastSeq = 0
  let busy = false

  function control(op, args, validate) {
    const id = ++serial
    const body = Buffer.from(JSON.stringify({ v: 3, id, op, ...args }))
    return channel.request(body, timeoutMs, bytes => {
      const reply = JSON.parse(utf8.decode(bytes))
      requireValid(object(reply) && reply.v === 3 && reply.id === id, 'LinkScope 仿真协议版本或响应序号不一致')
      requireValid(reply.ok === true || reply.ok === false, 'LinkScope 仿真响应状态无效')
      requireValid(reply.ok, 'LinkScope 拒绝了仿真请求，请核对软 PLC 和映射', 409)
      requireValid(session === undefined || reply.session === session, 'LinkScope 仿真会话已变化', 409)
      return validate(reply)
    })
  }

  async function operation(task) {
    channel.check()
    if (busy) {
      const error = new SimWireError('LinkScope 仿真请求重叠，联动已结束', 409)
      channel.close(error)
      throw error
    }
    busy = true
    try { return await task() }
    catch (error) {
      const failure = error instanceof SimWireError ? error : new SimWireError('LinkScope 仿真操作失败')
      channel.close(failure)
      throw failure
    } finally { busy = false }
  }

  const name = await operation(() => control('hello', { client: 'HMIStudio' }, reply => {
    requireValid(matches(reply.session, SESSION_ID) && reply.mode === 'softplc'
      && Array.isArray(reply.capabilities) && reply.capabilities.length === CAPABILITIES.length
      && CAPABILITIES.every(item => reply.capabilities.includes(item)), 'LinkScope 仿真模式或能力不匹配')
    session = reply.session
    return checkPeerText(reply.name, 1, 100, [token, session])
  }))

  function checkRevision(reply, revision) {
    requireValid(reply.revision === revision, 'LinkScope 仿真目录修订已变化', 409)
  }

  function revisionArgs() {
    requireValid(publication, '请先发布仿真目录', 409)
    return { session, revision: publication.request.revision }
  }

  function watchForBeat(limit) {
    deadline = performance.now() + limit
    watchdog = setTimeout(() => channel.close(timeoutError()), limit)
  }

  const publish = input => operation(async () => {
    requireValid(run === undefined, '运行中不能修改仿真目录', 409)
    const next = validatePublish(input)
    const counts = await control('publish', { session, ...next.request }, reply => {
      checkRevision(reply, next.request.revision)
      requireValid(reply.commands === next.commands.length && reply.feedbacks === next.feedbacks.length, 'LinkScope 仿真目录点数不一致')
      return { commands: reply.commands, feedbacks: reply.feedbacks }
    })
    publication = next
    return counts
  })

  const status = () => operation(() => {
    const args = revisionArgs()
    return control('status', args, reply => {
      checkRevision(reply, args.revision)
      requireValid(typeof reply.ready === 'boolean', 'LinkScope 仿真映射状态无效')
      return { ready: reply.ready, mapping: checkPeerText(reply.mapping, 0, 240, [token, session]) }
    })
  })

  const start = () => operation(async () => {
    requireValid(run === undefined, '仿真联动已经启动', 409)
    const args = revisionArgs()
    const started = await control('start', args, reply => {
      checkRevision(reply, args.revision)
      requireValid(uint32(reply.run) && reply.periodMs === publication.request.periodMs, 'LinkScope 仿真运行标识或周期无效')
      return { run: reply.run, periodMs: reply.periodMs }
    })
    channel.check()
    run = started.run
    watchForBeat(FIRST_BEAT_MS)
    return started
  })

  const exchange = (feedback, seq) => operation(async () => {
    requireValid(run !== undefined && uint32(seq) && seq === lastSeq + 1, '仿真反馈帧重复、缺失或尚未开始', 409)
    if (performance.now() > deadline) throw timeoutError()
    clearTimeout(watchdog)
    const { request: { periodMs }, feedbacks, commands } = publication
    const body = encodeExchange(feedback, feedbacks, run, seq, Date.now())
    if (performance.now() > deadline) throw timeoutError()
    const limit = cycleLimit(periodMs)
    const values = await channel.request(body, lastSeq === 0 ? FIRST_BEAT_MS : limit,
      bytes => decodeExchange(bytes, commands, run, seq, periodMs, Date.now()), bodySize(commands.length))
    channel.check()
    lastSeq = seq
    watchForBeat(limit)
    return values
  })

  async function stop() {
    await operation(async () => {
      if (run !== undefined) {
        clearTimeout(watchdog)
        const args = { ...revisionArgs(), run }
        await control('stop', args, reply => {
          checkRevision(reply, args.revision)
          requireValid(reply.run === run, 'LinkScope 仿真结束响应不匹配')
        })
      }
      channel.close()
    })
  }

  return Object.freeze({ name, publish, status, start, exchange, stop, close: () => channel.close() })
}

module.exports = { connectSim, encodeExchange, decodeExchange }
