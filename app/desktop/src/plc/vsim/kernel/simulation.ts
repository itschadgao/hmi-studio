import { continuous, identifiers, initSim, rulesOf, scan, timing, type Expr, type Sequence, type SimState, type Value } from '../../sequence/engine.ts'
import { compileVSim, isButton, type CompiledVSim } from './config.ts'
import { compileCollisions } from './collisions.ts'
import { compileSpace, type Reading } from './spatial.ts'
import { Machines } from './devices.ts'
import { controlsFor, RigidWorld } from './physics.ts'
import { length, type BodyPose } from './rigid.ts'
import { clauses, mayBecomeTrue, test, type ReadValue } from './expressions.ts'
import {
  DEFAULT_CYCLES, DEFAULT_RUN_MS, isViolation, keyOf, MAX_RUN_MS, TRACE_LIMIT, type Collision, type Fault, type Keyframe, type RunIssue, type RunOptions,
  type ManualWait, type PlacementEvent, type RunResult, type RunStatus, type ScenePlacement, type StopReason, type TraceEvent, type VSim, type Waiting, type WaitReason,
} from './model.ts'

class History<T> {
  private values: T[] = []
  private head = 0
  dropped = 0

  constructor(private readonly limit: number) {}

  push(value: T) {
    if (this.values.length < this.limit) this.values.push(value)
    else {
      this.values[this.head] = value
      this.head = (this.head + 1) % this.limit
      this.dropped++
    }
  }

  list() { return this.values.slice(this.head).concat(this.values.slice(0, this.head)) }

  recent(max: number, accept: (value: T) => boolean, within?: (value: T) => boolean): T[] {
    const results: T[] = [], count = this.values.length
    for (let i = 1; i <= count && results.length < max; i++) {
      const item = this.values[(this.head + count - i) % count]!
      if (within && !within(item)) break
      if (accept(item)) results.push(item)
    }
    return results.reverse()
  }
}

export const MAX_REPORT_ISSUES = 5000

export class Simulation {
  private readonly checks: CompiledVSim
  private readonly machines: Machines
  private readonly spatial?: ReturnType<typeof compileSpace>
  private readings?: Reading[]
  private readonly controls?:ReturnType<typeof controlsFor>
  private readonly world?:RigidWorld
  private rigid?:BodyPose[]
  private readonly events: History<TraceEvent>
  private readonly issues = new History<RunIssue>(MAX_REPORT_ISSUES)
  private readonly keyframes: Keyframe[]
  private readonly placements: ScenePlacement[] = []
  private readonly placementEvents: PlacementEvent[] = []
  private readonly detectCollisions: ReturnType<typeof compileCollisions>
  private readonly deviceNames: Map<string, string>
  private readonly steps: Map<string, Sequence['steps'][number]>
  private readonly transitions: Map<string, CompiledVSim['outgoing'] extends Map<string, (infer T)[]> ? T : never>
  private readonly varNames: Map<string, string>
  private readonly maxCycles: number
  private readonly maxTime: number
  private readonly fault: Fault | undefined
  private readonly seenSteps: Set<string>
  private readonly seenTransitions = new Set<string>()
  private readonly cycleTimes = [0]
  private readonly initialValues: Record<string, Value>
  private readonly moving = new Set<string>()
  private readonly precedingProblems = new Set<string>()
  private problemKeys: Set<string> = new Set()
  private sim: SimState
  private t = 0
  private idleSince = 0
  private readonly attended: boolean
  private operator: ManualWait[] = []
  private nextKeyframe = 100
  private stopReason: StopReason | null = null
  private faultApplied = false
  private hasViolations = false
  private collided = false
  private activeCollisions: Collision[] = []
  private preciseFrame = false

  constructor(private readonly config: VSim, private readonly sequence: Sequence, options: RunOptions = {},
    private readonly captureScene = false) {
    this.checks = compileVSim(config, sequence)
    const error = this.checks.issues.find(i => i.level === 'error')
    if (error) throw new Error(error.text)
    this.events = new History(Math.max(1, Math.min(TRACE_LIMIT, Math.trunc(options.traceLimit || TRACE_LIMIT))))
    const physical=config.scene.spatial?.physics
    this.machines = new Machines(config.devices, config.seed, this.checks,new Set(physical?.grips.map(g=>keyOf(g.device))))
    this.detectCollisions = compileCollisions(config.scene, config.devices)
    this.deviceNames = new Map(config.devices.map(device => [keyOf(device.id), device.name]))
    this.sim = initSim(sequence)
    this.initialValues = this.sim.values
    this.seenSteps = new Set([sequence.initial])
    this.steps = new Map(sequence.steps.map(s => [s.id, s]))
    this.transitions = new Map([...this.checks.outgoing.values()].flat().map(t => [t.id, t]))
    this.varNames = new Map(sequence.variables.map(v => [keyOf(v.name), v.name]))
    this.maxCycles = Math.max(1, Math.trunc(options.cycles || DEFAULT_CYCLES))
    this.maxTime = Math.min(MAX_RUN_MS, Math.max(config.scanMs, Math.trunc(options.maxMs || DEFAULT_RUN_MS)))
    this.attended = !!options.attended
    if (options.fault) {
      this.fault = config.faults.find(f => f.id === options.fault?.id)
      if (!this.fault) throw new Error('请先配置要注入的故障')
    }
    if(physical&&config.scene.spatial) {
      this.controls=controlsFor(config.scene.spatial.links,physical,config.scene.bindings,config.devices)
      this.world=new RigidWorld(physical,this.controls(this.readDevice))
      this.rigid=this.world.snapshot()
    }
    if(config.scene.spatial?.probes.length) {
      this.spatial=compileSpace(config.scene.spatial,config.scene.bindings,config.devices)
      this.readings=this.spatial.sample(0,this.readDevice,[],this.rigid)
    }
    this.sampleCollisions(0)
    this.keyframes = [this.frame(0)]
    for (const issue of this.checks.issues) this.record({ ...issue, t: 0, step: this.sim.step, stepNo: this.stepNo })
  }

  get stopped() { return this.stopReason !== null }
  get time() { return this.t }
  get step() { return this.sim.step }
  get cycles() { return this.cycleTimes.length - 1 }
  get stepNo() { return this.steps.get(this.sim.step)?.no ?? 0 }
  get stepTime() { return this.sim.prev === this.sim.step ? this.sim.time : 0 }
  get violations() { return this.hasViolations }
  get injected() { return this.faultApplied }

  /** Manual signals the current step needs from the operator. Time should stand still until one changes. */
  get held() { return this.operator.length > 0 }

  setManual(id: string, on: boolean) { this.machines.setManual(id, on); this.operator = []; this.idleSince = this.t }

  /** The awaited variables, with what a rule needs before it changes the ones it writes. */
  private sources(names: string[]) {
    const read = this.machines.reader(this.sim.values, 0)
    const all = new Set(names.map(keyOf)), parsed = this.checks.sequenceCheck.rules
    // A set visits what is added to it while it is walked.
    for (const key of all) for (const r of rulesOf(this.sequence)) {
      if (keyOf(r.output) !== key) continue
      const on = parsed.get(r.id + ':on'), off = parsed.get(r.id + ':off')
      const wanted: Expr[] = []
      if (this.sim.values[key]) wanted.push(...(off ? clauses(off).filter(c => !test(c, read)) : on ? [on] : []))
      else {
        if (on) wanted.push(...clauses(on).filter(c => !test(c, read)))
        if (off && test(off, read)) wanted.push(...clauses(off).filter(c => test(c, read)))
      }
      for (const c of wanted) for (const id of identifiers(c)) all.add(keyOf(id))
    }
    return all
  }

  /** Manual signals that are still 0 while a transition out of this step needs them. */
  private manualWaits(waiting: Waiting[]) {
    const found = new Map<string, ManualWait>()
    for (const name of this.sources(waiting.flatMap(w => w.variables))) {
      const device = this.checks.writers.get(keyOf(name))
      const signal = this.config.devices.find(d => d.id === device?.id)
      if (signal?.kind !== 'signal' || signal.params.mode !== 'manual') continue
      const state = this.machines.state(signal.id)
      if (state?.kind === 'signal' && !state.value) found.set(signal.id, { id: signal.id, name: signal.name })
    }
    // A button would drop back while the operator is still setting the switches, so it comes last.
    const button = (id: string) => isButton(this.config, id) ? 1 : 0
    return [...found.values()].sort((a, b) => button(a.id) - button(b.id))
  }

  private readonly emit = (event: TraceEvent) => {
    this.events.push(event)
    if (!this.captureScene) return
    if (event.type === 'part') {
      this.preciseFrame = true
      if (event.action === 'pick' || event.action === 'drop') this.placementEvents.push(event)
    } else if (event.type === 'issue') this.preciseFrame = true
  }

  takePlacements() { return this.placements.splice(0) }

  private record(issue: RunIssue) {
    this.issues.push(issue)
    if (issue.kind === 'collision') this.collided = true
    if (isViolation(issue.kind)) this.hasViolations = true
    this.emit({ t: issue.t, type: 'issue', issue })
  }

  private readonly readDevice = (id: string) => this.machines.state(id)

  private sampleCollisions(t: number) {
    if (!this.detectCollisions) return
    const { started, active } = this.detectCollisions(this.readDevice,this.rigid)
    this.activeCollisions = active
    for (const collision of started) {
      const names = collision.devices.map(id => this.deviceNames.get(keyOf(id)) ?? id)
      this.record({ kind: 'collision', level: 'error', t, step: this.step, stepNo: this.stepNo, collision,
        text: names.join('与') + '的干涉区域重叠' })
    }
  }

  private frame(t: number): Keyframe {
    const snapshot = this.machines.snapshot(t)
    if(this.readings) snapshot.readings=this.readings
    if(this.rigid)snapshot.rigid=this.rigid
    return this.activeCollisions.length ? { ...snapshot, collisions: this.activeCollisions } : snapshot
  }

  private readonly problem = (kind: RunIssue['kind'], text: string, device: string | undefined, key: string, part?: string) => {
    let issue: RunIssue | undefined
    if (!this.precedingProblems.has(key) && !this.problemKeys.has(key)) {
      issue = { t: this.t, step: this.sim.step, stepNo: this.stepNo, kind, level: kind === 'false_reject' ? 'warn' : 'error', text,
        ...(device ? { device } : {}), ...(part ? { part } : {}) }
      this.record(issue)
    }
    this.problemKeys.add(key)
    return issue
  }

  private waiting() {
    const read = this.machines.reader(this.sim.values, this.stepTime)
    const waiting: Waiting[] = []
    for (const t of this.checks.outgoing.get(this.sim.step) ?? []) {
      if (test(t.expr, read)) continue
      const refs = new Set(clauses(t.expr).filter(c => !test(c, read)).flatMap(c => [...identifiers(c)]))
      waiting.push({ transition: t.id, condition: t.condition || 'TRUE', variables: [...refs].map(v => this.varNames.get(keyOf(v)) ?? v) })
    }
    return waiting
  }

  private reason(id: string, read: ReadValue): WaitReason {
    const t = this.transitions.get(id)!
    const prev = this.machines.reader(this.sim.values, this.stepTime)
    const satisfied = clauses(t.expr).filter(c => test(c, read) && !test(c, prev))
    const changed = new Set(satisfied.flatMap(c => [...identifiers(c)].filter(name => !Object.is(read(name), prev(name)))))
    const vars = [...changed]
    return { variables: vars.map(v => this.varNames.get(keyOf(v)) ?? v),
      devices: [...new Set(vars.flatMap(v => this.readings?.find(r=>keyOf(r.input)===keyOf(v)||keyOf(r.analog)===keyOf(v))?.name ??
        this.checks.writers.get(keyOf(v))?.id ?? []))], condition: t.condition || 'TRUE' }
  }

  tick() {
    if (this.stopped) return
    const dt = this.config.scanMs
    if (this.t + dt > this.maxTime) { this.stopReason = 'duration'; this.dispose(); return }
    // Hold the previous device state until this discrete scan has completed.
    while (this.nextKeyframe < this.t + dt) {
      this.sampleCollisions(this.nextKeyframe)
      this.keyframes.push(this.frame(this.nextKeyframe))
      this.nextKeyframe += 100
    }

    this.t += dt
    const previous = this.sim
    const wasStep = this.sim.step
    const fault = this.fault && this.t >= (this.fault.from ?? 0) ? this.fault : undefined
    this.faultApplied ||= !!fault
    this.problemKeys.clear()
    this.machines.advance(previous.values, this.t, dt, fault, this.emit, this.problem)

    const values = { ...previous.values }
    if(this.world&&this.controls) {
      const poses=this.world.advance(dt,this.controls(this.readDevice))
      for(const g of this.config.scene.spatial!.physics!.grips)this.machines.setHeld(g.device,this.world.holding(g.id))
      if(this.captureScene&&poses.some((p,i)=>{
        const prev=this.rigid?.[i]
        return prev?.heldBy!==p.heldBy||prev.contacts.join()!==p.contacts.join()||
          (!p.sleeping&&this.t-this.keyframes.at(-1)!.t>=25)
      }))this.preciseFrame=true
      this.rigid=poses
    }
    if(this.spatial) {
      const sensed=this.spatial.sample(this.t,this.readDevice,this.machines.workpieces(),this.rigid)
      if(sensed.some((r,i)=>r.raw!==this.readings?.[i]?.raw||r.active!==this.readings?.[i]?.active||r.hit!==this.readings?.[i]?.hit)) this.preciseFrame=true
      this.readings=sensed
    }
    this.machines.inputs(values, this.t, this.stepTime, fault,this.readings)
    let fired: string | undefined
    this.sim = scan(this.sequence, this.checks.sequenceCheck, { ...previous, values }, dt, false, {
      quiet: true,
      observe: (id, read) => {
        fired = id
        if (id) this.emit({ t: this.t, type: 'step', from: wasStep, to: this.transitions.get(id)!.to, transition: id, reason: this.reason(id, read) })
      },
    })
    if (fired) this.seenTransitions.add(fired)
    if (this.sim.step !== wasStep) {
      this.seenSteps.add(this.sim.step)
      if (this.sim.step === this.sequence.initial) this.cycleTimes.push(this.t)
    }
    for (const name in this.sim.values) {
      const value = this.sim.values[name]!
      if (!Object.is(previous.values[name], value)) this.emit({ t: this.t, type: 'io', name, value, previous: previous.values[name]! })
    }
    for (const motion of this.machines.activity()) {
      const { id, moving, traveled } = motion
      if (!this.moving.has(id) && (moving || traveled)) {
        this.moving.add(id)
        this.emit({ t: this.t, type: 'device', device: id, moving: true, startedAt: this.t - dt })
      }
      if (!moving && this.moving.delete(id)) this.emit({ t: this.t, type: 'device', device: id, moving: false })
    }

    const read = this.machines.reader(this.sim.values, this.stepTime)
    for (const lock of this.checks.interlocks) {
      if (test(lock.expr, read)) this.problem(lock.outputs ? 'output_conflict' : 'interlock', lock.name, undefined, 'lock:' + lock.id)
    }
    if (this.nextKeyframe === this.t) this.sampleCollisions(this.t)
    if (this.sim.fault) {
      this.record({ t: this.t, step: this.sim.step, stepNo: this.sim.faultStep, kind: 'timeout', level: 'error',
        text: '步序等待超时', waiting: this.waiting() })
      this.stopReason = 'fault'
    } else if (fault?.expect === 'alarm' && fault.alarmSteps?.includes(this.stepNo)) this.stopReason = 'alarm'
    else if (this.cycles >= this.maxCycles) this.stopReason = 'cycles'
    else if (this.t >= this.maxTime) this.stopReason = 'duration'
    else this.checkDeadlock(fired, read, fault)
    this.precedingProblems.clear()
    for (const key of this.problemKeys) this.precedingProblems.add(key)

    if (this.nextKeyframe === this.t || this.captureScene && (this.preciseFrame || this.stopped)) {
      const frame = this.frame(this.t)
      this.keyframes.push(frame)
      for (const event of this.placementEvents) this.placements.push({ event, frame })
      this.placementEvents.length = 0
      this.preciseFrame = false
    }
    if (this.nextKeyframe === this.t) this.nextKeyframe += 100
    if(this.stopped)this.dispose()
  }

  private checkDeadlock(fired: string | undefined, read: ReadValue, fault?: Fault) {
    // A timed transition, delayed signal, or configured timeout can still advance a stationary machine.
    const horizon = 1e12
    this.operator = []
    if (continuous(this.sequence)) return
    const pending = fired || timing(this.sequence, this.sim) || this.rigid?.some(p=>!p.sleeping&&length(p.velocity)>.0001) ||
      this.spatial?.pending() || this.machines.active() || (this.steps.get(this.sim.step)?.timeout ?? 0) > 0 ||
      this.fault && !this.faultApplied || this.machines.pending(this.t, this.config.scanMs, horizon, this.sim.values, this.stepTime, fault) ||
      (this.checks.outgoing.get(this.sim.step) ?? []).some(tr => tr.refs.some(r => keyOf(r) === 'steptime') &&
        mayBecomeTrue(tr.expr, read, this.config.scanMs, horizon))
    if (pending) this.idleSince = this.t
    else if (this.t - this.idleSince >= Math.max(1000, 10 * this.config.scanMs)) {
      const waiting = this.waiting()
      const manual = this.manualWaits(waiting)
      // An injected fault must still show whether the sequence raises an alarm.
      if (this.attended && manual.length && !this.faultApplied) { this.operator = manual; return }
      this.record({ t: this.t, step: this.sim.step, stepNo: this.stepNo, kind: 'deadlock', level: 'error', waiting,
        text: !waiting.length ? '设备静止，当前步没有可执行的转移' : '设备静止，当前步的转移条件一直未满足' +
          (manual.length ? `。手动信号「${manual.map(m => m.name).join('、')}」为 0，自动检查不会操作手动信号，可在「搭建」中改为定时脉冲` : '') })
      this.stopReason = 'deadlock'
    }
  }

  stop() { this.stopReason ??= 'stopped'; this.dispose() }
  dispose(){this.world?.dispose()}

  status(limit = 100): RunStatus {
    return { ...this.frame(this.t), step: this.sim.step, stepNo: this.stepNo, stepTime: this.stepTime, scans: this.sim.scans,
      cycles: this.cycles, values: this.sim.values, issues: this.issues.recent(limit, () => true), stop: this.stopReason,
      faultName: this.fault?.name ?? null, waiting: this.waiting(), dropped: this.events.dropped,
      ...(this.held ? { operator: this.operator } : {}) }
  }

  recentIO(window = 4000): Extract<TraceEvent, { type: 'io' }>[] {
    const earliest = this.t - window
    return this.events.recent(2000, event => event.type === 'io', event => event.t >= earliest) as Extract<TraceEvent, { type: 'io' }>[]
  }

  result(): RunResult {
    const quality = this.machines.qualityReport()
    return {
      status: this.status(MAX_REPORT_ISSUES),
      ...(this.collided ? { collided: true } : {}),
      ...(continuous(this.sequence) ? { continuous: true } : {}),
      ...(quality ? { quality } : {}),
      trace: { events: this.events.list(), keyframes: this.keyframes.slice(), dropped: this.events.dropped },
      initialValues: this.initialValues, cycleTimes: this.cycleTimes.slice(),
      coverage: { steps: [...this.seenSteps], transitions: [...this.seenTransitions],
        missedSteps: this.sequence.steps.filter(s => !this.seenSteps.has(s.id)).map(s => s.id),
        missedTransitions: this.sequence.transitions.filter(t => !this.seenTransitions.has(t.id)).map(t => t.id) },
    }
  }
}

export function simulate(config: VSim, sequence: Sequence, options?: RunOptions): RunResult {
  const sim = new Simulation(config, sequence, options)
  try {
    while (!sim.stopped) sim.tick()
    return sim.result()
  } finally {sim.dispose()}
}
