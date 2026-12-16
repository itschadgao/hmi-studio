import styles from './Tools.module.css'
import { usePlotSize } from './usePlotWidth.ts'
import { trimNumber } from './convert.ts'

/** Round axis steps: 1, 2 or 5 times a power of ten. */
export function ticks(lo: number, hi: number, count = 5) {
  const span = hi - lo || 1
  const raw = span / count, mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw)!
  const out: number[] = []
  for (let v = Math.floor(lo / step + 1e-9) * step; v < hi + step - step * 1e-9; v += step) out.push(Number(v.toFixed(10)))
  return out
}
/** Axis labels inside the range only (the value axis already spans whole steps). */
export const inside = (values: number[], lo: number, hi: number) => values.filter(v => v >= lo - 1e-9 && v <= hi + 1e-9)

export type Series = { label: string; kind: 'main' | 'accel' | 'stop' | 'rated' | 'max'; values: number[] }
/** mirror: braking matters too, so the torque limits are drawn below zero as well. */
export function LineChart({ id, title, unit, xLabel, xs, series: given, mirror }: { id: string; title: string; unit: string; xLabel: string; xs: number[]; series: Series[]; mirror?: boolean }) {
  const limits = mirror ? given.filter(s => s.kind === 'rated' || s.kind === 'max').map(s => ({ ...s, label: s.label + '（制动）', values: s.values.map(v => -v) })) : []
  const series = [...given, ...limits]
  const { ref, width: W, height: H } = usePlotSize()
  const L = 46, R = 20, T = 10, B = 28
  const all = series.flatMap(s => s.values)
  const yt = ticks(Math.min(0, ...all), Math.max(...all) * 1.02)
  const y0 = yt[0]!, y1 = yt.at(-1)!
  const x0 = xs[0]!, x1 = xs.at(-1)!
  const x = (v: number) => L + (v - x0) / (x1 - x0) * (W - L - R)
  const y = (v: number) => T + (y1 - v) / (y1 - y0 || 1) * (H - T - B)
  const path = (values: number[]) => values.map((v, i) => `${i ? 'L' : 'M'}${x(xs[i]!).toFixed(1)},${y(v).toFixed(1)}`).join('')
  return <figure className={styles.chart} aria-labelledby={id}>
    <figcaption id={id}><strong>{title}</strong><span>{unit}，横轴{xLabel}</span></figcaption>
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}随卷径变化`}>
      {yt.map(v => <g key={v}><line className={styles.chartGrid} data-zero={v === 0 || undefined} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
        <text x={L - 6} y={y(v) + 4} textAnchor="end">{trimNumber(v, 2)}</text></g>)}
      {inside(ticks(x0, x1, 5), x0, x1).map(v => <text key={v} x={x(v)} y={H - 8} textAnchor="middle">{trimNumber(v, 0)}</text>)}
      {series.map(s => <path key={s.label} className={styles.chartLine} data-kind={s.kind} d={path(s.values)} />)}
    </svg>
    <div className={styles.legendRow}>{given.map(s => <span key={s.label} data-kind={s.kind}>{s.label}{mirror && (s.kind === 'rated' || s.kind === 'max') ? ' ±' : ''}</span>)}</div>
  </figure>
}
