// Read-only Windows IPC. The pilot and live routes use different protocol versions and pipe names.
const net = require('node:net')
const { TextDecoder } = require('node:util')

const MAX_BYTES = 1024 * 1024
const SOURCE = 'demo-weigh'
const symbol = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const pairingCode = value => typeof value === 'string' && /^LS2-[a-f0-9]{32}$/.test(value)
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000
const displayText = (value, max) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value)
class LinkScopeError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}
function requireValid(condition, message, status) {
  if (!condition) throw new LinkScopeError(message, status)
}

// One outstanding request per connection. Allocate only after checking the complete length header.
function openPipe(pipe, timeoutMs, { version = 1, onClose, signal } = {}) {
  const socket = net.createConnection({ path: '\\\\.\\pipe\\' + pipe })
  let pending, failure, serial = 0
  const header = Buffer.alloc(4)
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const abort = () => close()

  function close(error = new LinkScopeError('LinkScope 会话已关闭', 409)) {
    if (failure) return
    failure = error
    signal?.removeEventListener('abort', abort)
    socket.destroy()
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      pending = undefined
    }
    onClose?.()
  }
  socket.on('error', error => close(new LinkScopeError(version === 1
    ? 'LinkScope 本机通道不可用 · ' + (error.code || 'IPC')
    : 'LinkScope 本机通道不可用，请确认已启用数据共享')))
  socket.on('close', () => close())
  socket.on('end', () => close(new LinkScopeError('LinkScope 会话已断开')))
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  socket.on('data', chunk => {
    try {
      const p = pending
      requireValid(p, '未请求的 LinkScope 响应')
      let offset = 0
      if (!p.payload) {
        offset = chunk.copy(header, p.received, 0, 4 - p.received)
        p.received += offset
        if (p.received < 4) return
        const size = header.readUInt32LE()
        requireValid(size > 0 && size <= MAX_BYTES, 'LinkScope 帧长度无效')
        p.payload = Buffer.alloc(size)
        p.received = 0
      }
      requireValid(p.received + chunk.length - offset <= p.payload.length, '同一请求包含额外数据')
      p.received += chunk.copy(p.payload, p.received, offset)
      if (p.received < p.payload.length) return
      let reply
      try { reply = JSON.parse(utf8.decode(p.payload)) }
      catch { throw new LinkScopeError('LinkScope 返回的 UTF-8 或 JSON 无效') }
      requireValid(object(reply) && reply.v === version && reply.id === p.id, '协议版本或响应序号不一致')
      if (reply.ok !== true) {
        if (version === 1) throw new LinkScopeError('LinkScope 请求失败 · ' + (symbol(reply.code) ? reply.code : 'invalid_reply'))
        if (reply.code === 'stale_session' || reply.code === 'revision_changed') {
          throw new LinkScopeError('LinkScope 会话或目录已变化，请重新配对', 409)
        }
        throw new LinkScopeError('LinkScope 拒绝了只读请求，请检查数据共享设置')
      }
      clearTimeout(p.timer)
      pending = undefined
      p.resolve(reply)
    } catch (error) { close(error) }
  })

  async function request(op, args) {
    if (failure) throw failure
    requireValid(!pending, '上一次读取尚未完成')
    const id = ++serial
    const bytes = Buffer.from(JSON.stringify({ v: version, id, op, ...args }), 'utf8')
    requireValid(bytes.length <= MAX_BYTES, 'LinkScope 请求过大')
    const packet = Buffer.alloc(bytes.length + 4)
    packet.writeUInt32LE(bytes.length)
    bytes.copy(packet, 4)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(new LinkScopeError('LinkScope 请求超时，会话已停止', 504)), timeoutMs)
      pending = { id, resolve, reject, timer, received: 0 }
      socket.write(packet)
    })
  }
  return { request, close }
}

function checkCatalog(signals, named = false) {
  requireValid(Array.isArray(signals) && signals.length >= 1 && signals.length <= 256, '无效的信号目录')
  const types = new Map()
  for (const row of signals) {
    requireValid(object(row) && symbol(row.key) && !types.has(row.key)
      && ['bool', 'int', 'real'].includes(row.type) && displayText(row.unit, 64)
      && (!named || displayText(row.name, 120)), '信号定义无效或重复')
    types.set(row.key, row.type)
  }
  return types
}

function checkValue(sample, type) {
  if (!object(sample)) return false
  if (sample.q === 'bad' || sample.q === 'stale') return sample.value === null
  if (sample.q !== 'good') return false
  if (type === 'bool') return typeof sample.value === 'boolean'
  return type === 'int' ? Number.isSafeInteger(sample.value) : Number.isFinite(sample.value)
}

async function connectLinkScope({ pipe, timeoutMs = 3000 } = {}) {
  requireValid(process.platform === 'win32', '本机命名管道联测仅适用于 Windows')
  requireValid(typeof pipe === 'string' && /^LinkScope\.HMI\.Test\.[0-9a-f]{32}$/.test(pipe), '请指定独立的 LinkScope 测试管道短名')
  requireValid(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000, '超时时间无效')
  const channel = openPipe(pipe, timeoutMs)
  try {
    const hello = await channel.request('hello', { client: 'HMIStudio', sourceId: SOURCE })
    const { session, revision, mode, sourceId, periodMs, capabilities } = hello
    requireValid(symbol(session) && symbol(revision) && sourceId === SOURCE && mode === 'demo' && periodMs === 20
      && Array.isArray(capabilities) && capabilities.includes('catalog') && capabilities.includes('read')
      && capabilities.every(symbol), 'LinkScope 数据源、会话或能力不匹配')
    const info = Object.freeze({ session, revision, mode, sourceId, periodMs, capabilities: Object.freeze(capabilities) })

    function checkSession(reply) {
      requireValid(reply.session === session && reply.revision === revision, 'LinkScope 会话或目录已变化，请重新核对')
    }
    const catalog = await channel.request('catalog', { session, revision })
    checkSession(catalog)
    const types = checkCatalog(catalog.signals)
    const signals = Object.freeze(catalog.signals.map(({ key, type, unit }) => Object.freeze({ key, type, unit })))
    let after = 0, lastTime, reading = false

    async function read(keys, limit = 32) {
      requireValid(!reading, '上一次读取尚未完成')
      requireValid(Array.isArray(keys) && keys.length >= 1 && keys.length <= 64
        && new Set(keys).size === keys.length && keys.every(key => types.has(key)), '信号键为空、重复或不在目录中')
      requireValid(Number.isSafeInteger(limit) && limit >= 1 && limit <= 64, '每次可读取 1 至 64 帧')
      const selected = keys.slice()
      reading = true
      try {
        const batch = await channel.request('read', { session, revision, after, limit, keys: selected })
        checkSession(batch)
        requireValid(batch.gap === false && Array.isArray(batch.frames) && batch.frames.length <= limit,
          'LinkScope 数据缺失或返回帧数不符')
        // Commit the cursor only after the whole batch has passed validation.
        let seq = after, time = lastTime
        const frames = batch.frames.map(frame => {
          requireValid(object(frame) && Number.isSafeInteger(frame.seq) && frame.seq === seq + 1
            && Number.isSafeInteger(frame.timeMs) && frame.timeMs > 0
            && (time === undefined || frame.timeMs - time === periodMs), '样本缺帧、回退或时间间隔异常')
          requireValid(object(frame.values) && Object.keys(frame.values).length === selected.length,
            '样本信号数量不符')
          const values = Object.fromEntries(selected.map(key => {
            const sample = frame.values[key]
            requireValid(Object.hasOwn(frame.values, key) && checkValue(sample, types.get(key)), '信号类型或质量无效 · ' + key)
            return [key, Object.freeze({ q: sample.q, value: sample.value })]
          }))
          seq = frame.seq
          time = frame.timeMs
          return Object.freeze({ seq, timeMs: time, values: Object.freeze(values) })
        })
        after = seq
        lastTime = time
        return Object.freeze(frames)
      } catch (error) {
        channel.close(error)
        throw error
      } finally { reading = false }
    }
    return Object.freeze({ info, signals, read, close: () => channel.close() })
  } catch (error) {
    channel.close(error)
    throw error
  }
}

async function connectLiveLinkScope({ code, timeoutMs = 3000, signal, onClose } = {}) {
  requireValid(process.platform === 'win32', 'LinkScope 本机命名管道需要 Windows', 503)
  requireValid(pairingCode(code), 'LinkScope 配对码格式无效', 422)
  requireValid(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000, '超时时间无效', 422)
  // Renderer input never names a pipe or sends a protocol operation.
  const channel = openPipe('LinkScope.HMI.Live.' + code.slice(4), timeoutMs, { version: 2, signal, onClose })
  try {
    const hello = await channel.request('hello', { client: 'HMIStudio' })
    const { session, sourceId, revision, periodMs, mode, name, capabilities } = hello
    requireValid(symbol(session) && symbol(sourceId) && symbol(revision) && ['live', 'demo'].includes(mode)
      && Number.isSafeInteger(periodMs) && periodMs >= 1 && periodMs <= 60000 && displayText(name, 120) && name.trim()
      && Array.isArray(capabilities) && capabilities.includes('catalog') && capabilities.includes('read')
      && capabilities.every(symbol), 'LinkScope 数据源、会话或能力不匹配')
    const info = Object.freeze({ sourceId, revision, periodMs, name, mode })

    function checkSession(reply) {
      requireValid(reply.session === session && reply.revision === revision, 'LinkScope 会话或目录已变化，请重新配对', 409)
    }
    const catalog = await channel.request('catalog', { session, revision })
    checkSession(catalog)
    const types = checkCatalog(catalog.signals, true)
    const signals = Object.freeze(catalog.signals.map(({ key, type, unit, name }) => Object.freeze({ key, type, unit, name: name.trim() ? name : key })))
    let after = 0, lastTime, reading = false

    async function read(keys, limit = 32) {
      requireValid(!reading, '上一次 LinkScope 读取尚未完成', 409)
      requireValid(Array.isArray(keys) && keys.length >= 1 && keys.length <= 64
        && new Set(keys).size === keys.length && keys.every(key => types.has(key)), '信号键为空、重复或不在目录中', 422)
      requireValid(Number.isSafeInteger(limit) && limit >= 1 && limit <= 64, '每次可读取 1 至 64 帧', 422)
      const selected = keys.slice()
      reading = true
      try {
        const batch = await channel.request('read', { session, revision, after, limit, keys: selected })
        checkSession(batch)
        if (batch.gap === true) throw new LinkScopeError('LinkScope 数据有缺口，请重新配对', 409)
        requireValid(batch.gap === false && Array.isArray(batch.frames) && batch.frames.length <= limit,
          'LinkScope 返回的帧数或缺口字段无效')
        // The first snapshot may start at the latest sequence. Subsequent batches must be contiguous.
        let seq = after, time = lastTime
        const frames = batch.frames.map(frame => {
          requireValid(object(frame) && Number.isSafeInteger(frame.seq) && frame.seq > 0
            && (seq === 0 || frame.seq === seq + 1) && timestamp(frame.timeMs) && frame.timeMs > 0
            && (time === undefined || frame.timeMs > time), 'LinkScope 样本缺帧、回退或时间无效')
          requireValid(object(frame.values) && Object.keys(frame.values).length === selected.length, 'LinkScope 样本信号数量不符')
          const values = Object.fromEntries(selected.map(key => {
            const sample = frame.values[key]
            requireValid(Object.hasOwn(frame.values, key) && checkValue(sample, types.get(key))
              && timestamp(sample.timeMs) && sample.timeMs <= frame.timeMs, 'LinkScope 信号类型、质量或时间无效')
            return [key, Object.freeze({ q: sample.q, value: sample.value, timeMs: sample.timeMs })]
          }))
          seq = frame.seq
          time = frame.timeMs
          return Object.freeze({ seq, timeMs: time, values: Object.freeze(values) })
        })
        after = seq
        lastTime = time
        return Object.freeze(frames)
      } catch (error) {
        channel.close(error)
        throw error
      } finally { reading = false }
    }
    return Object.freeze({ info, signals, read, close: () => channel.close() })
  } catch (error) {
    channel.close(error)
    throw error
  }
}

module.exports = { connectLinkScope, connectLiveLinkScope, LinkScopeError, pairingCode }
