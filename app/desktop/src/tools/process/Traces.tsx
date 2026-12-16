import { useEffect, useMemo, useState } from 'react'
import { usePlotWidth } from '../usePlotWidth.ts'
import { KitButton } from '../../ui-kit/index.tsx'
import plc from '../../plc/Plc.module.css'
import tools from '../Tools.module.css'
import styles from './Process.module.css'
import { inside, ticks } from '../LineChart.tsx'
import { fmt, reportCsv, type Cell, type Plot, type Report } from './reports.ts'

const show = (v: Cell | undefined) => typeof v === 'number' ? fmt(Math.abs(v) < 1e-10 ? 0 : v, 3) : v ?? '—'
const labels = (r: Report, key: string) => r.columns[key]!.filter(Boolean).join(' · ')
const numbers = (r: Report, key: string) => r.rows.map(row => row[key] as number | null)

// Keep local extrema and endpoints in chronological order. Missing measurements break the line.
function line(values: (number | null)[], x: (i: number) => number, y: (n: number) => number, width: number) {
  const stride = Math.max(1, Math.ceil(values.length / width))
  let path = '', pen = false
  for (let i = 0; i < values.length;) {
    if (values[i] === null) { pen = false; i++; continue }
    let end = i, lo = i, hi = i
    while (end + 1 < Math.min(i + stride, values.length) && values[end + 1] !== null) {
      end++
      if (values[end]! < values[lo]!) lo = end
      if (values[end]! > values[hi]!) hi = end
    }
    const points = stride === 1 ? [i] : [...new Set([i, Math.min(lo, hi), Math.max(lo, hi), end])]
    for (const at of points) {
      const pos = x(at).toFixed(2) + ',' + y(values[at]!).toFixed(2)
      path += (pen ? 'L' : 'M') + pos
      if (!pen) path += 'l0.01,0'
      pen = true
    }
    i = end + 1
  }
  return path
}

function geometry(r: Report, plot: Plot, width: number) {
  const xs = numbers(r, r.x), data = plot.keys.map(k => numbers(r, k))
  let lo = Infinity, hi = -Infinity
  for (const seq of data) for (const v of seq) if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
  const tol = plot.tolerance
  const bottom = plot.keys[0] === 'spread' ? 0 : tol ? -tol : undefined
  if (tol) { lo = Math.min(lo, bottom!); hi = Math.max(hi, tol) }
  const margin = Math.max(0.0001, (hi - lo) * 0.08, Math.abs(hi) * 0.000001)
  const ys = ticks(lo - margin, hi + margin, 6)
  const min = ys[0]!, max = ys.at(-1)!
  const left = 68, right = width - 25, top = 10, height = 174
  const start = xs[0]!, end = xs.at(-1)!
  const x = (v: number) => left + (v - start) / (end - start) * (right - left)
  const at = (i: number) => x(xs[i]!)
  const y = (v: number) => top + height * (max - v) / (max - min)
  const tickX = inside(ticks(start, end, Math.max(2, Math.floor((right - left) / 83))), start, end)
  return { x, y, at, left, right, top, height, ys, tickX, bottom, paths: data.map(seq => line(seq, at, y, right - left)) }
}

function Chart({ r, plot, cursor, pick }: { r: Report; plot: Plot; cursor: number; pick(i: number): void }) {
  const { ref, width } = usePlotWidth(720)
  const g = useMemo(() => geometry(r, plot, width), [r, plot, width])
  const row = r.rows[cursor]!
  const point = (client: number) => {
    const box = ref.current!.getBoundingClientRect()
    const fraction = ((client - box.left) * width / box.width - g.left) / (g.right - g.left)
    pick(Math.round(Math.max(0, Math.min(1, fraction)) * (r.rows.length - 1)))
  }
  const unit = r.columns[plot.keys[0]!]![1]
  const ymin = g.top + g.height
  return <figure className={styles.chart}>
    <figcaption><strong>{plot.title} · {unit}</strong>
      <span>{labels(r, r.x)}{plot.tolerance ? '　公差 ' + (g.bottom === 0 ? '≤ ' : '±') + plot.tolerance + ' ' + unit : ''}</span>
      {r.event && <span>{r.event[2]} {fmt(r.event[0], 3)}{r.event[0] !== r.event[1] && ' – ' + fmt(r.event[1], 3)} {r.columns[r.x]![1]}</span>}
    </figcaption>
    <svg ref={ref} viewBox={`0 0 ${width} 212`} role="img" aria-label={plot.title + '曲线，横轴' + labels(r, r.x) + '，纵轴' + unit}
      onPointerDown={e => { point(e.clientX); e.currentTarget.setPointerCapture?.(e.pointerId) }}
      onPointerMove={e => { if (e.buttons === 1) point(e.clientX) }}>
      {plot.tolerance && <rect x={g.left} width={g.right - g.left} y={g.y(plot.tolerance)} height={g.y(g.bottom!) - g.y(plot.tolerance)} className={styles.band} />}
      {r.event && <rect x={g.x(r.event[0])} width={Math.max(2, g.x(r.event[1]) - g.x(r.event[0]))} y={g.top} height={g.height} className={styles.event} />}
      {g.ys.map(v => <g key={v}>
        <line x1={g.left} x2={g.right} y1={g.y(v)} y2={g.y(v)} className={tools.chartGrid} data-zero={v === 0 || undefined} />
        <text x={g.left - 8} y={g.y(v) + 4} textAnchor="end">{String(v).length > 8 ? v.toExponential(1) : v}</text>
      </g>)}
      {g.tickX.map(v => <text key={v} x={g.x(v)} y={ymin + 20} textAnchor="middle">{v}</text>)}
      {g.paths.map((d, i) => <path key={i} className={styles.series} data-line={i} d={d} />)}
      <line x1={g.at(cursor)} x2={g.at(cursor)} y1={g.top} y2={ymin} className={styles.cursor} />
      {plot.keys.map((k, i) => row[k] !== null && <circle key={k} cx={g.at(cursor)} cy={g.y(row[k] as number)} r={3.5} data-line={i} />)}
    </svg>
    <div className={styles.legend}>{plot.keys.map((k, i) => <span key={k} data-line={i}>{r.columns[k]![0]} <strong>{show(row[k])}</strong></span>)}</div>
  </figure>
}

function CopySamples({ report }: { report: Report }) {
  const [state, setState] = useState<'idle' | 'ok' | 'manual'>('idle')
  useEffect(() => setState('idle'), [report])
  useEffect(() => {
    if (state !== 'ok') return
    const timer = window.setTimeout(() => setState('idle'), 1800)
    return () => window.clearTimeout(timer)
  }, [state])
  const copy = async () => {
    try { await navigator.clipboard.writeText(reportCsv(report)); setState('ok') }
    catch { setState('manual') }
  }
  return <>
    <KitButton className={plc.button} onClick={() => void copy()}>{state === 'ok' ? '已复制' : '复制全部 CSV'}</KitButton>
    {state === 'manual' && <label className={styles.manual}>未能访问剪贴板，请选中后复制
      <textarea readOnly value={reportCsv(report)} onFocus={e => e.currentTarget.select()} /></label>}
  </>
}

export function Traces({ report: r }: { report: Report }) {
  const [title, setTitle] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const plot = r.plots.find(p => p.title === title) ?? r.plots[0]!
  const peak = useMemo(() => {
    if (plot === r.plots[0] || r.x === 'piece') return r.focus
    const magnitude = (sample: Record<string, Cell>) => Math.max(...plot.keys.map(k => Math.abs(Number(sample[k]))))
    return r.rows.reduce((best, row, i) => magnitude(row) > magnitude(r.rows[best]!) ? i : best, 0)
  }, [r, plot])
  const cursor = Math.min(selected ?? peak, r.rows.length - 1)
  const keys = Object.keys(r.columns)
  const row = r.rows[cursor]!
  const start = Math.max(0, Math.min(cursor - 3, r.rows.length - 7))
  const here = r.columns[r.x]![0] + ' ' + show(row[r.x]) + (r.x === 'time' ? ' s' : '')
  return <section className={tools.panel} aria-label="仿真结果">
    <div className={styles.bar}>
      <div className={plc.segmented} role="group" aria-label="曲线选择">{r.plots.map(p =>
        <button key={p.title} type="button" aria-pressed={p === plot} onClick={() => setTitle(p.title)}>{p.title}</button>)}</div>
      <CopySamples report={r} />
    </div>
    <Chart r={r} plot={plot} cursor={cursor} pick={setSelected} />
    <div className={styles.scrub}>
      <span>{here}</span>
      <input type="range" min={0} max={r.rows.length - 1} step={1} value={cursor} aria-label="查看采样点" aria-valuetext={here}
        onChange={e => setSelected(Number(e.target.value))} />
      <KitButton className={plc.button} onClick={() => setSelected(null)}>{r.x === 'piece' ? '定位超差' : plot.keys[0] === 'force' ? '定位最大偏差' : '定位峰值'}</KitButton>
    </div>
    <div className={`${plc.card} ${styles.samples}`}>
      <table className={plc.table} aria-label="采样明细"><thead><tr>
        {keys.map(k => <th key={k} className={plc.num}>{labels(r, k)}</th>)}
      </tr></thead><tbody>{r.rows.slice(start, start + 7).map((sample, j) =>
        <tr key={start + j} data-likely={sample === row || undefined} onClick={() => setSelected(start + j)}>
          {keys.map(k => <td key={k} data-level={['超差', '漏标', '窗口外'].includes(String(sample[k])) ? 'error' : undefined}
            className={plc.num}>{show(sample[k])}</td>)}
        </tr>)}</tbody></table>
    </div>
    <span className={tools.note}>共 {r.rows.length} 个采样点，表格显示光标附近的数据。可拖动光标或用方向键逐点查看。</span>
  </section>
}
