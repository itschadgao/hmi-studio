import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'

type Asset = { id: number, name: string, size: number }

const { createGithubReleases } = createRequire(import.meta.url)('../github-releases.cjs') as {
  createGithubReleases(options: { fetchImpl: typeof fetch }): {
    latest(channel: 'stable' | 'test', current: string, signal?: AbortSignal):
      Promise<{ version: string, prerelease: boolean, assets: Asset[] } | null>
    asset(assetId: number, limit: number, signal: AbortSignal | undefined,
      onChunk: (chunk: Buffer) => unknown): Promise<number>
  }
}

const token = 'mock-private-releases-token'
const repository = { full_name: 'itschadgao/hmi-studio-releases', id: 1496267329, private: false, visibility: 'public' }
const repositoryApi = `https://api.github.com/repos/${repository.full_name}`
const signedAssetUrl = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/abc?sig=mock-secret'
const manifest = { id: 23, name: 'latest.json', size: 15 }

function release(tag: string, options: { draft?: boolean, prerelease?: boolean, assets?: unknown[] } = {}) {
  const { draft = false, prerelease = false, assets = [{ ...manifest, state: 'uploaded' }] } = options
  return { tag_name: tag, draft, prerelease, assets }
}

function releasesFetch(releases: unknown[]) {
  return vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(repository))
    .mockResolvedValueOnce(Response.json(releases))
}

function streamResponse(pieces: string[], headers?: HeadersInit) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(Buffer.from(piece))
      controller.close()
    },
  })
  return new Response(body, { headers: new Headers(headers) })
}

it('finds the greatest numeric version across fixed API pages and returns only uploaded attachment fields', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...repository, full_name: repository.full_name.toUpperCase() }))
    .mockResolvedValueOnce(Response.json([release('v0.4.3'), release('v0.9.2')], {
      headers: { Link: '<https://unexpected.example/private>; rel="next"' },
    }))
    .mockResolvedValueOnce(Response.json([release('v0.10.0', {
      assets: [
        { ...manifest, state: 'uploaded', browser_download_url: signedAssetUrl },
        { ...manifest, id: 99, state: 'starter' },
      ],
    })]))
  const github = createGithubReleases({ fetchImpl })

  await expect(github.latest('stable', '0.4.2')).resolves.toEqual({
    version: '0.10.0', prerelease: false, assets: [manifest],
  })
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    repositoryApi,
    `${repositoryApi}/releases?per_page=100&page=1`,
    `${repositoryApi}/releases?per_page=100&page=2`,
  ])
  for (const [, options] of fetchImpl.mock.calls) {
    expect(options).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' })
    expect(new Headers(options?.headers).get('authorization')).toBeNull()
  }
})

it.each([['stable', '0.4.3', false], ['test', '0.4.4', true]] as const)(
  'filters drafts and invalid versions for %s', async (channel, version, prerelease) => {
    const fetchImpl = releasesFetch([
      release('v0.4.3'), release('v0.4.4', { prerelease: true }), release('v9.9.9', { draft: true }),
      release('v9007199254740992.0.0'), release('v07.0.0'), release('v7.00.0'), release('v7.0.00'),
      release('v7.0.0\n'), release('7.0.0'), release('v7.0.0-extra'), release('v7.0'),
    ])
    await expect(createGithubReleases({ fetchImpl }).latest(channel, '0.4.2')).resolves.toEqual({
      version, prerelease, assets: [manifest],
    })
  },
)

it('returns null when the installed version is already current or ahead', async () => {
  const fetchImpl = releasesFetch([release('v0.4.1'), release('v0.4.2')])
  await expect(createGithubReleases({ fetchImpl }).latest('test', '0.4.2')).resolves.toBeNull()
})

it.each([
  { ...repository, private: true },
  { ...repository, id: 42 },
  { ...repository, visibility: 'internal' },
  { ...repository, full_name: 'someone/another-repository' },
  { ...repository, full_name: { toLowerCase: 'invalid' } },
])('rejects repository identity mismatches before requesting releases', async metadata => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(metadata))
  await expect(createGithubReleases({ fetchImpl }).latest('test', '0.4.2')).rejects.toMatchObject({
    code: 'github_repository',
  })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

it('rejects uploaded attachments with names that collide on Windows', async () => {
  const fetchImpl = releasesFetch([release('v0.4.3', {
    assets: [{ ...manifest, state: 'uploaded' }, { ...manifest, id: 24, name: 'LATEST.json', state: 'uploaded' }],
  })])
  await expect(createGithubReleases({ fetchImpl }).latest('stable', '0.4.2')).rejects.toThrow('同名附件')
})

it('bounds release list paging when GitHub reports more pages', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(repository))
    .mockImplementation(async () => Response.json([], {
      headers: { Link: `<${repositoryApi}/releases>; rel="next"` },
    }))
  await expect(createGithubReleases({ fetchImpl }).latest('stable', '0.4.2')).rejects.toThrow('超出检查范围')
  expect(fetchImpl).toHaveBeenCalledTimes(11)
})

it.each([
  { status: 429, headers: {}, code: 'github_rate_limit' },
  { status: 403, headers: { 'x-ratelimit-remaining': '0' }, code: 'github_rate_limit' },
  { status: 403, headers: { 'retry-after': '30' }, code: 'github_rate_limit' },
  { status: 401, headers: {}, code: 'github_access' },
  { status: 403, headers: {}, code: 'github_access' },
  { status: 404, headers: {}, code: 'github_access' },
  { status: 503, headers: {}, code: 'github_service' },
])('reports GitHub status $status as $code with a fixed message', async ({ status, headers, code }) => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(`${token} ${signedAssetUrl}`, { status, headers }))
  const error = await createGithubReleases({ fetchImpl }).latest('stable', '0.4.2').catch(error => error)
  expect(error).toMatchObject({ code })
  expect(error.message).not.toContain(token)
  expect(error.message).not.toContain(signedAssetUrl)
})

it('redacts network errors surrounding a signed asset URL', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.redirect(signedAssetUrl))
    .mockRejectedValueOnce(new Error(`mock network failure at ${signedAssetUrl} using ${token}`))
  const error = await createGithubReleases({ fetchImpl }).asset(23, 15, undefined, vi.fn()).catch(error => error)
  expect(error).toMatchObject({ code: 'github_network' })
  expect(String(error)).not.toContain(token)
  expect(String(error)).not.toContain(signedAssetUrl)
  expect(error).not.toHaveProperty('cause')
})

it('streams a direct 200 response one awaited chunk at a time', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(streamResponse(['ab', 'cde'], { 'content-length': '5' }))
  const chunks: Buffer[] = []
  const first = Promise.withResolvers<void>()
  const persist = Promise.withResolvers<void>()
  const bytes = createGithubReleases({ fetchImpl }).asset(23, 5, undefined, async chunk => {
    chunks.push(chunk)
    if (chunks.length === 1) {
      first.resolve()
      await persist.promise
    }
  })
  await first.promise
  expect(chunks).toEqual([Buffer.from('ab')])
  persist.resolve()
  await expect(bytes).resolves.toBe(5)
  expect(chunks).toEqual([Buffer.from('ab'), Buffer.from('cde')])
  expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${repositoryApi}/releases/assets/23`)
  const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers)
  expect(headers.get('authorization')).toBeNull()
  expect(headers.get('accept')).toBe('application/octet-stream')
})

it('follows one official HTTPS attachment redirect without forwarding credentials', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.redirect(signedAssetUrl))
    .mockResolvedValueOnce(streamResponse(['abc']))
  const onChunk = vi.fn()

  await expect(createGithubReleases({ fetchImpl }).asset(23, 5, undefined, onChunk)).resolves.toBe(3)
  expect(onChunk).toHaveBeenCalledWith(Buffer.from('abc'))
  const [url, options] = fetchImpl.mock.calls[1] ?? []
  expect(url).toBe(signedAssetUrl)
  expect(options).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' })
  expect(new Headers(options?.headers).has('authorization')).toBe(false)
})

it.each([
  'http://release-assets.githubusercontent.com/asset',
  'https://release-assets.githubusercontent.com.example.test/asset',
  'https://user@release-assets.githubusercontent.com/asset',
  'https://release-assets.githubusercontent.com:8443/asset',
  'https://raw.githubusercontent.com/asset',
  'https://api.github.com/asset',
  '/asset',
])('does not request disallowed attachment redirect %s', async location => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location } }))
  await expect(createGithubReleases({ fetchImpl }).asset(23, 5, undefined, vi.fn())).rejects.toMatchObject({
    code: 'github_redirect',
  })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

it('rejects a second attachment redirect even to a supported CDN', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockImplementation(async () => Response.redirect(signedAssetUrl))
  await expect(createGithubReleases({ fetchImpl }).asset(23, 5, undefined, vi.fn())).rejects.toMatchObject({
    code: 'github_redirect',
  })
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid asset IDs and byte limits (%s)', async value => {
  const fetchImpl = vi.fn<typeof fetch>()
  const github = createGithubReleases({ fetchImpl })
  await expect(github.asset(value, 5, undefined, vi.fn())).rejects.toMatchObject({ code: 'github_argument' })
  await expect(github.asset(23, value, undefined, vi.fn())).rejects.toMatchObject({ code: 'github_argument' })
  expect(fetchImpl).not.toHaveBeenCalled()
})

it('enforces both the declared length and the actually received byte limit', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(streamResponse(['abc'], { 'content-length': '6' }))
    .mockResolvedValueOnce(streamResponse(['abc', 'def']))
    .mockResolvedValueOnce(streamResponse(['abc'], { 'content-length': '4' }))
  const github = createGithubReleases({ fetchImpl })
  const onChunk = vi.fn()
  await expect(github.asset(23, 5, undefined, onChunk)).rejects.toMatchObject({ code: 'github_asset_limit' })
  expect(onChunk).not.toHaveBeenCalled()
  await expect(github.asset(23, 5, undefined, onChunk)).rejects.toMatchObject({ code: 'github_asset_limit' })
  expect(onChunk.mock.calls).toEqual([[Buffer.from('abc')]])
  await expect(github.asset(23, 5, undefined, onChunk)).rejects.toMatchObject({ code: 'github_asset_size' })
})

it('stops delivering chunks when the caller cancels mid-download', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(streamResponse(['ab', 'cde']))
  const controller = new AbortController()
  const onChunk = vi.fn(() => controller.abort(new Error(token)))
  await expect(createGithubReleases({ fetchImpl }).asset(23, 5, controller.signal, onChunk))
    .rejects.toMatchObject({ code: 'github_cancelled', message: '已取消 GitHub 更新请求。' })
  expect(onChunk.mock.calls).toEqual([[Buffer.from('ab')]])
})

it('aborts a hanging request at the check deadline', async () => {
  vi.useFakeTimers()
  try {
    const fetchImpl = vi.fn<typeof fetch>(async (_url, options) => new Promise<Response>((_, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error(token)), { once: true })
    }))
    const pending = createGithubReleases({ fetchImpl }).latest('stable', '0.4.2')
    const checked = expect(pending).rejects.toMatchObject({ code: 'github_timeout' })
    await vi.advanceTimersByTimeAsync(20_000)
    await checked
    expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})
