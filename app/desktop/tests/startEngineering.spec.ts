import { afterEach, expect, it, vi } from 'vitest'
import { startEngineering } from '../src/startEngineering.ts'
import { formatAddress } from '../src/workbench/domain/plcPoints.ts'

afterEach(() => vi.unstubAllGlobals())
const id = 'a'.repeat(32), screen = { width: 800, height: 480 }

function backend(fail = '') {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> })
    if (fail && url.includes(fail)) return Response.json({ detail: '需要授权' }, { status: 403 })
    return Response.json({ id: url.includes('/plc/') ? 'plc1' : 'hmi1' })
  }))
  return calls
}

it('creates the engineering files that belong to the kind of project', async () => {
  const calls = backend()
  expect(await startEngineering(id, '泵站', { hmi: { platform: 'mcgs', screen }, plc: { platform: 's7_200_smart', cpu: 'ST40' } }))
    .toEqual({ plcId: 'plc1', hmiId: 'hmi1' })
  expect(calls[0]!.body).toMatchObject({ name: '泵站', platform: 's7_200_smart', cpu: 'ST40' })
  expect(calls[1]!.body).toMatchObject({ name: '泵站', targetPlatform: 'mcgs', screen })
  expect(calls.every(call => call.url.includes(id))).toBe(true)
  calls.length = 0
  expect(await startEngineering(id, '空白', {})).toEqual({})
  expect(await startEngineering(id, '威纶通', { hmi: { platform: 'weintek', screen } })).toEqual({})
  expect(calls).toEqual([])
})

it('keeps the project and reports the part that failed', async () => {
  backend('/plc/')
  const result = await startEngineering(id, '泵站', { hmi: { platform: 'mcgs', screen }, plc: { platform: 'tia', cpu: '' } })
  expect(result.hmiId).toBe('hmi1')
  expect(result.failed).toContain('项目已建好。PLC 工程没有建成：')
})

it('writes S7-200 SMART addresses without a percent sign', () => {
  expect(formatAddress({ area: 'AI', width: 'W', byte: 16 })).toBe('AIW16')
  expect(formatAddress({ area: 'V', width: 'X', byte: 10, bit: 3 })).toBe('V10.3')
  expect(formatAddress({ area: 'I', width: 'X', byte: 0, bit: 0 })).toBe('%I0.0')
})
