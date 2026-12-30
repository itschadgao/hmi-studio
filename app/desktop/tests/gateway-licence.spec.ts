import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HmiLicense } from '../src/license/engine.ts'

const require = createRequire(import.meta.url)
const { createGateway } = require('../gateway.cjs') as { createGateway: (options: Record<string, unknown>) => {
  origin: string; listen(): Promise<void>; close(): void; setBackendPort(port: number): void } }

type Feature = 'create' | 'export' | 'plc'

describe('gateway licence modules', () => {
  let close = () => {}
  afterEach(() => close())

  async function start(allowed: Feature[]) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const checked: Feature[] = []
    const license = {
      assertFeature(feature: Feature) {
        checked.push(feature)
        if (!allowed.includes(feature)) throw new Error('授权限制：当前授权不含 IO 点表模块')
      },
    }
    const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license })
    await gateway.listen()
    close = () => gateway.close()
    const call = (path: string, method = 'GET') => fetch(gateway.origin + path, {
      method, headers: { 'x-hmistudio-renderer': 'r' }, ...(method === 'GET' ? {} : { body: '{}' }),
    })
    return { call, checked }
  }

  it('refuses point table changes without the plc module but keeps them readable', async () => {
    const { call, checked } = await start(['create', 'export'])
    const refused = await call('/api/hmi/plc/workfiles/a.points.json/names', 'POST')
    expect(refused.status).toBe(403)
    expect((await refused.json() as { detail: string }).detail).toContain('IO 点表')
    expect((await call('/api/hmi/plc/workfiles/a.points.json', 'DELETE')).status).toBe(403)
    // No backend port is set, so requests that pass the licence check stop at 503.
    expect((await call('/api/hmi/plc/workfiles')).status).toBe(503)
    expect((await call('/api/hmi/plc/workfiles/a.points.json/reveal', 'POST')).status).toBe(503)
    expect(checked).toEqual(['plc', 'plc'])
  })

  it('lets licensed point table changes through', async () => {
    const { call } = await start(['plc'])
    expect((await call('/api/hmi/plc/sources?name=a.xlsx', 'POST')).status).toBe(503)
  })
})

describe('gateway MCP writes for PLC projects', () => {
  let close = () => {}
  afterEach(() => close())

  it('lets the MCP client name points, generate frameworks and save the plan and device list, nothing else', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license: { assertFeature() {} } })
    await gateway.listen()
    close = () => gateway.close()
    const mcp = (path: string) => fetch(gateway.origin + path, { method: 'POST', headers: { 'x-hmistudio-instance': 'i1' }, body: '{}' })
    // Allowed writes reach the (absent) backend and stop at 503.
    expect((await mcp('/api/plc/projects/0123456789ab/workfiles/a.points.json/names')).status).toBe(503)
    expect((await mcp('/api/plc/projects/0123456789ab/frameworks')).status).toBe(503)
    expect((await mcp('/api/plc/projects/0123456789ab/plan')).status).toBe(503)
    expect((await mcp('/api/plc/projects/0123456789ab/devices')).status).toBe(503)
    // Commissioning results are recorded by people in the window; the MCP client only reads them.
    expect((await mcp('/api/plc/projects/0123456789ab/checks')).status).toBe(403)
    expect((await mcp('/api/plc/projects/0123456789ab/checks/export')).status).toBe(403)
    expect((await mcp('/api/plc/projects/0123456789ab/plan/reveal')).status).toBe(403)
    expect((await mcp('/api/plc/projects/0123456789ab/documents/reveal')).status).toBe(403)
    expect((await mcp('/api/plc/projects/0123456789ab/frameworks/reveal')).status).toBe(403)
    expect((await mcp('/api/plc/library/exports')).status).toBe(503)
    expect((await mcp('/api/plc/library/exports/reveal')).status).toBe(403)
    expect((await mcp('/api/plc/cams/0123456789ab/exports')).status).toBe(403)
    expect((await mcp('/api/plc/timings/0123456789ab/exports')).status).toBe(403)
    expect((await mcp('/api/plc/sequences/0123456789ab/exports')).status).toBe(403)
    for (const endpoint of ['scene', 'report', 'report/export']) {
      expect((await mcp('/api/plc/vsims/0123456789ab/' + endpoint)).status).toBe(403)
    }
    expect((await mcp('/api/plc/vsims?sample=pick-place')).status).toBe(403)
    expect((await fetch(gateway.origin + '/api/plc/vsims/0123456789ab/report')).status).toBe(503)
    expect((await mcp('/api/plc/sizings/0123456789ab/exports')).status).toBe(403)
    expect((await mcp('/api/plc/pid-loops/0123456789ab/exports')).status).toBe(403)
    expect((await mcp('/api/plc/motions/0123456789ab/exports')).status).toBe(403)
    expect((await mcp('/api/plc/rules/reveal')).status).toBe(403)
  })

  it('lets the MCP client create and edit PLC projects, import points and blocks, and save templates and cams', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license: { assertFeature() {} } })
    await gateway.listen()
    close = () => gateway.close()
    const send = (path: string, method = 'POST') => fetch(gateway.origin + path, { method, headers: { 'x-hmistudio-instance': 'i1' }, body: '{}' })
    for (const path of ['/api/plc/projects', '/api/plc/projects/0123456789ab', '/api/plc/projects/0123456789ab/sources?name=a.xlsx',
      '/api/plc/projects/0123456789ab/workfiles', '/api/plc/projects/0123456789ab/workfiles/a.points.json/rename',
      '/api/plc/templates', '/api/plc/templates/u0123456789', '/api/plc/cams', '/api/plc/cams/check', '/api/plc/cams/0123456789ab',
      '/api/plc/timings', '/api/plc/timings/check', '/api/plc/timings/0123456789ab',
      '/api/plc/sequences', '/api/plc/sequences/check', '/api/plc/sequences/0123456789ab',
      '/api/plc/vsims', '/api/plc/vsims/check', '/api/plc/vsims/0123456789ab',
      '/api/plc/sizings', '/api/plc/sizings/check', '/api/plc/sizings/0123456789ab',
      '/api/plc/pid-loops', '/api/plc/pid-loops/check', '/api/plc/pid-loops/0123456789ab',
      '/api/plc/motions', '/api/plc/motions/check', '/api/plc/motions/0123456789ab',
      '/api/plc/implementation-plans', '/api/plc/implementation-plans/check', '/api/plc/implementation-plans/0123456789ab',
      '/api/plc/library/imports', '/api/plc/library/imports/abc123/commit', '/api/plc/library/blocks/FB_Motor/meta']) {
      expect([path, (await send(path)).status]).toEqual([path, 503])
    }
    // Built-in templates, deleting anything and the workspace stay with the engineer.
    expect((await send('/api/plc/templates/motor-basic')).status).toBe(403)
    expect((await send('/api/plc/projects/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/cams/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/timings/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/sequences/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/vsims/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/sizings/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/pid-loops/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/motions/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/implementation-plans/0123456789ab', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/implementation-plans/0123456789ab/approve')).status).toBe(403)
    expect((await send('/api/plc/library/blocks/FB_Motor', 'DELETE')).status).toBe(403)
    expect((await send('/api/plc/projects/0123456789ab/workfiles/a.points.json', 'DELETE')).status).toBe(403)
    expect((await send('/api/workspaces/new')).status).toBe(403)
  })
})

it('permits scene import only from the licensed renderer', async () => {
  const port = 20000 + Math.floor(Math.random() * 20000)
  let licensed = true
  const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r',
    license: { assertFeature(feature: string) { expect(feature).toBe('plc'); if (!licensed) throw new Error('IO 点表') } } })
  await gateway.listen()
  try {
    const path = '/api/hmi/plc/vsims/0123456789ab/scene'
    const send = (headers: Record<string, string>) => fetch(gateway.origin + path, { method: 'POST', headers, body: '{}' })
    expect((await send({ 'x-hmistudio-instance': 'i1', 'x-hmistudio-window': '1' })).status).toBe(403)
    expect((await send({ 'x-hmistudio-renderer': 'r' })).status).toBe(503)
    licensed = false
    expect((await send({ 'x-hmistudio-renderer': 'r' })).status).toBe(403)
  } finally { gateway.close() }
})

describe('gateway MCP import of vendor projects', () => {
  let close = () => {}
  afterEach(() => close())

  it('lets the MCP client import MCGS and Weintek projects under the create licence, nothing else of the desktop API', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000)
    let allowed = true
    const checked: string[] = []
    const license = { assertFeature(feature: string) { checked.push(feature); if (!allowed) throw new Error('授权限制：当前无法新建 HMI 工程') } }
    const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license })
    await gateway.listen()
    close = () => gateway.close()
    const mcp = (path: string) => fetch(gateway.origin + path, { method: 'POST', headers: { 'x-hmistudio-instance': 'i1' }, body: '{}' })
    expect((await mcp('/api/desktop/import-mcgs')).status).toBe(503)
    expect((await mcp('/api/desktop/import-weintek')).status).toBe(503)
    // Reading a variable table creates nothing, so it needs no create licence.
    expect((await mcp('/api/desktop/read-mcgs-variables')).status).toBe(503)
    expect(checked).toEqual(['create', 'create'])
    for (const path of ['/api/desktop/enable-weintek', '/api/desktop/install-flexem-template', '/api/desktop/import-other']) {
      expect([path, (await mcp(path)).status]).toEqual([path, 403])
    }
    allowed = false
    const refused = await mcp('/api/desktop/import-mcgs')
    expect(refused.status).toBe(403)
    expect((await refused.json()).detail).toContain('新建 HMI 工程')
    // The window's own import keeps working as before.
    const renderer = await fetch(gateway.origin + '/api/hmi/desktop/import-mcgs', { method: 'POST', headers: { 'x-hmistudio-renderer': 'r' }, body: '{}' })
    expect(renderer.status).toBe(503)
  })
})

describe('gateway licence summary for agents', () => {
  let close = () => {}
  afterEach(() => close())

  it('tells an agent what the licence allows but not who holds it', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const license = {
      assertFeature() {},
      getStatus: () => ({
        state: 'licensed', valid: true, machineId: 'M-1', edition: 'pro', customer: '某公司', licenseId: 'L-1',
        expiresAt: '2027-12-31T00:00:00Z', daysRemaining: 386, platforms: ['mcgs'], products: ['hmi', 'plc'], message: '已授权',
      }),
    }
    const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license })
    await gateway.listen()
    close = () => gateway.close()
    const summary = await fetch(gateway.origin + '/api/license/summary')
    expect(summary.status).toBe(200)
    const body = await summary.json() as Record<string, unknown>
    expect(body.products).toEqual(['hmi', 'plc'])
    expect(body.daysRemaining).toBe(386)
    expect(JSON.stringify(body)).not.toMatch(/某公司|L-1|M-1/)
    expect((await fetch(gateway.origin + '/api/license/status')).status).toBe(403)
  })
})

it('opens HMI and PLC indefinitely without reading or changing saved authorization', async () => {
  const data = mkdtempSync(join(tmpdir(), 'hmi-unlimited-policy-'))
  const licenseDir = join(data, 'license')
  const license = new HmiLicense(data)
  const port = 20000 + Math.floor(Math.random() * 20000)
  const gateway = createGateway({ port, instance: 'i1', proxyToken: 'p', rendererToken: 'r', license })
  try {
    const policyStatus = license.getStatus(Date.parse('2099-01-01T00:00:00Z'))
    expect(policyStatus).toMatchObject({ state: 'unlimited', valid: true, edition: 'unlimited', products: ['hmi', 'plc'], platforms: [] })
    expect(policyStatus).not.toHaveProperty('machineId')
    expect(policyStatus).not.toHaveProperty('expiresAt')
    expect(policyStatus).not.toHaveProperty('daysRemaining')
    expect(existsSync(licenseDir)).toBe(false)

    mkdirSync(licenseDir)
    const active = join(licenseDir, 'active.hmilic')
    const trial = join(licenseDir, 'trial.dat')
    writeFileSync(active, 'existing certificate bytes')
    writeFileSync(trial, 'existing trial bytes')
    await gateway.listen()
    const request = (path: string, method = 'GET', window = false) => fetch(gateway.origin + path, {
      method,
      headers: window ? { 'x-hmistudio-renderer': 'r' } : { 'x-hmistudio-instance': 'i1' },
      ...(method === 'POST' ? { body: JSON.stringify({ token: 'sample' }) } : {}),
    })

    expect(await (await request('/api/hmi/license/status', 'GET', true)).json()).toEqual(policyStatus)
    expect(await (await request('/api/license/summary')).json()).toEqual({ ...policyStatus, expiresAt: null, daysRemaining: null })
    expect((await request('/api/license/status')).status).toBe(403)
    for (const action of ['activate', 'deactivate']) {
      expect((await request('/api/license/' + action, 'POST')).status).toBe(403)
      const blocked = await request('/api/hmi/license/' + action, 'POST', true)
      expect(blocked.status).toBe(422)
      expect((await blocked.json()).detail).toContain('无限期使用')
    }

    // An allowed operation reaches the proxy and receives 503 until its upstream is ready.
    for (const path of ['/api/projects', '/api/projects/project/exports', '/api/plc/projects']) {
      expect((await request(path, 'POST')).status).toBe(503)
    }
    expect((await request('/api/plc/projects/0123456789ab', 'DELETE')).status).toBe(403)
    expect(readFileSync(active, 'utf8')).toBe('existing certificate bytes')
    expect(readFileSync(trial, 'utf8')).toBe('existing trial bytes')
  } finally {
    gateway.close()
    rmSync(data, { recursive: true, force: true })
  }
})
