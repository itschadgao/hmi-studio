// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { slotFor } from '../src/closedLoop/types.ts'
import Bindings from '../src/line/Bindings.tsx'
import { findLineBindings, plannedStation, sameScene, scenePorts, stationChoices } from '../src/line/binding.ts'
import { runningPlan, warningsFor, type LineDoc, type Model, type Plan } from '../src/line/types.ts'
import { createSource } from '../src/linkscope/source.ts'
import { checkingConfig, checkingSequence } from '../src/plc/vsim/assembly/checkingExample.ts'
import { demoConfig, sampleSequence } from '../src/plc/vsim/assembly/sensorExample.ts'
import { newProbe } from '../src/plc/vsim/kernel/spatial.ts'
import type { Inventory, Variable } from '../src/projectVariables/model.ts'
import { createVariables } from '../src/projectVariables/store.ts'
import { VariableContext } from '../src/projectVariables/useVariables.ts'
import { ApiError } from '../src/workbench/api/hmiApi.ts'

const backend = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../src/workbench/api/hmiApi.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/workbench/api/hmiApi.ts')>(), hmiFetch: backend.request,
}))

const workspaceId = '1'.repeat(32)
const sequenceId = '1'.repeat(12), simId = '2'.repeat(12)
const photoSequenceId = '3'.repeat(12), photoId = '4'.repeat(12)
const variableRevision = '2'.repeat(64), updatedRevision = '3'.repeat(64), lineRevision = '4'.repeat(64)
const savedAt = '2026-12-14T00:00:00.000Z'
const disposers: (() => void)[] = []

function scene(): Model {
  const config = checkingConfig(sequenceId)
  config.scene.spatial = {
    links: ['probe', 'sample'].map(node => ({ node, parent: '', position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })),
    targets: [{ id: 'sample', name: '样箱', node: 'sample', min: [0, 0, 0], max: [1, 1, 1], mass: 2.5, motion: 'fixed' }],
    probes: [
      { ...newProbe('weight'), id: 'scale', name: '秤台', node: 'probe', target: 'sample', analog: 'WeightKg' },
      { ...newProbe('vision'), id: 'camera', name: '相机', node: 'probe', target: 'sample', input: 'Seen', analog: 'OffsetMM' },
    ],
  }
  return {
    config: { ...config, id: simId, updatedAt: savedAt },
    sequence: { ...checkingSequence(), id: sequenceId, created_at: savedAt, updated_at: savedAt },
  }
}

function photoScene(): Model {
  const config = demoConfig(photoSequenceId)
  config.scene.bindings = [{ node: 'sample', device: 'Slide', role: 'rod', axis: 'X', stroke: .296, motion: 'translate' }]
  config.scene.spatial = {
    links: ['probe', 'sample'].map(node => ({ node, parent: '', position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })),
    targets: [{ id: 'sample', name: '滑台', node: 'sample', min: [0, 0, 0], max: [1, 1, 1], mass: 0, motion: 'translate' }],
    probes: [
      { ...newProbe('photo'), id: 'photo', name: '光电', node: 'probe', target: 'sample', input: 'AtMark' },
      { ...newProbe('laser'), id: 'laser', name: '激光', node: 'probe', target: 'sample', analog: 'GapMM' },
      { ...newProbe('encoder'), id: 'encoder', name: '编码器', node: 'probe', target: 'sample', analog: 'TravelMM' },
    ],
  }
  return {
    config: { ...config, id: photoId, updatedAt: savedAt },
    sequence: { ...sampleSequence(), id: photoSequenceId, created_at: savedAt, updated_at: savedAt },
  }
}

function variable(id: number, name: string, type: Variable['type'] = 'bool', unit = ''): Variable {
  return { id: id.toString(16).padStart(12, '0'), name, type, unit, source: 'manual', manual: type === 'bool' ? false : 12,
    min: 0, max: 100, periodMs: 4000, signal: null, targets: [] }
}

function allVariables() {
  return scenePorts(scene()).ports.map((port, index) => variable(index + 1, port.port, port.type, port.unit))
}

function mapped(model: Model, variables: Variable[]) {
  const ports = scenePorts(model).ports
  return plannedStation(model, ports.map((port, index) => slotFor(variables[index]!, port.port, port.direction)))
}

type Write = { path: string; data: { revision: string; variablesRevision?: string; plan?: Plan | null; variables?: Variable[]; routes?: Record<string,string> } }

function fixture(items: Variable[], plan: Plan | null = null, preferredId = simId, locked = false, others: Model[] = [], single = false) {
  const model = scene(), writes: Write[] = []
  const models = [model, ...others]
  let line: LineDoc = { workspaceId, revision: lineRevision, warnings: [], plan }
  const routes = { 'plot:0': items[0]?.id ?? '' }
  let inventory: Inventory = { workspaceId, revision: variableRevision, variables: items, targets: [], routes, warnings: [], captures: [] }
  let rejectNextSave = false
  const onSaved = vi.fn(), onDirty = vi.fn(), openVariables = vi.fn()
  backend.request.mockImplementation(async (url: string, method = 'GET', data?: Write['data']) => {
    const { pathname: path, searchParams } = new URL(url, 'http://in-memory.invalid')
    if (searchParams.get('workspaceId') !== workspaceId) throw Error('请求越过项目范围')
    if (method === 'POST' && data) writes.push({ path, data: structuredClone(data) })
    if (path === '/plc/vsims') return { vsims: models.map(model => ({ id: model.config.id, name: model.config.name })) }
    const configuration = models.find(model => path === `/plc/vsims/${model.config.id}`)?.config
    const sequence = models.find(model => path === `/plc/sequences/${model.sequence.id}`)?.sequence
    if (configuration || sequence) return structuredClone(configuration ?? sequence)
    if (path === '/plc/project-variables') {
      if (method === 'POST' && data?.variables) {
        if (data.revision !== inventory.revision) throw Error('变量版本不一致')
        inventory = { ...inventory, revision: updatedRevision, variables: data.variables }
      }
      return structuredClone(inventory)
    }
    if (path === '/plc/line') {
      if (method === 'POST' && data) {
        if (rejectNextSave) {
          rejectNextSave = false
          throw Error('模拟临时保存失败。')
        }
        if (data.revision !== line.revision || data.variablesRevision !== inventory.revision) throw new ApiError('修订不一致。', 409)
        line = { ...line, plan: data.plan ?? null, revision: String(writes.length + 5).padStart(64, '0') }
      }
      return structuredClone(line)
    }
    throw Error('未模拟请求 ' + method + ' ' + path)
  })
  const source = createSource(workspaceId), store = createVariables(workspaceId, source)
  disposers.push(() => { store.dispose(); source.dispose() })
  function Mounted() {
    const [doc, setDoc] = useState(line)
    return <VariableContext.Provider value={store}>
      <Bindings single={single} workspaceId={workspaceId} doc={doc} preferredId={preferredId} locked={locked} onDirty={onDirty}
        onSaved={saved => { onSaved(saved); setDoc(saved) }} openVariables={openVariables} />
    </VariableContext.Provider>
  }
  render(<Mounted />)
  return { model, routes, writes, onSaved, onDirty, openVariables, failOnce: () => { rejectNextSave = true } }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const portSelect = (port: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: port + ' 项目变量' })
const enter = (port: string, value: string) => fireEvent.change(portSelect(port), { target: { value } })
const stationSelect = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '工站' })
const selectStation = (id: string) => fireEvent.change(stationSelect(), { target: { value: id } })

async function addPhoto() {
  await waitFor(() => expect(button('添加工站').disabled).toBe(false))
  fireEvent.click(button('添加工站'))
  const dialog = within(screen.getByRole('dialog', { name: '添加工站' }))
  fireEvent.change(dialog.getByRole('combobox', { name: '要添加的工站' }), { target: { value: photoId } })
  fireEvent.click(dialog.getByRole('button', { name: '确认添加工站' }))
  return screen.findByRole<HTMLSelectElement>('combobox', { name: 'Push 项目变量' })
}

beforeEach(() => {
  backend.request.mockReset()
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('测试禁止对真实服务发请求') }))
})
afterEach(() => {
  cleanup()
  for (const dispose of disposers.splice(0)) dispose()
  vi.unstubAllGlobals()
})

it('selects the preferred scene and exact same-name variables, and manually saves a different matching point', async () => {
  const all = allVariables(), home = variable(70, '手动选择原位')
  const test = fixture([...all, home, variable(71, '克', 'real', 'g'), variable(72, '重量整数', 'int', 'kg')])
  const weightSelect = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'WeightKg 项目变量' })
  await waitFor(() => expect(weightSelect.disabled).toBe(false))
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '工站' }).value).toBe(simId)
  expect(within(weightSelect).getAllByRole('option').map(option => option.textContent)).toEqual(['不绑定', 'WeightKg'])
  expect(portSelect('FeedBox').value).toBe(all.find(item => item.name === 'FeedBox')?.id)
  expect(portSelect('Home').value).not.toBe(home.id)
  expect(screen.queryByRole('combobox', { name: /方向/ })).toBeNull()
  fireEvent.click(button('打开变量中心'))
  expect(test.openVariables).toHaveBeenCalledOnce()
  enter('Home', home.id)
  fireEvent.change(screen.getByRole('combobox', { name: '模型周期' }), { target: { value: '50' } })
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes).toHaveLength(1)
  expect(test.writes[0]?.data).toMatchObject({ revision: lineRevision, variablesRevision: variableRevision, plan: { periodMs: 50 } })
  const signals = test.writes[0]?.data.plan?.stations[0]?.signals ?? []
  expect(signals.find(slot => slot.port === 'Home')).toEqual(slotFor(home, 'Home', 'feedback'))
  expect(signals.find(slot => slot.port === 'FeedBox')?.direction).toBe('command')
  await waitFor(() => expect(test.onDirty).toHaveBeenLastCalledWith(false))
})

it('previews without writing, then preserves the variable inventory and saves with the new revision', async () => {
  const feed = variable(1, 'feedbox'), wrongWeight = variable(2, 'WeightKg', 'int', 'kg')
  const test = fixture([feed, wrongWeight], null, '')
  const scenes = screen.getByRole<HTMLSelectElement>('combobox', { name: '工站' })
  await within(scenes).findByRole('option', { name: test.model.config.name })
  fireEvent.change(scenes, { target: { value: simId } })
  await waitFor(() => expect(button('补齐项目变量').disabled).toBe(false))
  fireEvent.click(button('补齐项目变量'))
  const dialog = within(screen.getByRole('dialog', { name: '补齐项目变量' }))
  expect(dialog.getByText('复用 1 个已有变量，新建 5 个变量。确认后保存设备绑定。')).toBeTruthy()
  expect(dialog.getByText(/WeightKg 2/)).toBeTruthy()
  expect(test.writes).toHaveLength(0)
  fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  expect(test.writes).toHaveLength(0)
  fireEvent.click(button('补齐项目变量'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '补齐项目变量' })).getByRole('button', { name: '确认并保存绑定' }))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes.map(write => write.path)).toEqual(['/plc/project-variables', '/plc/line'])
  expect(test.writes[0]?.data).toMatchObject({ revision: variableRevision, routes: test.routes, variables: expect.arrayContaining([feed, wrongWeight]) })
  expect(test.writes[0]?.data.variables?.find(item => item.name === 'WeightKg 2')).toMatchObject({ type: 'real', unit: 'kg', manual: 0 })
  expect(test.writes[1]?.data.variablesRevision).toBe(updatedRevision)
  expect(test.writes[1]?.data.plan?.stations[0]?.signals).toHaveLength(6)
})

it('rechecks scene and sequence revisions immediately before saving and requires user review when they change', async () => {
  const test = fixture(allVariables())
  await waitFor(() => expect(button('保存绑定').disabled).toBe(false))
  test.model.config.updatedAt = '2026-12-14T00:01:00.000Z'
  test.model.sequence.updated_at = '2026-12-14T00:02:00.000Z'
  fireEvent.click(button('保存绑定'))
  await screen.findByText('设备、3D 场景或关联步序已更新，请点击「重新核对」。')
  expect(test.writes).toHaveLength(0)
  expect(button('保存绑定').disabled).toBe(true)
  fireEvent.click(button('重新核对'))
  await screen.findByText('已读取当前仿真和步序，请核对端口后保存。')
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes[0]?.data.plan?.stations[0]).toMatchObject({ configUpdatedAt: test.model.config.updatedAt, sequenceUpdatedAt: test.model.sequence.updated_at })
})

it('retains newly added variables when the binding POST fails and can retry the binding alone', async () => {
  const test = fixture([variable(1, 'FeedBox')])
  test.failOnce()
  await waitFor(() => expect(button('补齐项目变量').disabled).toBe(false))
  fireEvent.click(button('补齐项目变量'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '补齐项目变量' })).getByRole('button', { name: '确认并保存绑定' }))
  await screen.findByText('已新建 5 个项目变量。设备绑定保存失败，模拟临时保存失败。')
  await waitFor(() => expect(button('保存绑定').disabled).toBe(false))
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes.map(write => write.path)).toEqual(['/plc/project-variables', '/plc/line', '/plc/line'])
  expect(test.writes[2]?.data).toEqual(test.writes[1]?.data)
})

it('honors the edit lock and removes only the binding after an explicit confirmation', async () => {
  const all = allVariables(), model = scene()
  const station = mapped(model, all)
  const plan = { periodMs: 20, stations: [station] }
  const locked = fixture(all, plan, simId, true)
  await screen.findByRole('combobox', { name: 'Home 项目变量' })
  expect(portSelect('Home').disabled).toBe(true)
  expect(button('补齐项目变量').disabled).toBe(true)
  expect(button('清除绑定').disabled).toBe(true)
  expect(locked.writes).toHaveLength(0)
  cleanup()
  const test = fixture(all, plan, '')
  await waitFor(() => expect(button('清除绑定').disabled).toBe(false))
  fireEvent.click(button('清除绑定'))
  expect(test.writes).toHaveLength(0)
  fireEvent.click(within(screen.getByRole('dialog', { name: '清除设备绑定' })).getByRole('button', { name: '确认清除绑定' }))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes).toEqual([{ path: '/plc/line', data: { revision: lineRevision, variablesRevision: variableRevision, plan: null } }])
})

it('adds the photo station, explicitly connects the upstream feedback to Push, and saves a distinct Home for each station', async () => {
  const upstream = allVariables(), producer = upstream.find(item => item.name === 'AtEnd')!
  const saved = mapped(scene(), upstream), photo = photoScene()
  const test = fixture(upstream, { periodMs: 20, stations: [saved] }, '', false, [photo])
  const push = await addPhoto()
  expect(push.value).toBe('')
  expect(portSelect('Home').value).toBe('')
  expect(within(portSelect('Home')).queryByRole('option', { name: 'Home' })).toBeNull()
  expect(within(push).getByRole('option', { name: 'AtEnd · 称重与视觉检测 / AtEnd' })).toBeTruthy()
  enter('Push', producer.id)
  expect(screen.getByRole('list', { name: '工站握手' }).textContent).toContain('称重与视觉检测 / AtEnd → 光电定位工站 / Push')
  selectStation(simId)
  expect(portSelect('AtEnd').value).toBe(producer.id)
  selectStation(photoId)
  expect(portSelect('Push').value).toBe(producer.id)
  // Every command is bound. The open feedback does not prevent a save.
  expect(button('保存绑定').disabled).toBe(false)
  fireEvent.click(button('补齐项目变量'))
  const dialog = within(screen.getByRole('dialog', { name: '补齐项目变量' }))
  expect(dialog.getByText('复用 6 个已有变量，新建 4 个变量。确认后保存设备绑定。')).toBeTruthy()
  expect(dialog.getByText(/光电定位工站 Home/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '确认并保存绑定' }))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  const stations = test.writes[1]?.data.plan?.stations ?? []
  expect(stations.map(item => item.vsimId)).toEqual([simId, photoId])
  expect(stations[0]).toEqual(saved)
  expect(stations[1]?.signals.find(slot => slot.port === 'Push')).toEqual(slotFor(producer, 'Push', 'command'))
  expect(stations[1]?.signals.find(slot => slot.port === 'Home')?.name).toBe('光电定位工站 Home')

  await waitFor(() => expect(button('移除当前工站').disabled).toBe(false))
  selectStation(photoId)
  fireEvent.click(button('移除当前工站'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '移除工站' })).getByRole('button', { name: '确认移除工站' }))
  await waitFor(() => expect(button('保存绑定').disabled).toBe(false))
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledTimes(2))
  expect(test.writes.map(write => write.path)).toEqual(['/plc/project-variables', '/plc/line', '/plc/line'])
  // The removed station keeps its bindings and can still run on its own page.
  expect(test.writes[2]?.data.plan?.stations).toEqual([saved, { ...stations[1], inLine: false }])
})

it('preserves the suggested producer when a draft command is explicitly connected', async () => {
  const upstream = allVariables(), producer = upstream.find(item => item.name === 'AtEnd')!
  fixture(upstream, null, simId, false, [photoScene()])
  const push = await addPhoto()
  expect(push.value).toBe('')
  enter('Push', producer.id)
  expect(screen.getByRole('list', { name: '工站握手' }).textContent).toContain('AtEnd → 光电定位工站 / Push')
  selectStation(simId)
  expect(portSelect('AtEnd').value).toBe(producer.id)
})

it('refuses automatic links and additional feedback writers, even when the names and types match', () => {
  const models = [scene(), photoScene()]
  const variables = [...allVariables(), variable(40, 'Push')]
  const atEnd = variables.find(item => item.name === 'AtEnd')!, push = variables.at(-1)!
  const stations = models.map((model, index) => ({ id: model.config.id, name: model.config.name, ...scenePorts(model),
    choices: stationChoices(index ? undefined : mapped(model, allVariables())),
  }))
  const first = stations[0]!, second = stations[1]!
  const firstUsesPush = { ...first, choices: new Map(first.choices).set('feedbox', slotFor(push, 'FeedBox', 'command')) }
  const secondUsesAtEnd = { ...second, choices: new Map(second.choices).set('home', slotFor(atEnd, 'Home', 'feedback')) }
  const result = findLineBindings([firstUsesPush, secondUsesAtEnd], variables)
  expect(result.connections).toEqual([])
  expect(result.bindings.get(photoId)?.signals.map(slot => slot.port)).not.toContain('Push')
  expect(result.bindings.get(photoId)?.signals.map(slot => slot.port)).not.toContain('Home')
  const filled = findLineBindings([firstUsesPush, secondUsesAtEnd], variables, true)
  expect(filled.bindings.get(photoId)?.signals.find(slot => slot.port === 'Push')?.name).toBe('光电定位工站 Push')
  expect(filled.feedback.get(atEnd.id)?.stationId).toBe(simId)
})

it('checks a nonfocused station revision before writing variables or changing the saved plan', async () => {
  const upstream = allVariables(), saved = mapped(scene(), upstream)
  const test = fixture(upstream, { periodMs: 20, stations: [saved] }, '', false, [photoScene()])
  await addPhoto()
  test.model.sequence.updated_at = '2026-12-14T00:05:00.000Z'
  fireEvent.click(button('补齐项目变量'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '补齐项目变量' })).getByRole('button', { name: '确认并保存绑定' }))
  await screen.findByText('称重与视觉检测 · 设备、3D 场景或关联步序已更新，请点击「重新核对」。')
  expect(test.writes).toHaveLength(0)
  expect(button('补齐项目变量').disabled).toBe(true)
})

it('caps a plan at eight saved stations and clears the entire binding without writing variables', async () => {
  const others = Array.from({ length: 8 }, (_, index) => {
    const model = scene()
    return { ...model, config: { ...model.config, id: (20 + index).toString(16).padStart(12, '0'), name: `仿真 ${index + 2}` } }
  })
  const variables = allVariables()
  const stations = [mapped(scene(), variables), ...others.slice(0, 7).map((model, index) => {
    const assigned = scenePorts(model).ports.map((port, number) => variable(30 + 10 * index + number, `${model.config.name} ${port.port}`, port.type, port.unit))
    variables.push(...assigned)
    return mapped(model, assigned)
  })]
  const test = fixture(variables, { periodMs: 20, stations }, '', false, others)
  await screen.findByText('已加入 8 个工站。')
  expect(within(stationSelect()).getAllByRole('option')).toHaveLength(8)
  expect(button('添加工站').disabled).toBe(true)
  await waitFor(() => expect(button('清除绑定').disabled).toBe(false))
  fireEvent.click(button('清除绑定'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '清除设备绑定' })).getByRole('button', { name: '确认清除绑定' }))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  expect(test.writes).toEqual([{ path: '/plc/line', data: { revision: lineRevision, variablesRevision: variableRevision, plan: null } }])
})

it('does not count looking at an unplanned station as an edit', async () => {
  const items = allVariables().map(item => ({ ...item, name: '其他 ' + item.name }))
  const test = fixture(items, null, simId, false, [], true)
  await waitFor(() => expect(portSelect('WeightKg').disabled).toBe(false))
  expect(screen.queryByRole('combobox', { name: '工站' })).toBeNull()
  expect(screen.queryByRole('button', { name: '添加工站' })).toBeNull()
  await waitFor(() => expect(test.onDirty).toHaveBeenLastCalledWith(false))
  enter('WeightKg', items.find(item => item.name === '其他 WeightKg')!.id)
  await waitFor(() => expect(test.onDirty).toHaveBeenLastCalledWith(true))
})

it('edits only its own bindings on a station page and leaves the line as it was', async () => {
  const items = allVariables(), photo = photoScene()
  const photoVariables = scenePorts(photo).ports.map((port, index) => variable(index + 40, 'P ' + port.port, port.type, port.unit))
  const other = mapped(photo, photoVariables)
  const test = fixture([...items, ...photoVariables], { periodMs: 20, stations: [other] }, simId, false, [photo], true)
  await waitFor(() => expect(button('保存绑定').disabled).toBe(false))
  expect(screen.queryByRole('combobox', { name: 'Push 项目变量' })).toBeNull()
  enter('Home', '')
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
  const stations = test.writes[0]?.data.plan?.stations ?? []
  expect(stations[0]).toEqual(other)
  expect(stations[1]).toMatchObject({ vsimId: simId, inLine: false })
  expect(stations[1]?.signals.some(slot => slot.port === 'Home')).toBe(false)
  await waitFor(() => expect(button('清除绑定').disabled).toBe(false))
  // The open feedback stays open after the save.
  expect(portSelect('Home').value).toBe('')
  fireEvent.click(button('清除绑定'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '清除设备绑定' })).getByRole('button', { name: '确认清除绑定' }))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledTimes(2))
  expect(test.writes[1]?.data.plan).toEqual({ periodMs: 20, stations: [other] })
})

it('selects the stations of a run and only their problems', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(id => ({ ...mapped(scene(), allVariables()), vsimId: id.repeat(12) }))
  const plan: Plan = { periodMs: 20, stations: [a!, b!, { ...c!, inLine: false }] }
  const ids = (station?: string) => runningPlan(plan, station).stations.map(item => item.vsimId[0])
  expect([ids(), ids('c'.repeat(12)), ids('d'.repeat(12))]).toEqual([['a', 'b'], ['c'], []])
  expect(runningPlan({ ...plan, stations: [{ ...c!, inLine: false }] }).stations).toHaveLength(1)
  const doc: LineDoc = { workspaceId, revision: '', plan, warnings: ['公共', 'A 过期', 'C 过期'],
    stationWarnings: { ['a'.repeat(12)]: ['A 过期'], ['c'.repeat(12)]: ['C 过期'] } }
  expect(warningsFor(doc, ['c'.repeat(12)])).toEqual(['公共', 'C 过期'])
})

it('never offers a manual button of the model as a new binding', () => {
  const ports = [{ port: 'BtnStart', direction: 'feedback', type: 'bool', unit: '', name: '启动', manual: true },
    { port: 'Run', direction: 'command', type: 'bool', unit: '', name: '运行' }] as const
  expect(findLineBindings([{ id: simId, name: '工站', ports: [...ports], choices: new Map() }], [variable(1, 'BtnStart')], true).add.map(item => item.name)).toEqual(['Run'])
})

it('does not call outdated bindings an unsaved change', async () => {
  const items = allVariables(), station = mapped(scene(), items)
  const test = fixture(items, { periodMs: 20, stations: [{ ...station, configUpdatedAt: '2026-12-01T00:00:00.000Z' }] }, simId, false, [], true)
  await screen.findByText('设备、3D 场景或关联步序已更新，请点击「重新核对」。')
  expect(test.onDirty).toHaveBeenLastCalledWith(false)
  fireEvent.click(button('重新核对'))
  await waitFor(() => expect(test.onDirty).toHaveBeenLastCalledWith(true))
  fireEvent.click(button('保存绑定'))
  await waitFor(() => expect(test.onSaved).toHaveBeenCalledOnce())
})
