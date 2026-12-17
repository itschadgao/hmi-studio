'use strict'

const { REPOSITORY, REPOSITORY_ID, MANIFEST, SIGNATURE, validVersion, fileName } = require('./update-signature.cjs')
const RELEASES = `https://github.com/${REPOSITORY}/releases`
const REPOSITORY_API = `https://api.github.com/repos/${REPOSITORY}`
const API_VERSION = '2026-03-10'
const ASSET_HOSTS = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
])
const FEED_ENTRY = `<id>tag:github.com,2008:Repository/${REPOSITORY_ID}/`
const RELEASES_PER_PAGE = 100
const MAX_RELEASE_PAGES = 10
const CHECK_TIMEOUT_MS = 20_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000

class GithubReleaseError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function parseVersion(value) {
  if (typeof value !== 'string') return null
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(value)
  if (!match || match[0] !== value) return null
  const components = match.slice(1).map(Number)
  return components.every(Number.isSafeInteger) ? components : null
}

function compareVersion(left, right) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

function apiHeaders(accept) {
  return {
    Accept: accept,
    'User-Agent': 'HMIStudio',
    'X-GitHub-Api-Version': API_VERSION,
  }
}

function discardBody(response) {
  if (response.body && !response.bodyUsed && !response.body.locked) {
    void response.body.cancel().catch(() => {})
  }
}

function requireOk(response, assetRedirect = false) {
  const { status, headers } = response
  if (status === 200) return
  discardBody(response)
  if (status === 429 || (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    throw new GithubReleaseError('github_rate_limit', 'GitHub 请求已达到频率限制，请稍后重试。')
  }
  if (status === 401 || status === 403 || status === 404) {
    const message = assetRedirect
      ? 'GitHub 附件链接不可用或已过期，请重新下载。'
      : '无法读取 GitHub 发布，请检查网络或稍后重试。'
    throw new GithubReleaseError('github_access', message)
  }
  if (status >= 300 && status < 400) {
    throw new GithubReleaseError('github_redirect', 'GitHub 返回了无法接受的跳转。')
  }
  if (status >= 500) {
    throw new GithubReleaseError('github_service', 'GitHub 服务暂时不可用，请稍后重试。')
  }
  throw new GithubReleaseError('github_response', 'GitHub 返回了无法处理的响应。')
}

async function readJson(response) {
  requireOk(response)
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new GithubReleaseError('github_metadata', 'GitHub 返回的发布信息格式无效。')
    }
    throw error
  }
}

function uploadedAssets(assets) {
  if (!Array.isArray(assets)) {
    throw new GithubReleaseError('github_metadata', 'GitHub 发布附件列表格式无效。')
  }
  const result = []
  const names = new Set()
  for (const asset of assets) {
    if (asset?.state !== 'uploaded') continue
    const { id, name, size } = asset
    if (!Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string' || !name.trim() ||
        !Number.isSafeInteger(size) || size < 0) {
      throw new GithubReleaseError('github_metadata', 'GitHub 发布附件信息无效。')
    }
    const normalized = name.toLowerCase()
    if (names.has(normalized)) {
      throw new GithubReleaseError('github_metadata', 'GitHub 发布包含同名附件，无法选择更新文件。')
    }
    names.add(normalized)
    result.push({ id, name, size })
  }
  return result
}

function assetUrl(location) {
  let url
  try {
    url = new URL(location)
  } catch {
    throw new GithubReleaseError('github_redirect', 'GitHub 附件跳转地址无效。')
  }
  if (url.protocol !== 'https:' || !ASSET_HOSTS.has(url.hostname) ||
      url.port || url.username || url.password || url.hash) {
    throw new GithubReleaseError('github_redirect', 'GitHub 附件跳转地址不在允许范围内。')
  }
  return url.href
}

async function withDeadline(signal, timeoutMs, operation) {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), timeoutMs)
  timer.unref()
  const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  try {
    requestSignal.throwIfAborted()
    const result = await operation(requestSignal)
    requestSignal.throwIfAborted()
    return result
  } catch (error) {
    if (signal?.aborted) throw new GithubReleaseError('github_cancelled', '已取消 GitHub 更新请求。')
    if (deadline.signal.aborted) throw new GithubReleaseError('github_timeout', 'GitHub 更新请求超时，请检查网络后重试。')
    if (error instanceof GithubReleaseError) throw error
    throw new GithubReleaseError('github_network', '无法连接 GitHub 或连接已中断，请检查网络和代理后重试。')
  } finally {
    clearTimeout(timer)
  }
}

function createGithubReleases({ fetchImpl = globalThis.fetch } = {}) {
  async function request(url, headers, signal) {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'manual', credentials: 'omit', headers, signal })
    if (signal.aborted) {
      discardBody(response)
      signal.throwIfAborted()
    }
    return response
  }

  async function latest(channel, current, signal) {
    const installed = parseVersion(current)
    if (!installed || (channel !== 'stable' && channel !== 'test')) {
      throw new GithubReleaseError('github_argument', '当前版本或更新通道无效。')
    }
    const headers = apiHeaders('application/vnd.github+json')
    return withDeadline(signal, CHECK_TIMEOUT_MS, async requestSignal => {
      const repository = await readJson(await request(REPOSITORY_API, headers, requestSignal))
      if (repository?.private !== false || repository.id !== REPOSITORY_ID || typeof repository.full_name !== 'string' ||
          repository.full_name.toLowerCase() !== REPOSITORY ||
          (repository.visibility !== undefined && repository.visibility !== 'public')) {
        throw new GithubReleaseError('github_repository', 'GitHub 发布仓库身份不符或未公开。')
      }

      let best = null
      let bestVersion = installed
      for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
        const url = `${REPOSITORY_API}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`
        const response = await request(url, headers, requestSignal)
        const releases = await readJson(response)
        if (!Array.isArray(releases) || releases.length > RELEASES_PER_PAGE) {
          throw new GithubReleaseError('github_metadata', 'GitHub 发布列表格式无效。')
        }
        for (const release of releases) {
          if (release?.draft !== false || typeof release.prerelease !== 'boolean' ||
              (channel === 'stable' && release.prerelease) ||
              typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) continue
          const version = parseVersion(release.tag_name.slice(1))
          if (!version || compareVersion(version, bestVersion) <= 0) continue
          best = release
          bestVersion = version
        }
        if (!/<[^>]+>\s*;\s*rel="next"/i.test(response.headers.get('link') || '')) break
        if (page === MAX_RELEASE_PAGES) {
          throw new GithubReleaseError('github_metadata', 'GitHub 发布列表超出检查范围，无法确定最新版本。')
        }
      }
      return best ? { version: bestVersion.join('.'), prerelease: best.prerelease, assets: uploadedAssets(best.assets) } : null
    })
  }

  // Public feeds do not use the shared unauthenticated API quota. Only extract
  // numeric tags from this repository. Never follow a URL supplied by the feed.
  async function feedVersion(channel, current, signal) {
    return withDeadline(signal, CHECK_TIMEOUT_MS, async requestSignal => {
      const bad = () => new GithubReleaseError('github_metadata', '无法确认公开发布通道，请稍后重试。')
      const response = await request(RELEASES + (channel === 'stable' ? '/latest' : '.atom'),
        { 'User-Agent': 'HMIStudio' }, requestSignal)
      if (channel === 'stable') {
        const location = response.headers.get('location')
        discardBody(response)
        if (response.status !== 302) throw bad()
        if (location === RELEASES) return null
        const version = location?.slice((RELEASES + '/tag/v').length)
        if (!validVersion(version) || location !== RELEASES + '/tag/v' + version) throw bad()
        return compareVersion(parseVersion(version), parseVersion(current)) > 0 ? version : null
      }
      requireOk(response)
      if (!response.body || !response.headers.get('content-type')?.includes('application/atom+xml')) throw bad()
      const chunks = []
      let total = 0
      for await (const part of response.body) {
        if ((total += part.length) > 2 * 1024 * 1024) throw bad()
        chunks.push(part)
      }
      const xml = Buffer.concat(chunks).toString('utf8')
      if (!xml.includes(`<id>tag:github.com,2008:${RELEASES}</id>`) || !xml.trimEnd().endsWith('</feed>')) throw bad()
      let best = current
      const entries = xml.split('<entry>').slice(1)
      for (const entry of entries) {
        const id = entry.trimStart()
        const version = id.startsWith(FEED_ENTRY) ? /^v([0-9.]+)<\/id>/.exec(id.slice(FEED_ENTRY.length))?.[1] : undefined
        if (validVersion(version) && compareVersion(parseVersion(version), parseVersion(best)) > 0) best = version
      }
      if (entries.length && !xml.includes(FEED_ENTRY)) throw bad()
      return best === current ? null : best
    })
  }

  async function discover(channel, current, signal) {
    try { return await latest(channel, current, signal) }
    catch (error) {
      if (!['github_rate_limit', 'github_service', 'github_network', 'github_timeout'].includes(error?.code)) throw error
      const version = await feedVersion(channel, current, signal)
      if (!version) return null
      return { version, feed: true, prerelease: channel === 'stable' ? false : undefined }
    }
  }

  async function asset(assetId, limit, signal, onChunk) {
    const named = validVersion(assetId?.version) &&
      [MANIFEST, SIGNATURE, fileName(assetId.version)].includes(assetId.name)
    if ((!named && (!Number.isSafeInteger(assetId) || assetId <= 0)) || !Number.isSafeInteger(limit) || limit <= 0 ||
        typeof onChunk !== 'function') {
      throw new GithubReleaseError('github_argument', 'GitHub 附件编号或下载大小限制无效。')
    }
    const headers = { ...apiHeaders('application/octet-stream'), 'Accept-Encoding': 'identity' }
    return withDeadline(signal, DOWNLOAD_TIMEOUT_MS, async requestSignal => {
      const endpoint = named ? `${RELEASES}/download/v${assetId.version}/${assetId.name}` :
        `${REPOSITORY_API}/releases/assets/${assetId}`
      let response = await request(endpoint, headers, requestSignal)
      const redirected = response.status === 302
      if (redirected) {
        const location = response.headers.get('location')
        discardBody(response)
        response = await request(assetUrl(location), { 'Accept-Encoding': 'identity' }, requestSignal)
      }
      requireOk(response, redirected)

      try {
        const lengthHeader = response.headers.get('content-length')
        const length = lengthHeader === null ? null : Number(lengthHeader)
        if (!response.body || (length !== null &&
            (!/^[0-9]+$/.test(lengthHeader) || !Number.isSafeInteger(length) || length <= 0))) {
          throw new GithubReleaseError('github_asset_size', 'GitHub 附件为空或大小无效。')
        }
        const encoding = response.headers.get('content-encoding')
        if (encoding && encoding.toLowerCase() !== 'identity') {
          throw new GithubReleaseError('github_asset_size', 'GitHub 附件的传输编码无效。')
        }
        if (length !== null && length > limit) {
          throw new GithubReleaseError('github_asset_limit', 'GitHub 附件超出下载大小限制。')
        }

        let total = 0
        for await (const chunk of response.body) {
          requestSignal.throwIfAborted()
          if (chunk.byteLength > limit - total) {
            throw new GithubReleaseError('github_asset_limit', 'GitHub 附件超出下载大小限制。')
          }
          total += chunk.byteLength
          try {
            await onChunk(Buffer.from(chunk))
          } catch {
            throw new GithubReleaseError('github_asset_write', '写入 GitHub 更新附件失败。')
          }
          requestSignal.throwIfAborted()
        }
        if (total === 0 || (length !== null && length !== total)) {
          throw new GithubReleaseError('github_asset_size', 'GitHub 附件大小与响应不符。')
        }
        return total
      } finally {
        discardBody(response)
      }
    })
  }

  return { latest, discover, asset }
}

module.exports = { createGithubReleases }
