import { describe, expect, it } from 'vitest'
import { replayWeigh, type SignalFrame } from '../src/linkscope/replay.ts'

const epoch = 1797120000000
const good = (value: boolean | number) => ({ q: 'good' as const, value })
const bad = { q: 'bad', value: null } as const
const stale = { q: 'stale', value: null } as const

function frame(seq: number, elapsedMs: number, feed: boolean, weight: number, options: SignalFrame['values'] = {}): SignalFrame {
  return { seq, timeMs: epoch + elapsedMs, values: {
    FeedBox: good(feed), WeightKg: good(weight), Home: good(false), AtEnd: good(false), ...options,
  } }
}

describe('LinkScope read-only capture consumers', () => {
  it('drives two independent machine strokes while measuring weight and clock intervals', () => {
    const frames = [
      frame(1, 0, true, 0, { OffsetMM: good(-1) }),
      frame(2, 20, true, 0, { OffsetMM: good(-1) }),
      frame(3, 44, true, 2.4, { OffsetMM: good(0) }),
      frame(4, 62, false, 0, { WeightKg: bad, OffsetMM: good(0) }),
      frame(5, 82, false, 2.6, { OffsetMM: stale }),
      frame(6, 102, true, 0, { OffsetMM: good(-1) }),
      frame(7, 123, true, 2.9, { OffsetMM: good(0) }),
      frame(8, 142, true, 2.5, { OffsetMM: good(0) }),
      frame(9, 162, false, 0, { OffsetMM: good(-1) }),
      frame(10, 182, false, 0, { OffsetMM: good(-1) }),
      frame(11, 202, false, 0, { OffsetMM: good(-1) }),
    ]
    const before = structuredClone(frames)
    const result = replayWeigh(frames, 20, { strokeMm: 120, extendMs: 60, retractMs: 40 })
    const { samples, metrics } = result
    const positions = [0, 40, 88, 120, 60, 0, 42, 80, 120, 60, 0]
    for (const [index, position] of positions.entries()) expect(samples[index]!.positionMm).toBeCloseTo(position)
    expect(samples[0]).toMatchObject({ timeMs: epoch, home: true, sourceHome: false, atEnd: false })
    expect(samples[3]).toMatchObject({ feedBox: false, atEnd: true, sourceAtEnd: false, weightKg: null, weightQuality: 'bad' })
    expect(samples[4]).toMatchObject({ home: false, atEnd: false, offsetMm: null, offsetQuality: 'stale' })
    expect(samples[5]).toMatchObject({ home: true, atEnd: false })
    expect(samples[8]).toMatchObject({ home: false, atEnd: true })
    expect(samples[10]).toMatchObject({ home: true, atEnd: false })
    expect(metrics).toMatchObject({ frameCount: 11, motionPausedAtSeq: null, validSamples: 10, badSamples: 1,
      offsetValidSamples: 10, offsetBadSamples: 0, offsetStaleSamples: 1, peakKg: 2.9, periodsMs: [79], meanPeriodMs: 79,
      periodIntervals: [{ fromSeq: 3, toSeq: 7, periodMs: 79, crossesGap: true }] })
    expect(metrics.meanKg).toBeCloseTo(1.04)
    expect(metrics.gaps).toEqual([
      { seq: 4, timeMs: epoch + 62, channel: 'WeightKg', reason: 'bad' },
      { seq: 5, timeMs: epoch + 82, channel: 'OffsetMM', reason: 'stale' },
    ])
    expect(frames).toEqual(before)
  })

  it('leaves motion unknown after a bad command without discarding independent good weights', () => {
    const frames = [frame(1, 0, true, 0), frame(2, 20, true, 2), frame(3, 40, true, 2, { FeedBox: stale }),
      frame(4, 60, false, 0), frame(5, 80, true, 3), frame(6, 100, false, 0)]
    const result = replayWeigh(frames, 20, { strokeMm: 100, extendMs: 40, retractMs: 40 })
    expect(result.samples.map(sample => sample.positionMm)).toEqual([0, 50, null, null, null, null])
    expect(result.samples[2]).toMatchObject({ feedBox: null, feedQuality: 'stale', home: null, atEnd: null, weightKg: 2 })
    expect(result.samples[4]).toMatchObject({ feedBox: true, feedQuality: 'good', home: null, atEnd: null, weightKg: 3 })
    expect(result.metrics).toMatchObject({ motionPausedAtSeq: 3, validSamples: 6, offsetIncluded: false,
      offsetMissingSamples: 0, peakKg: 3, periodsMs: [60], periodIntervals: [{ fromSeq: 2, toSeq: 5, crossesGap: false }] })
    expect(result.metrics.gaps).toEqual([{ seq: 3, timeMs: epoch + 40, channel: 'FeedBox', reason: 'stale' }])
  })

  it('reports sequence gaps, clock gaps and duplicate frames without advancing through them', () => {
    const frames = [frame(1, 0, true, 0), frame(2, 20, true, 2), frame(4, 40, true, 1),
      frame(5, 81, true, 0), frame(5, 101, true, 9000), frame(6, 102, true, 2.8)]
    const { samples, metrics } = replayWeigh(frames, 20)
    expect(samples[1]!.positionMm).toBeCloseTo(25.25)
    expect(samples.slice(2).every(row => row.positionMm === null)).toBe(true)
    expect(samples[4]).toMatchObject({ weightKg: null, weightQuality: 'invalid' })
    expect(metrics.gaps).toEqual([
      { seq: 4, timeMs: epoch + 40, channel: 'timeline', reason: 'sequence-gap', previousSeq: 2, previousTimeMs: epoch + 20 },
      { seq: 5, timeMs: epoch + 81, channel: 'timeline', reason: 'time-gap', previousSeq: 4, previousTimeMs: epoch + 40 },
      { seq: 5, timeMs: epoch + 101, channel: 'timeline', reason: 'invalid-order', previousSeq: 5, previousTimeMs: epoch + 81 },
    ])
    expect(metrics).toMatchObject({ motionPausedAtSeq: 4, validSamples: 5, invalidSamples: 1,
      peakKg: 2.8, periodsMs: [], meanPeriodMs: null })
  })

  it('does not coerce missing, non-finite or wrong-type fields, and counts bad and stale offsets', () => {
    const frames = [frame(1, 0, true, 0, { FeedBox: good(1), WeightKg: good(Infinity), OffsetMM: bad }),
      frame(2, 20, true, 4, { WeightKg: stale, OffsetMM: stale }),
      { seq: 3, timeMs: epoch + 40, values: { FeedBox: good(false) } }]
    const { samples, metrics } = replayWeigh(frames, 20)
    expect(samples.map(row => row.weightKg)).toEqual([null, null, null])
    expect(samples.map(row => row.weightQuality)).toEqual(['invalid', 'stale', 'missing'])
    expect(samples[0]).toMatchObject({ feedBox: null, feedQuality: 'invalid', offsetQuality: 'bad' })
    expect(metrics).toMatchObject({ validSamples: 0, invalidSamples: 1, staleSamples: 1, missingSamples: 1,
      meanKg: null, peakKg: null, offsetIncluded: true, offsetBadSamples: 1, offsetStaleSamples: 1, offsetMissingSamples: 1 })
    expect(metrics.gaps).toHaveLength(7)
  })

  it('returns no inferred samples for an empty capture and rejects invalid timing or cylinder parameters', () => {
    expect(replayWeigh([], 20)).toMatchObject({ samples: [], metrics: { frameCount: 0, validSamples: 0,
      meanKg: null, peakKg: null, meanPeriodMs: null, motionPausedAtSeq: null, gaps: [] } })
    expect(() => replayWeigh([], 0)).toThrow(RangeError)
    expect(() => replayWeigh([frame(1, 0, true, 0)], 20, { extendMs: 0 })).toThrow(RangeError)
  })
})
