import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSource, freshFrame, type Profile } from '../src/linkscope/source.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const wid = 'a'.repeat(32), other = 'b'.repeat(32), code = 'LS2-' + '1'.repeat(32)
const info = { sourceId: 'source1', revision: 'r1', mode: 'live' as const, name: '产线', periodMs: 100 }
const signals = [{ key: 'in', type: 'bool' as const, unit: '', name: '到位' },
  { key: 'weight', type: 'real' as const, unit: 'kg', name: '重量' }]
const profile: Profile = { info, signals, bindings: { 'pid:input': 'weight', 'vsim:in': 'in' } }
const frame = { seq: 5, timeMs: 100000, values: {
  in: { timeMs: 99950, q: 'good' as const, value: true },
  weight: { timeMs: 99960, q: 'bad' as const, value: null },
} }
const summary = { id: '2'.repeat(12), name: '记录', count: 1, startMs: 100000, endMs: 100000,
  sourceId: 'source1', revision: 'r1', mode: 'live' as const }
const inventory = (p: Profile | null = profile, revision = 'v1', workspaceId = wid) => ({ workspaceId, revision, profile: p, captures: [], warnings: [] })
const opened = { workspaceId: wid, handle: 'handle1', info, signals }
const batch = { workspaceId: wid, handle: 'handle1', frames: [frame] }
type Handler = (path: string, method?: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>
function mock(handler: Handler) {
  const request = vi.fn(handler)
  return { request, store: createSource(wid, request as typeof hmiFetch) }
}
function standard() {
  let current = inventory()
  return mock(async (path, method, body) => {
    if (path.includes('/profile') && method === 'GET') return current
    if (path.includes('/profile') && method === 'POST') {
      current = inventory((body as { profile: Profile }).profile, 'v2')
      return current
    }
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/captures/') && method === 'GET') return { workspaceId: wid, summary, profile, frames: [frame] }
    if (path.includes('/captures') && method === 'POST') return summary
    if (path.includes('/pipe/close')) return {}
    throw new Error('unexpected ' + path)
  })
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100000) })
afterEach(() => { vi.useRealTimers() })

it('initializes once, pairs and preserves compatible bindings, then records quality and stops', async () => {
  const { store, request } = standard()
  expect(await store.actions.refresh()).toBe(true)
  expect(store.snapshot().profile).toEqual(profile)
  expect(await store.actions.connect(code)).toBe(true)
  expect(store.snapshot().status).toBe('selecting')
  expect(await store.actions.start(['in', 'weight'])).toBe(true)
  expect(store.snapshot()).toMatchObject({ status: 'live', frames: [frame], profile })
  const save = request.mock.calls.find(([path, method]) => path.includes('/profile') && method === 'POST')!
  expect(save[2]).toEqual({ revision: 'v1', profile })
  expect(await store.actions.record('  记录  ')).toBe(true)
  const record = request.mock.calls.find(([path]) => path.includes('/captures'))!
  expect(record[2]).toEqual({ revision: 'v2', name: '记录', frames: [frame] })
  expect(await store.actions.disconnect()).toBe(true)
  expect(store.snapshot().status).toBe('offline')
  expect(request.mock.calls.some(([path, , body]) => path.includes('/pipe/close') && (body as { handle: string }).handle === 'handle1')).toBe(true)
  store.dispose()
})

it('drops old mappings for a changed source revision and changes only the requested mapping namespace', async () => {
  let current = inventory()
  const { store, request } = mock(async (path, method, body) => {
    if (path.includes('/profile') && method === 'GET') return current
    if (path.includes('/profile') && method === 'POST') { current = inventory((body as { profile: Profile }).profile, 'v2'); return current }
    if (path.includes('/pipe/connect')) return { ...opened, info: { ...info, revision: 'r2' } }
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['weight'])
  expect(store.snapshot().profile?.bindings).toEqual({})
  await store.actions.saveBindings('pid:', { input: 'weight' })
  expect(store.snapshot().profile?.bindings).toEqual({ 'pid:input': 'weight' })
  expect(request.mock.calls.at(-1)?.[2]).toMatchObject({ revision: 'v2', profile: { bindings: { 'pid:input': 'weight' } } })
  store.dispose()
})

it('replays saved historical profile, prevents edits and restores current profile on exit', async () => {
  const { store } = standard()
  await store.actions.refresh()
  expect(await store.actions.openCapture(summary.id)).toBe(true)
  expect(store.snapshot()).toMatchObject({ status: 'replay', replay: summary, active: profile, frames: [frame] })
  expect(await store.actions.saveBindings('pid:', { input: 'weight' })).toBe(false)
  expect(await store.actions.record('copy')).toBe(false)
  expect(await store.actions.exitReplay()).toBe(true)
  expect(store.snapshot()).toMatchObject({ status: 'idle', replay: null, active: profile, frames: [] })
  store.dispose()
})

it('expires good values without replacing bad values or mutating the original sample', () => {
  const old = freshFrame(frame, 100, 102501)
  expect(old.values.in).toEqual({ timeMs: 99950, q: 'stale', value: null })
  expect(old.values.weight).toEqual({ timeMs: 99960, q: 'bad', value: null })
  expect(frame.values.in).toEqual({ timeMs: 99950, q: 'good', value: true })
})

it('stops and releases the session after prolonged empty batches', async () => {
  let reads = 0
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/captures?')) return summary
    if (path.includes('/pipe/read')) return { ...batch, frames: ++reads === 1 ? [frame] : [] }
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  await vi.advanceTimersByTimeAsync(10200)
  expect(store.snapshot().status).toBe('offline')
  expect(store.snapshot().currentFrame?.values.in).toMatchObject({ q: 'stale', value: null })
  expect(store.snapshot().frames.at(-1)?.values.in).toEqual(frame.values.in)
  await store.actions.record('断线保留')
  expect(request.mock.calls.find(([path]) => path.includes('/captures?'))?.[2]).toMatchObject({ frames: [frame] })
  expect(request.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
  store.dispose()
})

it('releases a late handshake after disposal without contaminating a new project', async () => {
  let resolveConnect!: (value: unknown) => void
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/pipe/connect')) return new Promise(resolve => { resolveConnect = resolve })
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh()
  const connecting = store.actions.connect(code)
  store.dispose()
  const secondRequest = vi.fn(async () => inventory(null, 'other-rev', other))
  const next = createSource(other, secondRequest as typeof hmiFetch)
  await next.actions.refresh()
  resolveConnect(opened)
  expect(await connecting).toBe(false)
  await Promise.resolve()
  expect(store.snapshot()).toMatchObject({ status: 'idle', candidate: null, profile: null })
  expect(next.snapshot()).toMatchObject({ workspaceId: other, profile: null })
  expect(request.mock.calls.some(([path, , body]) => path.includes('/pipe/close') && (body as { handle: string }).handle === 'handle1')).toBe(true)
  next.dispose()
})

it('freezes and closes if a polling request never responds', async () => {
  let reads = 0
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return ++reads === 1 ? batch : new Promise(() => {})
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  await vi.advanceTimersByTimeAsync(12000)
  expect(store.snapshot().status).toBe('offline')
  expect(request.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
  store.dispose()
})

it('allows reconnecting without waiting indefinitely for the old close request', async () => {
  const { store } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return new Promise(() => {})
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  void store.actions.disconnect()
  expect(store.snapshot().status).toBe('offline')
  expect(await store.actions.connect(code)).toBe(true)
  expect(store.snapshot().status).toBe('selecting')
  store.dispose()
})

it('closes the provisional session if profile save fails', async () => {
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') throw Error('revision conflict')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code)
  expect(await store.actions.start(['in', 'weight'])).toBe(false)
  expect(store.snapshot().status).not.toBe('live')
  expect(store.snapshot().candidate).toBeNull()
  expect(request.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
  store.dispose()
})

it('stops live data if another window updates the profile revision', async () => {
  let version = 'v1'
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory(profile, version)
    if (path.includes('/profile') && method === 'POST') return inventory(profile, version)
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  version = 'v2'; await store.actions.refresh()
  expect(store.snapshot()).toMatchObject({ status: 'offline', frames: [], receivedAt: null })
  expect(request.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
  store.dispose()
})

it('an old delayed close cannot change a newly paired session', async () => {
  let resolveClose!: (value: unknown) => void
  let connects = 0
  const { store } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return { ...opened, handle: ++connects === 1 ? 'handle1' : 'handle2' }
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return new Promise(resolve => { resolveClose = resolve })
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  void store.actions.disconnect()
  expect(await store.actions.connect(code)).toBe(true)
  expect(store.snapshot().status).toBe('selecting')
  resolveClose({})
  await Promise.resolve(); await Promise.resolve()
  expect(store.snapshot().status).toBe('selecting')
  store.dispose()
})

it('replaces one mapping namespace while retaining unrelated mappings', async () => {
  const { store, request } = standard()
  await store.actions.refresh()
  expect(await store.actions.saveBindings('pid:', { feedback: 'weight' })).toBe(true)
  expect(store.snapshot().profile?.bindings).toEqual({ 'vsim:in': 'in', 'pid:feedback': 'weight' })
  const call = request.mock.calls.find(([path, method]) => path.includes('/profile') && method === 'POST')!
  expect(call[2]).toMatchObject({ revision: 'v1', profile: { bindings: { 'vsim:in': 'in', 'pid:feedback': 'weight' } } })
  store.dispose()
})

it('times out a pending handshake and releases its late handle', async () => {
  let resolveConnect!: (value: unknown) => void
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/pipe/connect')) return new Promise(resolve => { resolveConnect = resolve })
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh()
  const pending = store.actions.connect(code)
  await vi.advanceTimersByTimeAsync(10000)
  expect(await pending).toBe(false)
  expect(store.snapshot()).toMatchObject({ busy: false, status: 'idle' })
  resolveConnect(opened)
  await Promise.resolve(); await Promise.resolve()
  expect(request.mock.calls.some(([path]) => path.includes('/pipe/close'))).toBe(true)
  store.dispose()
})

it('bounds inventory and ambiguous profile save without reusing an old revision', async () => {
  let readCount = 0
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return ++readCount === 1 ? new Promise(() => {}) : inventory()
    if (path.includes('/profile') && method === 'POST') return new Promise(() => {})
    throw Error(path)
  })
  const read = store.actions.refresh(); await vi.advanceTimersByTimeAsync(10000)
  expect(await read).toBe(false); expect(store.snapshot().busy).toBe(false)
  expect(await store.actions.refresh()).toBe(true)
  const save = store.actions.saveBindings('pid:', { input: 'weight' })
  await vi.advanceTimersByTimeAsync(10000)
  expect(await save).toBe(false)
  expect(store.snapshot().error).toContain('未确认')
  expect(await store.actions.connect(code)).toBe(false)
  expect(request.mock.calls.filter(([path]) => path.includes('/pipe/connect'))).toHaveLength(0)
  store.dispose()
})

it('bounds capture read and write independently and preserves existing data', async () => {
  let phase = 'open'
  const { store } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return {}
    if (path.includes('/captures') && ((phase === 'open' && method === 'GET') || (phase === 'record' && method === 'POST'))) return new Promise(() => {})
    throw Error(path)
  })
  await store.actions.refresh()
  const read = store.actions.openCapture(summary.id); await vi.advanceTimersByTimeAsync(30000)
  expect(await read).toBe(false); expect(store.snapshot().busy).toBe(false)
  await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  phase = 'record'
  const write = store.actions.record('测试'); await vi.advanceTimersByTimeAsync(30000)
  expect(await write).toBe(false)
  expect(store.snapshot().error).toContain('未确认')
  expect(store.snapshot().frames.length).toBeGreaterThan(0)
  store.dispose()
})

it('saves and clears a manual unit while removing only mappings that target that point', async () => {
  const raw = { ...profile, signals: signals.map(s => s.key === 'weight' ? { ...s, unit: '' } : s) }
  let current = inventory(raw)
  const { store, request } = mock(async (path, method, body) => {
    if (path.includes('/profile') && method === 'GET') return current
    if (path.includes('/profile') && method === 'POST') { current = inventory((body as { profile: Profile }).profile, 'v2'); return current }
    throw Error(path)
  })
  await store.actions.refresh()
  expect(await store.actions.setUnit('weight', ' kg ')).toBe(true)
  expect(store.snapshot().profile).toMatchObject({ units: { weight: 'kg' }, bindings: { 'vsim:in': 'in' } })
  expect(await store.actions.setUnit('weight', '')).toBe(true)
  expect(store.snapshot().profile).toMatchObject({ units: {}, bindings: { 'vsim:in': 'in' } })
  expect(request.mock.calls.filter(([path, method]) => path.includes('/profile') && method === 'POST')).toHaveLength(2)
  store.dispose()
})

it('retains manual units for the same source but clears them on a changed directory revision', async () => {
  const base: Profile = { ...profile, units: { weight: 'kg' }, signals: signals.map(s => s.key === 'weight' ? { ...s, unit: '' } : s) }
  for (const directoryRevision of ['r1', 'r2']) {
    let current = inventory(base)
    const directory = { ...opened, info: { ...info, revision: directoryRevision }, signals: base.signals }
    const { store } = mock(async (path, method, body) => {
      if (path.includes('/profile') && method === 'GET') return current
      if (path.includes('/profile') && method === 'POST') { current = inventory((body as { profile: Profile }).profile, 'v2'); return current }
      if (path.includes('/pipe/connect')) return directory
      if (path.includes('/pipe/read')) return batch
      if (path.includes('/pipe/close')) return {}
      throw Error(path)
    })
    await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
    expect(store.snapshot().profile?.units ?? {}).toEqual(directoryRevision === 'r1' ? { weight: 'kg' } : {})
    expect(store.snapshot().profile?.bindings).toEqual(directoryRevision === 'r1' ? base.bindings : {})
    store.dispose()
  }
})

it('updates replay units without writing the saved profile or capture', async () => {
  const raw: Profile = { ...profile, signals: signals.map(s => s.key === 'weight' ? { ...s, unit: '' } : s) }
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory(raw)
    if (path.includes('/captures/') && method === 'GET') return { workspaceId: wid, summary, profile: raw, frames: [frame] }
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.openCapture(summary.id)
  expect(await store.actions.setUnit('weight', 'kg')).toBe(true)
  expect(store.snapshot().active).toMatchObject({ units: { weight: 'kg' }, bindings: { 'vsim:in': 'in' } })
  expect(store.snapshot().profile?.units ?? {}).toEqual({})
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(0)
  await store.actions.exitReplay()
  expect(store.snapshot().active?.units ?? {}).toEqual({})
  store.dispose()
})

it('retains raw source values when a point was already old at the frame timestamp', async () => {
  const raw = { ...frame, values: { ...frame.values, in: { timeMs: 90000, q: 'good' as const, value: true } } }
  const { store, request } = mock(async (path, method) => {
    if (path.includes('/profile') && method === 'GET') return inventory()
    if (path.includes('/profile') && method === 'POST') return inventory(profile, 'v2')
    if (path.includes('/pipe/connect')) return opened
    if (path.includes('/pipe/read')) return { ...batch, frames: [raw] }
    if (path.includes('/pipe/close')) return {}
    if (path.includes('/captures')) return summary
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  expect(store.snapshot().currentFrame?.values.in).toMatchObject({ q: 'stale', value: null })
  await store.actions.record('来源值')
  const call = request.mock.calls.find(([path, method]) => path.includes('/captures') && method === 'POST')!
  expect((call[2] as { frames: typeof frame[] }).frames[0]?.values.in).toEqual(raw.values.in)
  store.dispose()
})

it('removes a supplemental unit and affected mappings when a same-revision point changes type', async () => {
  const raw: Profile = { ...profile, units: { weight: 'kg' }, signals: signals.map(s => s.key === 'weight' ? { ...s, unit: '' } : s) }
  const directory = { ...opened, signals: raw.signals.map(s => s.key === 'weight' ? { ...s, type: 'int' as const } : s) }
  let current = inventory(raw)
  const { store } = mock(async (path, method, body) => {
    if (path.includes('/profile') && method === 'GET') return current
    if (path.includes('/profile') && method === 'POST') { current = inventory((body as { profile: Profile }).profile, 'v2'); return current }
    if (path.includes('/pipe/connect')) return directory
    if (path.includes('/pipe/read')) return batch
    if (path.includes('/pipe/close')) return {}
    throw Error(path)
  })
  await store.actions.refresh(); await store.actions.connect(code); await store.actions.start(['in', 'weight'])
  expect(store.snapshot().profile?.units ?? {}).toEqual({})
  expect(store.snapshot().profile?.bindings).toEqual({ 'vsim:in': 'in' })
  store.dispose()
})
