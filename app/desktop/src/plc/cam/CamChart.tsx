import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { evaluate, movePoint, pick, round, sample, splitAt, unitText, viewMeta, type CamProfile, type CamView } from './engine.ts'
import { TextField } from '../../ui-kit/index.tsx'
import styles from './Cam.module.css'

export const fmt = (value: number, digits = 1) => {
  const mag = Math.abs(value)
  if (mag >= 100000) return value.toExponential(2)
  return round(value, digits).toFixed(digits)
}

/** A number field that commits on Enter or blur, so typing "1" on the way to "120" never reshapes the curve. */
export function NumberField({ label, value, onCommit, disabled, digits = 2, suffix, optional = false, compact = false }: {
  label: string; value: number; onCommit(value: number): void; disabled?: boolean; digits?: number; suffix?: string; optional?: boolean
  /** Without the visible label, for table cells. */
  compact?: boolean
}) {
  const shown = optional ? (value > 0 ? String(value) : '') : String(round(value, digits))
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const commit = () => {
    const input = text.trim()
    const parsed = Number(input.replace(',', '.'))
    if (optional && input === '') { if (value !== 0) onCommit(0) }
    else if (input && Number.isFinite(parsed) && (!optional || parsed > 0)) { if (parsed !== value) onCommit(parsed) }
    else setText(shown)
  }
  return <label className={styles.field}>
    {!compact && <span>{label}</span>}
    <span className={styles.fieldInput}>
      <TextField label={label} value={text} onChange={setText} disabled={!!disabled} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(shown) }} />
      {suffix && <small>{suffix}</small>}
    </span>
  </label>
}

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const node = ref.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const box = entry!.contentRect
      setSize({ width: Math.floor(box.width), height: Math.floor(box.height) })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

/** Drag anywhere on a running curve to move the master phase. */
export function phaseHandlers(onPhase: ((x: number) => void) | undefined, toPhase: (clientX: number, box: DOMRect) => number) {
  if (!onPhase) return {}
  const move = (event: ReactPointerEvent<SVGSVGElement>) => onPhase(toPhase(event.clientX, event.currentTarget.getBoundingClientRect()))
  return {
    onPointerDown: (event: ReactPointerEvent<SVGSVGElement>) => { event.currentTarget.setPointerCapture(event.pointerId); move(event) },
    onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event) },
  }
}

/** The whole curve stays visible as a faint guide; only the part the master has passed is solid. */
export function useTrace() { return 'cam-trace-' + useId().replace(/\W/g, '') }

export function rangeOf(values: number[]) {
  let min = Math.min(...values), max = Math.max(...values)
  if (max - min < 1e-9) { const pad = Math.max(Math.abs(max) * 0.25, 1); return { min: min - pad, max: max + pad } }
  const pad = (max - min) * 0.1
  min -= pad; max += pad
  return { min, max }
}

export function CamChart({ profile, view = 'position', segment = -1, locked = false, compact = false, phase, onPhase, onCursor, onSelect, edit }: {
  profile: CamProfile; view?: CamView; segment?: number; locked?: boolean; compact?: boolean
  /** Master phase of a running simulation. */
  phase?: number; onPhase?(x: number): void
  onCursor?(x: number | null): void; onSelect?(segment: number): void; edit?(next: CamProfile | ((p: CamProfile) => CamProfile)): void
}) {
  const [box, size] = useSize<HTMLDivElement>()
  const [drag, setDrag] = useState<number | null>(null)
  const [cursor, setCursor] = useState<number | null>(null)
  const trace = useTrace()
  const data = useMemo(() => sample(profile, view, 600), [profile, view])
  // Keep the vertical scale still while dragging, so the node follows the pointer.
  const frozen = useRef<{ min: number; max: number } | null>(null)
  const live = useMemo(() => {
    const values = data.map(d => d.y)
    if (view === 'velocity' && profile.vLimit) values.push(profile.vLimit, -profile.vLimit)
    if (view === 'acceleration' && profile.aLimit) values.push(profile.aLimit, -profile.aLimit)
    return rangeOf(values)
  }, [data, view, profile.vLimit, profile.aLimit])
  const range = drag !== null && frozen.current ? frozen.current : live
  const margin = { left: compact ? 44 : 56, right: 16, top: compact ? 23 : 14, bottom: 24 }
  const xTicks = compact ? 4 : 8, yTicks = compact ? 3 : 5
  const width = Math.max(10, size.width - margin.left - margin.right)
  const height = Math.max(10, size.height - margin.top - margin.bottom)
  const xPx = (x: number) => margin.left + (x / profile.cycle) * width
  const yPx = (y: number) => margin.top + ((range.max - y) / (range.max - range.min)) * height
  const toX = (px: number) => Math.min(profile.cycle, Math.max(0, ((px - margin.left) / width) * profile.cycle))
  const toY = (py: number) => range.max - ((py - margin.top) / height) * (range.max - range.min)
  const local = (event: ReactPointerEvent | React.MouseEvent) => {
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
    return { px: event.clientX - rect.left, py: event.clientY - rect.top }
  }
  const editable = view === 'position' && !locked && !!edit
  const path = useMemo(() => data.map((d, i) => `${i ? 'L' : 'M'}${xPx(d.x).toFixed(1)},${yPx(d.y).toFixed(1)}`).join(''),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mappers depend only on these values.
    [data, width, height, range.min, range.max, margin.left, margin.top, profile.cycle])
  const value = phase === undefined ? null : evaluate(profile, phase)
  const zero = yPx(Math.min(range.max, Math.max(range.min, 0)))
  const limit = view === 'velocity' ? profile.vLimit : view === 'acceleration' ? profile.aLimit : 0
  const xStep = profile.cycle >= 100 ? 1 : profile.cycle / 100
  const yStep = Math.max((range.max - range.min) / 100, 0.01)

  return <div ref={box} className={styles.chartBox} data-compact={compact || undefined} data-view={view} data-phase={phase !== undefined || undefined}>
    {size.width > 0 && <svg width={size.width} height={size.height} role="img" aria-label={`${viewMeta[view].title}曲线`}
      onPointerMove={event => {
        const { px, py } = local(event)
        const x = toX(px)
        setCursor(x); onCursor?.(x)
        if (drag === null) return
        let nx = x, ny = toY(py)
        if (!event.altKey) { nx = Math.round(nx / xStep) * xStep; ny = Math.round(ny / yStep) * yStep }
        edit?.(p => movePoint(p, drag, nx, round(ny, 4)))
      }}
      onPointerLeave={() => { if (drag === null) { setCursor(null); onCursor?.(null) } }}
      onPointerUp={event => { if (drag !== null) { setDrag(null); frozen.current = null; event.currentTarget.releasePointerCapture(event.pointerId) } }}
      onDoubleClick={event => {
        if (!editable) return
        const result = splitAt(profile, toX(local(event).px))
        if (result) { edit?.(result.profile); onSelect?.(result.segment) }
      }} {...phaseHandlers(onPhase, (clientX, rect) => toX(clientX - rect.left))}>
      <g className={styles.grid}>
        {compact && <text x={margin.left} y={12}>从轴位移 ({unitText[profile.unit]})</text>}
        {Array.from({ length: xTicks + 1 }, (_, i) => {
          const x = margin.left + (width * i) / xTicks
          return <g key={'v' + i}><line x1={x} x2={x} y1={margin.top} y2={margin.top + height} />
            <text x={x} y={margin.top + height + 16} textAnchor={i === 0 ? 'start' : i === xTicks ? 'end' : 'middle'}>{fmt((profile.cycle * i) / xTicks, 0)}°</text></g>
        })}
        {Array.from({ length: yTicks + 1 }, (_, i) => {
          const y = margin.top + (height * i) / yTicks
          return <g key={'h' + i}><line x1={margin.left} x2={margin.left + width} y1={y} y2={y} />
            <text x={margin.left - 8} y={y + 4} textAnchor="end">{fmt(range.max - ((range.max - range.min) * i) / yTicks, 1)}</text></g>
        })}
        {range.min < 0 && range.max > 0 && <line className={styles.zero} x1={margin.left} x2={margin.left + width} y1={yPx(0)} y2={yPx(0)} />}
      </g>
      {profile.points.slice(0, -1).map((pt, i) => i === segment && <rect key="sel" className={styles.segBand}
        x={xPx(pt.x)} y={margin.top} width={xPx(profile.points[i + 1]!.x) - xPx(pt.x)} height={height} />)}
      {limit > 0 && [limit, -limit].map(v => v >= range.min && v <= range.max && <g key={v} className={styles.limit}>
        <line x1={margin.left} x2={margin.left + width} y1={yPx(v)} y2={yPx(v)} />
        <text x={margin.left + width - 4} y={yPx(v) - 4} textAnchor="end">{v > 0 ? '限值' : '−限值'} {fmt(Math.abs(v), 0)}</text>
      </g>)}
      <path className={styles.area} d={`${path}L${xPx(profile.cycle)},${zero}L${xPx(0)},${zero}Z`} />
      {value && <path className={styles.ghost} d={path} />}
      {value && <clipPath id={trace}><rect x={0} y={0} width={xPx(phase!)} height={size.height} /></clipPath>}
      <path className={styles.curve} d={path} {...(value ? { clipPath: `url(#${trace})` } : {})} />
      {value && <g className={styles.phaseMark}>
        <line x1={xPx(phase!)} x2={xPx(phase!)} y1={margin.top} y2={margin.top + height} />
        <circle cx={xPx(phase!)} cy={yPx(pick(value, view))} r={5} />
      </g>}
      {!value && cursor !== null && <g className={styles.cursor}>
        <line x1={xPx(cursor)} x2={xPx(cursor)} y1={margin.top} y2={margin.top + height} />
        <circle cx={xPx(cursor)} cy={yPx(Math.min(range.max, Math.max(range.min, pick(evaluate(profile, cursor), view))))} r={3.5} />
      </g>}
      {view === 'position' && profile.points.map((pt, i) => {
        const active = segment >= 0 && (i === segment || i === segment + 1)
        return <circle key={i} className={styles.node} data-active={active || undefined} data-locked={!editable || undefined}
          cx={xPx(pt.x)} cy={yPx(pt.y)} r={compact ? 3 : active ? 6 : 4.5}
          onPointerDown={event => {
            onSelect?.(Math.min(i, profile.points.length - 2))
            if (!editable) return
            event.stopPropagation()
            frozen.current = range
            setDrag(i)
            ;(event.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(event.pointerId)
          }}><title>{`节点 ${i}：${fmt(pt.x, 1)}°，${fmt(pt.y, 2)} ${unitText[profile.unit]}`}</title></circle>
      })}
    </svg>}
  </div>
}
