// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkbenchContext } from '../src/WorkbenchContext.tsx'
import { createSource, type Frame, type Profile, type SourceState } from '../src/linkscope/source.ts'
import {
  newVariable, pointFor, reference, type Config, type Inventory, type Recording, type Target, type Variable,
} from '../src/projectVariables/model.ts'
import { createVariables, type VariableStore } from '../src/projectVariables/store.ts'
import { useStationValues, useVariableLinks, VariableContext } from '../src/projectVariables/useVariables.ts'
import { createSnapshotStore } from '../src/snapshot.ts'
import type { hmiFetch } from '../src/workbench/api/hmiApi.ts'

const workspaceId = 'e'.repeat(32)
const otherId = 'f'.repeat(32)
const epoch = 100_000
const pressureSignal = { key: 'Pressure', type: 'real', name: '压力', unit: 'bar' } as const
const profile: Profile = {
  info: { sourceId: 'line1', revision: 'r1', periodMs: 100, name: '本地测试数据', mode: 'demo' },
  signals: [pressureSignal], bindings: {},
}
const disposers: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(epoch)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
})
afterEach(() => {
  cleanup()
  for (const dispose of disposers.splice(0).reverse()) dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function target(id = 'hmi-target', patch: Partial<Target> = {}): Target {
  return {
    id, stamp: 'stamp1', kind: 'hmi', owner: 'screen1', ref: 'pressure', name: '压力',
    nativeType: 'number', address: '', direction: '', scope: '画面', detail: '', type: 'real', disabled: false,
    ...patch,
  }
}

function variable(targets: Target[], patch: Partial<Variable> = {}): Variable {
  return { ...newVariable('主线压力'), id: 'pressure', unit: 'bar', manual: 3.5, targets: targets.map(reference), ...patch }
}

function rawFrame(seq: number, timeMs: number, value: number): Frame {
  return { seq, timeMs, values: { Pressure: { timeMs, q: 'good', value } } }
}

function fixture(variables: Variable[], targets: Target[], options: { id?: string; routes?: Config['routes'] } = {}) {
  const id = options.id ?? workspaceId
  let data: Inventory = { workspaceId: id, revision: 'p1', variables, routes: options.routes ?? {}, targets, warnings: [], captures: [] }
  let recording: Recording | undefined
  const source = createSource(id, vi.fn(async () => { throw new Error('LinkScope hardware is disabled in this test') }) as typeof hmiFetch)
  const idle = source.snapshot()
  const raw = createSnapshotStore<SourceState>(idle)
  const emit = (change: Partial<SourceState>) => raw.set({ ...raw.getSnapshot(), ...change })
  const exitReplay = vi.fn(async () => { raw.set(idle); return true })
  const request = vi.fn(async (path: string, method?: string, body?: unknown, _signal?: AbortSignal) => {
    const resource = path.split('?')[0]
    if (resource === '/plc/project-variables' && method === 'GET') return data
    if (resource === '/plc/project-variables' && method === 'POST') {
      const next = body as Config & {revision: string}
      if (next.revision !== data.revision) throw Error('项目变量已更改，请刷新')
      const owners = next.variables.flatMap(row => row.targets.map(ref => ref.id))
      if (new Set(owners).size !== owners.length) throw Error('同一工程端被重复绑定')
      data = { ...data, revision: 'p' + (Number(data.revision.slice(1)) + 1), variables: next.variables, routes: next.routes }
      return data
    }
    if (resource === '/plc/project-variables/captures' && recording && method === 'POST') return recording.summary
    if (resource === '/plc/project-variables/captures/' + recording?.summary.id && method === 'GET') return recording
    throw Error('Unexpected API ' + path)
  })
  const store = createVariables(id, {
    ...source, snapshot: raw.getSnapshot, subscribe: raw.subscribe, ensure: vi.fn(),
    actions: { ...source.actions, exitReplay },
  }, request as typeof hmiFetch)
  disposers.push(store.dispose)
  return {
    store, request, emit, exitReplay,
    setData: (change: Partial<Inventory>) => { data = { ...data, ...change } },
    setRecording: (clip: Recording) => { recording = clip },
  }
}

function current(store: VariableStore) {
  return store.snapshot().links.map(({ value, quality }) => [value, quality])
}

describe('project variable store and view context', () => {
  it('advances internal simulation, keeps exact manual values and saves only the selected mapping namespace', async () => {
    const input = target()
    const motor = target('motor', { ref: 'motor' })
    const manual = variable([input])
    const oscillating = variable([motor], { id: 'motor', source: 'simulation', min: 5, max: 15, periodMs: 400 })
    const { store, request } = fixture([manual, oscillating], [input, motor], { routes: { 'trend:pv': 'pressure', 'vsim:axis': 'motor' } })
    expect(await store.actions.refresh()).toBe(true)
    expect(current(store)).toEqual([[3.5, 'good'], [5, 'good']])
    await vi.advanceTimersByTimeAsync(200)
    expect(current(store)).toEqual([[3.5, 'good'], [15, 'good']])
    await vi.advanceTimersByTimeAsync(200)
    expect(current(store)).toEqual([[3.5, 'good'], [5, 'good']])
    expect(await store.actions.useReplayBindings('vsim:', { axis: 'pressure' })).toBe(false)
    expect(await store.actions.saveBindings('vsim:', { axis: '', feedback: 'pressure' })).toBe(true)
    expect(request.mock.calls.at(-1)?.[2]).toEqual({
      revision: 'p1', variables: [manual, oscillating], routes: { 'trend:pv': 'pressure', 'vsim:feedback': 'pressure' },
    })
    expect(store.snapshot().feed?.bindings).toEqual({ 'trend:pv': 'pressure', 'vsim:feedback': 'pressure' })
    // Saving a route must not manufacture an extra sample.
    expect(store.snapshot().frames).toHaveLength(5)
  })

  it('does not subscribe a differently scoped consumer or reuse same-name values across workspace switches', async () => {
    const input = target()
    const first = fixture([variable([input], { manual: 17 })], [input])
    const second = fixture([variable([input], { manual: 34 })], [input], { id: otherId })
    function Reading() {
      const { links } = useVariableLinks()
      return <output aria-label="项目变量">{links[0]?.value ?? '无数据'}</output>
    }
    const view = (id: string, owner: VariableStore | null) =>
      <WorkbenchContext module="editor" workspaceId={id}>
        <VariableContext.Provider value={owner}><Reading /></VariableContext.Provider>
      </WorkbenchContext>
    const mounted = render(view(workspaceId, null))
    const observed = () => screen.getByLabelText('项目变量').textContent
    expect(observed()).toBe('无数据')
    expect(first.request).not.toHaveBeenCalled()
    mounted.rerender(view(workspaceId, first.store))
    await act(async () => {})
    expect(observed()).toBe('17')
    expect(first.request.mock.calls[0]?.[0]).toContain('workspaceId=' + workspaceId)
    mounted.rerender(view(otherId, first.store))
    expect(observed()).toBe('无数据')
    mounted.rerender(view(otherId, second.store))
    await act(async () => {})
    expect(observed()).toBe('34')
    expect(second.request.mock.calls[0]?.[0]).toContain('workspaceId=' + otherId)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('accepts the recorded LinkScope directory and rejects a replaced directory or unit', async () => {
    const input = target()
    const remote = variable([input], { source: 'linkscope', signal: pointFor(profile, pressureSignal) })
    const { store, emit } = fixture([remote], [input])
    await store.actions.refresh()
    expect(current(store)).toEqual([[null, 'missing']])
    const first = rawFrame(1, epoch, 2.75)
    emit({ status: 'live', active: profile, frames: [first], currentFrame: first })
    expect(current(store)).toEqual([[2.75, 'good']])
    expect(store.snapshot().links[0]?.label).toContain('演示')

    const second = rawFrame(2, epoch + 100, 3.125)
    emit({ active: { ...profile, info: { ...profile.info, name: '目录标签改名' } }, frames: [first, second], currentFrame: second })
    expect(current(store)).toEqual([[3.125, 'good']])
    expect(store.snapshot().frames.at(-1)?.values.pressure?.timeMs).toBe(epoch + 100)

    emit({ active: { ...profile, info: { ...profile.info, revision: 'r2' } } })
    expect(current(store)).toEqual([[null, 'missing']])
    expect(store.snapshot().issues.pressure).toContain('重新选点')
    emit({ active: { ...profile, signals: [{ ...pressureSignal, unit: 'kPa' }] }, currentFrame: { ...second } })
    expect(current(store)).toEqual([[null, 'missing']])
    emit({ status: 'offline', active: profile })
    expect(current(store)).toEqual([[null, 'missing']])
  })

  it('keeps the raw historical quality and applies LinkScope expiry to the current reading', async () => {
    const input = target()
    const remote = variable([input], { source: 'linkscope', signal: pointFor(profile, pressureSignal) })
    const { store, emit } = fixture([remote], [input])
    await store.actions.refresh()
    const history = rawFrame(1, epoch - 4000, 2.75)
    emit({
      status: 'live', active: profile, frames: [history],
      currentFrame: { ...history, values: { Pressure: { timeMs: epoch - 4000, q: 'stale', value: null } } },
    })
    expect(store.snapshot().frames.at(-1)?.values.pressure).toMatchObject({ value: 2.75, q: 'good' })
    expect(current(store)).toEqual([[null, 'stale']])
  })

  it('plays original and project captures independently and restores saved mappings on exit', async () => {
    const input = target()
    const local = target('local', { ref: 'local' })
    const definitions = [variable([input], { source: 'replay', signal: pointFor(profile, pressureSignal) }),
      variable([local], { id: 'local', manual: 9 })]
    const { store, emit, exitReplay, request, setRecording } = fixture(definitions, [input, local], { routes: { 'trend:pv': 'pressure' } })
    await store.actions.refresh()
    const first = rawFrame(1, epoch, 10)
    const second = rawFrame(2, epoch + 100, 11)
    const summary = { id: '1'.repeat(12), name: '原始片段', count: 2, startMs: epoch, endMs: epoch + 100 }
    expect(current(store)).toEqual([[null, 'missing'], [9, 'good']])
    emit({
      status: 'replay', replay: { ...summary, sourceId: 'line1', revision: 'r1', mode: 'demo' },
      active: profile, frames: [first, second],
    })
    expect(current(store)).toEqual([[10, 'good'], [null, 'missing']])
    store.actions.seek(1)
    expect(current(store)).toEqual([[11, 'good'], [null, 'missing']])
    expect(await store.actions.leave()).toBe(true)
    expect(exitReplay).toHaveBeenCalledOnce()
    expect(current(store)).toEqual([[null, 'missing'], [9, 'good']])

    const archived = { ...summary, id: '2'.repeat(12), name: '项目片段' }
    const captured = (seq: number, timeMs: number, n: number): Frame => ({
      seq, timeMs, values: { pressure: { timeMs, q: 'good', value: n }, local: { timeMs, q: 'good', value: n + 1 } },
    })
    setRecording({ summary: archived, workspaceId, variables: definitions, routes: { 'trend:pv': 'local' },
      frames: [captured(1, epoch, 4.25), captured(2, epoch + 100, 6.5)] })
    expect(await store.actions.open(archived.id)).toBe(true)
    expect(current(store)).toEqual([[4.25, 'good'], [5.25, 'good']])
    expect(store.snapshot().feed?.bindings).toEqual({ 'trend:pv': 'local' })
    expect(await store.actions.useReplayBindings('trend:', { pv: 'pressure' })).toBe(true)
    expect(store.snapshot().feed?.bindings).toEqual({ 'trend:pv': 'pressure' })
    expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true)
    store.actions.play()
    await vi.advanceTimersByTimeAsync(100)
    expect(current(store)).toEqual([[6.5, 'good'], [7.5, 'good']])
    expect(await store.actions.leave()).toBe(true)
    expect(current(store)).toEqual([[null, 'missing'], [9, 'good']])
    expect(store.snapshot().feed?.bindings).toEqual({ 'trend:pv': 'pressure' })
  })

  it('limits sequence publication to its owner and keeps a changed target unavailable', async () => {
    const input = target()
    const output = target('sequence-out', { kind: 'seq', owner: 'seq1', ref: 'value', nativeType: 'Real', direction: 'output' })
    const definition = variable([output, input], { source: 'sequence' })
    const { store, setData } = fixture([definition], [input, output])
    await store.actions.refresh()
    expect(current(store)).toEqual([[null, 'missing'], [null, 'missing']])
    store.actions.publish('seq2', { value: 12.5 })
    expect(current(store)).toEqual([[null, 'missing'], [null, 'missing']])
    store.actions.publish('seq1', { value: 12.5 })
    expect(current(store)).toEqual([[12.5, 'good'], [12.5, 'good']])
    store.actions.publish('seq1', { value: NaN })
    expect(current(store)).toEqual([[null, 'bad'], [null, 'bad']])
    store.actions.publish('seq1', { value: 8.125 })
    setData({ targets: [{ ...input, stamp: 'stamp2' }, output] })
    await store.actions.refresh()
    expect(current(store)).toEqual([[8.125, 'good'], [null, 'missing']])
    expect(store.snapshot().links[1]?.label).toBe('绑定已变化')
    setData({ targets: [input] })
    await store.actions.refresh()
    expect(current(store)).toEqual([[null, 'missing']])
    expect(store.snapshot().issues.pressure).toContain('核对')
  })

  it('reads inputs and outputs from a station run and marks them once it ends', async () => {
    const sensor = target('sensor', { kind: 'seq', owner: 'seq1', ref: 'x_part', nativeType: 'Real', direction: 'input' })
    const screenTarget = target()
    const { store } = fixture([variable([sensor, screenTarget], { source: 'station' })], [sensor, screenTarget])
    await store.actions.refresh()
    expect(store.snapshot().issues.pressure).toBe('等待工站运行')
    // The trial run of a sequence is not a station run.
    store.actions.publish('seq1', { x_part: 4 })
    expect(store.snapshot().issues.pressure).toBe('等待工站运行')

    const Station = ({ values, running }: { values: Record<string, number> | undefined; running: boolean }) => {
      useStationValues('seq1', values, running)
      return null
    }
    const page = (values: Record<string, number> | undefined, running: boolean) => <VariableContext.Provider value={store}>
      <WorkbenchContext module="plc-vsim" workspaceId={workspaceId}><Station values={values} running={running} /></WorkbenchContext></VariableContext.Provider>
    const view = render(page({ x_part: 12.5 }, true))
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(current(store)).toEqual([[12.5, 'good'], [12.5, 'good']])
    expect(store.snapshot().station).toBe('seq1')
    const frames = store.snapshot().frames.length
    for (let i = 0; i < 20; i++) view.rerender(page({ x_part: i }, true))
    expect(store.snapshot().frames.length).toBe(frames)
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(store.snapshot().station).toBe('')
    expect(current(store)).toEqual([[19, 'good'], [19, 'good']])
  })

  it('preserves the saved state when the server rejects a duplicate target and ignores a stale save revision', async () => {
    const input = target()
    const first = variable([input])
    const second = variable([input], { id: 'second', name: '另一变量' })
    const { store, request } = fixture([first], [input])
    expect(await store.actions.refresh()).toBe(true)
    expect(await store.actions.save([first, second], {}, 'p1')).toBe(false)
    expect(store.snapshot().error).toContain('重复绑定')
    expect(store.snapshot().variables).toEqual([first])
    expect(current(store)).toEqual([[3.5, 'good']])
    expect(await store.actions.save([second], {}, 'stale')).toBe(false)
    expect(request).toHaveBeenCalledTimes(2)
    expect(store.snapshot().variables).toEqual([first])
  })

  it('aborts an outstanding request and ignores the response after disposal', async () => {
    const source = createSource(workspaceId)
    let complete!: (data: Inventory) => void
    const request = vi.fn((_path: string, _method?: string, _body?: unknown, _signal?: AbortSignal) =>
      new Promise<Inventory>(resolve => { complete = resolve }))
    const store = createVariables(workspaceId, source, request as typeof hmiFetch)
    const updating = store.actions.refresh()
    const signal = request.mock.calls[0]?.[3]
    expect(signal?.aborted).toBe(false)
    store.dispose()
    expect(signal?.aborted).toBe(true)
    const input = target()
    complete({ workspaceId, variables: [variable([input])], revision: 'late', targets: [input], routes: {}, warnings: [], captures: [] })
    expect(await updating).toBe(false)
    expect(store.snapshot()).toMatchObject({ workspaceId, ready: false, revision: '', variables: [], links: [], frames: [] })
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('starts a mixed window on the first actual snapshot and keeps its clock on route-only saves',async()=>{
  const item=target()
  const bound=variable([item],{source:'linkscope',signal:pointFor(profile,pressureSignal)})
  const local=variable([],{id:'other',name:'仿真量',source:'simulation'})
  const {store,emit}=fixture([bound,local],[item])
  await store.actions.refresh()
  emit({status:'live',active:profile,frames:[],currentFrame:undefined})
  expect(store.snapshot().frames).toHaveLength(0)
  const head=rawFrame(12,epoch-100,1.25)
  emit({frames:[head],currentFrame:head})
  const stamp=store.snapshot().feed!.info.revision
  expect(store.snapshot().frames[0]?.values.pressure).toEqual(head.values.Pressure)
  expect(store.snapshot().frames[0]?.timeMs).toBe(epoch-100)
  await store.actions.saveBindings('pid:',{pv:bound.id})
  expect(store.snapshot().frames).toHaveLength(1)
  expect(store.snapshot().feed!.info.revision).toEqual(stamp)
  emit({status:'offline',active:profile})
  expect(current(store)).toEqual([[null,'missing']])
  expect(store.snapshot().frames[0]?.values.pressure).toEqual(head.values.Pressure)
})
