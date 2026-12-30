'use strict'
// Source exports and unattended station runs for MCP. Records are read from the kernel and results are written through
// the routes the window uses, so version checks and folder rules stay in one place.
const { Worker } = require('node:worker_threads')
const { join, resolve } = require('node:path')

const KINDS = ['sequences', 'timings', 'cams', 'pid-loops', 'sizings', 'motions']
const ID = /^[a-f0-9]{12}$/
const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }) }
const integer = (value, min, max, name) => Number.isInteger(value) && value >= min && value <= max
  ? value : fail(name + '须为 ' + min + ' 到 ' + max + ' 的整数。')

async function body(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) fail('请使用 JSON。', 415)
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > 16 * 1024) fail('请求超过容量。', 413)
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { fail('无效的请求。') }
  return data && typeof data === 'object' && !Array.isArray(data) ? data : fail('无效的请求。')
}

function createAgentTools({ port, proxyToken, canRun, limitMs = 120_000, buildRoot = process.env.HMI_STUDIO_BUILD_ROOT || __dirname,
  spawnWorker = data => new Worker(join(__dirname, 'agent-worker.cjs'), { workerData: data }) }) {
  let active = null

  async function kernel(path, workspaceId, signal, data) {
    const response = await fetch('http://127.0.0.1:' + port() + '/api/plc/' + path + '?workspaceId=' + workspaceId, {
      method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      // Not the window: the open workbench has to notice the new report.
      headers: { 'x-hmistudio-proxy': proxyToken, 'x-hmistudio-window': '0', ...(data ? { 'content-type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) fail(typeof result?.detail === 'string' ? result.detail : '组态内核没有接受请求。', response.status)
    return result
  }

  function work(task, args, signal) {
    return new Promise((done, reject) => {
      const worker = spawnWorker({ buildRoot: resolve(buildRoot), task, args })
      const finish = (settle, value) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        void worker.terminate()
        settle(value)
      }
      const error = (message, status) => finish(reject, Object.assign(new Error(message), { status }))
      const stop = () => error('请求已取消。', 499)
      const timer = setTimeout(() => error('计算超过 ' + limitMs / 1000 + ' 秒，已停止。请减少循环数、仿真时长或故障场景。', 504), limitMs)
      signal.addEventListener('abort', stop, { once: true })
      worker.once('message', reply => reply.error ? error(reply.error, 422) : finish(done, reply.result))
      worker.once('error', reason => error(String(reason?.message || reason), 500))
      worker.once('exit', () => error('计算进程意外结束。', 500))
      if (signal.aborted) stop()
    })
  }

  const operations = {
    async export(data, workspaceId, signal) {
      if (!KINDS.includes(data.kind) || typeof data.id !== 'string' || !ID.test(data.id) || typeof data.format !== 'string') {
        fail('请指定要导出的内容、id 和格式。')
      }
      const record = await kernel(data.kind + '/' + data.id, workspaceId, signal)
      const output = await work('export', { kind: data.kind, record, format: data.format }, signal)
      const saved = data.save === false ? {} :
        await kernel(data.kind + '/' + data.id + '/exports', workspaceId, signal, { filename: output.filename, content: output.content })
      return { ...output, ...saved }
    },
    async run(data, workspaceId, signal) {
      if (typeof data.id !== 'string' || !ID.test(data.id)) fail('请指定工站 id。')
      const options = { cycles: integer(data.cycles ?? 10, 1, 1000, '循环数'), maxMs: integer(data.maxMs ?? 600_000, 1, 3_600_000, '仿真时长') }
      if (!canRun(workspaceId)) fail('请先停止仿真联调，再离线运行工站。', 409)
      const config = await kernel('vsims/' + data.id, workspaceId, signal)
      if (!config.sequenceId) fail('工站还没有关联逻辑。请先用 plc_save_vsim 设置 sequenceId，由外部程序控制的工站用 hmi_start_line。')
      const sequence = await kernel('sequences/' + config.sequenceId, workspaceId, signal)
      if (data.faults === false) config.faults = []
      const { report, summary } = await work('run', { config, sequence, options }, signal)
      if (data.save === false) return { ...summary, saved: false }
      if (!canRun(workspaceId)) fail('运行期间启动了仿真联调，报告没有保存。', 409)
      const { savedAt } = await kernel('vsims/' + data.id + '/report', workspaceId, signal, report)
      return { ...summary, saved: true, savedAt }
    },
  }

  return {
    async serve(operation, workspaceId, request, response, json) {
      const abort = new AbortController()
      response.once('close', () => abort.abort())
      const mine = {}
      try {
        const data = await body(request)
        // One calculation at a time keeps the computer free for the window.
        if (active) fail('另一项导出或运行还没有结束，请稍后再试。', 409)
        active = mine
        const result = await operations[operation](data, workspaceId, abort.signal)
        if (!response.destroyed) json(response, 200, result)
      } catch (error) {
        if (!response.destroyed) json(response, error.status || 500, { detail: String(error.message || '操作失败。').slice(0, 2000) })
      } finally {
        if (active === mine) active = null
      }
    },
  }
}

module.exports = { createAgentTools }
