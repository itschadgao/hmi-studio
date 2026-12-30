import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { createGateway } = require('../gateway.cjs')
const { createGithubReleases } = require('../github-releases.cjs')
const repo = 'https://github.com/itschadgao/hmi-studio/releases'
const rateLimit = () => new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } })
const feed = (number: string) => new Response('<feed><id>tag:github.com,2008:' + repo + '</id>' +
  ['0.4.2', '0.4.12', '0.4.3'].map(v => '<entry><id>tag:github.com,2008:Repository/' +
    number + '/v' + v + '</id><link href="https://other.example/not-used"/></entry>').join('') + '</feed>',
  { headers: { 'content-type': 'application/atom+xml' } })

it('checks signed asset names without API quotas and never follows arbitrary feed links', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(rateLimit())
    .mockResolvedValueOnce(feed('1499005571')).mockResolvedValueOnce(new Response('content'))
  const github = createGithubReleases({ fetchImpl })
  expect(await github.discover('test', '0.4.2')).toMatchObject({ version: '0.4.12', feed: true })
  const id = { version: '0.4.12', name: 'HMIStudio-update.json' }
  expect(await github.asset(id, 10, undefined, vi.fn())).toBe(7)
  expect(fetchImpl.mock.calls.slice(1).map(c => c[0])).toEqual([
    repo + '.atom', repo + '/download/v0.4.12/HMIStudio-update.json',
  ])
  for (const [,opts] of fetchImpl.mock.calls) expect(new Headers(opts?.headers).has('authorization')).toBe(false)
  await expect(github.asset({ ...id, name: '../unexpected' }, 10, undefined, vi.fn())).rejects.toThrow()
  fetchImpl.mockResolvedValueOnce(rateLimit()).mockResolvedValueOnce(feed('22'))
  await expect(github.discover('test', '0.4.2')).rejects.toThrow()
})

it('keeps stable checks on the official latest tag and rejects foreign redirects', async () => {
  for (const suffix of ['', '/tag/v0.4.4', '/tag/v0.4.1', '/tag/v0.4.9?unexpected=1']) {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(rateLimit())
      .mockResolvedValueOnce(Response.redirect(repo + suffix))
    const result = createGithubReleases({ fetchImpl }).discover('stable', '0.4.2')
    if (suffix.includes('?')) await expect(result).rejects.toThrow()
    else if (suffix.endsWith('4.4')) await expect(result).resolves.toMatchObject({ version: '0.4.4', prerelease: false })
    else await expect(result).resolves.toBeNull()
    expect(fetchImpl.mock.calls[1]?.[0]).toBe(repo + '/latest')
  }
})

it('separates automation, window acknowledgement, license gates and opaque instance checks', async () => {
  const backend = createServer((request, response) => {
    response.end(JSON.stringify([request.headers['x-hmistudio-mcp'],request.headers['x-hmistudio-window']]))
  })
  backend.listen(0,'127.0.0.1')
  await once(backend,'listening')
  const addr = backend.address()
  if (!addr || typeof addr === 'string') throw Error('No test port')
  const assertFeature = vi.fn()
  const gateway = createGateway({ port: 20000 + Math.floor(Math.random()*20000),
    instance: 'test', proxyToken: 'p', rendererToken: 'r', license: { assertFeature } })
  try {
    await gateway.listen()
    gateway.setBackendPort(addr.port)
    // HmiClient sends ordinary loopback HTTP. fetch adds browser metadata even under Node.
    const post = (path: string, headers: Record<string, string>) =>
      new Promise<Response>((resolve, reject) => {
        request(gateway.origin + '/api/' + path, { method: 'POST', headers }, reply => {
          const chunks: Buffer[] = []
          reply.on('data', chunk => chunks.push(chunk))
          reply.on('error', reject)
          reply.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: reply.statusCode ?? 500 })))
        }).on('error', reject).end()
      })
    const id = { 'x-hmistudio-instance': 'test' }
    const data = 'plc/agent-data/variables?workspaceId=local'
    expect((await post(data, { 'x-hmistudio-mcp': '1' })).status).toBe(403)
    expect((await post(data, { ...id, Origin: gateway.origin })).status).toBe(403)
    expect((await post(data, { ...id, 'sec-fetch-mode': 'cors' })).status).toBe(403)
    expect((await post(data + '&workspaceId=local', id)).status).toBe(400)
    expect((await post('plc/agent-data/variables', id)).status).toBe(400)
    expect((await post('plc/agent-data/delete?workspaceId=local', id)).status).toBe(403)
    expect((await post('workbench-context/navigation/claim', id)).status).toBe(403)
    expect(await (await post('hmi/workbench-context/navigation/claim',
      { 'x-hmistudio-renderer':'r', 'x-hmistudio-mcp':'1' })).json()).toEqual(['0','1'])
    expect(await (await post('plc/agent-scene/assemblies/0123456789ab?workspaceId=local', id)).json()).toEqual(['1','0'])
    expect((await post('plc/agent-scene/assemblies/other?workspaceId=local', id)).status).toBe(403)
    const linkage = 'workbench-context/linkage'
    expect(await (await post(linkage, { ...id, 'x-hmistudio-window':'1' })).json()).toEqual(['1','0'])
    expect((await post(linkage, { ...id, 'sec-fetch-site': 'same-origin' })).status).toBe(403)
    expect((await post(linkage + '?workspaceId=local', id)).status).toBe(400)
    for (const path of ['/claim', '/access', '/' + 'a'.repeat(32) + '/complete']) {
      expect((await post(linkage + path, id)).status).toBe(403)
    }
    expect((await post('hmi/' + linkage + '/access', { 'x-hmistudio-renderer':'r' })).status).toBe(403)
    expect(await (await post('hmi/' + linkage + '/claim', { 'x-hmistudio-renderer':'r' })).json()).toEqual(['0','1'])
    expect(await (await post(data, { ...id, 'x-hmistudio-window':'1' })).json()).toEqual(['1','0'])
    expect(assertFeature).toHaveBeenCalledWith('plc')
    const commit = 'agent/projects/' + 'c'.repeat(32) + '/commit?workspaceId=local'
    expect((await post(commit, id)).status).toBe(200)
    expect(assertFeature).toHaveBeenCalledWith('create')
    assertFeature.mockImplementationOnce(() => { throw Error('expired') })
    expect((await post(commit, id)).status).toBe(403)
    expect((await post('workbench-context/navigation',id)).status).toBe(200)
  } finally {
    gateway.close()
    backend.close()
    backend.closeAllConnections()
  }
})
