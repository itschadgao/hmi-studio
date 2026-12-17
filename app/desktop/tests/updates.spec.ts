import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { createUpdateService } = require('../update-service.cjs')
const { createGateway } = require('../gateway.cjs')
const { apply } = require('../update-runner.cjs')
const { REPOSITORY, LEGACY_REPOSITORY, MANIFEST, SIGNATURE, fileName, readManifest, newer } = require('../update-signature.cjs')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const token = 'github_pat_' + 'T'.repeat(48)
const configure = { action: 'configure', channel: 'stable', automatic: true }
const temporary: string[] = []
afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'hmi-updates-'))
  temporary.push(directory)
  const version = '0.4.10', current = '0.4.2', body = Buffer.from('offline test software')
  const manifest = { schema: 1, repository: REPOSITORY, platform: 'windows-x86_64', version, channel: 'stable',
    file: fileName(version), size: body.length, sha256: createHash('sha256').update(body).digest('hex'), notes: '试用版' }
  const bytes = Buffer.from(JSON.stringify(manifest))
  const signature = Buffer.from(sign(null, bytes, privateKey).toString('base64'))
  const data = [bytes, signature, body]
  const release = { version, prerelease: false, assets: [MANIFEST, SIGNATURE, manifest.file]
    .map((name,id) => ({ id: id + 1, name, size: data[id]!.length })) }
  const github = {
    latest: vi.fn(async () => release),
    asset: vi.fn(async (id: number, _limit: number, _signal: AbortSignal, put: (chunk: Buffer) => void) => {
      const asset = data[id - 1]!
      await put(asset.subarray(0, 5)); await put(asset.subarray(5))
      return asset.length
    }),
  }
  const vault = {
    protect: vi.fn(async () => Buffer.from('mock ciphertext')),
    unprotect: vi.fn(async () => Buffer.from(token)),
  }
  let time = 1_800_000_000_000
  const execute = vi.fn(async () => {})
  const launch = vi.fn(async (folder: string, version: string, channel: string, sha256: string) => {
    await apply({ directory, id: basename(folder), current, version, channel, sha256, publicKey, wait: async () => {}, execute })
  })
  const make = (supported = true, installBlocked = () => false) => createUpdateService({
    installBlocked,
    directory, current, supported, github, vault, launch, publicKey, now: () => time,
  })
  const service = make()
  const check = async () => {
    expect((await service.dispatch(configure)).phase).toBe('checking')
    await service.settled()
    return service.status()
  }
  const download = async () => {
    expect((await service.dispatch({ action: 'download' })).phase).toBe('downloading')
    await service.settled()
    return service.status()
  }
  return { make, service, github, vault, execute, launch, data, directory, manifest, release, check, download,
    tomorrow: () => { time += 86400001 } }
}

it('limits status and all update actions to the authenticated renderer, never MCP', async () => {
  const { make, github } = await fixture()
  const updates = make(false)
  const gateway = createGateway({ port: 25000 + Math.floor(Math.random() * 12000), instance: 'local',
    rendererToken: 'renderer', proxyToken: 'proxy', updates })
  await gateway.listen()
  try {
    for (const path of ['/api/updates', '/api/hmi/updates', '/api/hmi/%75pdates']) {
      expect((await fetch(gateway.origin + path)).status).toBe(403)
    }
    const url = gateway.origin + '/api/hmi/updates'
    const headers = { 'x-hmistudio-renderer': 'renderer', 'content-type': 'application/json' }
    expect((await (await fetch(url, { headers })).json()).supported).toBe(false)
    expect((await fetch(url + '?x=1', { headers })).status).toBe(400)
    expect((await fetch(url, { headers, method: 'POST', body: JSON.stringify(configure) })).status).toBe(422)
    expect(github.latest).not.toHaveBeenCalled()
  } finally { gateway.close() }
})

it('checks anonymously on first launch, leaving downloads and installation to the user', async () => {
  const { service, launch, directory, download, github } = await fixture()
  expect(await service.status()).toMatchObject({ configured: true, automatic: true, channel: 'stable', phase: 'checking' })
  await service.settled()
  const next = await service.status()
  expect(github.latest).toHaveBeenCalledTimes(1)
  expect(next.phase).toBe('available')
  expect(JSON.stringify(next)).not.toContain(token)
  expect(await readFile(join(directory, 'settings.json'), 'utf8')).not.toContain(token)
  expect(github.asset).toHaveBeenCalledTimes(2)
  expect((await download()).phase).toBe('ready')
  expect(launch).not.toHaveBeenCalled()
  await service.close(false)
  expect(launch).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual(expect.arrayContaining(['pending.json', 'result.json', 'settings.json']))
})

it('retains an interrupted package without auto-authorizing another exit', async () => {
  const { service, make, download, check, launch, github, execute, directory } = await fixture()
  await check(); await download()
  await service.close(false, 'blocked')
  const next = make()
  expect(await next.status()).toMatchObject({ phase: 'available', release: { cached: true }, message: expect.stringContaining('共享') })
  await next.close(true)
  expect(launch).not.toHaveBeenCalled()
  const retry = make()
  await retry.dispatch({ action:'download' })
  await retry.settled()
  expect((await retry.status()).phase).toBe('ready')
  expect(github.asset).toHaveBeenCalledTimes(3)
  await retry.close(true)
  expect(execute).toHaveBeenCalledOnce()
  expect((await readdir(directory)).sort()).toEqual(['result.json','settings.json'])
  expect(await make().status()).toMatchObject({ installedVersion: '0.4.10', phase:'idle' })
})

it('retains the failure across launches and checks daily even with a cached update', async () => {
  const { service, make, download, check, github, execute, tomorrow, launch, directory } = await fixture()
  await check(); await download()
  execute.mockRejectedValueOnce(Object.assign(new Error('private detail'), { code: 16 }))
  await service.close(true)
  for (const client of [make(), make()]) {
    const state = await client.status()
    expect(state).toMatchObject({ phase:'available', release:{cached:true}, message:expect.stringContaining('清单不一致') })
    expect(state.message).not.toContain('private detail')
  }
  expect(github.latest).toHaveBeenCalledOnce()
  tomorrow()
  const next = make()
  expect((await next.status()).phase).toBe('checking')
  await next.settled()
  expect(await next.status()).toMatchObject({phase:'available',release:{cached:true},message:expect.stringContaining('清单不一致')})
  expect(github.latest).toHaveBeenCalledTimes(2)
  expect(github.asset).toHaveBeenCalledTimes(5)
  await next.close(true)
  expect(launch).toHaveBeenCalledOnce()
  const retry = make()
  await retry.dispatch({ action:'download' }); await retry.settled()
  expect(await readdir(directory)).not.toContain('result.json')
  await retry.close(true)
  expect(execute).toHaveBeenCalledTimes(2)
})

it('preserves a failed download when the daily release check is offline', async () => {
  const { service, make, download, check, github, tomorrow, launch } = await fixture()
  await check(); await download(); await service.close(false, 'blocked')
  tomorrow()
  github.latest.mockRejectedValueOnce(new Error('private detail'))
  const next = make()
  expect((await next.status()).phase).toBe('checking')
  await next.settled()
  const state = await next.status()
  expect(state).toMatchObject({ phase:'available', release:{cached:true}, message:expect.stringContaining('本次检查失败') })
  expect(state.message).toContain('共享')
  expect(state.message).not.toContain('private detail')
  await next.close(true)
  expect(launch).not.toHaveBeenCalled()
})

it('refuses a package changed after recovery', async () => {
  const { service, check, download, make, directory, manifest, launch } = await fixture()
  await check(); await download()
  await service.close(false)
  const next = make()
  expect(await next.status()).toMatchObject({release:{cached:true}})
  const pending = JSON.parse(await readFile(join(directory, 'pending.json'), 'utf8'))
  await writeFile(join(directory, pending.id, manifest.file), 'changed')
  await next.dispatch({ action:'download' })
  await next.settled()
  expect((await next.status()).phase).toBe('error')
  await next.close(true)
  expect(launch).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual(['settings.json'])
})

it('detects a failed worker launch and checks the live installation block again', async () => {
  const { service, check, download, make, launch } = await fixture()
  await check(); await download()
  launch.mockRejectedValueOnce(new Error('do not expose this error'))
  await service.close(true)
  let active = true
  const next = make(true, () => active)
  expect(await next.status()).toMatchObject({ phase: 'available', message: expect.stringContaining('安装进程未就绪') })
  await next.dispatch({ action:'download' }); await next.settled()
  expect((await next.status()).installBlocked).toBe(true)
  active = false
  expect((await next.status()).installBlocked).toBe(false)
  await next.dispatch({ action: 'cancel' })
  await next.close(true)
  expect(launch).toHaveBeenCalledOnce()
})

it('polls the in-progress worker instead of starting a duplicate update', async () => {
  const { service, check, download, make, directory, github } = await fixture()
  await check(); await download()
  const path = join(directory, 'pending.json')
  const pending = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({...pending,worker:process.pid}))
  const next = make()
  expect(await next.status()).toMatchObject({installing:true})
  await expect(next.dispatch({action:'check'})).rejects.toThrow()
  await writeFile(join(directory,'result.json'),JSON.stringify({id:pending.id,version:pending.version,success:false,reason:'runtime'}))
  expect(await next.status()).toMatchObject({phase:'available',release:{cached:true},message:expect.stringContaining('自检')})
  expect(github.latest).toHaveBeenCalledOnce()
})

it('does not recover a preview into the stable channel', async () => {
  const { service, make, check, download, directory } = await fixture()
  await check(); await download()
  await service.close(false)
  const path = join(directory, 'pending.json')
  const pending = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({...pending,channel:'test'}))
  expect((await make().status()).release).toBeUndefined()
})

it('checks at most daily across sessions and respects disabling automatic checks', async () => {
  const { github, check, make, directory, tomorrow } = await fixture()
  github.latest.mockResolvedValue(null as never)
  expect((await check()).phase).toBe('idle')
  const restarted = make()
  expect((await restarted.status()).phase).toBe('idle')
  expect(github.latest).toHaveBeenCalledTimes(1)
  tomorrow()
  await restarted.status(); await restarted.settled()
  expect(github.latest).toHaveBeenCalledTimes(2)
  await restarted.dispatch({ action: 'configure', channel: 'test', automatic: false }); await restarted.settled()
  tomorrow()
  await restarted.status()
  expect(github.latest).toHaveBeenCalledTimes(2)
  expect(await make().status()).toMatchObject({ configured: true, automatic: false })
  expect(JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'))).toEqual({
    automatic: false, channel: 'test', lastCheck: null,
  })
})

it('drops legacy credentials without decrypting, moving to formal releases and keeping the opt-out', async () => {
  const { service, make, vault, directory, github } = await fixture()
  await service.close(false)
  await writeFile(join(directory, 'settings.json'), JSON.stringify({
    automatic: false, channel: 'test', cipher: 'encrypted-old-credential', lastCheck: 123,
  }))
  const upgraded = make()
  expect(await upgraded.status()).toMatchObject({ configured: true, channel: 'stable', automatic: false })
  expect(vault.unprotect).not.toHaveBeenCalled()
  expect(github.latest).not.toHaveBeenCalled()
  expect(await readFile(join(directory, 'settings.json'), 'utf8')).not.toContain('cipher')
  await upgraded.dispatch({ action: 'check' })
  await upgraded.settled()
  expect(github.latest).toHaveBeenCalledOnce()
})

it('validates the package a second time before executing exactly once after normal close', async () => {
  const { service, check, download, execute, manifest } = await fixture()
  await check(); expect((await download()).phase).toBe('ready')
  await service.close(true); await service.close(true)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledWith(expect.stringContaining(manifest.file), manifest.sha256)
})

it('rejects a switched file after the initial verification and preserves the current installation', async () => {
  const { service, check, download, execute, directory, manifest } = await fixture()
  await check(); await download()
  const folder = JSON.parse(await readFile(join(directory, 'pending.json'), 'utf8')).id
  await writeFile(join(directory, folder, manifest.file), 'replacement')
  await service.close(true)
  expect(execute).not.toHaveBeenCalled()
  expect(JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')).success).toBe(false)
})

it.each([0, 1, 2])('rejects a tampered manifest, signature or payload at index %i', async index => {
  const { service, data, check, download, launch } = await fixture()
  data[index]![1] ^= 1
  const found = await check()
  const result = index === 2 ? await download() : found
  expect(result.phase).toBe('error')
  await service.close(true)
  expect(launch).not.toHaveBeenCalled()
})

it('cancels a verified installation and a download in flight, disposing of partial files', async () => {
  const { service, check, download, github, launch, directory } = await fixture()
  await check(); await download()
  expect((await service.dispatch({ action: 'cancel' })).phase).toBe('available')
  let started!: () => void
  const inFlight = new Promise<void>(resolve => { started = resolve })
  github.asset.mockImplementationOnce(async (_, __, signal, put) => {
    await put(Buffer.from('part'))
    started()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled'))))
  })
  await service.dispatch({ action: 'download' }); await inFlight
  expect((await service.status()).received).toBe(4)
  await service.dispatch({ action: 'cancel' })
  await service.close(true)
  expect(launch).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual(['settings.json'])
})

it('rejects wrong keys, channel changes, invalid versions and downgrades', async () => {
  const { data, release, manifest } = await fixture()
  expect(newer('0.4.10', '0.4.2')).toBe(true)
  expect(newer('0.4.1', '0.4.2')).toBe(false)
  expect(newer('0.4.2', '0.4.2')).toBe(false)
  expect(newer('004.2.1', '1.0.0')).toBe(false)
  expect(() => readManifest(data[0], data[1], release, generateKeyPairSync('ed25519').publicKey)).toThrow()
  expect(() => readManifest(data[0], data[1], { ...release, prerelease: true }, publicKey)).toThrow()
  for (const changed of [{ platform: 'other' }, { repository: 'other' }, { file: '../file.exe' }]) {
    const altered = Buffer.from(JSON.stringify({ ...manifest, ...changed }))
    const signature = Buffer.from(sign(null, altered, privateKey).toString('base64'))
    expect(() => readManifest(altered, signature, release, publicKey)).toThrow()
  }
})

it('accepts the bridge manifest only where the old repository is asked for by name', async () => {
  const { release, manifest } = await fixture()
  const bytes = Buffer.from(JSON.stringify({ ...manifest, repository: LEGACY_REPOSITORY }))
  const signature = Buffer.from(sign(null, bytes, privateKey).toString('base64'))
  expect(() => readManifest(bytes, signature, release, publicKey)).toThrow()
  expect(readManifest(bytes, signature, { ...release, repository: LEGACY_REPOSITORY }, publicKey).version).toBe(manifest.version)
})

it('redacts network exceptions and rejects all credentials', async () => {
  const { service, github, check } = await fixture()
  await expect(service.dispatch({ ...configure, token })).rejects.toThrow()
  github.latest.mockRejectedValue(new Error('Network request ' + token))
  const status = await check()
  expect(status.phase).toBe('error')
  expect(JSON.stringify(status)).not.toContain(token)
})

it.runIf(process.platform === 'win32')('round trips a synthetic secret using current-user DPAPI', async () => {
  const { protect, unprotect } = require('../windows-protection.cjs')
  const encrypted = await protect(Buffer.from(token), 'reading')
  expect(encrypted.includes(token)).toBe(false)
  expect((await unprotect(encrypted, 'reading')).toString()).toBe(token)
  await expect(unprotect(encrypted, 'publishing')).rejects.toThrow()
}, 20000)
