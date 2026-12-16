'use strict'
const { spawn, execFile } = require('node:child_process')
const { promises: fs } = require('node:fs')
const { join, basename, dirname, resolve } = require('node:path')
const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const { setTimeout: sleep } = require('node:timers/promises')
const { MANIFEST, SIGNATURE, newer, fileName, readManifest, verifyPackage } = require('./update-signature.cjs')

const stageName = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
async function plain(directory) {
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('更新暂存目录无效。')
}
async function removeStage(folder, version) {
  if (!stageName.test(basename(folder))) return
  try {
    await plain(dirname(folder))
    await plain(folder)
    for (const name of [MANIFEST, SIGNATURE, fileName(version)]) {
      await fs.unlink(join(folder, name)).catch(() => {})
    }
    await fs.rmdir(folder)
  } catch { /* Leave unknown files, links and files still in use untouched. */ }
}

const failures = {
  interrupted: '上次更新没有完成退出交接。',
  blocked: '仿真、共享、外部数据源或变量写入尚未停止。',
  backend: '组态内核未正常退出，请等待导出和原厂操作完成后重试。',
  management: '项目管理任务未正常结束，请先完成资料和项目操作。',
  launch: '安装进程未就绪，请检查 Node.js 和 Windows 运行权限。',
  timeout: '工作台未在规定时间内退出。',
  verify: '安装前再次验签或文件校验失败，请重新下载。',
  install: '安装程序未正常完成，请检查安装目录、磁盘空间和运行环境。',
  destination: '目标目录已存在，请核对现有的 HMI Studio 安装。',
  locked: '正在使用旧版文件。请先退出其他 HMI Studio 窗口及其 MCP 服务，再重新安排安装。',
  runtime: '新版启动自检未通过，请检查 Node.js、Python 和 WebView2。',
  libraries: '新版缺少当前 Python 的配套库。请手动安装新版，首次启动时按提示确认，或使用标准 Python 3.14 x64。',
  incomplete: '未检测到完整的新版程序，请核对已安装应用或重新安排安装。',
  shortcut: '新版程序已写入，但快捷方式创建失败，请检查开始菜单和目标目录。',
  staging: '未能准备或提交程序目录。请核对安装窗口的提示和文件夹写入权限。',
  space: '磁盘空间不足。请释放当前用户所在磁盘的空间后重试。',
  inventory: '当前安装登记与文件清单不一致，已停止覆盖。请核对已安装应用和程序目录。',
  conflict: '目标中有同名改动或版本较新。请保留并核实原文件。',
  layout: '新版文件不完整或安装路径含有目录链接。请核实安装位置与安装包。',
  helper: '无法运行安装迁移程序。请检查 Python、Windows PowerShell 和临时目录权限。',
  registration: '新版已写入，但应用登记失败。请检查当前用户的卸载项写入权限。',
}
async function writeRecord(directory, name, data) {
  await plain(directory)
  const temp = join(directory, randomUUID() + '.tmp')
  try {
    await fs.writeFile(temp, JSON.stringify(data), {flag: 'wx', mode: 0o600})
    await fs.rename(temp, join(directory, name))
  } finally { await fs.unlink(temp).catch(() => {}) }
}

async function readSmall(directory, name, limit) {
  await plain(directory)
  const path = join(directory, name)
  const stat = await fs.lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error('更新记录无效。')
  return fs.readFile(path)
}

async function saveReceipt(directory, version, success, reason, id) {
  try {
    await writeRecord(directory, 'result.json', { version, success, id,
      reason: success ? undefined : Object.hasOwn(failures, reason) ? reason : 'install' })
  } catch { /* A receipt can never authorize a new installation. */ }
}

// A pending record references a signed package. It never authorizes execution.
async function savePending(directory, id, manifest, worker) {
  const { version, channel, sha256 } = manifest
  if (!stageName.test(id)) throw new Error('暂存编号无效。')
  await writeRecord(directory, 'pending.json', { id, version, channel, sha256, worker, at: Date.now() })
}
async function readRecord(directory, name) {
  try { return JSON.parse((await readSmall(directory, name, 2048)).toString('utf8')) }
  catch { return null }
}
async function clearPending(directory, id) {
  const record = await readRecord(directory, 'pending.json')
  if (record?.id === id) await fs.unlink(join(directory, 'pending.json')).catch(() => {})
}
async function verifyStaged(directory, record, current, publicKey) {
  const {id, version, channel, sha256} = record
  if (typeof id !== 'string' || !stageName.test(id) || !newer(version, current) ||
      !['stable','test'].includes(channel)) throw new Error('无效的待安装版本。')
  const folder = join(directory, id)
  await plain(directory)
  const description = await readSmall(folder, MANIFEST, 16384)
  const signature = await readSmall(folder, SIGNATURE, 128)
  const manifest = readManifest(description, signature, { version, prerelease: channel === 'test' }, publicKey)
  if (manifest.sha256 !== sha256) throw new Error('更新包已变更。')
  const file = await verifyPackage(folder, manifest)
  return { description, signature, manifest, folder, file }
}

function inProgress(record) {
  if (!Number.isSafeInteger(record?.worker) || record.worker < 2 || !Number.isSafeInteger(record.at) ||
      Math.abs(Date.now() - record.at) > 12 * 60 * 1000) return false
  try { process.kill(record.worker, 0); return true } catch (error) { return error.code === 'EPERM' }
}

// Only a ready worker may take over. The Tauri parent waits for Node to release it.
async function handOff(folder, version, channel, sha256) {
  const worker = spawn(process.execPath, [__filename, basename(folder), version, channel, sha256, String(process.ppid)],
    { windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], cwd: dirname(folder) })
  try {
    await new Promise((resolve, reject) => {
      const fail = () => finish(new Error('安装进程没有就绪。'))
      const timer = setTimeout(fail, 4000)
      function finish(error) {
        clearTimeout(timer)
        worker.off('exit', fail)
        worker.off('message', onMessage)
        if (error) reject(error)
        else resolve()
      }
      function onMessage(message) {
        if (message !== 'ready') return fail()
        worker.send('install', finish)
      }
      worker.on('error', fail)
      worker.once('exit', fail)
      worker.once('message', onMessage)
    })
  } finally {
    if (worker.connected) worker.disconnect()
    worker.unref()
  }
}
async function waitForExit(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('无法核实桌面进程。')
  for (let i = 0; i < 200; i++) {
    try { process.kill(pid, 0) } catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    await sleep(250)
  }
  throw new Error('工作台尚未退出。')
}
async function install(file, digest) {
  const script = resolve(__dirname, '../../scripts/install-hmi-update.ps1')
  const host = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  await promisify(execFile)(host, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Installer', file, '-Sha256', digest], { windowsHide: true, timeout: 600000 })
}
async function apply({ directory, id, current, version, channel, sha256, pid, publicKey, wait = waitForExit, execute = install }) {
  if (typeof id !== 'string' || !stageName.test(id) || !newer(version, current) || !['stable','test'].includes(channel)) return false
  const folder = join(directory, id)
  let success = false
  let reason = 'timeout'
  try {
    await wait(pid)
    reason = 'verify'
    const {file, manifest} = await verifyStaged(directory, {id, version, channel, sha256}, current, publicKey)
    reason = 'install'
    await execute(file, manifest.sha256)
    success = true
  } catch (error) {
    if (reason === 'install') {
      reason = ({4:'destination', 6:'runtime', 7:'shortcut', 8:'shortcut', 9:'libraries', 10:'staging',
        11:'verify', 12:'timeout', 13:'incomplete', 14:'locked', 15:'space', 16:'inventory',
        17:'conflict', 18:'layout', 19:'helper', 20:'registration'})[error.code] || 'install'
    }
  } finally {
    await saveReceipt(directory, version, success, reason, id)
    if (success || reason === 'verify') {
      await clearPending(directory, id)
      await removeStage(folder, version)
    }
  }
  return success
}

module.exports = { handOff, removeStage, saveReceipt, apply, failures, readRecord, savePending, clearPending, verifyStaged, inProgress }
if (require.main === module) {
  const [id, version, channel, sha256, parent] = process.argv.slice(2)
  const { deployment } = require('./update-service.cjs')
  const { current, supported, directory } = deployment(false)
  async function run() {
    if (!supported || !process.send || !stageName.test(id) || !newer(version, current)) return false
    const record = await readRecord(directory, 'pending.json')
    if (!record || record.id !== id || record.version !== version || record.channel !== channel ||
        record.sha256 !== sha256 || inProgress(record)) return false
    await savePending(directory, id, record, process.pid)
    const approved = await new Promise(resolve => {
      process.once('message', value => resolve(value === 'install'))
      process.once('disconnect', () => resolve(false))
      process.send('ready')
    })
    if (!approved) return false
    return apply({directory, id, current, version, channel, sha256, pid: Number(parent)})
  }
  run().then(ok => { if (!ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })
}
