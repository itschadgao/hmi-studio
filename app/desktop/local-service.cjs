const { spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { createInterface } = require('node:readline')
const { setTimeout: sleep } = require('node:timers/promises')
const { createGateway } = require('./gateway.cjs')
const { createManagement } = require('./management.cjs')
const { createUpdateService, deployment } = require('./update-service.cjs')

function waitForBackend(child, signal) {
  return new Promise((resolve, reject) => {
    const output = createInterface({ input: child.stdout })
    let lastMessage = ''
    const aborted = () => finish(signal.reason)
    const exited = code => finish(new Error(lastMessage || '组态内核已退出 (' + code + ')'))
    const timer = setTimeout(() => finish(new Error('组态内核启动超时。' + lastMessage)), 25_000)

    function finish(error, value) {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      child.off('exit', exited)
      output.close()
      child.stdout.resume()
      if (error) reject(error)
      else resolve(value)
    }

    child.once('error', finish)
    child.once('exit', exited)
    signal.addEventListener('abort', aborted, { once: true })
    output.on('line', line => {
      try {
        const message = JSON.parse(line)
        if (message.type === 'backend-listening') finish(null, message.port)
        else lastMessage = message.message || message.error || lastMessage
      } catch {
        lastMessage = line
      }
    })
  })
}

function createLocalService({ dataDir, port, onUnexpectedExit, allowTauriIpc = false }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本机服务端口须在 1024 到 65535 之间')
  const hmiRoot = resolve(__dirname, '..', '..', 'hmi')
  const buildRoot = process.env.HMI_STUDIO_BUILD_ROOT ? resolve(process.env.HMI_STUDIO_BUILD_ROOT) : __dirname
  const frontend = join(buildRoot, 'dist')
  const python = process.env.HMI_STUDIO_PYTHON || join(hmiRoot, '.venv', 'Scripts', 'python.exe')
  if (!existsSync(python)) throw new Error('找不到 Python 环境：' + python)
  if (!existsSync(join(frontend, 'index.html'))) throw new Error('找不到工作台构建产物，请先构建 HMI 工作台')
  const { HmiLicense } = require(join(buildRoot, 'dist-main', 'license.cjs'))
  const instance = randomUUID()
  const rendererToken = randomBytes(32).toString('hex')
  const proxyToken = randomBytes(32).toString('hex')
  const preview = process.env.HMI_STUDIO_PM_PREVIEW !== '0'
  const management = createManagement({
    directory: join(__dirname, 'pm-module', 'engine'), port, preview, workspaceData: dataDir,
    dataDir: preview ? join(dataDir, 'project-management') : process.env.AIPM_DATA_DIR || join(process.env.LOCALAPPDATA, 'AIProjectManager'),
  })
  const updates = createUpdateService({ ...deployment(preview || !allowTauriIpc),
    installBlocked: () => gateway.updateBlocked() })
  const gateway = createGateway({ port, instance, rendererToken, proxyToken, management, updates, license: new HmiLicense(dataDir), allowTauriIpc })
  const abort = new AbortController()
  let backend
  let closed
  let ready = false

  async function start() {
    try { await gateway.listen() } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
      throw new Error('本机端口 ' + port + ' 已被占用。请关闭旧应用，或为这次启动选择其他端口。')
    }
    if (abort.signal.aborted) {
      gateway.close()
      abort.signal.throwIfAborted()
    }
    backend = spawn(python, ['-m', 'backend.entry', '--serve', '--port', '0', '--instance', instance, '--data-dir', dataDir], {
      cwd: hmiRoot,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', HMI_STUDIO_PROXY_TOKEN: proxyToken,
        HMI_STUDIO_FRONTEND: frontend, HMI_STUDIO_ALLOWED_ORIGINS: gateway.origin },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    backend.stdin.on('error', () => {})
    backend.stderr.pipe(process.stderr, { end: false })
    backend.once('exit', () => { if (ready && !abort.signal.aborted) onUnexpectedExit?.() })
    const backendPort = await waitForBackend(backend, abort.signal)
    for (let attempt = 0; attempt < 60; attempt++) {
      if (backend.exitCode !== null || backend.signalCode !== null) break
      abort.signal.throwIfAborted()
      try {
        const response = await fetch('http://127.0.0.1:' + backendPort + '/api/health', {
          headers: { 'X-HMIStudio-Proxy': proxyToken },
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(500)]),
        })
        if (response.ok && (await response.json()).instance === instance) {
          abort.signal.throwIfAborted()
          gateway.setBackendPort(backendPort)
          ready = true
          return
        }
      } catch { /* Uvicorn may still be starting. */ }
      await sleep(250, undefined, { signal: abort.signal })
    }
    throw new Error('组态内核未进入就绪状态')
  }

  function close(approved = false) {
    if (closed) return closed
    const blocked = gateway.updateBlocked()
    const allowed = ready && approved && !blocked && updates.pending()
    abort.abort()
    gateway.close()
    const backendClosed = new Promise(resolve => {
      if (!backend?.pid || backend.exitCode !== null || backend.signalCode !== null) return resolve(false)
      // Tauri waits 35 s in total. Leave time for the worker to acknowledge the hand-off.
      const timer = setTimeout(() => {
        resolve(false)
        backend.kill()
      }, 27_000)
      backend.once('exit', code => { clearTimeout(timer); resolve(code === 0) })
      backend.stdin.end(JSON.stringify({ type: 'shutdown' }) + '\n')
    })
    const drained = Promise.all([backendClosed, management.close()])
    closed = allowed ? drained.then(([clean, completed]) => {
      const reason = !clean ? 'backend' : !completed ? 'management' : undefined
      return updates.close(!reason, reason)
    }, () => updates.close(false, 'backend'))
      : Promise.all([drained, updates.close(false, blocked ? 'blocked' : 'interrupted')])
    return closed
  }

  return {
    start, close,
    origin: gateway.origin,
    rendererToken,
    mcpConfig: { command: python, args: [join(hmiRoot, 'mcp_stdio.py'), '--server', gateway.origin, '--standalone'] },
  }
}

async function main() {
  let service
  try {
    const [, , dataDir, port] = process.argv
    if (!dataDir) throw new Error('缺少桌面应用数据目录')
    service = createLocalService({
      port: Number(port), dataDir: resolve(dataDir), allowTauriIpc: true,
      onUnexpectedExit: () => {
        console.error('组态内核已退出，请重新启动应用')
        void service.close().finally(() => process.exit(1))
      },
    })
    let shutdown = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => { if (shutdown.length < 32) shutdown += chunk })
    process.stdin.once('end', () => void service.close(shutdown === 'approved-exit\n').finally(() => process.exit(0)))
    process.stdin.resume()
    await service.start()
    console.log(JSON.stringify({
      origin: service.origin,
      rendererToken: service.rendererToken,
      mcpConfig: service.mcpConfig,
    }))
  } catch (error) {
    await service?.close()
    console.error(error.message)
    process.exit(1)
  }
}

module.exports = { createLocalService }
if (require.main === module) void main()
