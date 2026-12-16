const { randomBytes } = require('node:crypto')
const { TextDecoder } = require('node:util')
const { connectLiveLinkScope, LinkScopeError, pairingCode } = require('./linkscope.cjs')

const MAX_BODY = 16 * 1024
const handleFormat = /^[a-f0-9]{48}$/
const tokenFormat = /^[a-zA-Z0-9_.-]{1,96}$/
const fields = {
  connect: ['code'],
  read: ['handle', 'keys', 'limit'],
  close: ['handle'],
}

async function readBody(request, action) {
  if (!/^application\/json(?:\s*;[^\r\n]*)?$/i.test(request.headers['content-type'] || '')) {
    throw new LinkScopeError('LinkScope 请求须使用 JSON', 415)
  }
  const chunks = []
  let bytes = 0
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    bytes += part.length
    if (bytes > MAX_BODY) {
      request.resume()
      throw new LinkScopeError('LinkScope 请求过大', 413)
    }
    chunks.push(part)
  }
  let body
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))) }
  catch { throw new LinkScopeError('LinkScope 请求 JSON 无效', 400) }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields[action].includes(key))) {
    throw new LinkScopeError('LinkScope 请求字段无效', 422)
  }
  if (action === 'connect') {
    if (!pairingCode(body.code)) throw new LinkScopeError('LinkScope 配对码格式无效', 422)
    return body
  }
  if (typeof body.handle !== 'string' || !handleFormat.test(body.handle)) throw new LinkScopeError('LinkScope 句柄无效', 422)
  if (action === 'read') {
    const { keys, limit = 32 } = body
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 64 || new Set(keys).size !== keys.length
        || keys.some(key => typeof key !== 'string' || !tokenFormat.test(key))
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 64) {
      throw new LinkScopeError('LinkScope 信号键无效，或读取数量不在 1 至 64 范围内', 422)
    }
  }
  return body
}

function createLinkScopeSessions({ timeoutMs = 3000, idleMs = 120_000 } = {}) {
  let active = null
  let stopped = false

  function release(entry = active) {
    if (!entry || entry !== active) return
    active = null
    clearTimeout(entry.timer)
    entry.abort.abort()
  }

  function idle(entry) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => release(entry), idleMs)
    entry.timer.unref()
  }

  function owned(workspaceId, handle) {
    if (!active?.client || active.workspaceId !== workspaceId || active.handle !== handle) {
      throw new LinkScopeError('当前项目没有此 LinkScope 会话，请重新配对', 404)
    }
    return active
  }

  function checkLicence(license, workspaceId) {
    try { license.assertFeature('plc') }
    catch {
      if (active?.workspaceId === workspaceId) release()
      throw new LinkScopeError('当前授权不含 IO 点表模块', 403)
    }
  }

  async function connect(workspaceId, code, requestSignal) {
    if (stopped || requestSignal.aborted) throw new LinkScopeError('本机读数会话已停止', 409)
    if (active && !active.client) throw new LinkScopeError('正在连接 LinkScope，请等待配对完成', 409)
    release()
    const entry = { workspaceId, handle: randomBytes(24).toString('hex'), abort: new AbortController(), reading: false }
    active = entry
    const cancel = () => release(entry)
    requestSignal.addEventListener('abort', cancel, { once: true })
    try {
      entry.client = await connectLiveLinkScope({ code, timeoutMs, signal: entry.abort.signal, onClose: cancel })
      if (active !== entry) throw new LinkScopeError('LinkScope 会话已关闭', 409)
      idle(entry)
      return { workspaceId, handle: entry.handle, info: entry.client.info, signals: entry.client.signals }
    } catch (error) {
      release(entry)
      throw error
    } finally { requestSignal.removeEventListener('abort', cancel) }
  }

  async function read(workspaceId, body, requestSignal) {
    const entry = owned(workspaceId, body.handle)
    if (requestSignal.aborted) throw new LinkScopeError('本机读数请求已取消', 409)
    if (entry.reading) throw new LinkScopeError('上一次 LinkScope 读取尚未完成', 409)
    entry.reading = true
    clearTimeout(entry.timer)
    const cancel = () => release(entry)
    requestSignal.addEventListener('abort', cancel, { once: true })
    try {
      const frames = await entry.client.read(body.keys, body.limit)
      if (active !== entry) throw new LinkScopeError('LinkScope 会话已关闭', 409)
      return { workspaceId, handle: entry.handle, frames }
    } finally {
      requestSignal.removeEventListener('abort', cancel)
      entry.reading = false
      if (active === entry) idle(entry)
    }
  }

  async function serve(action, workspaceId, request, response, json, license) {
    const requestAbort = new AbortController()
    const cancelRequest = () => { if (!response.writableFinished) requestAbort.abort() }
    response.once('close', cancelRequest)
    try {
      if (action !== 'close') checkLicence(license, workspaceId)
      const body = await readBody(request, action)
      if (requestAbort.signal.aborted || response.destroyed) return
      if (action === 'close') {
        release(owned(workspaceId, body.handle))
        return json(response, 200, { closed: true })
      }
      const result = action === 'connect' ? await connect(workspaceId, body.code, requestAbort.signal)
        : await read(workspaceId, body, requestAbort.signal)
      checkLicence(license, workspaceId)
      if (!response.destroyed) return json(response, 200, result)
    } catch (error) {
      if (!response.destroyed) return json(response, error instanceof LinkScopeError ? error.status : 502, {
        detail: error instanceof LinkScopeError ? error.message : 'LinkScope 本机请求未完成，请重新配对',
      })
    } finally { response.off('close', cancelRequest) }
  }

  return { serve, active: () => !!active, close: () => { stopped = true; release() } }
}

module.exports = { createLinkScopeSessions }
