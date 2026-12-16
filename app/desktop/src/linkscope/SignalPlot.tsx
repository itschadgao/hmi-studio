import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import type { Frame, Reading, Signal } from './source.ts'
import styles from './SignalPlot.module.css'

type Span = readonly [number, number]
type Channel = { signal: Signal; color: number }
type Track = { id: string; unit: string; digital: boolean; channels: Channel[] }
type Scale = { min: number; max: number; magnitude: number }
const maxVisibleSignals = 4
const time = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
})
const qualityLabels = { good: '有效', bad: '坏值', stale: '过期', missing: '无样本' }
const precision = (value: number) => {
  const magnitude = Math.abs(value)
  return magnitude && (magnitude >= 1e5 || magnitude < 1e-3) ? value.toExponential(3) : String(Number(value.toPrecision(6)))
}
const valueOf = (reading: Reading | undefined, signal: Signal): number | undefined => {
  if (reading?.q !== 'good') return
  const value = reading.value
  if (signal.type === 'bool') return typeof value === 'boolean' ? Number(value) : undefined
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function tracksFor(signals: readonly Signal[]): Track[] {
  const tracks = new Map<string, Track>()
  signals.slice(0, maxVisibleSignals).forEach((signal, color) => {
    const digital = signal.type === 'bool'
    const unit = signal.unit.trim()
    const id = digital ? 'bool' : unit ? 'unit:' + unit : 'point:' + signal.key
    const track = tracks.get(id) ?? { id, unit, digital, channels: [] }
    track.channels.push({ signal, color })
    tracks.set(id, track)
  })
  return [...tracks.values()]
}

function getScale(frames: readonly Frame[], track: Track): Scale {
  if (track.digital) return { min: 0, max: 1, magnitude: 1 }
  let min = Infinity, max = -Infinity
  for (const frame of frames) for (const { signal } of track.channels) {
    const value = valueOf(frame.values[signal.key], signal)
    if (value !== undefined) { min = Math.min(min, value); max = Math.max(max, value) }
  }
  return min <= max ? { min, max, magnitude: Math.max(1, Math.abs(min), Math.abs(max)) } : { min: 0, max: 1, magnitude: 0 }
}

function lowerBound(frames: readonly Frame[], ms: number): number {
  let left = 0, right = frames.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (frames[middle]!.timeMs < ms) left = middle + 1
    else right = middle
  }
  return left
}

function nearest(frames: readonly Frame[], ms: number): number {
  const next = lowerBound(frames, ms)
  const before = frames[next - 1], after = frames[next]
  if (!before) return 0
  if (!after || ms - before.timeMs <= after.timeMs - ms) return next - 1
  return next
}

function frameGap(previous: Frame, next: Frame, periodMs: number): boolean {
  const interval = next.timeMs - previous.timeMs
  return next.seq !== previous.seq + 1 || interval <= 0 || interval > periodMs * 3
}

function signalPath(frames: readonly Frame[], signal: Signal, gaps: ReadonlySet<number>,
  x: (ms: number) => number, y: (value: number) => number): string {
  let active = false
  let path = ''
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]!
    const value = valueOf(frame.values[signal.key], signal)
    if (value === undefined) { active = false; continue }
    const pointX = x(frame.timeMs).toFixed(2), pointY = y(value).toFixed(2)
    if (!active || gaps.has(index)) path += `M${pointX},${pointY}h.001`
    else path += signal.type === 'bool' ? `H${pointX}V${pointY}` : `L${pointX},${pointY}`
    active = true
  }
  return path
}

export default function SignalPlot({ frames, signals, periodMs }: {
  frames: readonly Frame[]; signals: readonly Signal[]; periodMs: number
}) {
  const [span, setSpan] = useState<Span>()
  const [cursor, moveCursor] = useState<number>()
  const [width, setWidth] = useState(760)
  const plot = useRef<SVGSVGElement>(null)
  const instructions = useId()
  const tracks = useMemo(() => tracksFor(signals), [signals])
  const visibleChannels = useMemo(() => tracks.flatMap(track => track.channels).sort((a, b) => a.color - b.color), [tracks])
  const fullEnd = frames.length - 1
  const requestedFirst = span ? lowerBound(frames, span[0]) : 0
  const requestedLast = span ? lowerBound(frames, span[1] + 1) - 1 : fullEnd
  const overlap = requestedFirst <= requestedLast
  const first = overlap ? requestedFirst : 0
  const last = overlap ? requestedLast : fullEnd
  const shown = useMemo(() => frames.slice(first, last + 1), [frames, first, last])
  const cursorIndex = cursor === undefined ? shown.length - 1 : nearest(shown, cursor)
  const current = shown[cursorIndex]
  const firstFrame = shown[0], lastFrame = shown.at(-1)
  const startMs = firstFrame?.timeMs ?? 0
  const duration = lastFrame ? lastFrame.timeMs - startMs : 0
  const interval = Number.isFinite(periodMs) && periodMs > 0 ? periodMs : Infinity
  const gaps = useMemo(() => {
    const indexes = new Set<number>()
    for (let i = 1; i < shown.length; i++) if (frameGap(shown[i - 1]!, shown[i]!, interval)) indexes.add(i)
    return indexes
  }, [shown, interval])
  const chartHeight = Math.min(328, Math.max(195, tracks.length * 72 + 34))
  const L = 69, R = 18, top = 6, bottom = chartHeight - 27
  const usable = width - L - R
  const band = tracks.length ? (bottom - top) / tracks.length : 0
  const x = useCallback((ms: number) => duration ? L + (ms - startMs) / duration * usable : L + usable / 2,
    [L, duration, startMs, usable])
  const chart = useMemo(() => tracks.map((track, index) => {
    const scale = getScale(shown, track)
    const yStart = top + index * band
    const graphTop = yStart + 17, graphBottom = yStart + band - 6
    const min = scale.min / (scale.magnitude || 1), max = scale.max / (scale.magnitude || 1)
    const y = (value: number) => scale.max === scale.min ? (graphTop + graphBottom) / 2
      : graphBottom - (value / (scale.magnitude || 1) - min) / (max - min) * (graphBottom - graphTop)
    const levels = track.digital ? [0, 1] : !scale.magnitude ? [] : scale.min === scale.max ? [scale.min]
      : [scale.min, (min / 2 + max / 2) * scale.magnitude, scale.max]
    const name = track.digital ? '开关量' : track.unit || '未标注单位'
    const channels = track.channels.map(channel => ({ ...channel, path: signalPath(shown, channel.signal, gaps, x, y) }))
    return { track, channels, name, yStart, levels, y, hasValues: !!scale.magnitude }
  }), [tracks, shown, gaps, x, top, band])
  const invalid = useMemo(() => {
    const counts = { bad: 0, stale: 0, missing: 0 }
    for (const frame of shown) for (const { signal } of visibleChannels) {
      const reading = frame.values[signal.key]
      if (!reading) counts.missing++
      else if (reading.q !== 'good') counts[reading.q]++
      else if (valueOf(reading, signal) === undefined) counts.bad++
    }
    return counts
  }, [shown, visibleChannels])

  const chartVisible = !!firstFrame && !!lastFrame && tracks.length > 0
  useEffect(() => {
    const surface = plot.current
    if (!surface) return
    const resize = () => {
      const next = Math.round(surface.getBoundingClientRect().width)
      if (next > 0) setWidth(Math.max(260, next))
    }
    resize()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(resize)
      observer.observe(surface)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [chartVisible])

  if (!firstFrame || !lastFrame || !tracks.length) return <p className={styles.empty}>
    {tracks.length ? '当前采样窗口没有帧。' : '选择 1–4 个信号查看曲线。'}
  </p>

  const xTicks = width < 580 ? 4 : 6
  const unitOfTime = duration >= 10000 ? 's' : 'ms'
  const formatOffset = (ms: number) => precision(ms / (unitOfTime === 's' ? 1000 : 1))

  function setRange(from: number, to: number) {
    const a = frames[from], b = frames[to]
    if (a && b) setSpan(from === 0 && to === fullEnd ? undefined : [a.timeMs, b.timeMs])
  }

  function zoom(factor: number) {
    const length = Math.min(frames.length, Math.max(2, Math.ceil(shown.length * factor)))
    const center = first + cursorIndex
    const start = Math.min(Math.max(0, center - Math.floor((length - 1) / 2)), frames.length - length)
    setRange(start, start + length - 1)
  }

  function readPointer(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width || !firstFrame) return
    const coordinate = (event.clientX - bounds.left) / bounds.width * width
    const ratio = Math.max(0, Math.min(1, (coordinate - L) / usable))
    const next = shown[nearest(shown, firstFrame.timeMs + ratio * duration)]
    if (next) moveCursor(next.timeMs)
  }

  function readKey(event: KeyboardEvent<SVGSVGElement>) {
    let index: number
    switch (event.key) {
      case 'ArrowLeft': index = cursorIndex - 1; break
      case 'ArrowRight': index = cursorIndex + 1; break
      case 'Home': index = 0; break
      case 'End': index = shown.length - 1; break
      default: return
    }
    event.preventDefault()
    const next = shown[Math.max(0, Math.min(shown.length - 1, index))]
    if (next) moveCursor(next.timeMs)
  }

  const hasTimelineGap = gaps.size > 0
  const lastAxis = lastFrame.timeMs
  return <section className={styles.plot} aria-label="信号示波图">
    <div className={styles.tools}>
      <div className={styles.legend} aria-label="信号图例">
        {visibleChannels.map(({ signal, color }) => <span className={styles.legendItem} data-series={color} key={signal.key}>
          <i aria-hidden="true" /><span>{signal.name}{signal.unit && ' · ' + signal.unit}</span>
        </span>)}
      </div>
      <div className={styles.zoom}>
        <KitButton className="desktop-button" disabled={shown.length <= 2} onClick={() => zoom(.5)}>放大区间</KitButton>
        <KitButton className="desktop-button" disabled={shown.length >= frames.length} onClick={() => zoom(2)}>缩小区间</KitButton>
        <KitButton className="desktop-button" disabled={shown.length >= frames.length} onClick={() => setSpan(undefined)}>全区间</KitButton>
      </div>
    </div>
    <span id={instructions} className={styles.srOnly}>按左右方向键逐帧查看，Home 和 End 跳到区间两端。</span>
    <svg ref={plot} viewBox={`0 0 ${width} ${chartHeight}`} height={chartHeight} tabIndex={0} role="group"
      aria-label="示波图逐帧游标" aria-describedby={instructions}
      onPointerMove={readPointer} onPointerDown={event => { event.currentTarget.focus(); readPointer(event) }} onKeyDown={readKey}>
      {chart.map(({ track, channels, name, yStart, levels, y, hasValues }) =>
        <g className={styles.track} key={track.id} aria-label={name + '量程'} data-unit={name}>
          <rect x={L} y={yStart} width={usable} height={band} className={styles.lane} />
          <text x={L - 6} y={yStart + 10} textAnchor="end" className={styles.unit}>{name}</text>
          {levels.map((value, tick) => <g key={tick}>
            <line x1={L} x2={width - R} y1={y(value)} y2={y(value)} className={styles.grid} />
            <text x={L - 6} y={y(value) + 4} textAnchor="end">{track.digital ? (value ? '开' : '关') : precision(value)}</text>
          </g>)}
          {!hasValues && <text x={L + usable / 2} y={yStart + band / 2} textAnchor="middle">无有效读数</text>}
          {channels.map(({ signal, color, path }) => {
            const value = valueOf(current?.values[signal.key], signal)
            return <g className={styles.series} data-series={color} key={signal.key}>
              {path && <path d={path} data-signal={signal.key} />}
              {value !== undefined && current && <circle cx={x(current.timeMs)} cy={y(value)} r="3.1" />}
            </g>
          })}
        </g>)}
      {Array.from({ length: duration ? xTicks : 1 }, (_, index) => {
        const offset = duration * index / (xTicks - 1)
        const px = x(firstFrame.timeMs + offset)
        return <g key={index}>
          <line className={styles.timeGrid} x1={px} x2={px} y1={top} y2={bottom + 3} />
          <text x={px} y={bottom + 16} textAnchor={duration && index === 0 ? 'start' : index === xTicks - 1 ? 'end' : 'middle'}>
            {formatOffset(offset)} {unitOfTime}
          </text>
        </g>
      })}
      {[...gaps].map(index => {
        const a = shown[index - 1]!, b = shown[index]!, px = x(a.timeMs + (b.timeMs - a.timeMs) / 2)
        return <line key={index} x1={px} x2={px} y1={top} y2={bottom} className={styles.gap}
          data-gap={index}><title>帧 {a.seq} 到 {b.seq} 出现采样缺口</title></line>
      })}
      {current && <line x1={x(current.timeMs)} x2={x(current.timeMs)} y1={top} y2={bottom} className={styles.cursor} />}
    </svg>
    <div className={styles.range}>
      <label><span>区间起点</span><input aria-label="区间起点" type="range" min={0} max={last} value={first}
        aria-valuetext={time.format(firstFrame.timeMs)} onChange={event => setRange(Number(event.target.value), last)} /></label>
      <label><span>区间终点</span><input aria-label="区间终点" type="range" min={first} max={fullEnd} value={last}
        aria-valuetext={time.format(lastAxis)} onChange={event => setRange(first, Number(event.target.value))} /></label>
      <small>{shown.length} 帧 · {time.format(firstFrame.timeMs)} 起</small>
    </div>
    {(hasTimelineGap || invalid.bad || invalid.stale || invalid.missing) ? <p className={styles.gaps}>
      {hasTimelineGap && <span>采样缺口 {gaps.size} 处</span>}
      {!!invalid.bad && <span>坏值 {invalid.bad}</span>}{!!invalid.stale && <span>过期 {invalid.stale}</span>}
      {!!invalid.missing && <span>缺少读数 {invalid.missing}</span>}
      <span>曲线在缺口处断开。</span>
    </p> : null}
    {current && <div className={styles.readout} aria-label="当前帧读数">
      <div className={styles.readoutTime}><strong>第 {current.seq} 帧</strong><span>{time.format(current.timeMs)}</span></div>
      <dl>{visibleChannels.map(({ signal, color }) => {
        const reading = current.values[signal.key]
        const value = valueOf(reading, signal)
        const q = reading?.q === 'good' && value === undefined ? 'bad' : reading?.q ?? 'missing'
        return <div key={signal.key} data-series={color}><dt>{signal.name}</dt>
          <dd data-quality={q}>{value === undefined ? '— · ' + qualityLabels[q]
            : (signal.type === 'bool' ? value ? '开' : '关' : precision(value)) + (signal.unit ? ' ' + signal.unit : '')}</dd>
          {reading && <dd className={styles.sourceTime}>源时刻 {time.format(reading.timeMs)}</dd>}
        </div>
      })}</dl>
    </div>}
  </section>
}
