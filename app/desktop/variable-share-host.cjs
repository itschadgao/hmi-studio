'use strict'

const { randomBytes } = require('node:crypto')
const { join, resolve } = require('node:path')
const { TextDecoder } = require('node:util')
const { createVariablePublisher, validateSample } = require('./variable-publisher.cjs')
const { pairLinkScope } = require('./linkscope-control.cjs')

const MAX_VARIABLES = 2000
const MAX_BODY = 256 * 1024
const OPERATIONS = {
  start: ['revision', 'name', 'ids', 'values'],
  read: ['handle'],
  write: ['handle', 'writes'],
  stop: ['handle'],
  pair: ['handle'],
}

class RequestError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

function requireField(condition, message, status = 422) {
  if (!condition) throw new RequestError(message, status)
}

function validText(value, limit, required = true) {
  return typeof value === 'string' && value.length <= limit && (!required || !!value.trim()) &&
    !/[\u0000-\u001f\u007f\ud800-\udfff]|LS[234]-[a-f0-9]{32}/iu.test(value)
}

function hex(value, length) {
  return typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value)
}

async function payload(request, response, op) {
  requireField(Object.hasOwn(OPERATIONS, op), '未知的变量共享操作。', 404)
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    throw new RequestError('变量共享操作仅接受 POST。', 405)
  }
  requireField(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || ''), '变量共享操作需要 JSON。', 415)
  let size = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BODY) {
      request.resume()
      throw new RequestError('变量共享请求过大。', 413)
    }
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new RequestError('变量共享请求不是有效的 JSON。', 422)
  }
  const fields = OPERATIONS[op]
  requireField(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).length === fields.length && fields.every(key => Object.hasOwn(body, key)), '变量共享请求字段不符。')
  if (op === 'start') {
    requireField(hex(body.revision, 24) && validText(body.name, 120), '项目版本或名称无效。')
    requireField(Array.isArray(body.ids) && body.ids.length > 0 && body.ids.length <= MAX_VARIABLES &&
      body.ids.every(id => hex(id, 12)) && new Set(body.ids).size === body.ids.length, '请选择 1 至 2000 个不同的项目变量。')
    requireField(Array.isArray(body.values) && body.values.length === body.ids.length, '初始运行值与所选变量不一致。')
  } else {
    requireField(hex(body.handle, 48), '变量共享会话无效。')
  }
  return body
}

function selectedVariables(definitions, ids) {
  requireField(Array.isArray(definitions) && definitions.length <= MAX_VARIABLES, '项目变量目录无效，请刷新。', 409)
  const selected = new Set(ids)
  const catalog = new Map()
  for (const variable of definitions) {
    if (!selected.has(variable?.id)) continue
    const { id, name, type, unit, source, manual, min, max, periodMs } = variable
    requireField(!catalog.has(id) && validText(name, 64) && validText(unit, 64, false) &&
      ['bool', 'int', 'real'].includes(type), '共享变量目录中有重复或无效的定义，请刷新。', 409)
    catalog.set(id, { id, name, type, unit, source, manual, min, max, periodMs })
  }
  requireField(catalog.size === ids.length, '所选变量已变化，请刷新后重新选择。', 409)
  return ids.map(id => catalog.get(id))
}

function validateWrites(writes, variables) {
  requireField(Array.isArray(writes) && writes.length <= variables.length, '写入的项目变量过多或格式无效。')
  const seen = new Set()
  for (const write of writes) {
    requireField(Array.isArray(write) && write.length === 4, '项目变量写入格式无效。')
    const [index, ...sample] = write
    requireField(Number.isInteger(index) && index >= 0 && index < variables.length && !seen.has(index) &&
      validateSample(variables[index].type, sample), '写入的变量、类型、质量或时间无效。')
    seen.add(index)
  }
}

function createVariableShareHost({ port, proxyToken, license, canStart, onWrites, onReady,
  buildRoot = process.env.HMI_STUDIO_BUILD_ROOT || __dirname, simulate, leaseMs = 180_000,
  createPublisher = createVariablePublisher, pair = pairLinkScope,
}) {
  let current
  let closed = false

  async function loadVariables(workspaceId, revision, ids, signal) {
    const backendPort = port()
    requireField(backendPort, '组态内核正在启动。', 503)
    let config
    try {
      const response = await fetch('http://127.0.0.1:' + backendPort + '/api/plc/project-variables?workspaceId=' + workspaceId, {
        method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'x-hmistudio-proxy': proxyToken, 'x-hmistudio-window': '1' },
      })
      if (!response.ok) throw Error()
      config = await response.json()
    } catch {
      throw new RequestError('无法读取本项目的变量配置，请刷新。', 409)
    }
    requireField(config?.workspaceId === workspaceId && config.revision === revision, '项目变量已变化，请刷新后重新共享。', 409)
    return selectedVariables(config.variables, ids)
  }

  function release(session) {
    if (!session || current !== session) return
    current = undefined
    clearTimeout(session.expiry)
    session.abort.abort()
    session.publisher?.close()
  }

  function renew(session) {
    clearTimeout(session.expiry)
    // Keep background windows working while reclaiming abandoned sessions.
    session.expiry = setTimeout(() => release(session), leaseMs)
    session.expiry.unref()
  }

  function result(workspaceId, { status, syncs, version, values }) {
    return { workspaceId, status, syncs, version, values }
  }

  async function serve(op, workspaceId, request, response, json) {
    let starting
    const abandoned = () => { if (!response.writableEnded) release(starting) }
    try {
      const body = await payload(request, response, op)
      requireField(!closed && !response.destroyed, '变量共享服务或窗口已关闭。', 409)
      if (op !== 'stop') {
        try {
          license.assertFeature('plc')
        } catch {
          if (current?.workspaceId === workspaceId && current.handle === body.handle) release(current)
          throw new RequestError('需要 IO 点表授权。', 403)
        }
      }
      if (op === 'start') {
        requireField(!current && canStart(workspaceId), '已有变量共享、闭环联调或项目变量保存正在进行。', 409)
        starting = current = { workspaceId, handle: randomBytes(24).toString('hex'), abort: new AbortController() }
        response.once('close', abandoned)
        const variables = await loadVariables(workspaceId, body.revision, body.ids, starting.abort.signal)
        requireField(current === starting && !response.destroyed, '变量共享已取消。', 409)
        requireField(body.values.every((sample, index) => validateSample(variables[index].type, sample)), '共享变量的初始运行值、质量或时间无效。')
        starting.variables = variables
        starting.publisher = createPublisher({ project: { id: workspaceId, name: body.name.trim() }, variables,
          ...(onWrites ? { onWrites: changes => onWrites(workspaceId, changes) } : {}),
          values: body.values, simulate: simulate ?? require(join(resolve(buildRoot), 'dist-main', 'plant.cjs')).simulate })
        const { publisher, handle } = starting
        starting.index = new Map(variables.map((v,i)=>[v.id,i]))
        onReady?.(workspaceId)
        renew(starting)
        return json(response, 200, { ...result(workspaceId, publisher.snapshot()), handle, code: publisher.code })
      }
      const session = current
      requireField(session?.workspaceId === workspaceId && session.handle === body.handle, '本项目没有这个变量共享会话。', 404)
      if (op === 'stop') {
        release(session)
        return json(response, 200, { workspaceId })
      }
      if (op === 'pair') {
        renew(session)
        if (session.publisher.snapshot().status !== 'connected') {
          try {
            await pair(session.publisher.code)
          } catch (error) {
            throw new RequestError(error?.linkScope ? error.message : '无法连接 LinkScope，请重试。', 409)
          }
        }
        requireField(current === session, '变量共享已结束。', 409)
        return json(response, 200, result(workspaceId, session.publisher.snapshot()))
      }
      if (op === 'write') validateWrites(body.writes, session.variables)
      const snapshot = op === 'write' ? session.publisher.write(body.writes) : session.publisher.snapshot()
      renew(session)
      return json(response, 200, result(workspaceId, snapshot))
    } catch (error) {
      if (starting) release(starting)
      if (!response.destroyed && !response.writableEnded) {
        const expected = error instanceof RequestError
        return json(response, expected ? error.status : 500, { detail: expected ? error.message : '变量共享操作失败，请重试。' })
      }
    } finally {
      response.off('close', abandoned)
    }
  }

  function image(id) {
    if(!current?.publisher || current.workspaceId!==id)return null
    const samples=current.publisher.snapshot().values
    const values=Object.fromEntries(current.variables.map((v,i)=>{
      const [q,value,timeMs]=samples[i]
      return [v.id,{q,value,timeMs}]
    }))
    return {values,waves:current.publisher.activeWaves()}
  }
  function reflect(id,changes,releaseKeys) {
    if(!current?.publisher || current.workspaceId!==id)return
    const writes=[]
    for(const [key,p] of Object.entries(changes)){
      const i=current.index.get(key)
      if(i!==undefined)writes.push([i,p.q,p.value,p.timeMs])
    }
    if(writes.length)current.publisher.reflect(writes)
    if(releaseKeys)current.publisher.releaseModel(releaseKeys)
  }
  function mask(id,values){
    if(!current?.publisher || current.workspaceId!==id)return
    current.publisher.setForces?.(Object.entries(values).flatMap(([key,p])=>
      current.index.has(key)?[[current.index.get(key),p]]:[]))
  }
  return { serve, image, reflect, mask, active: () => !!current, locked: workspaceId => current?.workspaceId === workspaceId,
    close() { closed = true; release(current) } }
}

module.exports = { createVariableShareHost }
