import { plan, stateAt, type AxisPlan } from '../../motion/engine.ts'
import type { Value } from '../../sequence/engine.ts'
import { mayBecomeTrue, test, type ReadValue } from './expressions.ts'
import type { CompiledVSim } from './config.ts'
import type { Reading } from './spatial.ts'
import { FollowingAxis, speedDeviation } from './followers.ts'
import { LabelDispenser } from './labelers.ts'
import { partAttribute, partMatches, QualityLog } from './quality.ts'
import {
  DEFAULT_RELEASE_AT, PART_DEPARTURE_MS, keyOf, partSpawn, signalIsMotion, type Device, type DeviceKind, type DeviceState, type Fault,
  type Keyframe, type Part, type PartDeparture, type QualityRow, type RunIssue, type StateOf, type TraceEvent, type Values,
} from './model.ts'

type Mechanism<K extends DeviceKind> = { kind: K; config: Extract<Device, { kind: K }>; state: StateOf<K> }
type Belt = Mechanism<'conveyor'> & {
  parts: Part[]; sweeps: { from: number; to: number; part: Part }[]; nextArrival: number; advancing: boolean
  speed: number; cutAt?: number; labelers?: LabelDispenser[]
}
type Contact = { cut: boolean; peak: number; issue?: RunIssue }
type CylinderMachine = Mechanism<'cylinder'> & { contact: Contact | undefined }
type LinearAxis = Mechanism<'axis'> & { move: AxisPlan | null; startAt: number; elapsed: number; startOn: boolean; homeOn: boolean }
type Switch = (Mechanism<'signal'> | Mechanism<'sensor'>) & { desired: boolean; due: number }
type DosingHead = Mechanism<'doser'> & { part: string | undefined; flowScale: number; residual: number }
type Machine = CylinderMachine | Mechanism<'gripper'> | Belt | LinearAxis | FollowingAxis | Switch | DosingHead | LabelDispenser
type Problem = (kind: RunIssue['kind'], text: string, device: string, key: string, part?: string) => RunIssue | undefined
type Emit = (event: TraceEvent) => void

const bool = (values: Values, name?: string) => !!name && Boolean(values[keyOf(name)])
const drive = (first: boolean, second: boolean, double: boolean): -1 | 0 | 1 => first ? (double && second ? 0 : 1) : !double || second ? -1 : 0
const unitPosition = (p: number, delta: number) => p + delta >= 1 - 1e-10 ? 1 : p + delta <= 1e-10 ? 0 : p + delta
const beltPosition = (part: Part) => 's' in part.at ? part.at.s : 0
const copyPart = (part: Part): Part => ({ id: part.id, at: { ...part.at }, ...(part.attrs ? { attrs: { ...part.attrs } } : {}) })

function partAt(belt: Belt, at: number, tolerance: number) {
  let nearest = tolerance + 1e-9
  let candidate = -1
  for (const [i, part] of belt.parts.entries()) {
    const distance = Math.abs(beltPosition(part) - at)
    if (distance < nearest) { nearest = distance; candidate = i }
  }
  return candidate
}

function init(d: Device): Machine {
  switch (d.kind) {
    case 'cylinder': return { kind: d.kind, config: d, contact: undefined,
      state: { kind: d.kind, pos: 0, moving: false, dir: 0, ...(d.params.cut ? { turns: 0 } : {}) } }
    case 'gripper': return { kind: d.kind, config: d, state: { kind: d.kind, pos: 0, moving: false, holding: null } }
    case 'conveyor': return { kind: d.kind, config: d, state: { kind: d.kind, running: false, parts: 0, travel: 0,
      ...(d.params.spawn?.mode === 'strip' ? { stock: d.params.length } : {}) },
      parts: [], sweeps: [], nextArrival: 0, advancing: false, speed: 0 }
    case 'axis': {
      const x = Math.min(d.params.max, Math.max(d.params.min, 0))
      return { kind: d.kind, config: d, state: { kind: d.kind, x, moving: false, target: x, done: false },
        move: null, startAt: x, elapsed: 0, startOn: false, homeOn: false }
    }
    case 'follower': return new FollowingAxis(d)
    case 'signal': return { kind: d.kind, config: d, state: { kind: d.kind, value: false }, desired: false, due: 0 }
    case 'sensor': return { kind: d.kind, config: d, state: { kind: d.kind, value: false }, desired: false, due: 0 }
    case 'doser': return { kind: d.kind, config: d, state: { kind: d.kind, flowing: false, amount: 0 },
      part: undefined, flowScale: 1, residual: 0 }
    case 'labeler': return new LabelDispenser(d)
  }
}

export class Machines {
  private readonly all: Machine[]
  private readonly followers: FollowingAxis[]
  private readonly outfeeds: { from: Belt; to: Belt }[] = []
  private readonly byId = new Map<string, Machine>()
  private readonly parts = new Map<string, Part>()
  private readonly manual = new Map<string, boolean>()
  private readonly traveled = new Set<string>()
  private readonly quality: QualityLog | undefined
  private departures: PartDeparture[] = []
  /** When each pressed push button drops back. */
  private readonly releases = new Map<string, number>()
  private nextPart = 1
  private randomState: number

  constructor(devices: Device[], seed: number, private readonly checks: CompiledVSim,
    private readonly spatialGrips=new Set<string>()) {
    this.randomState = seed >>> 0
    this.all = devices.map(init)
    this.followers = this.all.filter(m => m.kind === 'follower')
    for (const m of this.all) this.byId.set(keyOf(m.config.id), m)
    let labelSpeed = false
    for (const m of this.all) {
      if (m.kind === 'labeler') {
        labelSpeed = true
        const belt = this.belt(m.config.params.conveyor)
        if (belt) (belt.labelers ??= []).push(m)
        continue
      }
      if (m.kind !== 'conveyor') continue
      const spawn = m.config.params.spawn
      const to = spawn?.mode === 'strip' && spawn.outfeed ? this.belt(spawn.outfeed) : undefined
      if (to) this.outfeeds.push({ from: m, to })
    }
    if (labelSpeed || checks.quality.length || devices.some(d => d.kind === 'doser' || d.kind === 'cylinder' && (d.params.reject || d.params.cut) ||
      d.kind === 'conveyor' && partSpawn(d.params.spawn)?.defects?.length)) this.quality = new QualityLog(checks.quality, labelSpeed)
  }

  /** Same 32-bit arithmetic in Node and the browser, including for seed zero. */
  private random() {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0
    return this.randomState / 0x100000000
  }

  setManual(id: string, on: boolean) {
    const m = this.byId.get(keyOf(id))
    if (m?.kind !== 'signal' || m.config.params.mode !== 'manual') return
    this.manual.set(keyOf(id), on)
    // The time starts at the next scan, so even a short press is seen once.
    if (on && m.config.params.release) this.releases.set(keyOf(id), Infinity)
    else this.releases.delete(keyOf(id))
  }

  private belt(id: string): Belt | undefined {
    const m = this.byId.get(keyOf(id))
    return m?.kind === 'conveyor' ? m : undefined
  }

  private space(belt: Belt, at: number) {
    const length = belt.config.params.partLength ?? 50
    return belt.parts.every(part => Math.abs(beltPosition(part) - at) >= length - 1e-9)
  }

  private finish(part: Part, exit: QualityRow['exit'], t: number, device: string, problem: Problem) {
    const result = this.quality?.record(part, exit, t)
    if (!result) return
    for (const rule of result.failed) {
      const values = rule.attrs.map(key => {
        const value = partAttribute(part.attrs, key)
        return key + ' = ' + (typeof value === 'number' ? Number(value.toPrecision(9)) : value === undefined ? '缺失' : value ? '是' : '否')
      })
      problem('quality', part.id + ' 未通过「' + rule.name + '」' + (values.length ? '（' + values.join('，') + '）' : ''),
        device, 'quality:' + part.id + ':' + rule.id, part.id)
    }
    if (result.falseReject) problem('false_reject', part.id + ' 满足全部质量规则却被剔除。这里若是分拣口，请把气缸的「推出用途」改为「分拣」', device, 'reject:' + part.id, part.id)
    if (exit !== 'output' || result.failed.length || result.labelFailed) {
      this.departures.push({ t, part: copyPart(part), device, action: exit === 'output' ? 'quality' : 'reject' })
    }
  }

  private startLabels(belt: Belt, values: Values, t: number, direction: number, fault: Fault | undefined, problem: Problem) {
    const length = belt.config.params.partLength ?? 50
    for (const head of belt.labelers ?? []) {
      const { dispense, id, name, params } = head.config
      if (!head.command(bool(values, dispense), this.activeFault(head, fault)?.kind === 'no_label')) continue
      const part = belt.parts[partAt(belt, params.at, length / 2)]
      const center = part ? beltPosition(part) : 0
      head.start(part, center, Math.max(0, Math.min(length, (center - params.at) * direction + length / 2)))
      if (!part) problem('label_miss', name + '出标时剥标板下没有工件，标签作废', id, 'label_miss:' + id + ':' + t)
    }
  }

  private advanceLabels(belt: Belt, t: number, scan: number, fault: Fault | undefined, emit: Emit, problem: Problem, removed?: Part[]) {
    for (const head of belt.labelers ?? []) {
      const { id, name, params } = head.config
      const active = this.activeFault(head, fault)
      const part = head.part
      const at = part?.at
      const position = part && at && 's' in at && at.device === belt.config.id && this.parts.has(part.id) ? at.s : undefined
      const applied = head.advance(scan / 1000, Math.abs(belt.speed), active?.kind === 'slow' ? active.factor ?? 2 : 1,
        position, part ? removed?.includes(part) : false)
      if (!applied) continue
      const { part: labeled, offset, slip } = applied
      const { labeloffset: _offset, labelslip: _slip, ...attrs } = labeled.attrs ?? {}
      labeled.attrs = { ...attrs, labeled: true, labelOffset: offset, labelSlip: slip }
      emit({ t, type: 'part', action: 'label', part: labeled.id, device: id })
      if (slip > params.speedTol + 1e-9) {
        this.quality?.recordLabelFailure(labeled)
        problem('quality', labeled.id + ' 标签起皱或拉伸（' + name + '，滑差 ' + slip.toFixed(2) + '%，容差 ' + params.speedTol + '%）',
          id, 'label_speed:' + id + ':' + t, labeled.id)
      }
    }
  }

  private removePart(part: Part, t: number, device: string, emit: Emit, problem: Problem) {
    this.finish(part, 'output', t, device, problem)
    this.parts.delete(part.id)
    emit({ t, type: 'part', action: 'remove', part: part.id, device })
  }

  private conveyor(m: Belt, values: Values, t: number, dt: number, scan: number, fault: Fault | undefined, emit: Emit, problem: Problem) {
    const d = m.config, p = d.params
    const direction = bool(values, d.reverse) ? -1 : 1
    m.sweeps.length = 0
    m.advancing = false
    m.state.running = dt > 0 && bool(values, d.run)
    m.speed = m.state.running ? direction * p.speed * dt / scan : 0
    if (m.labelers) this.startLabels(m, values, t, direction, fault, problem)
    if (!m.state.running) {
      if (m.labelers) this.advanceLabels(m, t, scan, fault, emit, problem)
      return
    }
    if (m.parts.length > 1) m.parts.sort((a, b) => direction * (beltPosition(b) - beltPosition(a)))
    const distance = p.speed * dt / 1000, length = p.partLength ?? 50, end = direction > 0 ? p.length : 0
    m.state.travel += direction * distance
    if (m.state.stock !== undefined) {
      m.advancing = true
      if (m.cutAt !== undefined) m.state.stock = Math.max(0, Math.min(p.length, m.state.travel - m.cutAt))
    }
    const transfer = direction > 0 && p.spawn?.mode === 'strip' && p.spawn.outfeed
    let removed: Part[] | undefined
    let limit = direction * end, kept = 0
    for (const part of m.parts) {
      const old = beltPosition(part)
      const pos = direction * Math.max(direction * old, Math.min(direction * old + distance, limit))
      if (pos !== old) { m.advancing = true; m.sweeps.push({ from: Math.min(old, pos), to: Math.max(old, pos), part }) }
      if ('s' in part.at) part.at.s = pos
      if (pos === end && p.exit === 'remove' && !transfer) {
        if (m.labelers) (removed ??= []).push(part)
        else this.removePart(part, t, d.id, emit, problem)
        continue
      }
      m.parts[kept++] = part
      limit = direction * pos - length
    }
    m.parts.length = kept
    if (m.labelers) this.advanceLabels(m, t, scan, fault, emit, problem, removed)
    for (const part of removed ?? []) this.removePart(part, t, d.id, emit, problem)
    const entry = direction > 0 ? 0 : p.length
    const spawn = partSpawn(p.spawn)
    const active = this.activeFault(m, fault)
    if (spawn && active?.kind !== 'no_part' && t >= m.nextArrival && m.parts.length < spawn.maxParts && this.space(m, entry)) {
      const part: Part = { id: 'P' + this.nextPart++, at: { device: d.id, s: entry } }
      m.nextArrival = t + spawn.interval + (spawn.jitter ? (2 * this.random() - 1) * spawn.jitter : 0)
      if (spawn.defects?.length) {
        const override = active?.kind === 'defect_rate' ? keyOf(active.attr ?? '') : undefined
        part.attrs = Object.fromEntries(spawn.defects.map(defect => {
          const attr = keyOf(defect.attr)
          const rate = attr === override ? active?.rate ?? defect.rate : defect.rate
          return [attr, this.random() >= rate]
        }))
      }
      this.parts.set(part.id, part)
      m.parts.push(part)
      emit({ t, type: 'part', action: 'spawn', part: part.id, device: d.id })
    }
  }

  private transfer(from: Belt, to: Belt) {
    const part = from.parts[0]
    if (from.speed <= 0 || !part || beltPosition(part) < from.config.params.length || !this.space(to, 0)) return
    from.parts.shift()
    part.at = { device: to.config.id, s: 0 }
    to.parts.push(part)
  }

  private cut(m: CylinderMachine, t: number, emit: Emit, problem: Problem) {
    const d = m.config, site = d.params.cut!, s = m.state
    if (s.pos < .5) {
      m.contact = undefined
      delete s.syncError
    }
    if (s.pos <= .5 && !m.contact) return
    const belt = this.belt(site.strip)!
    const carriage = site.carriage ? this.byId.get(keyOf(site.carriage)) : undefined
    const follower = carriage?.kind === 'follower' ? carriage : undefined
    const contact = m.contact ??= { cut: false, peak: 0 }
    const error = speedDeviation(follower?.state.v ?? 0, belt.speed)
    if (error > (follower?.config.params.syncTol ?? 0) && error > contact.peak) {
      contact.peak = error
      s.syncError = true
      const deviation = Number.isFinite(error) ? error.toFixed(2) : '∞'
      const message = d.name + '与材料速度最大偏差 ' + deviation + '%（' + (t / 1000).toFixed(3) + ' s）'
      if (contact.issue) contact.issue.text = message
      else {
        const issue = problem('sync', message, d.id, 'sync:' + d.id + ':' + t)
        if (issue) contact.issue = issue
      }
    }
    if (s.pos !== 1 || contact.cut) return
    contact.cut = true
    const position = site.at + (follower?.state.x ?? 0)
    const coordinate = belt.state.travel - position
    const previous = belt.cutAt
    if (previous === undefined) this.quality?.recordTrim()
    belt.cutAt = coordinate
    belt.state.stock = Math.max(0, Math.min(belt.config.params.length, position))
    const length = previous === undefined ? 0 : Math.abs(coordinate - previous)
    if (length <= 1e-9) return
    const part: Part = { id: 'P' + this.nextPart++, at: { device: belt.config.id, s: belt.state.stock }, attrs: { length } }
    this.parts.set(part.id, part)
    belt.parts.push(part)
    emit({ t, type: 'part', action: 'spawn', part: part.id, device: belt.config.id })
  }

  private reject(m: Mechanism<'cylinder'>, t: number, emit: Emit, problem: Problem) {
    const site = m.config.params.reject!
    const belt = this.belt(site.conveyor)
    if (!belt) return
    belt.parts = belt.parts.filter(part => {
      if (Math.abs(beltPosition(part) - site.at) > site.tolerance + 1e-9) return true
      this.finish(part, site.use ?? 'reject', t, m.config.id, problem)
      this.parts.delete(part.id)
      emit({ t, type: 'part', action: site.use === 'sort' ? 'remove' : 'reject', part: part.id, device: m.config.id })
      return false
    })
  }

  private dose(m: DosingHead, values: Values, dt: number, problem: Problem) {
    const d = m.config, p = d.params, s = m.state
    const attr = keyOf(p.attr ?? 'fill')
    const belt = this.belt(p.conveyor)
    const part = belt && belt.parts[partAt(belt, p.at, p.tolerance)]
    const flow = (bool(values, d.valve) ? p.flow : 0) + (bool(values, d.fine) ? p.fineFlow ?? 0 : 0)
    const opening = flow > 0 && !s.flowing
    const lost = s.flowing && m.part !== undefined && m.part !== part?.id
    if (lost || (flow > 0 && !part)) problem('spill', d.name + (lost ? '灌装中工件离开' : '无工件时开阀'),
      d.id, 'spill:' + d.id, lost ? m.part : undefined)
    if (opening) {
      const variation = () => p.jitter ? 1 + (2 * this.random() - 1) * p.jitter / 100 : 1
      m.flowScale = variation()
      m.residual = p.afterflow * variation()
    }
    const present = part?.attrs && Object.hasOwn(part.attrs, attr) ? part.attrs[attr] : 0
    s.amount = typeof present === 'number' ? present : 0
    const add = flow > 0 ? flow * (dt / 1000) * m.flowScale : s.flowing && !lost && m.part ? m.residual : 0
    if (part && add > 0) {
      s.amount += add
      part.attrs = { ...part.attrs, [attr]: s.amount }
    }
    s.flowing = flow > 0
    m.part = s.flowing ? part?.id : undefined
  }

  private gripper(m: Mechanism<'gripper'>, values: Values, t: number, dt: number, emit: Emit, problem: Problem) {
    const d = m.config, p = d.params, s = m.state
    const close = bool(values, d.close), open = bool(values, d.open)
    if (close && open) problem('output_conflict', d.name + '的夹紧和张开输出同时得电', d.id, 'valves:' + d.id)
    const dir = drive(close, open, !!d.open), prev = s.pos
    s.pos = unitPosition(prev, dir * dt / (dir > 0 ? p.tClose : p.tOpen))
    s.moving = dt > 0 && dir !== 0 && s.pos !== (dir > 0 ? 1 : 0)
    if(this.spatialGrips.has(keyOf(d.id)))return
    if (prev < 1 && s.pos === 1 && !s.holding && p.pickFrom) {
      const belt = this.belt(p.pickFrom.device)
      if (belt) {
        const candidate = partAt(belt, p.pickFrom.at, p.pickFrom.tolerance)
        if (candidate >= 0) {
          const part = belt.parts.splice(candidate, 1)[0]!
          const from = { device: belt.config.id, s: beltPosition(part) }
          s.holding = part.id
          part.at = { held: d.id }
          emit({ t, type: 'part', action: 'pick', part: part.id, device: d.id, from })
        }
      }
    }
    const releaseAt = p.releaseAt ?? DEFAULT_RELEASE_AT
    if (s.holding && dt > 0 && (s.pos === 0 || 1 - s.pos > releaseAt + 1e-10)) {
      const part = this.parts.get(s.holding)!
      const belt = p.dropTo ? this.belt(p.dropTo.device) : undefined
      if (p.dropTo && belt) {
        if (!this.space(belt, p.dropTo.at)) return
        part.at = { device: belt.config.id, s: p.dropTo.at }
        belt.parts.push(part)
      } else {
        part.at = { free: [0, 0, 0] }
        this.finish(part, 'output', t, d.id, problem)
      }
      s.holding = null
      emit({ t, type: 'part', action: 'drop', part: part.id, device: d.id })
    }
  }

  private axis(m: LinearAxis, values: Values, dt: number, problem: Problem) {
    const d = m.config, p = d.params, s = m.state
    const start = bool(values, d.start), home = bool(values, d.home)
    const homeEdge = home && !m.homeOn
    const triggered = homeEdge || (start && !m.startOn)
    m.startOn = start
    m.homeOn = home
    // A failed drive keeps its position and does not acknowledge a command while immobilized.
    if (triggered) {
      const target = homeEdge ? 0 : Number(values[keyOf(d.target)])
      s.target = target
      s.done = false
      m.move = null
      if (!Number.isFinite(target) || target < p.min || target > p.max) {
        problem('axis_limit', d.name + '的目标 ' + target + ' mm 超出行程', d.id, 'limit:' + d.id)
      } else if (dt > 0) {
        m.startAt = s.x
        m.elapsed = 0
        m.move = plan({ name: d.name, description: '', mode: 'independent', timeMode: 'fastest', duration: 0, cycle: 10,
          axes: [{ id: d.id, name: d.name, unit: 'mm', start: s.x, end: target, vmax: p.v, amax: p.a, dmax: p.d, jerk: p.j }],
        }).axes[0] ?? null
      }
    }
    if (m.move && dt > 0) {
      m.elapsed += dt / 1000
      s.done = m.elapsed + 1e-12 >= m.move.time
      s.x = s.done ? s.target : m.startAt + stateAt(m.move, m.elapsed).p
      if (s.done) m.move = null
    }
    s.moving = dt > 0 && !!m.move
  }

  private activeFault(m: Machine, fault: Fault | undefined) {
    return fault && keyOf(fault.target) === keyOf(m.config.id) ? fault : undefined
  }

  advance(values: Values, t: number, dt: number, fault: Fault | undefined, emit: Emit, problem: Problem) {
    this.traveled.clear()
    if (this.departures.length) this.departures = this.departures.filter(item => t - item.t < PART_DEPARTURE_MS)
    let rejects: Mechanism<'cylinder'>[] | undefined
    let cuts: CylinderMachine[] | undefined
    // Transport is advanced before grippers pick or release. Devices only see previous PLC outputs.
    for (const m of this.all) {
      if (m.kind === 'gripper' || m.kind === 'signal' || m.kind === 'sensor' || m.kind === 'doser' || m.kind === 'follower' || m.kind === 'labeler') continue
      const active = this.activeFault(m, fault)
      const duration = active?.kind === 'no_move' ? 0 : dt / (active?.kind === 'slow' ? active.factor ?? 2 : 1)
      if (m.kind === 'conveyor') this.conveyor(m, values, t, duration, dt, fault, emit, problem)
      else if (m.kind === 'axis') {
        const previous = m.state.x
        this.axis(m, values, duration, problem)
        if (m.state.x !== previous) this.traveled.add(m.config.id)
      }
      else if (m.kind === 'cylinder') {
        const d = m.config, p = d.params, s = m.state
        const extend = bool(values, d.extend), retract = p.solenoid === 'double' && bool(values, d.retract)
        if (extend && retract) problem('output_conflict', d.name + '的伸出和缩回输出同时得电', d.id, 'valves:' + d.id)
        const dir = drive(extend, retract, p.solenoid === 'double')
        const previous = s.pos
        s.pos = unitPosition(previous, dir * duration / (dir > 0 ? p.tExtend : p.tRetract))
        if (s.pos !== previous) this.traveled.add(d.id)
        s.moving = duration > 0 && dir !== 0 && s.pos !== (dir > 0 ? 1 : 0)
        s.dir = s.moving ? dir : 0
        if (p.reject && previous <= .5 && s.pos > .5) (rejects ??= []).push(m)
        if (p.cut) {
          if (s.pos > 0 || previous > 0) s.turns = (s.turns ?? 0) + dt * .005
          if (s.pos > .5 || m.contact) (cuts ??= []).push(m)
        }
      }
    }
    for (const { from, to } of this.outfeeds) this.transfer(from, to)
    for (const m of this.followers) {
      const d = m.config, source = 'conveyor' in d.params.master ? this.belt(d.params.master.conveyor) : undefined
      const previous = m.state.x
      m.advance(source && { travel: source.state.travel, speed: source.speed }, bool(values, d.engage), bool(values, d.home),
        dt / 1000, x => problem('axis_limit', d.name + '的位置 ' + Number(x.toFixed(3)) + ' mm 超出行程', d.id, 'limit:' + d.id))
      if (m.state.x !== previous) this.traveled.add(d.id)
    }
    for (const m of cuts ?? []) this.cut(m, t, emit, problem)
    for (const m of rejects ?? []) this.reject(m, t, emit, problem)
    for (const m of this.all) {
      if (m.kind === 'gripper') {
        const active = this.activeFault(m, fault)
        const previous = m.state.pos
        this.gripper(m, values, t, active?.kind === 'no_move' ? 0 : dt / (active?.kind === 'slow' ? active.factor ?? 2 : 1), emit, problem)
        if (m.state.pos !== previous) this.traveled.add(m.config.id)
      }
    }
    for (const m of this.all) {
      if (m.kind !== 'doser') continue
      const active = this.activeFault(m, fault)
      this.dose(m, values, dt / (active?.kind === 'slow' ? active.factor ?? 2 : 1), problem)
    }
    // Grippers and rejectors can change counts on any conveyor.
    for (const m of this.all) if (m.kind === 'conveyor') m.state.parts = m.parts.length
  }

  inputs(values: Record<string, Value>, t: number, stepTime: number, fault?: Fault, readings?: Reading[]) {
    const write = (name: string | undefined, value: Value) => { if (name) values[keyOf(name)] = value }
    const spatial = () => {
      if (readings) for (const r of readings) { write(r.input,r.active); write(r.analog,r.value) }
    }
    const force = () => {
      if (!fault) return
      const key = keyOf(fault.target)
      if (fault.kind === 'stuck_off' || fault.kind === 'stuck_on') write(key, fault.kind === 'stuck_on')
      if (fault.kind === 'never') {
        const m = this.byId.get(key)
        if (m?.kind === 'signal') write(m.config.input, false)
        // An input can have the same identifier as an unrelated device.
        if (this.checks.writers.get(key)?.kind === 'signal' || !m && Object.hasOwn(values, key)) write(key, false)
      }
    }
    for (const m of this.all) {
      switch (m.kind) {
        case 'cylinder': {
          const band = m.config.params.sensorBand ?? .02
          write(m.config.extended, m.state.pos >= 1 - band)
          write(m.config.retracted, m.state.pos <= band)
          break
        }
        case 'gripper':
          write(m.config.closed, m.state.pos === 1)
          write(m.config.opened, m.state.pos === 0)
          write(m.config.part, m.state.holding !== null)
          break
        case 'conveyor': {
          const half = (m.config.params.partLength ?? 50) / 2
          for (const sensor of m.config.params.sensors) {
            const condition = this.checks.partConditions.get(sensor)
            write(sensor.input, (!condition && m.state.stock !== undefined && m.state.stock >= sensor.at) ||
              m.parts.some(p => Math.abs(beltPosition(p) - sensor.at) <= half + 1e-9 && (!condition || partMatches(condition, p))) ||
              m.sweeps.some(({ from, to, part }) => from - half <= sensor.at && to + half >= sensor.at && (!condition || partMatches(condition, part))))
          }
          break
        }
        case 'axis':
          write(m.config.done, m.state.done)
          write(m.config.busy, m.state.moving)
          write(m.config.actual, m.state.x)
          break
        case 'follower':
          write(m.config.inSync, m.state.synced)
          write(m.config.actual, m.state.x)
          break
        case 'doser':
          write(m.config.full, m.state.amount + 1e-9 >= m.config.params.fullAt)
          write(m.config.amount, m.state.amount)
          break
        case 'labeler':
          write(m.config.gap, m.gap)
          write(m.config.low, m.low)
          write(m.config.ready, m.ready)
          break
      }
    }
    spatial()
    force()
    const next: { m: Switch; on: boolean }[] = []
    const read = this.reader(values, stepTime)
    for (const m of this.all) {
      if (m.kind !== 'signal' && m.kind !== 'sensor') continue
      const expr = this.checks.expressions.get(m.config)
      const p = m.kind === 'signal' ? m.config.params : undefined
      const disabled = fault?.kind === 'never' && (keyOf(fault.target) === keyOf(m.config.input) ||
        (m.kind === 'signal' && keyOf(fault.target) === keyOf(m.config.id)))
      let on = false
      if (!disabled && p?.mode === 'manual') {
        const key = keyOf(m.config.id), due = this.releases.get(key)
        if (due === Infinity) this.releases.set(key, t + p.release!)
        else if (due !== undefined && t >= due) { this.releases.delete(key); this.manual.set(key, false) }
        on = this.manual.get(key) ?? false
      }
      else if (!disabled && p?.mode === 'pulse') {
        const elapsed = t - p.at
        on = elapsed >= 0 && (p.every > 0 ? elapsed % p.every : elapsed) < p.width
      } else if (!disabled && expr) {
        const target = test(expr, read)
        if (target !== m.desired) {
          m.desired = target
          m.due = t + (p?.mode === 'follow' ? p.delay : 0)
        }
        on = t >= m.due ? target : m.state.value
      }
      next.push({ m, on })
    }
    // Virtual signals see a consistent snapshot rather than depending on configuration row order.
    for (const { m, on } of next) {
      m.state.value = on
      write(m.config.input, on)
    }
    // Explicit spatial overrides supersede legacy writers. Fault injection always has the last word.
    spatial()
    force()
  }

  reader(values: Values, stepTime: number): ReadValue {
    return name => {
      const key = keyOf(name)
      if (key === 'steptime') return stepTime
      const dot = key.indexOf('.')
      if (dot < 0) return values[key]
      const state = this.byId.get(key.slice(0, dot))?.state
      const field = key.slice(dot + 1)
      if (field === 'holding' && state?.kind === 'gripper') return state.holding !== null
      return (state as unknown as Record<string, Value> | undefined)?.[field]
    }
  }

  active(): boolean {
    for (const m of this.all) {
      if (m.kind === 'conveyor' ? m.advancing : signalIsMotion(m.state) || m.kind === 'follower' && m.phaseAdvancing) return true
    }
    return false
  }

  pending(t: number, dt: number, horizon: number, values: Values, stepTime: number, fault?: Fault): boolean {
    const read = this.reader(values, stepTime)
    for (const m of this.all) {
      if (m.kind === 'signal' || m.kind === 'sensor') {
        if (fault?.kind === 'never' && [m.config.id, m.config.input].some(s => keyOf(s) === keyOf(fault.target))) continue
        if (m.kind === 'signal' && this.releases.has(keyOf(m.config.id))) return true
        if (m.state.value !== m.desired && m.due > t && m.due <= horizon) return true
        const p = m.kind === 'signal' ? m.config.params : undefined
        if (p?.mode === 'pulse') {
          if (p.at + p.width > t && p.at <= horizon) return true
          if (p.every > p.width && p.at <= t && t + p.every - (t - p.at) % p.every <= horizon) return true
        }
        const expr = this.checks.expressions.get(m.config)
        if (expr && /\bStepTime\b/i.test(m.kind === 'sensor' ? m.config.params.expr : m.config.params.mode === 'follow' ? m.config.params.expr : '') &&
          mayBecomeTrue(m.desired ? { k: 'un', op: 'NOT', e: expr } : expr, read, dt, stepTime + horizon - t)) return true
      } else if (m.kind === 'conveyor' && m.state.running && m.config.params.spawn) {
        const p = m.config.params
        const spawn = partSpawn(p.spawn)
        if (!spawn) continue
        if (this.activeFault(m, fault)?.kind === 'no_part') continue
        const entry = bool(values, m.config.reverse) ? p.length : 0
        if (m.nextArrival <= horizon && m.parts.length < spawn.maxParts && this.space(m, entry)) return true
      }
    }
    return false
  }

  *activity() {
    for (const m of this.all) yield { id: m.config.id, moving: signalIsMotion(m.state), traveled: this.traveled.has(m.config.id) }
  }

  state(id: string): DeviceState | undefined { return this.byId.get(keyOf(id))?.state }
  setHeld(id:string,piece:string|null) {
    const state=this.state(id)
    if(state?.kind==='gripper')state.holding=piece
  }
  qualityReport() { return this.quality?.report() }

  workpieces() { return Array.from(this.parts.values()) }

  snapshot(t: number): Keyframe {
    return { t, states: Object.fromEntries(this.all.map(m => [m.config.id, { ...m.state }])) satisfies Record<string, DeviceState>,
      parts: [...this.parts.values()].map(copyPart),
      ...(this.departures.length ? { departures: this.departures.slice() } : {}) }
  }
}
