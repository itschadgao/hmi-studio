import { arrival, type Beat, type Layout, type Station } from './plansApi.ts'
import styles from './Plans.module.css'

const width = 960, left = 52, right = width - 52

/** Scaled positions, moved apart just enough that neighbouring labels in one row stay readable. */
export function spread(values: readonly number[], gap: number, from = left, to = right): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value || a.index - b.index)
  const space = Math.min(gap, order.length > 1 ? (to - from) / (order.length - 1) : gap)
  order.forEach((item, i) => { item.value = Math.max(item.value, i ? order[i - 1]!.value + space : from) })
  for (let i = order.length - 1; i >= 0; i--) {
    order[i]!.value = Math.min(order[i]!.value, i < order.length - 1 ? order[i + 1]!.value - space : to)
  }
  const result: number[] = []
  order.forEach(item => { result[item.index] = item.value })
  return result
}

function Mark({ station, x, y, w, current }: { station: Station; x: number; y: number; w: number; current: boolean }) {
  return <g className={styles.mark} data-type={station.type} data-current={current || undefined}>
    <rect x={x - w / 2} y={y} width={w} height={34} rx={6} />
    <text x={x} y={y + 22} textAnchor="middle">{station.name}</text>
  </g>
}

function LineMap({ layout, beat }: { layout: Layout; beat: Beat | undefined }) {
  const scale = (at: number) => left + (right - left) * at / layout.length
  const top = layout.stations.filter(item => item.type !== 'exit'), exits = layout.stations.filter(item => item.type === 'exit')
  const size = Math.max(0, ...layout.stations.map(item => item.name.length)) * 13 + 22
  const box = Math.min(size, 120)
  const places = new Map<string, number>()
  for (const row of [top, exits]) {
    const xs = spread(row.map(item => scale(item.at)), box + 8, left + box / 2 - 30, right - box / 2 + 30)
    row.forEach((item, i) => places.set(item.id, xs[i]!))
  }
  const station = layout.stations.find(item => item.id === beat?.station)
  const partX = station ? scale(station.at) : left, atExit = station?.type === 'exit'
  const ticks = [...new Set([0, ...layout.stations.map(item => item.at), layout.length])].sort((a, b) => a - b)
    .filter((at, i, all) => !i || scale(at) - scale(all[i - 1]!) > 0)
  // A dense line drops the labels that would run into the previous one.
  let last = -Infinity
  const shown = ticks.filter(at => { const x = scale(at); if (x - last < 74) return false; last = x; return true })
  const speed = layout.speed > 0
  return <svg viewBox={`0 0 ${width} 206`} className={styles.map} role="img"
    aria-label={`设备走线图，${layout.part}依次经过${[...layout.stations].sort((a, b) => a.at - b.at).map(item => item.name).join('、') || '整条线'}`}>
    <rect className={styles.belt} x={left - 30} y={78} width={right - left + 60} height={34} rx={8} />
    <path className={styles.flow} d={`M${right + 6} 88l8 7-8 7`} />
    {top.map(item => <g key={item.id}>
      <path className={styles.lead} data-type={item.type} data-current={item.id === station?.id || undefined}
        d={`M${places.get(item.id)} 46 L${scale(item.at)} 78`} />
      <Mark station={item} x={places.get(item.id)!} y={12} w={box} current={item.id === station?.id} />
    </g>)}
    {exits.map(item => <g key={item.id}>
      <path className={styles.lead} data-type="exit" data-current={item.id === station?.id || undefined}
        d={`M${scale(item.at)} 112 L${places.get(item.id)} 134`} />
      <Mark station={item} x={places.get(item.id)!} y={134} w={box} current={item.id === station?.id} />
    </g>)}
    <g className={styles.part} style={{ transform: `translate(${partX}px, ${atExit ? 122 : 95}px)` }}>
      <rect x={-17} y={-13} width={34} height={26} rx={4} /><text y={5} textAnchor="middle">{layout.part.slice(0, 2)}</text>
    </g>
    {shown.map(at => <text key={at} className={styles.tick} x={scale(at)} y={194} textAnchor="middle">
      {speed ? arrival(at, layout) : at.toLocaleString('zh-CN') + ' mm'}</text>)}
  </svg>
}

function CellMap({ layout, beat }: { layout: Layout; beat: Beat | undefined }) {
  const cx = width / 2, cy = 124, count = layout.stations.length
  return <svg viewBox={`0 0 ${width} 248`} className={styles.map} role="img"
    aria-label={`工位图，${layout.stations.map(item => item.name).join('、')}围绕${layout.part}`}>
    {layout.stations.map((item, i) => {
      const angle = -Math.PI / 2 + 2 * Math.PI * (i + (count > 2 ? .5 : 0)) / count
      const x = cx + Math.cos(angle) * 330, y = cy + Math.sin(angle) * 92, current = item.id === beat?.station
      return <g key={item.id}>
        <path className={styles.lead} data-type={item.type} data-current={current || undefined} d={`M${x} ${y} L${cx} ${cy}`} />
        <Mark station={item} x={x} y={y - 17} w={Math.max(76, item.name.length * 13 + 22)} current={current} />
      </g>
    })}
    <g className={styles.part} style={{ transform: `translate(${cx}px, ${cy}px)` }}>
      <rect x={-44} y={-26} width={88} height={52} rx={8} /><text y={5} textAnchor="middle">{layout.part}</text>
    </g>
  </svg>
}

export function PlanMap({ layout, beat }: { layout: Layout; beat?: Beat | undefined }) {
  if (layout.kind === 'none' || !layout.stations.length) return null
  return layout.kind === 'line' ? <LineMap layout={layout} beat={beat} /> : <CellMap layout={layout} beat={beat} />
}
