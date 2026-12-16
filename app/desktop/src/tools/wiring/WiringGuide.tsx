import { useState } from 'react'
import plc from '../../plc/Plc.module.css'
import { CopyToolResult } from '../CopyToolResult.tsx'
import { heightOf, locate, pitch, route, rowOf, widthOf, wiringCases, wiringText, type Device, type Net, type Variant } from './cases.ts'
import styles from './Wiring.module.css'

const netName: Record<Net, string> = { p24: '电源正', n0: '0V / 地', sig: '信号', pe: '屏蔽 / 接地' }
const groups = [...new Set(wiringCases.map(c => c.group))]

/** Wiring help: typical circuits, and the 3D viewer for finding connectors on the machine. */
export function WiringGuide() {
  const [view, setView] = useState<'cases' | 'models'>('cases')
  return <div className={styles.guide}>
    <div className={styles.head}>
      <h2>接线指导</h2>
      <div className={plc.segmented} role="group" aria-label="接线指导内容">
        <button type="button" aria-pressed={view === 'cases'} onClick={() => setView('cases')}>常见接线</button>
        <button type="button" aria-pressed={view === 'models'} onClick={() => setView('models')}>机型识图</button>
      </div>
      <span className={styles.safety}>接线前先断电，端子以实机型号的手册为准。</span>
    </div>
    {view === 'cases' ? <CommonWiring />
      // Only the reviewed, bundled page may run here. It gets no project or native APIs.
      : <iframe className={styles.models} title="机型识图" src="/wiring/index.html" sandbox="allow-scripts" referrerPolicy="no-referrer" />}
  </div>
}

function CommonWiring() {
  const [key, setKey] = useState(wiringCases[0]!.key)
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [pinned, setPinned] = useState<number>()
  const [hovered, setHovered] = useState<number>()
  const current = wiringCases.find(c => c.key === key)!
  const variant = current.variants.find(v => v.key === chosen[key]) ?? current.variants[0]!
  const active = hovered ?? pinned
  const clear = () => { setPinned(undefined); setHovered(undefined) }
  return <div className={styles.body}>
    <nav className={styles.list} aria-label="常见接线">
      {groups.map(g => <div key={g}>
        <h3>{g}</h3>
        {wiringCases.filter(c => c.group === g).map(c => <button key={c.key} type="button" aria-current={c.key === key || undefined}
          onClick={() => { setKey(c.key); clear() }}><span>{c.title}</span><small>{c.hint}</small></button>)}
      </div>)}
    </nav>
    <article className={styles.detail} key={key} aria-label={current.title}>
      <header>
        <h3>{current.title}</h3>
        <p>{variant.lead}</p>
      </header>
      {current.variants.length > 1 && <div className={`${plc.segmented} ${styles.variants}`} role="group" aria-label="接法">
        {current.variants.map(v => <button key={v.key} type="button" aria-pressed={v === variant}
          onClick={() => { setChosen({ ...chosen, [key]: v.key }); clear() }}>{v.name}</button>)}
      </div>}
      <figure className={styles.figure}>
        <Diagram variant={variant} title={current.title + '，' + variant.name} active={active} onHover={setHovered}
          onPick={i => setPinned(i === pinned ? undefined : i)} />
        <figcaption>
          {(['p24', 'n0', 'sig', 'pe'] as const).filter(net => variant.wires.some(w => w.net === net)).map(net =>
            <span key={net} data-net={net}>{netName[net]}</span>)}
          {variant.wires.some(w => w.flow) && <span>箭头为动作时的电流方向</span>}
        </figcaption>
      </figure>
      <section aria-labelledby="wiring-table">
        <h4 id="wiring-table">接线表 <small>点一行，在图上突出显示这根线</small></h4>
        <div className={plc.card}>
          <table className={plc.table} aria-labelledby="wiring-table">
            <thead><tr><th>线</th><th>从</th><th>到</th><th>说明</th></tr></thead>
            <tbody>{variant.wires.map((w, i) => <tr key={i} tabIndex={0} className={plc.clickable} aria-selected={i === pinned}
              onMouseEnter={() => setHovered(i)} onMouseLeave={() => setHovered(undefined)}
              onClick={() => setPinned(i === pinned ? undefined : i)}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setPinned(i === pinned ? undefined : i) } }}>
              <td><span className={styles.net} data-net={w.net}>{i + 1}</span></td>
              <td>{locate(variant, w.from).label}</td><td>{locate(variant, w.to).label}</td><td className={styles.note}>{w.note}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>
      <div className={styles.advice}>
        <section><h4>接线要点</h4><ul>{variant.tips.map(t => <li key={t}>{t}</li>)}</ul></section>
        <section><h4>常见错误</h4><ul>{current.mistakes.map(t => <li key={t}>{t}</li>)}</ul></section>
      </div>
      <footer>
        <p>出处：{variant.sources.join('；')}</p>
        <CopyToolResult text={wiringText(current, variant)} />
      </footer>
    </article>
  </div>
}

function Diagram({ variant: v, title, active, onHover, onPick }: {
  variant: Variant; title: string; active: number | undefined; onHover(i: number | undefined): void; onPick(i: number): void
}) {
  const routes = v.wires.map(w => route(v, w))
  // Wires leaving one terminal share its stub. A dot marks each branch, so a plain crossing is never a joint.
  const dots = new Map<string, { x: number; y: number; net: Net }>()
  for (const ref of new Set(v.wires.flatMap(w => [w.from, w.to]))) {
    const at = locate(v, ref)
    const here = v.wires.filter(w => w.from === ref || w.to === ref)
      .map(w => ({ net: w.net, reach: w.col === undefined ? Infinity : Math.abs(w.col - at.x), x: w.col }))
      .sort((a, b) => a.reach - b.reach)
    for (const branch of here.slice(0, -1)) if (branch.x !== undefined) dots.set(branch.x + ',' + at.y, { x: branch.x, y: at.y, net: branch.net })
  }
  return <svg viewBox={`0 0 720 ${v.height}`} role="img" aria-label={title + '接线图，连接关系见下方接线表'}>
    {v.shield && <g className={styles.shield}>
      <rect x={v.shield.x - 13} y={v.shield.y1} width={26} height={v.shield.y2 - v.shield.y1} rx={13} />
      <text x={v.shield.x} y={v.shield.y1 - 8} textAnchor="middle">屏蔽双绞线</text>
    </g>}
    {v.wires.map((w, i) => {
      const points = routes[i]!.map(p => p.join(',')).join(' ')
      return <g key={i} className={styles.wire} data-net={w.net} data-dim={(active !== undefined && active !== i) || undefined} data-active={active === i || undefined}
        onMouseEnter={() => onHover(i)} onMouseLeave={() => onHover(undefined)} onClick={() => onPick(i)}>
        <polyline className={styles.halo} points={points} />
        <polyline className={styles.line} points={points} />
        {w.flow && <Arrow points={w.flow === 'to' ? routes[i]! : [...routes[i]!].reverse()} />}
      </g>
    })}
    {[...dots.values()].map(d => <circle key={d.x + ',' + d.y} className={styles.dot} data-net={d.net} cx={d.x} cy={d.y} r={3.5} />)}
    {v.terminators?.map(t => <g key={t.x + ',' + t.y1} className={styles.part}>
      <line x1={t.x} y1={t.y1} x2={t.x} y2={t.y2} />
      <rect x={t.x - 5} y={(t.y1 + t.y2) / 2 - 9} width={10} height={18} />
      <circle cx={t.x} cy={t.y1} r={2.5} /><circle cx={t.x} cy={t.y2} r={2.5} />
      <text x={t.x + 10} y={(t.y1 + t.y2) / 2 + 4}>{t.label}</text>
    </g>)}
    {v.devices.map(d => <Block key={d.id} device={d} />)}
  </svg>
}

function Arrow({ points }: { points: [number, number][] }) {
  // Point along the longest horizontal run, near its middle.
  let best: [[number, number], [number, number]] = [points[0]!, points[1]!]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!
    if (a[1] === b[1] && Math.abs(b[0] - a[0]) > (best[0][1] === best[1][1] ? Math.abs(best[1][0] - best[0][0]) : 0)) best = [a, b]
  }
  const [a, b] = best, dir = Math.sign(b[0] - a[0]), x = (a[0] + b[0]) / 2, y = a[1]
  return <polygon className={styles.arrow} points={`${x + 7 * dir},${y} ${x - 5 * dir},${y - 6} ${x - 5 * dir},${y + 6}`} />
}

function Block({ device: d }: { device: Device }) {
  const w = widthOf(d), h = heightOf(d), mid = d.x + w / 2
  if (d.art === 'resistor') return <g className={styles.part}>
    <rect x={d.x} y={d.y + 3} width={w} height={16} />
    <text x={mid} y={d.y - 4} textAnchor="middle">{d.title.slice(-2)}</text>
  </g>
  const y = d.y + 63
  return <g className={styles.block}>
    <rect x={d.x} y={d.y} width={w} height={h} rx={8} />
    <text className={styles.title} x={d.art ? mid : d.x + 12} y={d.y + (d.sub ? 21 : 27)} textAnchor={d.art ? 'middle' : 'start'}>{d.title}</text>
    {d.sub && <text className={styles.sub} x={d.x + 12} y={d.y + 38}>{d.sub}</text>}
    {d.art?.startsWith('coil') && <g className={styles.part}>
      <polyline points={`${d.x},${y} ${d.x + w},${y}`} />
      <rect x={mid - 18} y={y - 11} width={36} height={22} />
      <polyline points={`${d.x + 30},${y} ${d.x + 30},${y + 32} ${d.x + w - 30},${y + 32} ${d.x + w - 30},${y}`} />
      <circle cx={d.x + 30} cy={y} r={2.5} /><circle cx={d.x + w - 30} cy={y} r={2.5} />
      {/* The bar is the cathode and faces the positive side. */}
      {d.art === 'coil-l'
        ? <><polygon points={`${mid - 7},${y + 32} ${mid + 7},${y + 24} ${mid + 7},${y + 40}`} /><line x1={mid - 7} y1={y + 24} x2={mid - 7} y2={y + 40} /></>
        : <><polygon points={`${mid + 7},${y + 32} ${mid - 7},${y + 24} ${mid - 7},${y + 40}`} /><line x1={mid + 7} y1={y + 24} x2={mid + 7} y2={y + 40} /></>}
    </g>}
    {d.art === 'contact' && <g className={styles.part}>
      <polyline points={`${d.x},${y} ${mid - 14},${y}`} /><polyline points={`${mid + 14},${y} ${d.x + w},${y}`} />
      {d.title.startsWith('急停')
        ? <><polyline points={`${mid - 14},${y} ${mid + 16},${y - 7}`} /><line x1={mid + 14} y1={y} x2={mid + 14} y2={y - 10} /></>
        : <polyline points={`${mid - 14},${y} ${mid + 12},${y - 13}`} />}
    </g>}
    {d.pins.map(p => {
      const px = d.x + (p[2] === 'r' ? w : 0), py = d.y + 63 + pitch * rowOf(d, p), inner = p[2] === 'r' ? -10 : 10
      return <g key={p[0]}>
        <circle cx={px} cy={py} r={4} />
        <text x={px + inner} y={py + (d.art ? -8 : 4)} textAnchor={p[2] === 'r' ? 'end' : 'start'}>{p[1].replace(/ {2,}/g, ' ')}</text>
      </g>
    })}
  </g>
}
