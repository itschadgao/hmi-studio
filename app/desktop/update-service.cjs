'use strict'
const { promises: fs, readFileSync, existsSync } = require('node:fs')
const { join, resolve, basename } = require('node:path')
const { randomUUID } = require('node:crypto')
const { createGithubReleases } = require('./github-releases.cjs')
const { REPOSITORY, MANIFEST, SIGNATURE, newer, validVersion, readManifest, verifyPackage } = require('./update-signature.cjs')
const defaultChannel = require('./update-public.json').channel === 'test' ? 'test' : 'stable'
const { handOff, removeStage, saveReceipt, failures, readRecord, savePending, clearPending,
  verifyStaged, inProgress } = require('./update-runner.cjs')

const DAY = 24 * 60 * 60 * 1000
const message = error => /^github_[a-z_]+$/.test(error?.code ?? '') || error instanceof UpdateError
  ? error.message : '更新操作未完成。请检查磁盘空间、Windows 用户和网络后重试。'
class UpdateError extends Error {}

function deployment(preview) {
  const root = resolve(__dirname, '..', '..')
  const packaged = existsSync(join(root, 'VERSION.txt'))
  const current = packaged ? readFileSync(join(root, 'VERSION.txt'), 'utf8').trim() : require('./package.json').version
  const local = process.env.LOCALAPPDATA
  const slot = basename(root)
  const supported = !!local && !preview && packaged && process.platform === 'win32' && process.arch === 'x64' &&
    validVersion(current) && (slot === 'Current' || validVersion(slot)) &&
    root.toLowerCase() === resolve(local, 'Programs', 'HMI Studio', slot).toLowerCase() &&
    existsSync(join(root, 'HMIStudio.install.json')) && existsSync(join(root, 'Uninstall.exe'))
  return { current, supported, directory: supported ? join(local, 'HMIStudio-Updates') : '' }
}

async function readAsset(github, release, name, limit, signal) {
  const entry = release.feed ? { size: limit } : release.assets.find(asset => asset.name === name)
  if (!entry || entry.size < 1 || entry.size > limit) throw new UpdateError('发布缺少有效的签名清单，请联系发布人。')
  const chunks = []
  const source = github.discover ? { version: release.version, name } : entry.id
  const count = await github.asset(source, entry.size, signal, part => chunks.push(part))
  if (!release.feed && count !== entry.size) throw new UpdateError('发布清单下载不完整。')
  return Buffer.concat(chunks)
}

async function readSettings(file) {
  let raw
  try { raw = await fs.readFile(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e }
  const data = JSON.parse(raw)
  if (!['stable', 'test'].includes(data?.channel) || typeof data.automatic !== 'boolean' ||
     !(data.lastCheck === null || Number.isSafeInteger(data.lastCheck))) throw new UpdateError('更新设置损坏，请重新保存。')
  return data
}

function createUpdateService({ current, supported, directory, github = createGithubReleases(),
  publicKey, launch = handOff, now = Date.now, installBlocked = () => false }) {
  const settings = join(directory, 'settings.json')
  let cache, installedVersion, recovery, installing = false
  let config, task, candidate, stage, closing = false, writing = false, received = 0
  let phase = 'idle', notice = '', lastAttempt = null
  const initialized = supported ? initialize().catch(() => {
    phase = 'error'; notice = '无法读取更新设置，请检查用户权限或重新配置。'
  }) : Promise.resolve()

  async function ensureDirectory() {
    await fs.mkdir(directory, { recursive: true })
    if (!(await fs.lstat(directory)).isDirectory()) throw new UpdateError('更新目录不可使用链接。')
  }
  async function initialize() {
    await ensureDirectory()
    const previous = await readSettings(settings)
    // Drop older encrypted credentials without ever decrypting them.
    // The channel follows the installed build: preview releases ended with 0.4.14.
    config = { automatic: previous?.automatic ?? true, channel: defaultChannel,
      lastCheck: previous && !('cipher' in previous) ? previous.lastCheck : null }
    if (previous && Object.hasOwn(previous, 'cipher')) await persist(config)
    await recover()
  }
  async function recover() {
    const record = await readRecord(directory, 'pending.json')
    const result = await readRecord(directory, 'result.json')
    const goodResult = validVersion(result?.version) && typeof result.success === 'boolean'
    const matching = record && goodResult && result.id === record.id && result.version === record.version
    if (record && !matching && inProgress(record)) {
      installing = true
      notice = '正在安装新版，请稍候。安装完成后请从开始菜单打开新版。'
      return
    }
    installing = false
    if (record && validVersion(record.version) && !newer(record.version, current)) {
      // A manual upgrade can supersede a previously failed, still cached download.
      await clearPending(directory, record.id)
      if (matching && !result.success) await fs.unlink(join(directory, 'result.json')).catch(() => {})
    }
    if (goodResult && (!record || matching) && (result.success || newer(result.version, current))) {
      lastAttempt = now()
      if (result.success) {
        if (newer(result.version, current)) installedVersion = result.version
        notice = installedVersion ? '已安装 ' + installedVersion + '，当前窗口仍是旧版。请从开始菜单打开新版。'
          : '已成功更新到 ' + current + '。'
      } else {
        phase = 'error'
        notice = '上次更新未安装。' + (Object.hasOwn(failures, result.reason) ? failures[result.reason] : failures.install)
      }
      // Keep the exact failure across restarts until the signed cache is replaced or retried.
      if (!matching || result.success) {
        await fs.unlink(join(directory, 'result.json')).catch(() => {})
      }
    }
    if (!record || (matching && result.success)) return
    if (!newer(record.version, current) || (config.channel === 'stable' && record.channel !== 'stable')) return
    lastAttempt = config.lastCheck ?? now()
    try {
      const checked = await verifyStaged(directory, record, current, publicKey)
      cache = record
      candidate = { ...checked, cached: true }
      phase = 'available'
      notice = (matching ? notice : failures.interrupted) + '已核对保留的安装包。可先检查更新，或重新安排安装此版本。'
    } catch {
      phase = 'error'
      notice = failures.verify
      await clearPending(directory, record.id)
      if (matching) await fs.unlink(join(directory, 'result.json')).catch(() => {})
    }
  }
  async function keepDownload(folder, manifest) {
    const previous = cache
    const id = basename(folder)
    await savePending(directory, id, manifest)
    await fs.unlink(join(directory, 'result.json')).catch(() => {})
    cache = {id, version:manifest.version, channel:manifest.channel, sha256:manifest.sha256}
    if (previous && previous.id !== id) await removeStage(join(directory, previous.id), previous.version)
    stage = folder
    phase = 'ready'; notice = '下次正常退出后安装。请先保存工程，停止仿真和变量共享。'
  }
  async function discardCache() {
    if (!cache) return
    const old = cache
    cache = undefined
    await clearPending(directory, old.id)
    await fs.unlink(join(directory, 'result.json')).catch(() => {})
    await removeStage(join(directory, old.id), old.version)
  }
  async function persist(next) {
    await ensureDirectory()
    const temp = join(directory, randomUUID() + '.tmp')
    try {
      await fs.writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      await fs.rename(temp, settings)
      config = next
    } finally { await fs.unlink(temp).catch(() => {}) }
  }
  function state() {
    const data = candidate?.manifest
    return { current, repository: REPOSITORY, supported, installBlocked: supported && !!stage && installBlocked(),
      ...(installing ? { installing } : {}), ...(installedVersion ? { installedVersion } : {}),
      configured: !!config, automatic: config?.automatic ?? true,
      channel: config?.channel ?? defaultChannel, phase, lastCheck: config?.lastCheck ?? null, message: notice,
      ...(data ? { release: { version: data.version, notes: data.notes, size: data.size, cached: !!candidate.cached } } : {}),
      ...(phase === 'downloading' ? { received } : {}) }
  }
  function run(nextPhase, operation, fallback) {
    phase = nextPhase; notice = ''; received = 0
    const job = { abort: new AbortController() }
    task = job
    const signal = job.abort.signal
    job.done = (async () => {
      try {
        if (!config) throw new UpdateError('请重新保存更新设置。')
        await operation(signal)
      } catch (error) {
        if (signal.aborted) {
          phase = candidate ? 'available' : 'idle'; notice = '已取消。'
        } else {
          if (fallback) {
            candidate = fallback.candidate
            phase = 'available'; notice = fallback.notice + ' 本次检查失败。' + message(error)
          } else {
            phase = 'error'; notice = message(error); candidate = undefined
          }
        }
      } finally { task = undefined }
    })()
  }

  function check() {
    lastAttempt = now()
    installedVersion = undefined
    const cached = candidate?.cached ? candidate : undefined
    const priorNotice = cached ? notice.split(' 本次检查失败。')[0] : ''
    candidate = undefined
    run('checking', async signal => {
      const found = await (github.discover ?? github.latest)(config.channel, current, signal)
      signal.throwIfAborted()
      if (!found) { await persist({ ...config, lastCheck: now() }); phase = 'idle'; notice = '当前没有可用的更高版本。'; return }
      if (!newer(found.version, current) || (config.channel === 'stable' && found.prerelease)) {
        throw new UpdateError('发布版本或通道不符合要求。')
      }
      const description = await readAsset(github, found, MANIFEST, 16384, signal)
      const signature = await readAsset(github, found, SIGNATURE, 128, signal)
      let manifest
      try {
        // A preview feed includes both kinds. A stable client always requires a signed stable release.
        const prerelease = found.prerelease ?? (config.channel === 'test' && JSON.parse(description.toString('utf8')).channel === 'test')
        manifest = readManifest(description, signature, { version: found.version, prerelease }, publicKey)
      }
      catch { throw new UpdateError('无法验证发布签名或版本，请联系发布人。') }
      if (cache && cache.sha256 === manifest.sha256 && cache.version === manifest.version && cache.channel === manifest.channel) {
        const checked = await verifyStaged(directory, cache, current, publicKey)
        signal.throwIfAborted()
        await persist({ ...config, lastCheck: now() })
        candidate = { ...checked, cached: true }
        phase = 'available'; notice = priorNotice || '本机已有通过校验的安装包，无需重新下载。'
        return
      }
      const asset = found.feed ? { size: manifest.size } : found.assets.find(item => item.name === manifest.file)
      if (!asset || asset.size !== manifest.size) throw new UpdateError('安装包与发布清单不一致。')
      signal.throwIfAborted()
      await persist({ ...config, lastCheck: now() })
      signal.throwIfAborted()
      const id = github.discover ? { version: manifest.version, name: manifest.file } : asset.id
      candidate = { description, signature, manifest, id }
      phase = 'available'; notice = '发布清单已验签。下载后将再次核对安装文件。'
    }, cached ? { candidate: cached, notice: priorNotice } : undefined)
  }

  function download() {
    if (phase !== 'available' || !candidate) throw new UpdateError('请先检查可用更新。')
    if (candidate.cached && cache) {
      run('downloading', async signal => {
        let checked
        try { checked = await verifyStaged(directory, cache, current, publicKey) }
        catch {
          await discardCache()
          throw new UpdateError(failures.verify)
        }
        signal.throwIfAborted()
        await keepDownload(checked.folder, checked.manifest)
      })
      return
    }
    const { description, signature, manifest, id } = candidate
    run('downloading', async signal => {
      const folder = join(directory, randomUUID())
      await ensureDirectory()
      await fs.mkdir(folder)
      try {
        const stream = await fs.open(join(folder, manifest.file), 'wx')
        let count
        try {
          count = await github.asset(id, manifest.size, signal, async part => {
            signal.throwIfAborted()
            if (received + part.length > manifest.size) throw new UpdateError('文件大小超出清单。')
            await stream.writeFile(part)
            received += part.length
          })
          await stream.sync()
        } finally { await stream.close() }
        if (count !== manifest.size || received !== count) throw new UpdateError('安装包下载不完整。')
        try { await verifyPackage(folder, manifest) }
        catch { throw new UpdateError('安装包与签名清单不符，已停止更新。') }
        await fs.writeFile(join(folder, MANIFEST), description, { flag: 'wx' })
        await fs.writeFile(join(folder, SIGNATURE), signature, { flag: 'wx' })
        signal.throwIfAborted()
        await keepDownload(folder, manifest)
      } finally {
        if (stage !== folder) await removeStage(folder, manifest.version)
      }
    })
  }

  async function dispatch(input) {
    await initialized
    if (!supported || closing) throw new UpdateError('当前环境不支持在线更新。')
    if (installing) throw new UpdateError('正在安装新版，请等待安装完成。')
    if (writing) throw new UpdateError('更新设置正在处理，请稍后重试。')
    writing = true
    try {
      const action = input?.action
      if (action === 'cancel') {
        if (task) { task.abort.abort(); await task.done }
        if (stage) {
          stage = undefined
          if (candidate.cached) candidate = undefined
          phase = candidate ? 'available' : 'idle'
          notice = '已取消本次安装。'
          await discardCache()
        }
        return state()
      }
      if (task || stage) throw new UpdateError('请先完成或取消当前更新。')
      if (action === 'configure') {
        const { channel, automatic } = input
        if (Object.keys(input).some(key => !['action', 'channel', 'automatic'].includes(key)) ||
            !['stable', 'test'].includes(channel) || typeof automatic !== 'boolean') {
          throw new UpdateError('请只设置更新通道和自动检查。')
        }
        const switched = channel !== config?.channel
        await persist({ automatic, channel, lastCheck: switched ? null : config?.lastCheck ?? null })
        if (switched) {
          candidate = undefined
          await discardCache()
        }
        if (automatic && !closing) check()
        else if (!candidate) { phase = 'idle'; notice = '已关闭自动检查，可手动检查更新。' }
      } else if (!config) throw new UpdateError('请重新保存更新设置。')
      else if (action === 'check') check()
      else if (action === 'download') download()
      else throw new UpdateError('未知更新操作。')
      return state()
    } finally { writing = false }
  }

  async function status() {
    await initialized
    if (installing) {
      recovery ??= recover().finally(() => { recovery = undefined })
      await recovery
    }
    const checkedAt = lastAttempt ?? config?.lastCheck
    const interval = phase === 'error' ? 30 * 60 * 1000 : DAY
    if (supported && !installing && !installedVersion && !closing && !writing && config?.automatic && !task && !stage && (phase !== 'available' || candidate?.cached) &&
        (checkedAt == null || now() - checkedAt >= interval || checkedAt > now())) check()
    return state()
  }
  async function serve(request, response, json) {
    try {
      if (request.method === 'GET') return json(response, 200, await status())
      if (request.method !== 'POST' || !/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
        return json(response, 400, { detail: '更新操作须使用 JSON。' })
      }
      let size = 0
      const parts = []
      for await (const part of request) {
        size += part.length
        if (size > 4096) throw new UpdateError('请求超出允许长度。')
        parts.push(part)
      }
      return json(response, 200, await dispatch(JSON.parse(Buffer.concat(parts).toString('utf8'))))
    } catch (error) { return json(response, 422, { detail: message(error) }) }
  }
  async function close(approved, reason = 'interrupted') {
    closing = true
    task?.abort.abort()
    await task?.done
    if (!stage) return
    const folder = stage, { version, channel, sha256 } = candidate.manifest
    stage = undefined
    try {
      if (approved) {
        await launch(folder, version, channel, sha256)
        return
      }
    } catch { reason = 'launch' }
    await saveReceipt(directory, version, false, reason, basename(folder))
  }
  return { status, serve, dispatch, close, settled: () => task?.done ?? Promise.resolve(), pending: () => !!stage }
}
module.exports = { createUpdateService, deployment }
