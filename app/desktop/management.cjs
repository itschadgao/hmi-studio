const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const CLOSE_TIMEOUT_MS = 20_000

// The engine is a child of the existing service, with no network listener or desktop window.
function createManagement({ directory, dataDir, workspaceData, port, preview }) {
  const pending = new Map()
  let serial = 0, child, closing, lastExitClean = true
  // Keep tracking the engine until it exits, even if its request channel fails.
  function fail(active, message) {
    if (child !== active) return
    active.failure ??= message
    for (const { reject } of pending.values()) reject(new Error(active.failure))
    pending.clear()
  }
  function start() {
    if (closing) throw new Error('工作台正在退出')
    if (child) {
      if (child.failure) throw new Error(child.failure)
      return child.proc
    }
    const env = { ...process.env, AIPM_DATA_DIR: dataDir, HMI_STUDIO_PORT: String(port),
      HMI_STUDIO_PM_PREVIEW: preview ? '1' : '0', HMI_STUDIO_WORKSPACE_DATA: workspaceData || '' }
    if (preview) {
      env.USERPROFILE = join(dataDir, 'profile')
      env.HOME = env.USERPROFILE
      env.LOCALAPPDATA = join(dataDir, 'local')
      env.APPDATA = join(dataDir, 'roaming')
      // The spread copy is case sensitive, and Git Bash renames this variable to SYSTEMROOT.
      const system = process.env.SystemRoot
      env.PATH = [join(system, 'System32'), system].join(';')
      delete env.CODEX_HOME
      delete env.CLAUDE_CONFIG_DIR
    }
    let proc
    try {
      proc = spawn(join(directory, 'pm-core.exe'), [], { cwd: directory, windowsHide: true,
        stdio: ['pipe', 'pipe', 'inherit'], env })
    } catch (error) {
      lastExitClean = false
      throw error
    }
    const active = { proc }
    child = active
    active.exited = new Promise(resolve => {
      const finish = code => {
        if (child !== active) return
        lastExitClean = code === 0 && !active.failure && pending.size === 0
        fail(active, '项目管理引擎已退出，请刷新后核对结果')
        child = undefined
        resolve(lastExitClean)
      }
      proc.on('error', () => {
        fail(active, '无法启动项目管理引擎，请检查本机模块是否完整')
        if (!proc.pid) finish(null)
      })
      proc.once('exit', finish)
    })
    proc.stdin.on('error', () => fail(active, '项目管理连接已关闭，请重新核对操作结果'))
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', line => {
      if (child !== active || active.failure) return
      let packet
      try { packet = JSON.parse(line) } catch {
        fail(active, '项目管理返回格式异常，请核实操作结果')
        proc.stdin.end()
        return
      }
      const request = pending.get(packet.id)
      if (!request) return
      pending.delete(packet.id)
      request.resolve(packet)
    })
    return proc
  }

  async function call(request) {
    if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new Error('需要 JSON 请求')
    const chunks = []
    let size = 0
    for await (const part of request) {
      size += part.length
      if (size > 12 * 1024 * 1024) throw new Error('项目管理请求超过 12 MiB')
      chunks.push(part)
    }
    let payload
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('请检查项目管理请求格式') }
    if (!payload || typeof payload.method !== 'string' || !/^[A-Z][a-zA-Z]{1,56}$/.test(payload.method) ||
        !Array.isArray(payload.args) || payload.args.length > 16) throw new Error('无效的项目管理操作')
    if (pending.size >= 128) throw new Error('项目管理正在处理其他操作，请稍后重试')
    const proc = start(), id = ++serial
    const reply = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      proc.stdin.write(JSON.stringify({ id, method: payload.method, args: payload.args }) + '\n')
    })
    // The embedded PM engine also serves older clients whose simulations are global.
    // Its saved summary is historical until the HMI project publishes a new one.
    if (payload.method === 'Automation' && reply.value?.status === 'saved') {
      reply.value.note = '显示上次核对结果。项目仿真、步序或场景有改动时，请更新调试摘要。'
    }
    return reply
  }

  async function serve(path, request, response, json) {
    if (path === 'call' && request.method === 'POST') {
      try { return json(response, 200, await call(request)) }
      catch (e) { return json(response, 422, { detail: e.message }) }
    }
    return json(response, 404, { detail: '没有该项目管理接口' })
  }

  function close() {
    if (closing) return closing
    const active = child
    if (!active) {
      closing = Promise.resolve(lastExitClean)
      return closing
    }
    closing = new Promise(resolve => {
      const timer = setTimeout(resolve, CLOSE_TIMEOUT_MS, false)
      active.exited.then(clean => {
        clearTimeout(timer)
        resolve(clean)
      })
    })
    if (!active.proc.stdin.writableEnded && !active.proc.stdin.destroyed) active.proc.stdin.end()
    return closing
  }
  return { serve, close }
}
module.exports = { createManagement }
