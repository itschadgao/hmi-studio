import { expiryMs, type Frame, type Signal } from './source.ts'

type Mode = 'scope' | 'pid' | 'motion'
type Metric = { label: string; value: number | null; unit: string; hint?: string }
type Sample<T = number | boolean> = { timeMs: number; value: T; frameGroup: number; signalGroup: number }
type Series = { signal: Signal; samples: Sample[] }
type FrameRow = { frame: Frame; group: number }
type Pair = { left: Sample<number>; right: Sample<number>; leftIndex: number; rightIndex: number; error: number }

const unitAliases = new Map([['deg', '°'], ['℃', '°C'], ['℉', '°F'], ['％', '%'], ['μm', 'µm']])
const unitOf = (raw: string) => raw.trim().replace(/\s+/g, '').split('/').map(unit => unitAliases.get(unit) ?? unit).join('/')
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0
const numeric = (series: Series | undefined) => series?.samples.filter((p): p is Sample<number> => typeof p.value === 'number') ?? []
const between = (a: Sample, b: Sample, maxMs: number) => a.frameGroup === b.frameGroup && a.signalGroup === b.signalGroup
  && b.timeMs > a.timeMs && b.timeMs - a.timeMs <= maxMs

function orderedFrames(frames: readonly Frame[], periodMs: number, warnings: string[]) {
  const rows: FrameRow[] = []
  let previous: Frame | undefined, group = 0, missing = 0, invalid = 0, clockGaps = 0
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame.seq) || frame.seq < 1 || !timestamp(frame.timeMs)
        || previous && (frame.seq <= previous.seq || frame.timeMs <= previous.timeMs)) {
      invalid++
      group++
      continue
    }
    if (previous) {
      const holes = frame.seq - previous.seq - 1
      const clockGap = frame.timeMs - previous.timeMs > periodMs * 3
      missing += holes
      if (clockGap) clockGaps++
      if (holes || clockGap) group++
    }
    rows.push({ frame, group })
    previous = frame
  }
  if (missing) warnings.push(`发现 ${missing} 个缺失帧，持续量按连续区间计算。`)
  if (invalid) warnings.push(`已跳过 ${invalid} 个重复、回退或时间无效的帧。`)
  if (clockGaps) warnings.push(`发现 ${clockGaps} 处帧时间间隔超过 3 倍标称周期，持续量按连续区间计算。`)
  return rows
}

function collect(rows: readonly FrameRow[], signal: Signal, label: string, maxMs: number, warnings: string[]): Series {
  const samples: Sample[] = []
  const counts = { missing: 0, bad: 0, stale: 0, invalid: 0, duplicate: 0, conflict: 0, gap: 0 }
  let latest: Sample | undefined, poisoned = false, segment = 0
  for (const { frame, group } of rows) {
    const point = Object.hasOwn(frame.values, signal.key) ? frame.values[signal.key] : undefined
    const value = point?.value
    const validType = signal.type === 'bool' ? typeof value === 'boolean'
      : typeof value === 'number' && (signal.type === 'int' ? Number.isSafeInteger(value) : Number.isFinite(value))
    if (!point) counts.missing++
    else if (point.q === 'bad') counts.bad++
    else if (point.q === 'stale' || timestamp(point.timeMs) && frame.timeMs - point.timeMs > maxMs) counts.stale++
    else if (point.q !== 'good' || !validType || !timestamp(point.timeMs) || point.timeMs > frame.timeMs
        || latest && point.timeMs < latest.timeMs) counts.invalid++
    else {
      if (latest?.timeMs === point.timeMs) {
        if (poisoned || latest.value === value) counts.duplicate++
        else {
          counts.conflict++
          samples.pop()
          poisoned = true
          segment++
        }
        continue
      }
      if (latest && point.timeMs - latest.timeMs > maxMs) {
        counts.gap++
        segment++
      }
      const accepted = { timeMs: point.timeMs, value: value as number | boolean, frameGroup: group, signalGroup: segment }
      samples.push(accepted)
      latest = accepted
      poisoned = false
      continue
    }
    segment++
  }
  const notices = [
    [counts.missing, '个缺失点'], [counts.bad, '个坏值'], [counts.stale, '个过期值'], [counts.invalid, '个无效或回退点'],
    [counts.duplicate, '个重复快照（同一采样只计一次）'], [counts.conflict, '个同时间冲突点'], [counts.gap, '处点采样间隔过长'],
  ].flatMap(([count, text]) => count ? [`${count} ${text}`] : [])
  if (notices.length) warnings.push(`${label} · ${signal.name || signal.key}：${notices.join('，')}。`)
  return { signal, samples }
}

function numericStats(samples: readonly Sample<number>[]) {
  let min: number | null = null, max: number | null = null, mean = 0
  for (const [index, { value }] of samples.entries()) {
    min = min === null ? value : Math.min(min, value)
    max = max === null ? value : Math.max(max, value)
    const count = index + 1
    mean = index === 0 ? value : mean + (value / count - mean / count)
  }
  return { min, max, mean: samples.length ? mean : null }
}

function adjacent<T extends number | boolean>(samples: readonly Sample<T>[], maxMs: number) {
  const spans: { first: Sample<T>; last: Sample<T>; seconds: number }[] = []
  for (let i = 1; i < samples.length; i++) {
    const first = samples[i - 1]!, last = samples[i]!
    if (between(first, last, maxMs)) spans.push({ first, last, seconds: (last.timeMs - first.timeMs) / 1000 })
  }
  return spans
}

function align(left: Series, right: Series, label: string, warnings: string[]) {
  const unit = unitOf(left.signal.unit)
  if (left.signal.key === right.signal.key) {
    warnings.push(`${label}的两路映射重复，请分别选择信号。`)
    return null
  }
  if (!unit || unit !== unitOf(right.signal.unit)) {
    warnings.push(`${label}需要一致的已知单位，当前为 ${left.signal.unit || '未注明'} 与 ${right.signal.unit || '未注明'}。`)
    return null
  }
  const a = numeric(left), b = numeric(right)
  const rightAt = new Map(b.map((point, index) => [point.timeMs, { point, index }]))
  const pairs: Pair[] = []
  let overflow = false
  for (const [index, point] of a.entries()) {
    const match = rightAt.get(point.timeMs)
    if (!match || match.point.frameGroup !== point.frameGroup) continue
    const error = point.value - match.point.value
    if (Number.isFinite(error)) pairs.push({ left: point, right: match.point, leftIndex: index, rightIndex: match.index, error })
    else overflow = true
  }
  if (overflow) warnings.push(`${label}中有数值超出可表示范围。`)
  if (pairs.length < a.length || pairs.length < b.length) {
    warnings.push(`${label}有不同步或不可配对的样本，只比较原始采样时间相同且所在帧连续段相同的点。`)
  }
  return { unit, pairs }
}

function errorStats(pairs: readonly Pair[], maxMs: number) {
  let peak: number | null = null, iae = 0, coverage = 0
  for (const [index, pair] of pairs.entries()) {
    const error = Math.abs(pair.error)
    peak = peak === null ? error : Math.max(peak, error)
    const previous = pairs[index - 1]
    if (!previous || pair.leftIndex !== previous.leftIndex + 1 || pair.rightIndex !== previous.rightIndex + 1
        || !between(previous.left, pair.left, maxMs) || !between(previous.right, pair.right, maxMs)) continue
    const seconds = (pair.left.timeMs - previous.left.timeMs) / 1000
    iae += Math.abs(previous.error) * seconds
    coverage += seconds
  }
  return { peak, iae: coverage ? iae : null, coverage, meanAbs: coverage ? iae / coverage : null }
}

const linearUnits = new Set(['µm', 'mm', 'cm', 'm', 'km', 'in', 'ft'])
const rotaryUnits = new Set(['°', 'rad', 'rev'])

function compatibleSpeed(position: string, speed: string) {
  if (speed === 'rpm') return rotaryUnits.has(position)
  const direction = /^(.+)\/(?:ms|s|min|h)$/.exec(speed)?.[1]
  if (!position || !direction) return false
  return position === direction || linearUnits.has(position) && linearUnits.has(direction)
    || rotaryUnits.has(position) && rotaryUnits.has(direction)
}

function valueAt(series: Series | undefined) {
  const value = series?.samples.at(-1)?.value
  return typeof value === 'number' ? value : null
}

export function analyzeSignals(frames: readonly Frame[], signals: readonly Signal[], periodMs: number,
  mode: Mode, mappings: Record<string, string>): { metrics: Metric[]; warnings: string[] } {
  const metrics: Metric[] = [], warnings: string[] = []
  if (!Number.isSafeInteger(periodMs) || periodMs < 1 || periodMs > 60000) {
    return { metrics, warnings: ['数据源的标称采样周期无效。'] }
  }
  if (!frames.length) warnings.push('暂无可用于分析的采样帧。')
  const rows = orderedFrames(frames, periodMs, warnings)
  const maxMs = expiryMs(periodMs)
  const catalog = new Map(signals.map(signal => [signal.key, signal]))
  let overflow = false
  function put(label: string, value: number | null, unit = '', hint?: string) {
    if (value !== null && !Number.isFinite(value)) { overflow = true; value = null }
    metrics.push({ label, value, unit, ...(hint ? { hint } : {}) })
  }
  function pick(channel: string, label: string, required = false): Series | undefined {
    const key = Object.hasOwn(mappings, channel) ? mappings[channel] : ''
    if (!key) {
      if (required) warnings.push(`请映射${label}。`)
      return undefined
    }
    const signal = catalog.get(key)
    if (!signal) warnings.push(`${label}映射的信号已不在当前目录中。`)
    else if (mode !== 'scope' && signal.type === 'bool') warnings.push(`${label}需要数值信号。`)
    else return collect(rows, signal, label, maxMs, warnings)
    return undefined
  }

  if (mode === 'scope') {
    for (const channel of ['a', 'b', 'c', 'd']) {
      const label = channel.toUpperCase()
      const series = pick(channel, `通道 ${label}`)
      if (!series) continue
      put(`${label} 有效样本`, series.samples.length, '点')
      if (series.signal.type === 'bool') {
        const spans = adjacent(series.samples, maxMs)
        const duration = spans.reduce((sum, span) => sum + span.seconds, 0)
        const on = spans.reduce((sum, span) => sum + (span.first.value === true ? span.seconds : 0), 0)
        put(`${label} 开关次数`, spans.length ? spans.filter(span => span.first.value !== span.last.value).length : null, '次',
          '仅统计相邻有效采样间观察到的状态改变。')
        put(`${label} 占空比`, duration ? 100 * on / duration : null, '%', '按相邻有效采样的实际时间计算，缺口不计。')
        put(`${label} 有效区间`, duration, 's')
      } else {
        const { min, max, mean } = numericStats(numeric(series))
        put(`${label} 最小值`, min, series.signal.unit)
        put(`${label} 最大值`, max, series.signal.unit)
        put(`${label} 峰峰值`, min !== null && max !== null ? max - min : null, series.signal.unit)
        put(`${label} 样本均值`, mean, series.signal.unit, '每个不同的来源采样只计一次。')
      }
    }
    if (!metrics.length && !['a', 'b', 'c', 'd'].some(key => mappings[key])) warnings.push('请选择至少一路测量信号。')
  } else {
    const pid = mode === 'pid'
    const leftLabel = pid ? '设定值' : '目标位置', rightLabel = pid ? '过程值' : '实际位置'
    const left = pick(pid ? 'sp' : 'target', leftLabel, true)
    const right = pick(pid ? 'pv' : 'position', rightLabel, true)
    const auxiliary = pick(pid ? 'out' : 'speed', pid ? '输出' : '速度')
    put(`末次有效${leftLabel}`, valueAt(left), left?.signal.unit)
    put(`末次有效${rightLabel}`, valueAt(right), right?.signal.unit)
    const aligned = left && right ? align(left, right, pid ? 'PID 偏差' : '跟随误差', warnings) : null
    const pairs = aligned?.pairs ?? []
    const stats = errorStats(pairs, maxMs)
    const units = aligned?.unit ?? ''
    put('同步样本', pairs.length, '点')
    put(pid ? '末次同步偏差' : '末次跟随误差', pairs.at(-1)?.error ?? null, units, '设定或目标减去同一采样时刻的反馈。')
    put(pid ? '最大绝对偏差' : '跟随误差峰值', stats.peak, units)
    put(pid ? '时间加权绝对偏差' : '时间加权绝对跟随误差', stats.meanAbs, units)
    put('同步覆盖时间', stats.coverage, 's', '仅统计相邻的完整同步区间。')
    if (aligned && !stats.coverage) warnings.push('没有连续的同步样本区间，无法计算时间加权指标。')
    if (pid) {
      put('绝对误差积分（IAE）', stats.iae, units ? `${units}·s` : '', '左矩形积分，仅累计相邻且两路都有效的区间。')
      if (auxiliary) {
        const { min, max } = numericStats(numeric(auxiliary))
        put('输出最小值', min, auxiliary.signal.unit)
        put('输出最大值', max, auxiliary.signal.unit)
      }
    } else {
      const positions = numeric(right)
      const { min, max } = numericStats(positions)
      const positionUnit = right?.signal.unit ?? ''
      const spans = adjacent(positions, maxMs)
      const distance = spans.reduce((sum, span) => sum + Math.abs(span.last.value - span.first.value), 0)
      put('观测位置范围', min !== null && max !== null ? max - min : null, positionUnit)
      put('累计行程（有效区间）', spans.length ? distance : null, positionUnit, '合计相邻有效位置的变化绝对值。')
      if (auxiliary && !compatibleSpeed(unitOf(positionUnit), unitOf(auxiliary.signal.unit))) {
        warnings.push(`速度单位 ${auxiliary.signal.unit || '未注明'} 与位置单位 ${positionUnit || '未注明'} 无法核对为同类。`)
        put('实测速度峰值', null, auxiliary.signal.unit)
      } else if (auxiliary) {
        const { min, max } = numericStats(numeric(auxiliary))
        put('实测速度峰值', min !== null && max !== null ? Math.max(Math.abs(min), Math.abs(max)) : null, auxiliary.signal.unit)
      } else if (!mappings.speed) {
        const peak = spans.reduce((best, span) => Math.max(best, Math.abs(span.last.value - span.first.value) / span.seconds), 0)
        put('差分估算速度峰值', spans.length && positionUnit ? peak : null, positionUnit ? `${positionUnit}/s` : '',
          '相邻有效位置差除以原始采样时间差，保留位置单位。')
        if (right && !positionUnit) warnings.push('位置单位未注明，无法报告差分速度。')
      }
    }
  }
  if (overflow) warnings.push('部分统计结果超出数值范围，已留空。')
  return { metrics, warnings }
}
