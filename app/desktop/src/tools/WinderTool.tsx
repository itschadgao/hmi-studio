import { useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../ui-kit/index.tsx'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import { CodeBlock } from './CodeBlock.tsx'
import { LineChart } from './LineChart.tsx'
import { trimNumber } from './convert.ts'
import { analyse, defaultWinder, diameters, materials, ratioRange, rollAt, winderCode, winderIssue, type RollPoint, type WindMode, type Winder } from './winder.ts'

type Field = Exclude<keyof Winder, 'mode'>
type Texts = Record<Field, string>
const toTexts = (w: Winder) => Object.fromEntries(Object.entries(w).filter(([k]) => k !== 'mode').map(([k, v]) => [k, String(v)])) as Texts
const num = (text: string) => {
  const t = text.trim().replace(',', '.')
  return t === '' ? NaN : Number(t)
}

const sections: { title: string; fields: [Field, string, string][] }[] = [
  { title: '材料与卷', fields: [['thickness', '材料厚度', 'mm'], ['width', '幅宽', 'mm'], ['density', '密度', 'g/cm³'],
    ['core', '空卷直径', 'mm'], ['full', '满卷直径', 'mm'], ['coreInertia', '卷芯与轴惯量', 'kg·m²']] },
  { title: '工艺', fields: [['speed', '线速度', 'm/min'], ['accelTime', '加速时间', 's'], ['stopTime', '急停时间', 's'],
    ['tension', '张力（空卷）', 'N'], ['taper', '锥度（满卷降低）', '%']] },
  { title: '传动与电机', fields: [['ratio', '减速比（电机 : 卷轴）', ': 1'], ['efficiency', '传动效率', '%'], ['friction', '摩擦转矩（电机侧）', 'N·m'],
    ['motorInertia', '电机与减速机惯量', 'kg·m²'], ['ratedTorque', '额定转矩', 'N·m'], ['maxTorque', '最大转矩', 'N·m'],
    ['ratedSpeed', '额定转速', 'rpm'], ['maxSpeed', '最高转速', 'rpm']] },
]
const t2 = (v: number) => trimNumber(v, 2)

export function WinderTool({ initial, onSimulate }: { initial?: Winder | undefined; onSimulate?(w: Winder): void }) {
  const [mode, setMode] = useState<WindMode>(initial?.mode ?? 'rewind')
  const [texts, setTexts] = useState<Texts>(() => toTexts(initial ?? defaultWinder))
  const [material, setMaterial] = useState(initial ? materials.find(m => m.density === initial.density && m.thickness === initial.thickness)?.key ?? 'custom' : 'bopp')
  const set = (field: Field, text: string) => {
    setTexts(t => ({ ...t, [field]: text }))
    if (field === 'density' || field === 'thickness') setMaterial('custom')
  }
  const winder = useMemo(() => ({ mode, ...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, num(v)])) }) as Winder, [mode, texts])
  const issue = winderIssue(winder)
  const result = useMemo(() => issue ? null : analyse(winder), [winder, issue])
  const range = useMemo(() => issue ? null : ratioRange(winder), [winder, issue])

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>收放卷与张力</h2>
      <span>卷径从空卷变到满卷时，按恒线速度算电机转速，按张力、锥度、惯量和摩擦算电机转矩，校核电机在整个卷径范围内是否够用。</span>
    </div>
    <div className={plc.segmented} role="group" aria-label="方式">
      <button type="button" aria-pressed={mode === 'rewind'} onClick={() => setMode('rewind')}>收卷</button>
      <button type="button" aria-pressed={mode === 'unwind'} onClick={() => setMode('unwind')}>放卷</button>
    </div>
    {onSimulate && <div><KitButton className={plc.button} disabled={!!issue} onClick={() => onSimulate(winder)}>带入张力闭环</KitButton></div>}
    {sections.map(sec => <section key={sec.title} className={styles.group} aria-label={sec.title}>
      <h3>{sec.title}</h3>
      <div className={styles.inputs}>
        {sec.title === '材料与卷' && <label className={styles.field}><span>材料</span>
          <Select label="材料" value={material} onChange={key => {
            setMaterial(key)
            const m = materials.find(item => item.key === key)
            if (m) setTexts(t => ({ ...t, density: String(m.density), thickness: String(m.thickness) }))
          }} options={[...materials.map(m => ({ value: m.key, label: m.label })), { value: 'custom', label: '自定义' }]} /></label>}
        {sec.fields.map(([field, label, unit]) => <label key={field} className={styles.field}><span>{label}</span>
          <span className={styles.fieldInput}>
            <TextField label={label} value={texts[field]} onChange={text => set(field, text)} />
            <small>{unit}</small>
          </span></label>)}
      </div>
    </section>)}
    {issue || !result ? <p className={plc.error} role="alert">{issue}</p> : <Results winder={winder} result={result} range={range}
      onRatio={ratio => set('ratio', trimNumber(ratio, 2))} />}
  </div>
}

function Results({ winder: w, result: r, range, onRatio }: {
  winder: Winder; result: ReturnType<typeof analyse>; range: ReturnType<typeof ratioRange>; onRatio(ratio: number): void
}) {
  const worst = r.checks.some(c => c.level === 'error') ? 'error' : r.checks.some(c => c.level === 'warn') ? 'warn' : 'ok'
  const core = r.points[0]!, full = r.points.at(-1)!
  const rows = diameters(w, 8).map(d => rollAt(w, d))
  const peakShare = Math.abs(r.peak.value) / r.peak.maxAvail * 100
  return <>
    <p className={styles.status} data-level={worst} role="status">
      <strong>{trimNumber(peakShare, 0)} %</strong><span>峰值转矩占最大转矩（{r.peak.case === 'accel' ? '加速' : '急停'}、卷径 {trimNumber(r.peak.diameter, 0)} mm）</span>
      <span>{worst === 'error' ? '电机不够用' : worst === 'warn' ? '可用，有需要注意的地方' : '电机够用'}</span>
    </p>
    {r.checks.filter(c => c.level !== 'ok').length > 0 && <ul className={styles.checks}>
      {r.checks.filter(c => c.level !== 'ok').map(c => <li key={c.text} data-level={c.level}>{c.text}</li>)}
    </ul>}
    <dl className={styles.facts}>
      <div><dt>满卷长度</dt><dd>{trimNumber(r.length, 0)} m</dd></div>
      <div><dt>满卷重量</dt><dd>{trimNumber(r.fullMass, 1)} kg</dd></div>
      <div><dt>{w.mode === 'rewind' ? '收满' : '放完'}时间</dt><dd>{trimNumber(r.windTime, 1)} min</dd></div>
      <div><dt>层数</dt><dd>{trimNumber(r.layers, 0)}</dd></div>
      <div><dt>电机转速 空卷 → 满卷</dt><dd>{trimNumber(core.motorRpm, 0)} → {trimNumber(full.motorRpm, 0)} <small>rpm</small></dd></div>
      <div><dt>张力转矩 空卷 → 满卷</dt><dd>{t2(Math.abs(core.tensionTorque))} → {t2(Math.abs(full.tensionTorque))} <small>N·m</small></dd></div>
      <div><dt>单位幅宽张力</dt><dd>{trimNumber(w.tension / w.width * 10, 2)} <small>N/cm</small></dd></div>
      <div><dt>{w.mode === 'unwind' ? '持续回馈功率' : '急停回馈能量'}</dt>
        <dd>{w.mode === 'unwind' ? `${trimNumber(r.regenPower / 1000, 2)} kW` : `${trimNumber(r.stopEnergy / 1000, 2)} kJ`}</dd></div>
    </dl>
    {range ? <p className={styles.verdict}>
      可行减速比 <strong>{trimNumber(range.lo, 1)} – {trimNumber(range.hi, 1)}</strong>，转矩和转速余量最均衡的是 <strong>{trimNumber(range.best, 2)}</strong>。
      {Math.abs(range.best - w.ratio) / w.ratio > 0.05 && <KitButton className={`${plc.button} ${styles.apply}`} onClick={() => onRatio(range.best)}>套用</KitButton>}
    </p> : <p className={plc.error}>在 1 到 200 的减速比内都满足不了转速和转矩：换大一号电机，或降低线速度、延长加减速时间。</p>}
    <div className={styles.charts}>
      <LineChart id="winder-speed" title="电机转速" unit="rpm" xLabel="卷径 mm" xs={r.points.map(p => p.diameter)} series={[
        { label: '电机转速', kind: 'main', values: r.points.map(p => p.motorRpm) },
        { label: '额定转速', kind: 'rated', values: r.points.map(() => w.ratedSpeed) },
        { label: '最高转速', kind: 'max', values: r.points.map(() => w.maxSpeed) },
      ]} />
      <LineChart id="winder-torque" title="电机转矩" unit="N·m" xLabel="卷径 mm" xs={r.points.map(p => p.diameter)}
        mirror={w.mode === 'unwind' || r.points.some(p => p.stop < -0.3 * p.maxAvail)} series={[
        { label: '匀速', kind: 'main', values: r.points.map(p => p.steady) },
        { label: '加速', kind: 'accel', values: r.points.map(p => p.accel) },
        { label: '急停', kind: 'stop', values: r.points.map(p => p.stop) },
        { label: '额定可用', kind: 'rated', values: r.points.map(p => p.ratedAvail) },
        { label: '最大可用', kind: 'max', values: r.points.map(p => p.maxAvail) },
      ]} />
    </div>
    <section className={styles.panel} aria-labelledby="winder-table">
      <div className={styles.panelHead}>
        <h3 id="winder-table">各卷径</h3>
        <span>转矩为电机轴上的值，正为与转向相同、负为制动；可用转矩在额定转速以上按弱磁下降。超出可用转矩的格子标红。</span>
      </div>
      <div className={plc.card}>
        <table className={plc.table} aria-labelledby="winder-table">
          <thead><tr><th className={plc.num}>卷径 mm</th><th className={plc.num}>张力 N</th><th className={plc.num}>卷轴 rpm</th><th className={plc.num}>电机 rpm</th>
            <th className={plc.num}>惯量 kg·m²</th><th className={plc.num}>匀速 N·m</th><th className={plc.num}>加速 N·m</th><th className={plc.num}>急停 N·m</th>
            <th className={plc.num}>可用 额定 / 最大</th></tr></thead>
          <tbody>{rows.map(p => <TorqueRow key={p.diameter} p={p} maxSpeed={w.maxSpeed} />)}</tbody>
        </table>
      </div>
    </section>
    <WinderCode winder={w} />
  </>
}

function TorqueRow({ p, maxSpeed }: { p: RollPoint; maxSpeed: number }) {
  const level = (v: number, limit: number) => Math.abs(v) > limit ? 'error' : undefined
  return <tr>
    <td className={plc.num}>{trimNumber(p.diameter, 0)}</td>
    <td className={plc.num}>{trimNumber(p.tension, 1)}</td>
    <td className={plc.num}>{trimNumber(p.rollRpm, 1)}</td>
    <td className={plc.num} data-level={level(p.motorRpm, maxSpeed)}>{trimNumber(p.motorRpm, 0)}</td>
    <td className={plc.num}>{trimNumber(p.inertia, 4)}</td>
    <td className={plc.num} data-level={level(p.steady, p.ratedAvail)}>{t2(p.steady)}</td>
    <td className={plc.num} data-level={level(p.accel, p.maxAvail)}>{t2(p.accel)}</td>
    <td className={plc.num} data-level={level(p.stop, p.maxAvail)}>{t2(p.stop)}</td>
    <td className={plc.num}>{t2(p.ratedAvail)} / {t2(p.maxAvail)}</td>
  </tr>
}

function WinderCode({ winder }: { winder: Winder }) {
  const [lang, setLang] = useState<'scl' | 'st'>('scl')
  const [name, setName] = useState('FB_Winder')
  const fb = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'FB_Winder'
  return <section className={styles.panel} aria-labelledby="winder-code">
    <div className={styles.panelHead}>
      <h3 id="winder-code">功能块</h3>
      <span>按线速度和电机转速算卷径（低速时保持、滤波、每圈最多变两层），按锥度算张力，加上摩擦和惯量补偿给出电机转矩。
        TorqueSet 可作转矩模式的给定，也可用于“速度超前 + 转矩限幅”方式的转矩上限；LineAccel 接线速度斜坡的加速度。上面的参数已作为默认值写入。</span>
    </div>
    <div className={styles.codeTools}>
      <div className={plc.segmented} role="group" aria-label="语言">
        <button type="button" aria-pressed={lang === 'scl'} onClick={() => setLang('scl')}>博途 SCL</button>
        <button type="button" aria-pressed={lang === 'st'} onClick={() => setLang('st')}>CODESYS ST</button>
      </div>
      <label className={styles.inline}><span>功能块名</span><TextField label="功能块名" value={name} maxLength={64} onChange={setName} /></label>
    </div>
    <CodeBlock code={winderCode(lang, winder, fb)} label="收放卷功能块" />
  </section>
}
