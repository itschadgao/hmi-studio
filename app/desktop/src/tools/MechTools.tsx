import { useState } from 'react'
import { Select, TextField } from '../ui-kit/index.tsx'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import { trimNumber } from './convert.ts'
import {
  airPerCycle, bores, conveyorIssue, conveyorSpeeds, cylinderForce, frequencyZone, G, loadLimit, pickBore, requiredForce, rodOf,
  speedFor, speedNote, strokeTime, travelPerRev, type Conveyor, type LoadKind, type PulleyKind, type SpeedCol, type Stroke,
} from './mechanics.ts'

const num = (text: string) => {
  const t = text.trim().replace(',', '.')
  return t === '' ? NaN : Number(t)
}

function NumField({ label, value, onChange, unit, wide }: { label: string; value: string; onChange(text: string): void; unit?: string; wide?: boolean }) {
  return <label className={`${styles.field} ${wide ? styles.grow : ''}`}><span>{label}</span>
    <span className={styles.fieldInput}>
      <TextField label={label} value={value} onChange={onChange} />
      {unit && <small>{unit}</small>}
    </span></label>
}

// ---------- Belt and roller ----------

const speedCols: { col: SpeedCol; title: string; unit: string; digits: number }[] = [
  { col: 'line', title: '线速度', unit: 'm/min', digits: 3 },
  { col: 'motor', title: '电机转速', unit: 'rpm', digits: 1 },
  { col: 'hz', title: '变频器频率', unit: 'Hz', digits: 2 },
]

export function BeltTool() {
  const [kind, setKind] = useState<PulleyKind>('drum')
  const [diameter, setDiameter] = useState('100')
  const [teeth, setTeeth] = useState('30')
  const [pitch, setPitch] = useState('5')
  const [ratio, setRatio] = useState('20')
  const [ratedHz, setRatedHz] = useState('50')
  const [ratedRpm, setRatedRpm] = useState('1450')
  const [anchor, setAnchor] = useState<{ col: SpeedCol; text: string }>({ col: 'line', text: '20' })

  const conveyor: Conveyor = { kind, diameter: num(diameter), teeth: num(teeth), pitch: num(pitch), ratio: num(ratio), ratedHz: num(ratedHz), ratedRpm: num(ratedRpm) }
  const issue = conveyorIssue(conveyor)
  const value = num(anchor.text)
  const speeds = !issue && Number.isFinite(value) ? conveyorSpeeds(conveyor, anchor.col, value) : null
  const zone = speeds ? frequencyZone(speeds.hz, conveyor.ratedHz) : null
  const shown = (col: SpeedCol, digits: number) => anchor.col === col ? anchor.text : speeds ? trimNumber(speeds[col], digits) : ''
  const perHz = !issue ? conveyorSpeeds(conveyor, 'hz', 1).line : NaN
  const steps = !issue ? [0.2, 0.4, 0.6, 0.8, 1].map(f => conveyorSpeeds(conveyor, 'hz', f * conveyor.ratedHz)) : []

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>皮带与滚筒</h2>
      <span>输送线的线速度、电机转速和变频器频率互相换算。在任意一栏输入，另外两栏随之计算。</span>
    </div>
    <div className={styles.inputs}>
      <label className={styles.field}><span>传动件</span>
        <Select label="传动件" value={kind} onChange={v => setKind(v as PulleyKind)}
          options={[{ value: 'drum', label: '滚筒（按直径）' }, { value: 'timing', label: '同步带轮（齿数 × 节距）' }]} /></label>
      {kind === 'drum' ? <NumField label="滚筒直径" value={diameter} onChange={setDiameter} unit="mm" />
        : <>
          <NumField label="带轮齿数" value={teeth} onChange={setTeeth} unit="齿" />
          <NumField label="齿距" value={pitch} onChange={setPitch} unit="mm" />
        </>}
      <NumField label="减速比（电机 : 滚筒）" value={ratio} onChange={setRatio} unit=": 1" />
      <NumField label="电机额定频率" value={ratedHz} onChange={setRatedHz} unit="Hz" />
      <NumField label="电机额定转速" value={ratedRpm} onChange={setRatedRpm} unit="rpm" />
    </div>
    <div className={styles.linked} role="group" aria-label="速度">
      {speedCols.map((s, i) => [
        i > 0 && <span key={s.col + '-link'} className={styles.link} aria-hidden="true">⇄</span>,
        <div key={s.col} className={styles.column} data-active={anchor.col === s.col || undefined}>
          <h3>{s.title}</h3>
          <label className={`${styles.field} ${styles.current}`}><span>当前值</span>
            <span className={styles.fieldInput}>
              <TextField label={s.title} value={shown(s.col, s.digits)} onChange={text => setAnchor({ col: s.col, text })} />
              <small>{s.unit}</small>
            </span></label>
        </div>,
      ])}
    </div>
    {issue ? <p className={plc.error} role="alert">{issue}</p>
      : !speeds ? <p className={plc.error} role="alert">当前值不是有效数字。</p>
      : <>
        <p className={styles.status} data-level={zone!.level} role="status">
          <strong>{trimNumber(speeds.line / 60, 4)}</strong><span>m/s</span><span>{zone!.text}</span>
        </p>
        <dl className={styles.facts}>
          <div><dt>滚筒转速</dt><dd>{trimNumber(speeds.drum, 2)} rpm</dd></div>
          <div><dt>滚筒一圈行程</dt><dd>{trimNumber(travelPerRev(conveyor), 2)} mm</dd></div>
          <div><dt>电机一圈行程</dt><dd>{trimNumber(travelPerRev(conveyor) / conveyor.ratio, 3)} mm</dd></div>
          <div><dt>每 1 Hz 线速度</dt><dd>{trimNumber(perHz, 4)} m/min</dd></div>
        </dl>
        <section className={styles.panel} aria-labelledby="belt-steps">
          <div className={styles.panelHead}>
            <h3 id="belt-steps">频率对照</h3>
            <span>按电机铭牌线性折算，未计电机转差随负载的变化；滚筒直径按实际包带后的外径填写更准。点击一行设为当前值。</span>
          </div>
          <div className={`${plc.card} ${styles.points}`}>
            <table className={plc.table} aria-labelledby="belt-steps">
              <thead><tr><th className={plc.num}>频率 Hz</th><th className={plc.num}>电机 rpm</th><th className={plc.num}>滚筒 rpm</th>
                <th className={plc.num}>线速度 m/min</th><th className={plc.num}>线速度 m/s</th></tr></thead>
              <tbody>{steps.map(s => <tr key={s.hz} tabIndex={0} className={plc.clickable} onClick={() => setAnchor({ col: 'hz', text: trimNumber(s.hz, 2) })}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setAnchor({ col: 'hz', text: trimNumber(s.hz, 2) }) } }}>
                <td className={plc.num}>{trimNumber(s.hz, 2)}</td><td className={plc.num}>{trimNumber(s.motor, 1)}</td>
                <td className={plc.num}>{trimNumber(s.drum, 2)}</td><td className={plc.num}>{trimNumber(s.line, 3)}</td>
                <td className={plc.num}>{trimNumber(s.line / 60, 4)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
      </>}
  </div>
}

// ---------- Pneumatic cylinder ----------

const kgf = (n: number) => trimNumber(n / G, 1)
/** Two bores either side of the chosen and the suggested one, so the table stays short. */
function nearBores(bore: number, best: number | null) {
  const at = (b: number) => bores.indexOf(b as typeof bores[number])
  const lo = Math.min(at(bore), best ? at(best) : at(bore)), hi = Math.max(at(bore), best ? at(best) : bores.length - 1)
  return bores.slice(Math.max(0, lo - 2), Math.min(bores.length, hi + 3))
}
const loadKinds: { key: LoadKind; label: string }[] = [
  { key: 'lift', label: '垂直举升' },
  { key: 'slide', label: '水平滑动' },
  { key: 'force', label: '夹紧 / 压装' },
]

export function CylinderTool() {
  const [bore, setBore] = useState(40)
  const [rod, setRod] = useState('16')
  const [pressure, setPressure] = useState('0.5')
  const [load, setLoad] = useState<LoadKind>('lift')
  const [mass, setMass] = useState('20')
  const [friction, setFriction] = useState('0.3')
  const [force, setForce] = useState('500')
  const [stroke, setStroke] = useState<Stroke>('push')
  const [length, setLength] = useState('100')
  const [timeBy, setTimeBy] = useState<'speed' | 'time'>('speed')
  const [speed, setSpeed] = useState('200')
  const [time, setTime] = useState('0.6')
  const [response, setResponse] = useState('20')
  const [rate, setRate] = useState('10')

  const p = num(pressure), d = num(rod), m = num(mass), mu = num(friction), f = num(force)
  const L = num(length), resp = num(response), n = num(rate)
  const chooseBore = (b: number) => { setBore(b); setRod(String(rodOf[b] ?? '')) }

  const forceIssue = !(p > 0 && p <= 1.6) ? '工作压力要在 0 到 1.6 MPa 之间（表压）。'
    : !(d >= 0 && d < bore) ? '活塞杆径要小于缸径。'
    : load === 'force' ? (!(f > 0) ? '所需力要大于 0。' : null)
    : !(m > 0) ? '负载质量要大于 0。'
    : load === 'slide' && !(mu > 0 && mu <= 1) ? '摩擦系数要在 0 到 1 之间。' : null
  const theory = cylinderForce(bore, d, p)
  const need = requiredForce(load, m, mu, f)
  const available = stroke === 'push' ? theory.push : theory.pull
  const rateOf = need / available
  const limit = loadLimit[load]
  const best = forceIssue ? null : pickBore(need, p, stroke, limit)
  const level = rateOf > 1 ? 'error' : rateOf > limit ? 'warn' : 'ok'
  const verdict = rateOf > 1 ? '推不动：所需力超过理论出力' : rateOf > limit ? `高于 ${limit * 100}% 的建议负载率，动作会慢且不稳` : `不超过 ${limit * 100}% 的建议负载率`

  const motionIssue = !(L > 0) ? '行程要大于 0。' : !(resp >= 0) ? '阀响应时间不能为负。' : null
  const v = timeBy === 'speed' ? num(speed) : speedFor({ stroke: L, response: resp }, num(time))
  const t = timeBy === 'speed' ? strokeTime({ stroke: L, speed: v, response: resp }) : num(time)
  const timeIssue = motionIssue ?? (timeBy === 'speed' ? (!(v > 0) ? '平均速度要大于 0。' : null)
    : !(num(time) > 0) ? '动作时间要大于 0。' : !Number.isFinite(v) ? `动作时间要长于阀响应时间 ${trimNumber(resp, 0)} ms。` : null)
  const sNote = !timeIssue ? speedNote(v) : null
  const air = !forceIssue && !motionIssue ? airPerCycle(bore, d, L, p) : NaN
  const energy = load !== 'force' && m > 0 && v > 0 ? m * (v / 1000) ** 2 / 2 : NaN

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>气缸出力与动作时间</h2>
      <span>按缸径和压力算理论出力，核对负载率；按行程和速度粗算动作时间和耗气量。结果用于初选，定型请对照气缸样本。</span>
    </div>

    <section className={styles.panel} aria-labelledby="cyl-force">
      <div className={styles.panelHead}><h3 id="cyl-force">出力</h3></div>
      <div className={styles.inputs}>
        <label className={styles.field}><span>缸径</span>
          <Select label="缸径" value={String(bore)} options={bores.map(b => ({ value: String(b), label: `ø${b} mm` }))} onChange={v => chooseBore(Number(v))} /></label>
        <NumField label="活塞杆径" value={rod} onChange={setRod} unit="mm" />
        <NumField label="工作压力" value={pressure} onChange={setPressure} unit="MPa" />
        <div className={styles.field}><span>工作方向</span>
          <div className={plc.segmented} role="group" aria-label="工作方向">
            <button type="button" aria-pressed={stroke === 'push'} onClick={() => setStroke('push')}>伸出（推）</button>
            <button type="button" aria-pressed={stroke === 'pull'} onClick={() => setStroke('pull')}>缩回（拉）</button>
          </div>
        </div>
      </div>
      <div className={styles.inputs}>
        <div className={styles.field}><span>负载</span>
          <div className={plc.segmented} role="group" aria-label="负载方式">
            {loadKinds.map(k => <button key={k.key} type="button" aria-pressed={load === k.key} onClick={() => setLoad(k.key)}>{k.label}</button>)}
          </div>
        </div>
        {load === 'force' ? <NumField label="所需力" value={force} onChange={setForce} unit="N" />
          : <NumField label="负载质量" value={mass} onChange={setMass} unit="kg" />}
        {load === 'slide' && <NumField label="摩擦系数" value={friction} onChange={setFriction} />}
      </div>
      {load === 'slide' && <p className={styles.hint}>摩擦系数：直线导轨约 0.01–0.05，滑动导轨约 0.1–0.3，物料在台面上推动约 0.3–0.5。</p>}
      {forceIssue ? <p className={plc.error} role="alert">{forceIssue}</p> : <>
        <p className={styles.status} data-level={level} role="status">
          <strong>{trimNumber(rateOf * 100, 1)} %</strong><span>负载率（所需 {trimNumber(need, 1)} N ÷ 理论 {trimNumber(available, 1)} N）</span><span>{verdict}</span>
        </p>
        <dl className={styles.facts}>
          <div><dt>理论推力</dt><dd>{trimNumber(theory.push, 0)} N <small>{kgf(theory.push)} kgf</small></dd></div>
          <div><dt>理论拉力</dt><dd>{trimNumber(theory.pull, 0)} N <small>{kgf(theory.pull)} kgf</small></dd></div>
          <div><dt>建议可用出力</dt><dd>{trimNumber(available * limit, 0)} N <small>× {limit * 100}%</small></dd></div>
          <div><dt>建议缸径</dt><dd>{best ? `ø${best} mm` : '超过 ø200'}</dd></div>
        </dl>
        <section className={styles.panel} aria-labelledby="cyl-bores">
          <div className={styles.panelHead}>
            <h3 id="cyl-bores">缸径对照</h3>
            <span>{trimNumber(p, 2)} MPa 下，按标准杆径计算，列出当前和建议缸径附近的规格。负载率建议：运动负载 ≤ 50%，夹紧等静态出力 ≤ 70%。点击一行选用该缸径。</span>
          </div>
          <div className={`${plc.card} ${styles.points}`}>
            <table className={plc.table} aria-labelledby="cyl-bores">
              <thead><tr><th className={plc.num}>缸径</th><th className={plc.num}>杆径</th><th className={plc.num}>推力 N</th><th className={plc.num}>拉力 N</th>
                <th className={plc.num}>负载率</th></tr></thead>
              <tbody>{nearBores(bore, best).map(b => {
                const bf = cylinderForce(b, rodOf[b]!, p), r = need / (stroke === 'push' ? bf.push : bf.pull)
                return <tr key={b} tabIndex={0} className={plc.clickable} aria-selected={b === bore} data-likely={b === best || undefined}
                  onClick={() => chooseBore(b)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseBore(b) } }}>
                  <td className={plc.num}>{b === best && <span className={styles.tag}>建议</span>}ø{b}</td><td className={plc.num}>{rodOf[b]}</td>
                  <td className={plc.num}>{trimNumber(bf.push, 0)}</td><td className={plc.num}>{trimNumber(bf.pull, 0)}</td>
                  <td className={plc.num} data-level={r > 1 ? 'error' : r > limit ? 'warn' : 'ok'}>{trimNumber(r * 100, 1)} %</td>
                </tr>
              })}</tbody>
            </table>
          </div>
        </section>
      </>}
    </section>

    <section className={styles.panel} aria-labelledby="cyl-time">
      <div className={styles.panelHead}>
        <h3 id="cyl-time">动作时间与耗气量</h3>
        <span>平均速度由调速阀、阀和配管通径决定，这里按给定速度粗算；时间 = 阀响应 + 行程 ÷ 平均速度。</span>
      </div>
      <div className={styles.inputs}>
        <NumField label="行程" value={length} onChange={setLength} unit="mm" />
        <div className={styles.field}><span>已知</span>
          <div className={plc.segmented} role="group" aria-label="已知量">
            <button type="button" aria-pressed={timeBy === 'speed'} onClick={() => setTimeBy('speed')}>平均速度</button>
            <button type="button" aria-pressed={timeBy === 'time'} onClick={() => setTimeBy('time')}>动作时间</button>
          </div>
        </div>
        {timeBy === 'speed' ? <NumField label="平均速度" value={speed} onChange={setSpeed} unit="mm/s" />
          : <NumField label="动作时间" value={time} onChange={setTime} unit="s" />}
        <NumField label="阀响应时间" value={response} onChange={setResponse} unit="ms" />
        <NumField label="每分钟动作次数" value={rate} onChange={setRate} unit="次" />
      </div>
      {timeIssue ? <p className={plc.error} role="alert">{timeIssue}</p> : <>
        <p className={styles.status} data-level={sNote!.level} role="status">
          <strong>{timeBy === 'speed' ? `${trimNumber(t, 3)} s` : `${trimNumber(v, 0)} mm/s`}</strong>
          <span>{timeBy === 'speed' ? '单程动作时间' : '需要的平均速度'}</span><span>{sNote!.text}</span>
        </p>
        <dl className={styles.facts}>
          <div><dt>往返时间</dt><dd>{trimNumber(2 * t, 3)} s</dd></div>
          <div><dt>每分钟最多往返</dt><dd>{trimNumber(Math.floor(60 / (2 * t)), 0)} 次</dd></div>
          <div><dt>每次往返耗气</dt><dd>{Number.isFinite(air) ? `${trimNumber(air, 3)} L` : '—'} <small>ANR</small></dd></div>
          <div><dt>耗气量</dt><dd>{Number.isFinite(air) && n >= 0 ? `${trimNumber(air * n, 1)} L/min` : '—'} <small>ANR</small></dd></div>
        </dl>
        <p className={styles.hint}>
          {n > 60 / (2 * t) && `每分钟 ${trimNumber(n, 0)} 次超过了按当前速度能做到的往返次数。`}
          {Number.isFinite(energy) && `负载末端动能约 ${trimNumber(energy, 3)} J（按平均速度，实际撞击速度更高），请对照样本中缓冲允许的动能。`}
          耗气量不含配管容积，空压机选型时再留 20%–30% 余量。
        </p>
      </>}
    </section>
  </div>
}
