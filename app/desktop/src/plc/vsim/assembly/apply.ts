import { createSequenceApi } from '../../sequence/sequenceApi.ts'
import type { Sequence } from '../../sequence/engine.ts'
import { checkProbeInputs } from '../kernel/config.ts'
import { keyOf, type Device } from '../kernel/model.ts'
import { beltsWithoutTrack } from '../scene/bindings.ts'
import { createVSimApi, type StoredVSim } from '../vsimApi.ts'
import { compatible, conveyorTrack, drive, type Part } from './engine.ts'
import { readDesign, saveDesign, storeModel } from './files.ts'
import { Assets, exportGLB } from './geometry.ts'
import { adjoining } from './placement.ts'

/** Parts that need a device: independent joints, and belts even when their drive shaft is fixed. */
export const drivable = (p: Part) => !p.source && !p.probe && (p.joint !== 'fixed' || !!conveyorTrack(p))
const family = (p: Part) => conveyorTrack(p) ? 'conveyor' : p.kind === 'gripper' ? 'gripper' : p.joint === 'translate' ? 'linear' : ''
const deviceFamily = (d: Device) => d.kind === 'cylinder' || d.kind === 'axis' || d.kind === 'follower' ? 'linear' : d.kind

/** Pairs moving parts with devices only when the pair is unambiguous: same id, same name, or the only one of its kind left. */
export function autoBind(parts: Part[], devices: Device[]) {
  const valid = (p: Part) => devices.some(d => d.id === p.device && compatible(p, d))
  const chosen = new Map<string, Device>()
  const taken = new Set(parts.filter(valid).map(p => p.device))
  const open = () => parts.filter(p => drivable(p) && !valid(p) && !chosen.has(p.id))
  const free = () => devices.filter(d => !taken.has(d.id))
  const pair = (p: Part, d: Device) => { chosen.set(p.id, d); taken.add(d.id) }
  const fits = (p: Part, d: Device) => compatible(p, d) && (!family(p) || family(p) === deviceFamily(d))
  for (const same of [(p: Part, d: Device) => keyOf(p.id) === keyOf(d.id), (p: Part, d: Device) => p.name.trim() === d.name.trim()]) {
    for (const p of open()) {
      const matches = free().filter(d => same(p, d) && fits(p, d))
      if (matches.length === 1) pair(p, matches[0]!)
    }
  }
  for (const kind of ['conveyor', 'gripper', 'linear']) {
    const left = open().filter(p => family(p) === kind), rest = free().filter(d => deviceFamily(d) === kind)
    // Butted belt sections count as one conveyor, unless they may continue one that is already bound.
    const owned = parts.filter(p => conveyorTrack(p) && !p.source && (valid(p) || chosen.has(p.id)))
    if (kind === 'conveyor' && left.length > 1 && rest.length === 1 && !adjoining(parts, owned, left).length && adjoining(parts, left.slice(0, 1), left.slice(1)).length === left.length - 1) {
      for (const p of left) pair(p, rest[0]!)
    }
    if (left.length === 1 && rest.length === 1 && compatible(left[0]!, rest[0]!)) pair(left[0]!, rest[0]!)
  }
  // Further sections of a bound belt join it once every conveyor has a model.
  if (!free().some(d => d.kind === 'conveyor')) {
    for (const d of devices.filter(d => d.kind === 'conveyor')) {
      const seed = parts.filter(p => conveyorTrack(p) && !p.source && (chosen.get(p.id)?.id ?? p.device) === d.id)
      for (const p of adjoining(parts, seed, open().filter(p => family(p) === 'conveyor'))) pair(p, d)
    }
  }
  return {
    parts: chosen.size ? parts.map(p => chosen.has(p.id) ? { ...p, device: chosen.get(p.id)!.id } : p) : parts,
    bound: [...chosen].map(([id, device]) => ({ part: parts.find(p => p.id === id)!.name, device: device.name })),
  }
}

export const hasTarget = (parts: Part[], p: Part) => !p.probe || parts.some(t => !t.probe && (t.id === p.probe!.target || p.probe!.target === '*'))

/** Why a probe cannot measure in this simulation, or an empty string. */
function probeIssue(parts: Part[], p: Part, devices: Device[]) {
  const sensor = p.probe!
  const target = parts.find(t => t.id === sensor.target)
  if (sensor.kind === 'encoder' && (!target || target.joint === 'fixed' || !drive(parts, target).driver.device || !drive(parts, target).amount)) {
    return p.name + ' 须选择已绑定设备的运动轴。'
  }
  if (sensor.items && (!target || !conveyorTrack(target) || target.source ||
    !devices.some(d => d.kind === 'conveyor' && d.id === target.device))) return p.name + ' 须选择已绑定的输送机。'
  return ''
}

/**
 * The parts to export for a simulation. A probe without a target keeps its housing and stops measuring.
 * Other mistakes are reported, or skipped the same way when `lenient`.
 */
export function sceneParts(parts: Part[], devices: Device[], sequence: Sequence | null, lenient = false) {
  const skipped: string[] = []
  const mute = (p: Part) => { skipped.push(p.name); return { ...p, probe: null } }
  let ready = parts.map(p => p.probe && !hasTarget(parts, p) ? mute(p) : p)
  if (lenient) ready = ready.map(p => p.device && !devices.some(d => d.id === p.device && compatible(p, d)) ? { ...p, device: '' } : p)
  const invalid = ready.find(p => p.device && !devices.some(d => p.device === d.id && compatible(p, d)))
  if (invalid) throw new Error(invalid.name + ' 的设备绑定已失效，请重新选择。')
  const assigned = new Set<string>()
  for (const grip of ready.filter(p => p.rigid?.mode === 'grip')) {
    const device = devices.find(d => d.id === grip.device)
    if (device?.kind !== 'gripper' || assigned.has(grip.device)) throw new Error(grip.name + ' 须绑定一个独立的夹爪设备。')
    if (device.params.pickFrom || device.params.dropTo) throw new Error(grip.name + ' 使用空间夹持，请取消设备的输送带拾取和放料点。')
    assigned.add(grip.device)
  }
  if (ready.some(p => p.rigid) && !ready.some(p => p.rigid?.mode === 'dynamic')) throw new Error('物理场景至少需要一个动态工件。')
  if (!ready.some(p => p.probe)) return { parts: ready, skipped }
  if (!sequence) throw new Error('请先加载当前仿真的关联逻辑。')
  const list = () => ready.flatMap(p => p.probe ? [{ ...p.probe, id: p.id }] : [])
  if (lenient) {
    const all = ready
    ready = ready.map(p => p.probe && (probeIssue(all, p, devices) || checkProbeInputs([{ ...p.probe, id: p.id }], sequence, devices).issues.length) ? mute(p) : p)
  } else for (const p of ready) {
    const text = p.probe && probeIssue(ready, p, devices)
    if (text) throw new Error(text)
  }
  const issue = checkProbeInputs(list(), sequence, devices).issues[0]
  if (issue) throw new Error(issue.text + '，请检查空间传感器的逻辑输入。')
  return { parts: ready, skipped }
}

export type Applied = { config: StoredVSim; name: string; bound: { part: string; device: string }[]; unbound: string[]; skipped: string[]; hiddenParts: string[] }

/** What the operator should know after a design became the scene of a simulation. */
export function appliedText({ name, bound, unbound, skipped, hiddenParts }: Omit<Applied, 'config'>) {
  return [`已使用 3D 场景「${name}」。`,
    bound.length ? `按编号、名称或类型自动绑定 ${bound.length} 个部件（${bound.slice(0, 4).map(b => b.part + ' → ' + b.device).join('、')}${bound.length > 4 ? ' 等' : ''}）。` : '',
    unbound.length ? `${unbound.length} 个运动部件没有对应设备，保持不动。` : '',
    skipped.length ? `${skipped.length} 个传感器未设检测目标或输入，仅显示外形。` : '',
    hiddenParts.length ? `输送带「${hiddenParts.join('、')}」没有对应的输送机模型，运行时看不到带上的工件。请添加输送机并绑定该设备，较长的输送带可用多段首尾相接。` : ''].join('')
}

/** Turns a saved design into the scene of a saved simulation. The design itself is not changed. */
export async function applyDesign(workspaceId: string, designId: string, vsim: StoredVSim): Promise<Applied> {
  const [layout, sequence] = await Promise.all([
    readDesign(designId, workspaceId),
    vsim.sequenceId ? createSequenceApi(workspaceId).get(vsim.sequenceId).catch(() => null) : null,
  ])
  if (!layout.parts.length) throw new Error('这个 3D 场景还没有部件，请先点「编辑场景」添加。')
  const matched = autoBind(layout.parts, vsim.devices)
  const { parts, skipped } = sceneParts(matched.parts, vsim.devices, sequence, true)
  const assets = new Assets(workspaceId)
  try {
    const stored = await storeModel(workspaceId, await exportGLB(parts, assets, vsim.devices, layout.id, layout.physics), layout.name.trim() || '3D 场景')
    const config = await createVSimApi(workspaceId).importScene(vsim.id, stored.file, layout.id)
    return { config, name: layout.name, bound: matched.bound, unbound: parts.filter(p => drivable(p) && !p.device).map(p => p.name), skipped,
      hiddenParts: beltsWithoutTrack(vsim.devices, d => parts.some(p => p.device === d.id && !p.source && conveyorTrack(p))) }
  } finally { assets.dispose() }
}

/** Gives a station its own copy of a scene, so later edits stay inside that station. */
export async function copyDesign(workspaceId: string, designId: string, station: string) {
  const layout = await readDesign(designId, workspaceId)
  return saveDesign({ ...layout, id: '', revision: '', name: (layout.name.slice(0, 30) + ' · ' + station).slice(0, 64) }, workspaceId)
}

export type Synced = { configs: StoredVSim[]; done: string[]; failed: string[]; note: string }
/** Brings a saved design to every station that shows it, plus `into` when a station starts using it. */
export async function syncDesign(workspaceId: string, designId: string, into = ''): Promise<Synced> {
  const api = createVSimApi(workspaceId)
  const users = (await api.list()).vsims.filter(row => row.assemblyId === designId || row.id === into)
  const result: Synced = { configs: [], done: [], failed: [], note: '' }
  for (const row of users) {
    try {
      const applied = await applyDesign(workspaceId, designId, await api.get(row.id))
      result.configs.push(applied.config)
      result.done.push(row.name)
      if (row.id === into || users.length === 1) result.note = appliedText(applied)
    } catch (reason) { result.failed.push(`「${row.name}」未更新：${reason instanceof Error ? reason.message : String(reason)}`) }
  }
  return result
}
