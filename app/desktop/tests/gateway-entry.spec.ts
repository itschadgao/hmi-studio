import { createHash } from 'node:crypto'
import wiringHtml from '../../../examples/技术支持接线识图/index.html?raw'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { expect, it } from 'vitest'

const { createGateway } = createRequire(import.meta.url)('../gateway.cjs')

it('prevents a stale workbench entry while preserving cache headers on hashed assets and APIs', async () => {
  const upstream = createServer((request, response) => {
    response.writeHead(200, { 'Cache-Control': 'private, max-age=60' })
    response.end(request.url)
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('No upstream address')
  const gateway = createGateway({ port: 20000 + Math.floor(Math.random() * 20000),
    instance: 'test', proxyToken: 'p', rendererToken: 'r', license: {} })
  try {
    await gateway.listen()
    gateway.setBackendPort(address.port)
    for (const path of ['/', '/?shell=tauri', '/index.html', '/index.html?x=1']) {
      const response = await fetch(gateway.origin + path)
      expect(await response.text()).toBe(path)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
      expect(response.headers.get('content-security-policy')).toContain("script-src 'self';")
    }
    const frame = await fetch(gateway.origin + '/support/index.html')
    expect(frame.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(frame.headers.get('cache-control')).toBe('no-store')
    expect(frame.headers.get('content-security-policy')).toContain("script-src 'self';")
    const wiring = await fetch(gateway.origin + '/wiring/index.html')
    expect(wiring.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(wiring.headers.get('cache-control')).toBe('no-store')
    const scripts = [...wiringHtml.replace(/\r\n?/g, '\n').matchAll(/<script>([\s\S]+?)<\/script>/g)]
    expect(scripts).toHaveLength(1)
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64')
    expect(wiringHtml).toContain("script-src 'sha256-" + hash + "';")
    expect(wiring.headers.get('content-security-policy')).toContain("script-src 'self' 'sha256-" + hash + "';")
    const registry = '/project-tree/support'
    expect((await fetch(gateway.origin + '/api' + registry)).status).toBe(403)
    expect((await fetch(gateway.origin + '/api/hmi' + registry)).status).toBe(403)
    expect((await fetch(gateway.origin + '/api/hmi' + registry, { headers: { 'x-hmistudio-renderer': 'r' } })).status).toBe(200)
    for (const path of ['/assets/index-ABC123.js', '/api/health']) {
      const response = await fetch(gateway.origin + path)
      expect(await response.text()).toBe(path)
      expect(response.headers.get('cache-control')).toBe('private, max-age=60')
    }
  } finally {
    gateway.close()
    upstream.close()
    upstream.closeAllConnections()
  }
})
