'use strict'
const { createPublicKey, createHash, verify } = require('node:crypto')
const { createReadStream, promises: fs } = require('node:fs')
const { join } = require('node:path')

const REPOSITORY = 'itschadgao/hmi-studio'
const REPOSITORY_ID = 1499005571
// Clients up to 0.4.14 only read this one. It needs a manifest of its own, see sign-hmi-update.cjs.
const LEGACY_REPOSITORY = 'itschadgao/hmi-studio-releases'
const MANIFEST = 'HMIStudio-update.json'
const SIGNATURE = MANIFEST + '.sig'
const LIMIT = 256 * 1024 * 1024
const validVersion = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value)
function newer(version, current) {
  if (!validVersion(version) || !validVersion(current)) return false
  const left = version.split('.').map(Number), right = current.split('.').map(Number)
  return (left[0] - right[0] || left[1] - right[1] || left[2] - right[2]) > 0
}
function fileName(version) {
  if (!validVersion(version)) throw new Error('无效版本号。')
  return 'HMIStudio-' + version + '-win-x64-Setup.exe'
}
function loadKey() {
  return createPublicKey({ key: Buffer.from(require('./update-public.json').spki, 'base64'), type: 'spki', format: 'der' })
}
function readManifest(bytes, signature, expected, publicKey = loadKey()) {
  const fail = () => new Error('更新签名、版本或安装包信息不正确，已停止更新。')
  if (!Buffer.isBuffer(bytes) || bytes.length > 16384 || signature.length > 128 ||
      publicKey.asymmetricKeyType !== 'ed25519') throw fail()
  const encoded = signature.toString('ascii').trim()
  if (!/^[a-zA-Z0-9+/]{86}==$/.test(encoded) || !verify(null, bytes, publicKey, Buffer.from(encoded, 'base64'))) throw fail()
  let data
  try { data = JSON.parse(bytes.toString('utf8')) } catch { throw fail() }
  if (data?.schema !== 1 || data.repository !== (expected.repository ?? REPOSITORY) || data.platform !== 'windows-x86_64' ||
      data.version !== expected.version || !validVersion(data.version) || data.file !== fileName(data.version) ||
      !['stable', 'test'].includes(data.channel) || (data.channel === 'test') !== expected.prerelease ||
      !Number.isSafeInteger(data.size) || data.size < 1 || data.size > LIMIT ||
      typeof data.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.sha256) ||
      typeof data.notes !== 'string' || data.notes.length > 4000) throw fail()
  return data
}
async function checksum(file) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size > LIMIT || stat.nlink !== 1) throw new Error('安装文件不完整或路径无效。')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { size: stat.size, sha256: hash.digest('hex') }
}
async function verifyPackage(directory, manifest) {
  const file = join(directory, fileName(manifest.version))
  const { size, sha256 } = await checksum(file)
  if (size !== manifest.size || sha256 !== manifest.sha256) throw new Error('安装包完整性校验失败，已停止更新。')
  return file
}
module.exports = { REPOSITORY, REPOSITORY_ID, LEGACY_REPOSITORY, MANIFEST, SIGNATURE, LIMIT, fileName, validVersion, newer, loadKey, readManifest, verifyPackage, checksum }
