import { normalize } from '../plc/sequence/engine.ts'
import { compileVSim, emptyVSim } from '../plc/vsim/kernel/config.ts'
import { Machines } from '../plc/vsim/kernel/devices.ts'
import { keyOf, type Cylinder } from '../plc/vsim/kernel/model.ts'

export type SignalQuality = 'good' | 'bad' | 'stale'
export type ReplayQuality = SignalQuality | 'missing' | 'invalid'

export interface SignalFrame {
  seq: number
  timeMs: number
  values: Readonly<Partial<Record<string, { q: SignalQuality; value: boolean | number | null }>>>
}

export interface CylinderReplayOptions {
  strokeMm?: number
  extendMs?: number
  retractMs?: number
  sensorBand?: number
}

type Signal<T> = { q: 'good'; value: T } | { q: Exclude<ReplayQuality, 'good'>; value: null }
type TimelineIssue = 'sequence-gap' | 'time-gap' | 'invalid-order' | 'invalid-clock'
type Gap = { seq: number; timeMs: number } & (
  | { channel: 'timeline'; reason: TimelineIssue; previousSeq: number | null; previousTimeMs: number | null }
  | { channel: 'FeedBox' | 'WeightKg' | 'OffsetMM'; reason: Exclude<ReplayQuality, 'good'> }
)

interface PreparedFrame {
  seq: number
  timeMs: number
  deltaMs: number
  timeIssue: TimelineIssue | null
  feed: Signal<boolean>
  weight: Signal<number>
  offset: Signal<number>
  sourceHome: boolean | null
  sourceAtEnd: boolean | null
}

interface MotionSample { positionMm: number | null; home: boolean | null; atEnd: boolean | null }

const idle = () => undefined
const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const booleanValue = (value: unknown): value is boolean => typeof value === 'boolean'

function readSignal<T>(frame: SignalFrame, key: string, type: (value: unknown) => value is T): Signal<T> {
  const sample = frame.values[key]
  if (sample === undefined) return { q: 'missing', value: null }
  if (sample?.q === 'bad' || sample?.q === 'stale') return { q: sample.q, value: null }
  if (sample?.q === 'good' && type(sample.value)) return { q: 'good', value: sample.value }
  return { q: 'invalid', value: null }
}

function prepare(frames: readonly SignalFrame[], periodMs: number) {
  const gaps: Gap[] = []
  const offsetIncluded = frames.some(frame => Object.hasOwn(frame.values, 'OffsetMM'))
  let previous: SignalFrame | undefined
  const prepared = frames.map((frame): PreparedFrame => {
    const { seq, timeMs } = frame
    const deltaMs = previous ? timeMs - previous.timeMs : 0
    let timeIssue: TimelineIssue | null = null
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(timeMs) || timeMs < 0) timeIssue = 'invalid-clock'
    else if (previous && (seq <= previous.seq || deltaMs <= 0)) timeIssue = 'invalid-order'
    else if (previous && seq !== previous.seq + 1) timeIssue = 'sequence-gap'
    // A substantial gap in the sample clock can exist even when the sequence is consecutive.
    else if (deltaMs > periodMs * 1.5) timeIssue = 'time-gap'

    if (timeIssue) gaps.push({ seq, timeMs, channel: 'timeline', reason: timeIssue,
      previousSeq: previous?.seq ?? null, previousTimeMs: previous?.timeMs ?? null })
    if (timeIssue === 'invalid-clock' || timeIssue === 'invalid-order') {
      const invalid = { q: 'invalid', value: null } as const
      return { seq, timeMs, deltaMs: 0, timeIssue, feed: invalid, weight: invalid, offset: invalid,
        sourceHome: null, sourceAtEnd: null }
    }

    previous = frame
    const feed = readSignal(frame, 'FeedBox', booleanValue)
    const weight = readSignal(frame, 'WeightKg', finiteNumber)
    const offset = readSignal(frame, 'OffsetMM', finiteNumber)
    if (feed.q !== 'good') gaps.push({ seq, timeMs, channel: 'FeedBox', reason: feed.q })
    if (weight.q !== 'good') gaps.push({ seq, timeMs, channel: 'WeightKg', reason: weight.q })
    if (offsetIncluded && offset.q !== 'good') gaps.push({ seq, timeMs, channel: 'OffsetMM', reason: offset.q })
    return { seq, timeMs, deltaMs, timeIssue, feed, weight, offset,
      sourceHome: readSignal(frame, 'Home', booleanValue).value, sourceAtEnd: readSignal(frame, 'AtEnd', booleanValue).value }
  })
  return { prepared, gaps, offsetIncluded }
}

function replayCylinder(frames: readonly PreparedFrame[], options: CylinderReplayOptions) {
  const { strokeMm = 505, extendMs = 400, retractMs = 400, sensorBand = 0 } = options
  const cylinder: Cylinder = { id: 'Transfer', name: 'LinkScope replay cylinder', kind: 'cylinder',
    extend: 'FeedBox', extended: 'AtEnd', retracted: 'Home',
    params: { solenoid: 'single', stroke: strokeMm, tExtend: extendMs, tRetract: retractMs, sensorBand } }
  const config = { ...emptyVSim('000000000000', 'LinkScope replay'), devices: [cylinder] }
  const sequence = normalize({ name: 'LinkScope replay', initial: 'observe',
    variables: [{ name: 'FeedBox', type: 'Bool', dir: 'output' }, { name: 'Home', type: 'Bool', dir: 'input' },
      { name: 'AtEnd', type: 'Bool', dir: 'input' }],
    steps: [{ id: 'observe', no: 1 }], transitions: [{ id: 'loop', from: 'observe', to: 'observe', condition: 'TRUE' }] })
  const checks = compileVSim(config, sequence)
  if (checks.errors) throw new RangeError(checks.issues.find(row => row.level === 'error')?.text ?? 'Invalid replay cylinder')

  const machines = new Machines(config.devices, config.seed, checks)
  const state = machines.state(cylinder.id)
  if (state?.kind !== 'cylinder') throw new Error('Replay cylinder is unavailable')
  const startMs = frames[0]?.timeMs ?? 0
  let previousCommand: boolean | null = null
  let pausedAtSeq: number | null = null
  const samples = frames.map((frame): MotionSample => {
    // A lost command or interval makes later positions unknown within this run.
    if (pausedAtSeq !== null || frame.timeIssue || frame.feed.q !== 'good') {
      pausedAtSeq ??= frame.seq
      return { positionMm: null, home: null, atEnd: null }
    }
    const elapsed = frame.timeMs - startMs
    if (previousCommand !== null) {
      machines.advance({ [keyOf(cylinder.extend)]: previousCommand }, elapsed, frame.deltaMs, undefined, idle, idle)
    }
    const feedback = { home: false, atend: false }
    machines.inputs(feedback, elapsed, 0)
    previousCommand = frame.feed.value
    return { positionMm: state.pos * strokeMm, home: feedback.home, atEnd: feedback.atend }
  })
  return { samples, pausedAtSeq }
}

function qualityCounts(frames: readonly PreparedFrame[], field: 'weight' | 'offset') {
  const counts: Record<ReplayQuality, number> = { good: 0, bad: 0, stale: 0, missing: 0, invalid: 0 }
  for (const frame of frames) counts[frame[field].q]++
  return counts
}

function analyzeWeighing(frames: readonly PreparedFrame[], offsetIncluded: boolean) {
  const weights = qualityCounts(frames, 'weight')
  const offsets = qualityCounts(offsetIncluded ? frames : [], 'offset')
  let meanKg = 0
  let peakKg: number | null = null
  let count = 0
  let previous: number | null = null
  let lastRise: PreparedFrame | undefined
  let crossesGap = false
  const periodIntervals: { fromSeq: number; toSeq: number; periodMs: number; crossesGap: boolean }[] = []

  for (const frame of frames) {
    const value = frame.weight.value
    if (frame.timeIssue || value === null) crossesGap = true
    if (value !== null) {
      count++
      // Weights are finite. Weighting each term before adding avoids overflow even for extreme inputs.
      meanKg = meanKg * ((count - 1) / count) + value / count
      peakKg = peakKg === null ? value : Math.max(peakKg, value)
      if (!frame.timeIssue && previous !== null && previous <= 0 && value > 0) {
        if (lastRise) periodIntervals.push({ fromSeq: lastRise.seq, toSeq: frame.seq,
          periodMs: frame.timeMs - lastRise.timeMs, crossesGap })
        lastRise = frame
        crossesGap = false
      }
    }
    previous = value
  }

  const periodsMs = periodIntervals.map(item => item.periodMs)
  return {
    validSamples: weights.good, badSamples: weights.bad, staleSamples: weights.stale,
    missingSamples: weights.missing, invalidSamples: weights.invalid, meanKg: count ? meanKg : null, peakKg,
    offsetIncluded, offsetValidSamples: offsets.good, offsetBadSamples: offsets.bad,
    offsetStaleSamples: offsets.stale, offsetMissingSamples: offsets.missing, offsetInvalidSamples: offsets.invalid,
    periodsMs, meanPeriodMs: periodsMs.length ? periodsMs.reduce((sum, value) => sum + value, 0) / periodsMs.length : null,
    periodIntervals,
  }
}

/** Replay one already captured batch. The virtual motion and measurement analysis share only the input frames. */
export function replayWeigh(frames: readonly SignalFrame[], periodMs: number, options: CylinderReplayOptions = {}) {
  if (!Number.isSafeInteger(periodMs) || periodMs <= 0) throw new RangeError('Sample period must be a positive integer in milliseconds')
  const { prepared, gaps, offsetIncluded } = prepare(frames, periodMs)
  const motion = replayCylinder(prepared, options)
  const analysis = analyzeWeighing(prepared, offsetIncluded)
  const samples = prepared.map((frame, index) => ({ seq: frame.seq, timeMs: frame.timeMs,
    feedBox: frame.feed.value, feedQuality: frame.feed.q, sourceHome: frame.sourceHome, sourceAtEnd: frame.sourceAtEnd,
    ...motion.samples[index]!, weightKg: frame.weight.value, weightQuality: frame.weight.q,
    offsetMm: frame.offset.value, offsetQuality: frame.offset.q }))
  return { samples, metrics: { ...analysis, frameCount: samples.length, motionPausedAtSeq: motion.pausedAtSeq, gaps } }
}
