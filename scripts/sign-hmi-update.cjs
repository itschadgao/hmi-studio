'use strict'
// Publishing only. Neither this program nor the encrypted signing key ships in the client.
const { generateKeyPairSync, createPrivateKey, createPublicKey, sign, createHash } = require('node:crypto')
const { promises: fs } = require('node:fs')
const { join, resolve } = require('node:path')
const { protect, unprotect } = require('../app/desktop/windows-protection.cjs')
const { REPOSITORY, LEGACY_REPOSITORY, MANIFEST, SIGNATURE, fileName, loadKey, readManifest, checksum, verifyPackage } =
  require('../app/desktop/update-signature.cjs')
const root = resolve(__dirname, '..')
const version = require('../app/desktop/package.json').version
const directory = join(root, 'releases', version)
// Clients up to 0.4.14 only trust the old repository. One release there carries this second manifest for the same EXE.
const targets = [[REPOSITORY, directory], [LEGACY_REPOSITORY, join(directory, 'legacy')]]
const publicFile = join(root, 'app', 'desktop', 'update-public.json')
const exportPublic = key => key.export({ type: 'spki', format: 'der' })
const fileExists = path => fs.lstat(path).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error
  return false
})
async function main() {
  const [operation, channel, notes] = process.argv.slice(2)
  if (operation === 'verify') {
    for (const [repository, folder] of targets) {
      const bytes = await fs.readFile(join(folder, MANIFEST))
      const signature = await fs.readFile(join(folder, SIGNATURE))
      const data = readManifest(bytes, signature, { version, prerelease: channel === 'test', repository })
      await verifyPackage(directory, data)
      console.log('签名及安装包校验通过', repository, data.version, data.channel, data.sha256)
    }
    return
  }
  if (!process.env.LOCALAPPDATA || process.platform !== 'win32') throw new Error('请在 Windows 发布机上操作。')
  const keys = join(process.env.LOCALAPPDATA, 'HMIStudio-ReleaseSigning')
  const secret = join(keys, 'ed25519-v1.dpapi')
  if (keys.toLowerCase().startsWith(root.toLowerCase() + '\\')) throw new Error('请勿将发布密钥放入工程。')
  if (operation === 'init') {
    if (await fileExists(secret) || await fileExists(publicFile)) throw new Error('已有签名密钥或公钥，禁止覆盖。')
    await fs.mkdir(keys, { recursive: true })
    if (!(await fs.lstat(keys)).isDirectory()) throw new Error('发布目录不可用。')
    const pair = generateKeyPairSync('ed25519')
    const der = pair.privateKey.export({ type: 'pkcs8', format: 'der' })
    try {
      const cipher = await protect(der, 'publishing')
      const test = await unprotect(cipher, 'publishing')
      try { if (!der.equals(test)) throw new Error('签名密钥加密验证失败。') } finally { test.fill(0) }
      await fs.writeFile(secret, cipher, { flag: 'wx', mode: 0o600 })
      const raw = exportPublic(pair.publicKey)
      await fs.writeFile(publicFile, JSON.stringify({ spki: raw.toString('base64') }) + '\n', { flag: 'wx' })
      console.log('发布公钥指纹 SHA-256', createHash('sha256').update(raw).digest('hex'))
    } finally { der.fill(0) }
    return
  }
  if (operation !== 'sign' || !['test','stable'].includes(channel) || !notes || notes.length > 4000) {
    throw new Error('用法：node scripts/sign-hmi-update.cjs init | sign test或stable "更新说明" | verify test或stable')
  }
  const file = fileName(version)
  const summary = await checksum(join(directory, file))
  if (!(await fs.readFile(join(directory, file + '.sha256'), 'ascii')).trim().startsWith(summary.sha256 + '  ')) {
    throw new Error('安装包与构建生成的校验值不符。')
  }
  const der = await unprotect(await fs.readFile(secret), 'publishing')
  try {
    const key = createPrivateKey({ key: der, type: 'pkcs8', format: 'der' })
    if (!exportPublic(createPublicKey(key)).equals(exportPublic(loadKey()))) throw new Error('发布密钥与客户端公钥不匹配。')
    for (const [repository, folder] of targets) {
      const bytes = Buffer.from(JSON.stringify({ schema: 1, repository, platform: 'windows-x86_64',
        version, channel, file, ...summary, notes }, null, 2) + '\n')
      const signature = Buffer.from(sign(null, bytes, key).toString('base64') + '\n')
      readManifest(bytes, signature, { version, prerelease: channel === 'test', repository })
      await fs.mkdir(folder, { recursive: true })
      for (const [name, value] of [[MANIFEST, bytes], [SIGNATURE, signature]]) {
        const path = join(folder, name)
        if (!await fileExists(path)) await fs.writeFile(path, value, { flag: 'wx' })
        else if (!(await fs.readFile(path)).equals(value)) throw new Error('同版本发布资料已存在，不能改签。')
      }
    }
    console.log('已生成签名清单', version, channel, summary.sha256)
  } finally { der.fill(0) }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
