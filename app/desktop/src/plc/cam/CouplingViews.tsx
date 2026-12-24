import { useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import { IconPlusOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import plc from '../Plc.module.css'
import styles from './Cam.module.css'
import { fmt, NumberField, rangeOf, useSize } from './CamChart.tsx'
import {
  coupled, couplingOf, couplingStart, defaultCoupling, MAX_TAPPETS, mod, tappetSpans, tappetWindow,
} from './coupling.ts'
import { round, unitFor, unitText, type AxisMode, type CamCoupling, type CamProfile, type CamTappet } from './engine.ts'

type Edit = (next: (p: CamProfile) => CamProfile) => void
const modeOptions = [{ value: 'absolute', label: '绝对' }, { value: 'relative', label: '相对' }]

/** Inspector page: how the cam is coupled to the axes, and what that means at the coupling point. */
export function CouplingPanel({ profile, locked, edit, show }: { profile: CamProfile; locked: boolean; edit: Edit; show(): void }) {
  const c = couplingOf(profile), start = couplingStart(profile), u = unitText[profile.unit]
  const set = (patch: Partial<CamCoupling>) => edit(p => ({ ...p, coupling: { ...couplingOf(p), ...patch } }))
  const jump = Math.abs(start.jump) > 0.05
  return <>
    <div className={styles.panelHead}><h3>耦合方式</h3></div>
    <div className={styles.fieldGrid}>
      <label className={styles.field}><span>主轴</span>
        <Select label="主轴方式" value={c.masterMode} disabled={locked} onChange={v => set({ masterMode: v as AxisMode })} options={modeOptions} /></label>
      <label className={styles.field}><span>从轴</span>
        <Select label="从轴方式" value={c.slaveMode} disabled={locked} onChange={v => set({ slaveMode: v as AxisMode })} options={modeOptions} /></label>
      <label className={styles.field}><span>运行</span>
        <Select label="运行方式" value={c.periodic ? 'cycle' : 'once'} disabled={locked} onChange={v => set({ periodic: v === 'cycle' })}
          options={[{ value: 'cycle', label: '循环' }, { value: 'once', label: '单次' }]} /></label>
    </div>
    <p className={styles.hint}>
      {c.masterMode === 'absolute' ? '主轴绝对：相位由主轴的实际位置决定。' : '主轴相对：耦合时的主轴位置算作 0°。'}
      {c.slaveMode === 'absolute' ? '从轴绝对：直接走到曲线给出的位置。' : `从轴相对：在耦合时的位置上叠加曲线${c.periodic ? '，每个周期接着上一周期的终点走' : ''}。`}
    </p>
    <div className={styles.panelHead}><h3>起始位置与偏移</h3></div>
    <div className={styles.fieldGrid}>
      <NumberField label="主轴起始位置" suffix="°" digits={3} value={c.masterStart} disabled={locked} onCommit={v => set({ masterStart: v })} />
      <NumberField label="从轴起始位置" suffix={u} digits={3} value={c.slaveStart} disabled={locked} onCommit={v => set({ slaveStart: v })} />
      <NumberField label="相位偏移" suffix="°" digits={3} value={c.phaseOffset} disabled={locked} onCommit={v => set({ phaseOffset: v })} />
      <NumberField label="从轴偏移" suffix={u} digits={3} value={c.slaveOffset} disabled={locked} onCommit={v => set({ slaveOffset: v })} />
      <NumberField label="主轴缩放" suffix="倍" digits={4} value={c.masterScale} disabled={locked} onCommit={v => set({ masterScale: Math.min(1000, Math.max(0.001, v)) })} />
      <NumberField label="从轴缩放" suffix="倍" digits={4} value={c.slaveScale} disabled={locked} onCommit={v => set({ slaveScale: v || c.slaveScale })} />
    </div>
    <p className={styles.hint}>相位 = 主轴缩放 × 主轴位置 + 相位偏移，从轴 = 从轴缩放 × 曲线 + 从轴偏移。相位偏移为正时动作提前。主轴缩放为 2 时，主轴每转走两遍曲线。</p>
    <div className={styles.panelHead}><h3>耦合瞬间</h3></div>
    <dl className={styles.stats}>
      <dt>曲线相位</dt><dd>{start.valid ? fmt(start.phase, 2) + '°' : '不在曲线范围内'}</dd>
      {start.valid && <><dt>从轴目标位置</dt><dd>{fmt(start.target, 2)} {u}</dd>
        <dt>位置跳变</dt><dd data-over={jump || undefined}>{jump ? `${fmt(start.jump, 2)} ${u}` : '无'}</dd>
        <dt>从轴速度</dt><dd>{fmt(start.v, 1)} {unitFor(profile, 'velocity')}</dd></>}
    </dl>
    <div className={styles.segmentActions}>
      {start.valid && jump && c.slaveMode === 'absolute' && <KitButton className={plc.button} disabled={locked}
        onClick={() => set({ slaveStart: round(start.target, 3) })}>从轴起始设为目标位置</KitButton>}
      <KitButton className={plc.button} onClick={show}>查看耦合运行</KitButton>
      {profile.coupling && JSON.stringify(profile.coupling) !== JSON.stringify(defaultCoupling) && <KitButton className={plc.button} disabled={locked}
        onClick={() => edit(p => ({ ...p, coupling: null }))}>恢复默认</KitButton>}
    </div>
  </>
}

/** The slave over real master positions, from just before the coupling point, with one lane per tappet. */
export function CoupledChart({ profile }: { profile: CamProfile }) {
  const [box, size] = useSize<HTMLDivElement>()
  const [cursor, setCursor] = useState<number | null>(null)
  const c = couplingOf(profile), tappets = profile.tappets ?? [], u = unitText[profile.unit]
  const length = profile.cycle / c.masterScale
  const from = c.masterStart - length * 0.15, to = c.masterStart + length * (c.periodic ? 2 : 1.15)
  const data = useMemo(() => Array.from({ length: 1001 }, (_, i) => {
    const x = from + ((to - from) * i) / 1000
    return { x, y: coupled(profile, x).s }
  }), [profile, from, to])
  const range = useMemo(() => rangeOf(data.map(d => d.y)), [data])
  const margin = { left: 76, right: 16, top: 18, bottom: 24 }
  const lane = tappets.length ? Math.min(18, Math.max(6, (size.height * 0.45) / tappets.length)) : 0
  const width = Math.max(10, size.width - margin.left - margin.right)
  const height = Math.max(10, size.height - margin.top - margin.bottom - lane * tappets.length - (tappets.length ? 8 : 0))
  const xPx = (x: number) => margin.left + ((x - from) / (to - from)) * width
  const yPx = (y: number) => margin.top + ((range.max - y) / (range.max - range.min)) * height
  const path = data.map((d, i) => `${i ? 'L' : 'M'}${xPx(d.x).toFixed(1)},${yPx(d.y).toFixed(1)}`).join('')
  const lanesTop = margin.top + height + 8, bottom = margin.top + height + (tappets.length ? 8 + lane * tappets.length : 0)
  // Master positions where the cam passes 0°.
  const origin = (c.masterMode === 'relative' ? c.masterStart : 0) - c.phaseOffset / c.masterScale
  const zeros: number[] = []
  if (c.periodic) for (let n = Math.ceil((c.masterStart - origin) / length - 1e-9); origin + n * length <= to + 1e-9; n++) zeros.push(origin + n * length)
  // Whole quarters of a cam cycle, so the marks fall on round angles.
  const step = length / 4, ticks: number[] = []
  for (let n = Math.ceil(from / step); n * step <= to + 1e-9; n++) ticks.push(n * step)
  const at = cursor === null ? null : coupled(profile, cursor)
  const on = at ? tappets.filter((_, i) => at.tappets[i]).map(t => t.name || '轨道 ' + t.track) : []
  return <div className={styles.coupled}>
    <p className={styles.coupledRead} aria-live="off">{at && cursor !== null
      ? <>主轴 {fmt(cursor, 1)}° · {at.state === 'waiting' ? '未耦合' : `相位 ${fmt(at.phase, 1)}°${at.state === 'done' ? '，已走完' : ''}`} · 从轴 {fmt(at.s, 2)} {u} · {fmt(at.v, 1)} {unitFor(profile, 'velocity')}{on.length > 0 && ' · 接通：' + on.join('、')}</>
      : '横轴是主轴的实际位置，移到图上查看读数'}</p>
    <div ref={box} className={styles.chartBox} data-view="position">
      {size.width > 0 && <svg width={size.width} height={size.height} role="img" aria-label="耦合后的从轴位置和挺杆"
        onPointerMove={event => {
          const px = event.clientX - event.currentTarget.getBoundingClientRect().left
          setCursor(Math.min(to, Math.max(from, from + ((px - margin.left) / width) * (to - from))))
        }} onPointerLeave={() => setCursor(null)}>
        <g className={styles.grid}>
          {ticks.map(value => <g key={'v' + value}><line x1={xPx(value)} x2={xPx(value)} y1={margin.top} y2={bottom} />
            <text x={xPx(value)} y={bottom + 16} textAnchor={to - value < length / 50 ? 'end' : 'middle'}>{fmt(value, length < 20 ? 1 : 0)}°</text></g>)}
          {Array.from({ length: 5 }, (_, i) => {
            const y = margin.top + (height * i) / 4
            return <g key={'h' + i}><line x1={margin.left} x2={margin.left + width} y1={y} y2={y} />
              <text x={margin.left - 8} y={y + 4} textAnchor="end">{fmt(range.max - ((range.max - range.min) * i) / 4, 1)}</text></g>
          })}
        </g>
        <rect className={styles.waiting} x={margin.left} y={margin.top} width={Math.max(0, xPx(c.masterStart) - margin.left)} height={bottom - margin.top} />
        {zeros.map(x => <line key={x} className={styles.multiCursor} x1={xPx(x)} x2={xPx(x)} y1={margin.top} y2={bottom} />)}
        <path className={styles.curve} d={path} />
        <g className={styles.coupleMark}><line x1={xPx(c.masterStart)} x2={xPx(c.masterStart)} y1={margin.top} y2={bottom} />
          <text x={xPx(c.masterStart) + 5} y={12}>耦合 {fmt(c.masterStart, 1)}°</text></g>
        {tappets.map((t, i) => <g key={i} className={styles.lane}>
          <line x1={margin.left} x2={margin.left + width} y1={lanesTop + lane * (i + 1) - 2} y2={lanesTop + lane * (i + 1) - 2} />
          {lane >= 10 && <text x={margin.left - 8} y={lanesTop + lane * (i + 1) - 4} textAnchor="end">{(t.name || '轨道 ' + t.track).slice(0, 6)}</text>}
          {tappetSpans(profile, t, from, to).map((span, k) => <rect key={k} x={xPx(span.from)} y={lanesTop + lane * i + 2}
            width={Math.max(2, xPx(span.to) - xPx(span.from))} height={Math.max(2, lane - 4)} />)}
        </g>)}
        {at && cursor !== null && <g className={styles.cursor}>
          <line x1={xPx(cursor)} x2={xPx(cursor)} y1={margin.top} y2={bottom} /><circle cx={xPx(cursor)} cy={yPx(at.s)} r={3.5} /></g>}
      </svg>}
    </div>
  </div>
}

const defaultTappet = (p: CamProfile): CamTappet => ({
  track: Math.min(32, Math.max(0, ...(p.tappets ?? []).map(t => t.track)) + 1), name: '', mode: 'phase',
  on: round(p.cycle / 4, 2), off: round(p.cycle / 2, 2), duration: 50, leadOn: 0, leadOff: 0,
})

function NameField({ label, value, disabled, onCommit }: { label: string; value: string; disabled: boolean; onCommit(value: string): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <TextField label={label} value={draft ?? value} maxLength={40} disabled={disabled} placeholder="如 喷胶阀" onChange={setDraft}
    onBlur={() => { if (draft !== null && draft.trim() !== value) onCommit(draft.trim()); setDraft(null) }} />
}

/** Cam switches: one row each, edited in place. */
export function TappetTable({ profile, locked, edit }: { profile: CamProfile; locked: boolean; edit: Edit }) {
  const tappets = profile.tappets ?? []
  const change = (index: number, patch: Partial<CamTappet>) => edit(p => ({ ...p, tappets: (p.tappets ?? []).map((t, i) => i === index ? { ...t, ...patch } : t) }))
  const phase = (v: number) => Math.min(profile.cycle, Math.max(0, v)), lead = (v: number) => Math.min(1000, Math.max(0, v))
  const add = <KitButton className={plc.button} disabled={locked || tappets.length >= MAX_TAPPETS}
    onClick={() => edit(p => ({ ...p, tappets: [...(p.tappets ?? []), defaultTappet(p)] }))}><IconPlusOutlineRegular size={14} />添加挺杆</KitButton>
  if (!tappets.length) return <div className={styles.tappetEmpty}>
    <span>挺杆按凸轮相位开关一路输出，例如喷胶阀、吸盘和拍照触发。</span>{add}
  </div>
  return <>
    <table className={`${plc.table} ${styles.segTable} ${styles.tappetTable}`} aria-label="挺杆">
      <thead><tr><th>#</th><th>轨道</th><th>名称</th><th>方式</th><th>接通相位</th><th>断开 / 时长</th><th>接通提前</th><th>断开提前</th><th>额定转速下</th><th /></tr></thead>
      <tbody>{tappets.map((t, i) => {
        const w = tappetWindow(profile, t), label = `挺杆 ${i + 1} `
        return <tr key={i}>
          <td className={plc.muted}>{String(i + 1).padStart(2, '0')}</td>
          <td className={styles.tappetTrack}><NumberField compact label={label + '轨道'} digits={0} value={t.track} disabled={locked} onCommit={v => change(i, { track: Math.round(Math.min(32, Math.max(1, v))) })} /></td>
          <td className={styles.tappetName}><NameField label={label + '名称'} value={t.name} disabled={locked} onCommit={name => change(i, { name })} /></td>
          <td><Select label={label + '方式'} value={t.mode} disabled={locked} onChange={v => change(i, { mode: v === 'time' ? 'time' : 'phase' })}
            options={[{ value: 'phase', label: '按相位' }, { value: 'time', label: '定时' }]} /></td>
          <td><NumberField compact label={label + '接通相位'} suffix="°" value={t.on} disabled={locked} onCommit={v => change(i, { on: phase(v) })} /></td>
          <td>{t.mode === 'time'
            ? <NumberField compact label={label + '时长'} suffix="ms" value={t.duration} disabled={locked} onCommit={v => change(i, { duration: Math.min(60000, Math.max(1, v)) })} />
            : <NumberField compact label={label + '断开相位'} suffix="°" value={t.off} disabled={locked} onCommit={v => change(i, { off: phase(v) })} />}</td>
          <td><NumberField compact label={label + '接通提前'} suffix="ms" value={t.leadOn} disabled={locked} onCommit={v => change(i, { leadOn: lead(v) })} /></td>
          <td>{t.mode === 'time' ? <span className={plc.muted}>—</span>
            : <NumberField compact label={label + '断开提前'} suffix="ms" value={t.leadOff} disabled={locked} onCommit={v => change(i, { leadOff: lead(v) })} />}</td>
          <td className={plc.mono}>{w.span <= 0 ? '不接通' : `${fmt(mod(w.on, profile.cycle), 1)}° 起 ${fmt(w.ms, 1)} ms`}</td>
          <td><KitButton className={plc.iconAction} aria-label={'删除' + label.trim()} disabled={locked}
            onClick={() => edit(p => ({ ...p, tappets: (p.tappets ?? []).filter((_, k) => k !== i) }))}><IconTrashOutlineRegular size={14} /></KitButton></td>
        </tr>
      })}</tbody>
    </table>
    <div className={styles.tappetFoot}>{add}<span className={styles.hint}>提前时间补偿阀和继电器的动作延时，按当前转速换算成相位。断开相位小于接通相位时跨过 0°。</span></div>
  </>
}
