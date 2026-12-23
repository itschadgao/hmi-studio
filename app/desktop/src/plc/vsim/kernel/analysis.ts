import type { Sequence } from '../../sequence/engine.ts'
import { deviceNames, isViolation, type Coverage, type Device, type Fault, type QualityReport, type RunIssue, type RunOptions,
  type RunResult, type StopReason, type VSim, type Waiting, type WaitReason } from './model.ts'
import { Simulation, simulate } from './simulation.ts'

export interface Statistics { count: number; min: number; max: number; mean: number }
export interface StepTiming extends Statistics { id: string; no: number; name: string; reason?: WaitReason }
export interface Segment { id: string; start: number; end: number; reason?: WaitReason }
export interface CycleTimeline { number: number; time: number; steps: Segment[]; motion: Segment[] }
export interface Timing { cycle: Statistics; hourly: number; steps: StepTiming[]; cycles: CycleTimeline[]; bottlenecks: { step: string; parallel: boolean }[] }
export type ScenarioOutcome = 'passed' | 'alarm' | 'deadlock' | 'unaffected' | 'collision' | 'interlock' | 'issues' | 'incomplete'
export interface Scenario {
  id?: string; injected?: boolean; name: string; outcome: ScenarioOutcome; passed: boolean; t: number; cycles: number; stepNo: number; step: string
  waiting: Waiting[]; issues: RunIssue[]; stop: StopReason | null; cycleMs: number; quality?: QualityReport
}
export interface DebugReport {
  name: string; sequenceName: string; sequenceId: string; scanMs: number; seed: number
  configUpdatedAt?: string; sequenceUpdatedAt?: string
  baseline: Scenario | null; timing: Timing | null; scenarios: Scenario[]; coverage: Coverage
  stepLabels: Record<string, string>; transitionLabels: Record<string, string>; devices: Device[]
  traceDropped: number
}
export const outcomeNames: Record<ScenarioOutcome, string> = {
  passed: '通过', alarm: '已报警', deadlock: '卡死无报警', unaffected: '未受影响', collision: '干涉', interlock: '互锁违反',
  issues: '发现问题', incomplete: '未完成',
}

function stats(values: number[]): Statistics {
  let min = Infinity, max = 0, total = 0
  for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); total += value }
  return { count: values.length, min: values.length ? min : 0, max, mean: values.length ? total / values.length : 0 }
}

export function timingFor(config: VSim, seq: Sequence, run: RunResult): Timing {
  const cycles: CycleTimeline[] = []
  const dwell: Segment[] = [], motion: Segment[] = []
  let entry = 0
  const open = new Map<string, number>()
  for (const event of run.trace.events) {
    if (event.type === 'step' && event.from !== event.to) {
      dwell.push({ id: event.from, start: entry, end: event.t, reason: event.reason })
      entry = event.t
    }
    if (event.type === 'device') {
      if (event.moving) open.set(event.device, event.startedAt ?? event.t)
      else {
        const start = open.get(event.device)
        if (start !== undefined) motion.push({ id: event.device, start, end: event.t })
        open.delete(event.device)
      }
    }
  }
  for (const [id, start] of open) motion.push({ id, start, end: run.status.t })
  // Completed cycles remain known even if the event ring had to drop early detail.
  const cycleLengths = run.cycleTimes.slice(1).map((t, i) => t - run.cycleTimes[i]!)
  const cycle = stats(cycleLengths)
  const first = run.trace.dropped ? (run.trace.events[0]?.t ?? run.status.t) : 0
  const completeSteps = dwell.filter(s => s.start >= first && s.end <= (run.cycleTimes.at(-1) || run.status.t))
  const byStep = new Map<string, Segment[]>()
  for (const part of completeSteps) {
    const list = byStep.get(part.id)
    if (list) list.push(part)
    else byStep.set(part.id, [part])
  }
  const steps: StepTiming[] = []
  for (const s of seq.steps) {
    const spans = byStep.get(s.id)
    if (!spans) continue
    const durations = spans.map(span => span.end - span.start)
    const values = stats(durations)
    const worst = spans[durations.indexOf(values.max)]
    steps.push({ id: s.id, no: s.no, name: s.name, ...values, ...(worst?.reason ? { reason: worst.reason } : {}) })
  }

  // Only show selectable timelines for complete cycles with retained events. A partial run still has step statistics.
  const clamp = (segments: Segment[], start: number, end: number) => segments.filter(s => s.end > start && s.start < end)
    .map(s => ({ ...s, start: Math.max(s.start, start) - start, end: Math.min(s.end, end) - start }))
  for (const [i, end] of run.cycleTimes.slice(1).entries()) {
    const start = run.cycleTimes[i]!
    if (start >= first) cycles.push({ number: i + 1, time: end - start, steps: clamp(dwell, start, end), motion: clamp(motion, start, end) })
  }
  const names = new Map(config.devices.map(d => [d.id, d.name || deviceNames[d.kind]]))
  const bottlenecks = [...steps].sort((a, b) => b.mean - a.mean).slice(0, 3).map(s => {
    const onlyMover = (cycle: CycleTimeline, span: Segment, id: string) => {
      const related = cycle.motion.filter(m => m.end > span.start && m.start < span.end)
      return related.some(m => m.id === id) && related.every(m => m.id === id)
    }
    const devices = s.reason?.devices ?? []
    const parallel = devices.length === 1 && cycles.some(c => c.steps.some(span => span.id === s.id && onlyMover(c, span, devices[0]!)))
    return { step: String(s.no) + ' ' + s.name + (devices.length ? ' · ' + devices.map(d => names.get(d) ?? d).join('、') : ''), parallel }
  })
  return { cycle, hourly: cycle.mean ? 3_600_000 / cycle.mean : 0, steps, cycles, bottlenecks }
}

export function scenarioFor(run: RunResult, name: string, fault?: Fault, violations?: boolean, injected?: boolean): Scenario {
  const { status } = run
  const harmed = violations ?? (status.issues.some(i => isViolation(i.kind)) || run.quality?.rules.some(rule => rule.failures > 0))
  const expectAlarm = fault?.expect === 'alarm'
  const isAlarm = (status.stop === 'alarm' || status.stop === 'fault') && expectAlarm && injected !== false
  let outcome: ScenarioOutcome
  if (run.collided || status.issues.some(i => i.kind === 'collision')) outcome = 'collision'
  else if (harmed) outcome = status.issues.some(i => i.kind === 'interlock') ? 'interlock' : 'issues'
  else if (isAlarm) outcome = 'alarm'
  else if (injected === false) outcome = 'incomplete'
  else if (status.stop === 'deadlock') outcome = 'deadlock'
  else if (status.stop === 'fault') outcome = 'issues'
  else if (status.stop === 'cycles' || run.continuous && status.stop === 'duration') outcome = fault && (!run.quality || expectAlarm) ? 'unaffected' : 'passed'
  else outcome = 'incomplete'
  const passed = outcome === 'passed' || outcome === 'alarm' || outcome === 'unaffected' && !expectAlarm
  return { ...(fault ? { id: fault.id, injected: injected ?? true } : {}), name, outcome, passed, t: status.t, cycles: status.cycles, stepNo: status.stepNo, step: status.step,
    waiting: status.waiting, issues: status.issues, stop: status.stop, ...(run.quality ? { quality: run.quality } : {}),
    cycleMs: status.cycles ? run.cycleTimes.at(-1)! / status.cycles : 0 }
}

export function mergeCoverage(seq: Sequence,...cases: Coverage[]): Coverage {
  const steps = [...new Set(cases.flatMap(c => c.steps))], transitions = [...new Set(cases.flatMap(c => c.transitions))]
  const stepSet = new Set(steps), transitionSet = new Set(transitions)
  return { steps, transitions, missedSteps: seq.steps.map(s => s.id).filter(id => !stepSet.has(id)),
    missedTransitions: seq.transitions.map(t => t.id).filter(id => !transitionSet.has(id)) }
}

export function createReport(config: VSim, seq: Sequence, run: RunResult, fault?: Fault, previous?: DebugReport): DebugReport {
  const scenario = scenarioFor(run, fault?.name ?? '正常', fault, undefined, fault ? run.status.t >= (fault.from ?? 0) : undefined)
  return {
    name: config.name, sequenceName: seq.name, sequenceId: config.sequenceId, scanMs: config.scanMs, seed: config.seed,
    ...(config.updatedAt ? { configUpdatedAt: config.updatedAt } : {}),
    ...('updated_at' in seq && typeof seq.updated_at === 'string' ? { sequenceUpdatedAt: seq.updated_at } : {}),
    baseline: fault ? previous?.baseline ?? null : scenario,
    timing: fault ? previous?.timing ?? null : timingFor(config, seq, run),
    scenarios: fault ? [...(previous?.scenarios ?? []).filter(s => s.id !== fault.id), scenario] : previous?.scenarios ?? [],
    coverage: mergeCoverage(seq, ...(previous ? [previous.coverage] : []), run.coverage),
    stepLabels: Object.fromEntries(seq.steps.map(s => [s.id, (s.no + ' ' + s.name).trim()])),
    transitionLabels: Object.fromEntries(seq.transitions.map(t => [t.id, t.from + ' → ' + t.to + ' · ' + (t.condition || 'TRUE')])),
    devices: config.devices, traceDropped: run.trace.dropped + (fault ? previous?.traceDropped ?? 0 : 0),
  }
}

/** The same scan and stopping rules as an interactive run, reset for each saved fault. */
export function scanFaults(config: VSim, seq: Sequence, options: Omit<RunOptions, 'fault'> = {}, progress?: (done: number, total: number) => void): DebugReport {
  const normal = simulate(config, seq, options)
  const report = createReport(config, seq, normal)
  const coverages = [normal.coverage]
  const total = config.faults.length + 1
  progress?.(1, total)
  for (const fault of config.faults) {
    const simulation = new Simulation(config, seq, { ...options, fault })
    try {while (!simulation.stopped) simulation.tick()}
    finally {simulation.dispose()}
    const result = simulation.result()
    report.scenarios.push(scenarioFor(result, fault.name, fault, simulation.violations, simulation.injected))
    report.traceDropped += result.trace.dropped
    coverages.push(result.coverage)
    progress?.(report.scenarios.length + 1, total)
  }
  report.coverage = mergeCoverage(seq, ...coverages)
  return report
}
