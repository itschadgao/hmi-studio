import { useId, useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../ui-kit/index.tsx'
import { IconPlusOutlineRegular, IconTrashOutlineRegular } from '../ui-primitives.ts'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import { usePlotSize } from './usePlotWidth.ts'
import { ProjectParameters } from './ProjectParameters.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import { LineChart } from './LineChart.tsx'
import { trimNumber } from './convert.ts'
import {
  camCode, cutLaws, cutterIssue, defaultFlying, defaultRotary, maxLineSpeed, minCutLength, partName, planCut,
  type CutKind, type CutLaw, type Cutter, type CutPlan,
} from './cutting.ts'
import { commandTable, planPath, speedAt, templates, trace, type CornerMode, type PathJob, type PathPlan, type SegKind } from './path.ts'

const num = (text: string) => {
  const t = text.trim().replace(',', '.')
  return t === '' ? NaN : Number(t)
}
function NumField({ label, value, onChange, unit, hint }: { label: string; value: string; onChange(text: string): void; unit: string; hint?: string }) {
  const hintId = useId()
  return <label className={styles.field}><span>{label}</span>
    <span className={styles.fieldInput}><TextField label={label} value={value} onChange={onChange} describedBy={hint ? hintId : undefined} /><small>{unit}</small></span>
    {hint && <small id={hintId}>{hint}</small>}</label>
}
function Cell({ label, value, onChange }: { label: string; value: string; onChange(text: string): void }) {
  return <span className={styles.cellInput}><TextField label={label} value={value} onChange={onChange} /></span>
}
function Checks({ checks }: { checks: { level: string; text: string }[] }) {
  const shown = checks.filter(c => c.level !== 'ok')
  return shown.length ? <ul className={styles.checks}>{shown.map(c => <li key={c.text} data-level={c.level}>{c.text}</li>)}</ul> : null
}
const f = (v: number, d = 2) => trimNumber(v, d)
/** Load inertia at the motor shaft: knife roll through the gearbox, or carriage mass through the lead. */
const loadInertia = (c: Cutter) => c.kind === 'rotary' ? c.knifeInertia / c.ratio ** 2 : c.mass * (c.lead / 1000 / (2 * Math.PI)) ** 2

// ---------- Cut to length ----------

type CutField = Exclude<keyof Cutter, 'kind' | 'law'>
type CutTexts = Record<CutField, string>
const cutTexts = (c: Cutter) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'kind' && k !== 'law').map(([k, v]) => [k, String(v)])) as CutTexts
const cutGroups: Record<CutKind, { title: string; fields: [CutField, string, string][] }[]> = {
  rotary: [
    { title: '工艺', fields: [['speed', '线速度', 'm/min'], ['length', '切长', 'mm']] },
    { title: '刀辊', fields: [['diameter', '刀尖圆直径', 'mm'], ['knives', '刀数', '把'], ['syncAngle', '同步角', '°'], ['knifeInertia', '刀辊惯量', 'kg·m²'], ['ratio', '减速比（电机 : 刀辊）', ': 1']] },
    { title: '电机', fields: [['motorInertia', '电机惯量', 'kg·m²'], ['ratedTorque', '额定转矩', 'N·m'], ['maxTorque', '最大转矩', 'N·m'], ['maxSpeed', '最高转速', 'rpm']] },
  ],
  flying: [
    { title: '工艺', fields: [['speed', '线速度', 'm/min'], ['length', '切长', 'mm'], ['syncLength', '同步长度（锯切时随行）', 'mm']] },
    { title: '滑台', fields: [['accelLimit', '加速度上限', 'm/s²'], ['stroke', '可用行程', 'mm'], ['mass', '滑台质量', 'kg'], ['lead', '电机一圈行程', 'mm']] },
    { title: '电机', fields: [['motorInertia', '电机惯量', 'kg·m²'], ['ratedTorque', '额定转矩', 'N·m'], ['maxTorque', '最大转矩', 'N·m'], ['maxSpeed', '最高转速', 'rpm']] },
  ],
}
const modeText: Record<CutPlan['mode'], string> = {
  equal: '等长切：刀辊一圈正好一刀，全程同步', short: '短切：切长小于刀距，刀辊在同步区外加速追赶',
  long: '长切：切长大于刀距，刀辊在同步区外减速等待', stop: '长切：刀辊在同步区外停下等待', flying: '追剪：加速追上—同步锯切—减速—返回原点',
}

export function CutTool({ initial, onSimulate }: { initial?: Cutter | undefined; onSimulate?(c: Cutter): void }) {
  const [kind, setKind] = useState<CutKind>(initial?.kind ?? 'rotary')
  const [law, setLaw] = useState<CutLaw>(initial?.law ?? 'poly7')
  const [texts, setTexts] = useState<Record<CutKind, CutTexts>>({
    rotary: cutTexts(initial?.kind === 'rotary' ? initial : defaultRotary), flying: cutTexts(initial?.kind === 'flying' ? initial : defaultFlying),
  })
  const t = texts[kind]
  const set = (field: CutField, text: string) => setTexts(all => ({ ...all, [kind]: { ...all[kind], [field]: text } }))
  const cutter = useMemo(() => ({ kind, law, ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, num(v)])) }) as Cutter, [kind, law, t])
  const issue = cutterIssue(cutter)
  const plan = useMemo(() => issue ? null : planCut(cutter), [cutter, issue])
  const limits = useMemo(() => issue ? null : { speed: maxLineSpeed(cutter), length: minCutLength(cutter) }, [cutter, issue])

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>定长切断</h2>
      <span>旋切刀辊或追剪滑台在同步区以线速度随行切断，同步区外按凸轮追赶或返回。按切长和线速度算出凸轮、速度、加速度和电机负荷，找出能跑的最高线速度和最短切长。</span>
    </div>
    <div className={plc.segmented} role="group" aria-label="切断方式">
      <button type="button" aria-pressed={kind === 'rotary'} onClick={() => setKind('rotary')}>旋切（刀辊）</button>
      <button type="button" aria-pressed={kind === 'flying'} onClick={() => setKind('flying')}>追剪（滑台往复）</button>
    </div>
    {onSimulate && <div><KitButton className={plc.button} disabled={!!issue} onClick={() => onSimulate(cutter)}>带入色标纠偏</KitButton></div>}
    {cutGroups[kind].map(g => <section key={g.title} className={styles.group} aria-label={g.title}>
      <h3>{g.title}</h3>
      <div className={styles.inputs}>
        {g.fields.map(([field, label, unit]) => <NumField key={field} label={label} unit={unit} value={t[field]} onChange={text => set(field, text)} />)}
        {g.title === '工艺' && <label className={styles.field}><span>过渡规律</span>
          <Select label="过渡规律" value={law} options={cutLaws.map(l => ({ value: l.key, label: l.label }))} onChange={v => setLaw(v as CutLaw)} /></label>}
      </div>
    </section>)}
    {issue || !plan ? <p className={plc.error} role="alert">{issue}</p> : <CutResults cutter={cutter} plan={plan} limits={limits!}
      onLimit={(field, v) => set(field, String(v))} />}
  </div>
}

function CutResults({ cutter: c, plan: p, limits, onLimit }: {
  cutter: Cutter; plan: CutPlan; limits: { speed: number | null; length: number | null }; onLimit(field: 'speed' | 'length', value: number): void
}) {
  const level = p.checks.some(x => x.level === 'error') ? 'error' : p.checks.some(x => x.level === 'warn') ? 'warn' : 'ok'
  const xs = p.samples.map(s => s.x)
  const rotary = c.kind === 'rotary'
  return <>
    <p className={styles.status} data-level={level} role="status">
      <strong>{f(p.cutsPerMin, 1)}</strong><span>刀/min，每刀 {f(p.cycleTime * 1000, 0)} ms · {modeText[p.mode]}</span>
      <span>{level === 'error' ? '切不了' : level === 'warn' ? '能切，有需要注意的地方' : '能切'}</span>
    </p>
    <Checks checks={p.checks} />
    <dl className={styles.facts}>
      {rotary ? <div><dt>刀距（刀辊每刀走过）</dt><dd>{f(p.pitch, 1)} mm</dd></div> : <div><dt>滑台行程</dt><dd>{f(p.stroke, 1)} mm</dd></div>}
      <div><dt>同步区</dt><dd>{f(p.sync, 1)} mm <small>{f(p.sync / (c.speed / 60), 0)} ms</small></dd></div>
      <div><dt>{rotary ? '刀尖速度 最高 / 最低' : '滑台速度 最高 / 最低'}</dt><dd>{f(p.peakRatio)} / {f(p.minRatio)} <small>× 线速度</small></dd></div>
      <div><dt>峰值加速度</dt><dd>{f(p.peakAccel, 1)} <small>m/s²</small></dd></div>
      <div><dt>电机最高转速</dt><dd>{f(p.peakRpm, 0)} <small>rpm</small></dd></div>
      <div><dt>峰值 / 有效转矩</dt><dd>{f(p.peakTorque)} / {f(p.rmsTorque)} <small>N·m</small></dd></div>
      {rotary ? <div><dt>刀尖最高速度</dt><dd>{f(p.peakRatio * c.speed, 1)} <small>m/min</small></dd></div>
        : <div><dt>返回段余量</dt><dd>{f(p.slack, 0)} <small>mm</small></dd></div>}
      <div><dt>负载惯量 / 电机惯量</dt><dd>{c.motorInertia > 0 ? f(loadInertia(c) / c.motorInertia, 1) : '—'}</dd></div>
    </dl>
    <p className={styles.verdict}>
      {limits.speed !== null ? <>切 {f(c.length, 2)} mm 时，线速度最高约 <strong>{f(limits.speed, 1)} m/min</strong>
        <KitButton className={`${plc.button} ${styles.apply}`} onClick={() => onLimit('speed', limits.speed!)}>套用</KitButton></>
        : <>这个切长在任何线速度下都切不了。</>}
      <span className={styles.gap} />
      {limits.length !== null ? <>线速度 {f(c.speed, 1)} m/min 时，最短可切约 <strong>{f(limits.length, 1)} mm</strong>
        <KitButton className={`${plc.button} ${styles.apply}`} onClick={() => onLimit('length', limits.length!)}>套用</KitButton></>
        : <>该线速度下找不到可行切长，请检查同步转速和电机能力。</>}
    </p>
    <div className={styles.charts}>
      <LineChart id="cut-ratio" title={rotary ? '刀尖速度 / 线速度' : '滑台速度 / 线速度'} unit="倍" xLabel="一刀内线位置 mm" xs={xs} series={[
        { label: '速度比', kind: 'main', values: p.samples.map(s => s.ratio) },
        { label: '同步（1 倍）', kind: 'rated', values: xs.map(() => 1) },
      ]} />
      <LineChart id="cut-torque" title="电机转矩" unit="N·m" xLabel="一刀内线位置 mm" xs={xs} mirror series={[
        { label: '加减速转矩', kind: 'main', values: p.samples.map(s => s.torque) },
        { label: '额定', kind: 'rated', values: xs.map(() => c.ratedTorque) },
        { label: '最大', kind: 'max', values: xs.map(() => c.maxTorque) },
      ]} />
    </div>
    <section className={styles.panel} aria-labelledby="cut-parts">
      <div className={styles.panelHead}>
        <h3 id="cut-parts">凸轮分段</h3>
        <span>{rotary ? '主轴为一刀内的线位置，刀在 0 处切断（同步区中点）；转矩只计惯量，未计切削力和摩擦。' : '主轴为一刀内的线位置，滑台从原点出发、随行锯切后返回原点；转矩按丝杠或齿带效率 90% 计，未计切削力和摩擦。'}</span>
      </div>
      <div className={`${plc.card} ${styles.points}`}>
        <table className={plc.table} aria-labelledby="cut-parts">
          <thead><tr><th>段</th><th className={plc.num}>起点 mm</th><th className={plc.num}>长度 mm</th><th className={plc.num}>时间 ms</th></tr></thead>
          <tbody>{p.parts.map((part, i) => <tr key={i}>
            <td>{partName[part.kind]}</td><td className={plc.num}>{f(part.start, 1)}</td><td className={plc.num}>{f(part.len, 1)}</td>
            <td className={plc.num}>{f(part.len / (c.speed / 60), 0)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <CamExport cutter={c} plan={p} />
  </>
}

function CamExport({ cutter, plan }: { cutter: Cutter; plan: CutPlan }) {
  const [format, setFormat] = useState<'st' | 'csv'>('st')
  const [points, setPoints] = useState('181')
  const [name, setName] = useState('Cut')
  const id = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name) ? name : 'Cut'
  return <section className={styles.panel} aria-labelledby="cut-cam">
    <div className={styles.panelHead}>
      <h3 id="cut-cam">凸轮表</h3>
      <span>主轴为线位置（mm，一刀一周期），从轴为{cutter.kind === 'rotary' ? '刀辊角度（°）' : '滑台位置（mm）'}。按所用 PLC 的凸轮功能（如 MC_CamTable、CamTableSelect、凸轮工艺对象）导入，主轴取线速度编码器，周期长度 = 切长。
        凸轮曲线模块的规律都是从静止到静止，表示不了同步进出的追赶段，所以这里直接给出逐点表。</span>
    </div>
    <div className={styles.codeTools}>
      <div className={plc.segmented} role="group" aria-label="格式">
        <button type="button" aria-pressed={format === 'st'} onClick={() => setFormat('st')}>ST 数组</button>
        <button type="button" aria-pressed={format === 'csv'} onClick={() => setFormat('csv')}>CSV</button>
      </div>
      <label className={styles.inline}><span>点数</span>
        <Select label="点数" value={points} options={['37', '73', '181', '361'].map(v => ({ value: v, label: v }))} onChange={setPoints} /></label>
      {format === 'st' && <label className={styles.inline}><span>变量前缀</span><TextField label="变量前缀" value={name} maxLength={32} onChange={setName} /></label>}
    </div>
    <CodeBlock code={camCode(format, cutter, plan, Number(points), id)} label="凸轮表数据" />
  </section>
}

// ---------- Planar path ----------

type SegText = { id: number; kind: SegKind; x: string; y: string; r: string }
let segId = 0
const textsOf = (job: PathJob) => job.segs.map(s => ({ id: ++segId, kind: s.kind, x: String(s.x), y: String(s.y), r: s.kind === 'line' ? '' : String(s.r) }))
const segKinds: { value: SegKind; label: string }[] = [{ value: 'line', label: '直线' }, { value: 'cw', label: '顺圆 CW' }, { value: 'ccw', label: '逆圆 CCW' }]

export function PathTool() {
  const first = templates[0]!.job
  const [template, setTemplate] = useState(templates[0]!.key)
  const [rows, setRows] = useState<SegText[]>(() => textsOf(first))
  const [start, setStart] = useState({ x: String(first.start.x), y: String(first.start.y) })
  const [vmax, setVmax] = useState(String(first.vmax))
  const [accel, setAccel] = useState(String(first.accel))
  const [corner, setCorner] = useState<CornerMode>(first.corner)
  const [tolerance, setTolerance] = useState(String(first.tolerance))
  const load = (key: string) => {
    const t = templates.find(x => x.key === key)
    if (!t) return
    setTemplate(key); setRows(textsOf(t.job)); setStart({ x: String(t.job.start.x), y: String(t.job.start.y) })
    setVmax(String(t.job.vmax)); setAccel(String(t.job.accel)); setCorner(t.job.corner); setTolerance(String(t.job.tolerance))
  }
  const edit = (id: number, patch: Partial<SegText>) => { setTemplate('custom'); setRows(list => list.map(r => r.id === id ? { ...r, ...patch } : r)) }
  const job: PathJob = {
    start: { x: num(start.x), y: num(start.y) }, vmax: num(vmax), accel: num(accel), corner, tolerance: num(tolerance),
    segs: rows.map(r => ({ kind: r.kind, x: num(r.x), y: num(r.y), r: num(r.r) })),
  }
  const bad = [job.start.x, job.start.y, ...job.segs.flatMap(s => [s.x, s.y])].some(v => !Number.isFinite(v))
  const plan = useMemo(() => bad ? { error: '坐标需要是数字。' } : planPath(job), [JSON.stringify(job), bad])
  const add = () => {
    const last = rows.at(-1)
    setTemplate('custom')
    setRows(list => [...list, { id: ++segId, kind: 'line', x: last ? String(num(last.x) + 50) : '50', y: last?.y ?? '0', r: '' }])
  }

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>平面轨迹</h2>
      <span>用直线和圆弧拼出 XY 路径，按最大速度和加速度沿路径规划速度：拐角按过渡容差降速或停下，圆弧按向心加速度限速。给出每段的进入、最高、离开速度和总时间，以及对应的运动指令表。</span>
    </div>
    <ProjectParameters kind="path" fields={{ x: start.x, y: start.y, vmax, accel, corner, tolerance }}
      rows={rows.map(({ kind, x, y, r }) => ({ kind, x, y, r }))}
      restore={({ fields: f, rows: saved }) => {
        if (f.corner !== 'stop' && f.corner !== 'blend') throw new Error('拐角方式无效。')
        setTemplate('custom'); setStart({ x: f.x!, y: f.y! }); setVmax(f.vmax!); setAccel(f.accel!)
        setCorner(f.corner); setTolerance(f.tolerance!); setRows(saved.map(r => ({ ...r, id: ++segId })))
      }} />
    <section className={styles.group} aria-label="参数">
      <div className={styles.inputs}>
        <label className={styles.field}><span>模板</span>
          <Select label="模板" value={template} onChange={load}
            options={[...templates.map(t => ({ value: t.key, label: t.title })), ...(template === 'custom' ? [{ value: 'custom', label: '自定义' }] : [])]} /></label>
        <NumField label="起点 X" unit="mm" value={start.x} onChange={x => { setTemplate('custom'); setStart(s => ({ ...s, x })) }} />
        <NumField label="起点 Y" unit="mm" value={start.y} onChange={y => { setTemplate('custom'); setStart(s => ({ ...s, y })) }} />
        <NumField label="最大速度" unit="mm/s" value={vmax} onChange={setVmax} />
        <NumField label="加速度" unit="mm/s²" value={accel} onChange={setAccel} hint="切向与法向分别限制" />
        <label className={styles.field}><span>拐角</span>
          <div className={plc.segmented} role="group" aria-label="拐角">
            <button type="button" aria-pressed={corner === 'blend'} onClick={() => setCorner('blend')}>过渡</button>
            <button type="button" aria-pressed={corner === 'stop'} onClick={() => setCorner('stop')}>停下</button>
          </div></label>
        {corner === 'blend' && <NumField label="过渡容差" unit="mm" value={tolerance} onChange={setTolerance} />}
      </div>
    </section>
    <section className={`${styles.panel} ${styles.stations}`} aria-labelledby="path-segs">
      <div className={styles.panelHead}>
        <h3 id="path-segs">路径段</h3>
        <span>每段从上一段终点出发。圆弧填终点和半径，半径为负走大于半圈的那一侧。</span>
      </div>
      <div className={plc.card}>
        <table className={plc.table} aria-labelledby="path-segs">
          <thead><tr><th>#</th><th>类型</th><th className={plc.num}>终点 X</th><th className={plc.num}>终点 Y</th><th className={plc.num}>半径</th><th /></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.id}>
            <td>{i + 1}</td>
            <td><span className={styles.kindSelect}><Select label={`第 ${i + 1} 段类型`} value={r.kind} options={segKinds}
              onChange={v => edit(r.id, { kind: v as SegKind, r: v === 'line' ? '' : r.r || '20' })} /></span></td>
            <td className={plc.num}><Cell label={`第 ${i + 1} 段终点 X`} value={r.x} onChange={x => edit(r.id, { x })} /></td>
            <td className={plc.num}><Cell label={`第 ${i + 1} 段终点 Y`} value={r.y} onChange={y => edit(r.id, { y })} /></td>
            <td className={plc.num}>{r.kind === 'line' ? '' : <Cell label={`第 ${i + 1} 段半径`} value={r.r} onChange={v => edit(r.id, { r: v })} />}</td>
            <td><KitButton className={plc.iconAction} aria-label={`删除第 ${i + 1} 段`} disabled={rows.length <= 1}
              onClick={() => { setTemplate('custom'); setRows(list => list.filter(x => x.id !== r.id)) }}><IconTrashOutlineRegular size={14} /></KitButton></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div><KitButton className={plc.button} disabled={rows.length >= 60} onClick={add}><IconPlusOutlineRegular size={14} />添加一段</KitButton></div>
    </section>
    {'error' in plan && plan.error ? <p className={plc.error} role="alert">{plan.error}</p> : <PathResults plan={plan as PathPlan} job={job} />}
  </div>
}

function PathResults({ plan, job }: { plan: PathPlan; job: PathJob }) {
  const times = Array.from({ length: 241 }, (_, i) => plan.time * i / 240)
  const slowest = plan.segs.slice(1).reduce<PathPlan['segs'][number] | null>((m, s) => s.turn > 0.5 && (!m || s.vin < m.vin) ? s : m, null)
  return <>
    <p className={styles.status} data-level="ok" role="status">
      <strong>{f(plan.time, 3)} s</strong><span>路径 {f(plan.length, 1)} mm，平均 {f(plan.mean, 1)} mm/s（最大速度的 {f(plan.mean / job.vmax * 100, 0)}%）</span>
      <span>{plan.corners} 个拐角</span>
    </p>
    {slowest && <p className={styles.hint}>最慢的拐角在第 {slowest.index} / {slowest.index + 1} 段之间，转向 {f(slowest.turn, 0)}°，以 {f(slowest.vin, 1)} mm/s 通过
      {job.corner === 'blend' ? `；放大过渡容差或加速度可以提速，代价是拐角处离开尖角最多 ${f(job.tolerance, 2)} mm` : '；改为“过渡”可不停车通过'}。</p>}
    <div className={styles.charts}>
      <PathPlot plan={plan} job={job} />
      <LineChart id="path-speed" title="路径速度" unit="mm/s" xLabel="时间 s" xs={times} series={[
        { label: '速度', kind: 'main', values: times.map(t => speedAt(plan, job.accel, t)) },
        { label: '最大速度', kind: 'rated', values: times.map(() => job.vmax) },
      ]} />
    </div>
    <section className={styles.panel} aria-labelledby="path-plan">
      <div className={styles.panelHead}>
        <h3 id="path-plan">各段速度</h3>
        <span>梯形加减速，未计加加速度；直线接圆弧处方向连续但向心加速度突变，实际设备可略降速或在运动指令里设加加速度。</span>
      </div>
      <div className={plc.card}>
        <table className={plc.table} aria-labelledby="path-plan">
          <thead><tr><th>#</th><th>类型</th><th className={plc.num}>长度 mm</th><th className={plc.num}>拐角 °</th><th className={plc.num}>限速</th>
            <th className={plc.num}>进入</th><th className={plc.num}>最高</th><th className={plc.num}>离开</th><th className={plc.num}>时间 s</th></tr></thead>
          <tbody>{plan.segs.map(s => <tr key={s.index}>
            <td>{s.index + 1}</td><td>{segKinds.find(k => k.value === s.kind)!.label}</td>
            <td className={plc.num}>{f(s.length, 2)}</td><td className={plc.num}>{s.index ? f(s.turn, 0) : ''}</td>
            <td className={plc.num}>{s.cap < job.vmax ? f(s.cap, 1) : ''}</td>
            <td className={plc.num}>{f(s.vin, 1)}</td><td className={plc.num}>{f(s.vpeak, 1)}</td><td className={plc.num}>{f(s.vout, 1)}</td>
            <td className={plc.num}>{f(s.time, 3)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <section className={styles.panel} aria-labelledby="path-cmds">
      <div className={styles.panelHead}>
        <h3 id="path-cmds">运动指令表</h3>
        <span>每段一条 MC_MoveLinearAbsolute 或 MC_MoveCircularAbsolute（圆弧按圆心方式），速度取该段最高速度。transition 列：blending 为与下一段过渡、buffered_stop 为停下再走；各平台的 BufferMode / TransitionMode 取值不同，套用前按手册对应。</span>
      </div>
      <CodeBlock code={commandTable(plan, job)} label="运动指令 CSV" />
    </section>
  </>
}

function PathPlot({ plan, job }: { plan: PathPlan; job: PathJob }) {
  const lines = trace(plan.segs)
  const all = lines.flat()
  const xs = all.map(p => p.x), ys = all.map(p => p.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const { ref, width: W, height: H } = usePlotSize()
  const pad = 18
  const scale = Math.min((W - 2 * pad) / Math.max(maxX - minX, 1e-6), (H - 2 * pad) / Math.max(maxY - minY, 1e-6))
  const ox = (W - (maxX - minX) * scale) / 2, oy = (H - (maxY - minY) * scale) / 2
  const X = (x: number) => ox + (x - minX) * scale, Y = (y: number) => H - oy - (y - minY) * scale
  // Colour each segment by its peak speed, so the slow stretches stand out.
  const shade = (v: number) => `color-mix(in srgb, var(--studio-specific-hmi-accent) ${Math.round(35 + 65 * v / job.vmax)}%, var(--studio-specific-hmi-warn, #b26a00))`
  return <figure className={styles.chart} aria-labelledby="path-xy">
    <figcaption id="path-xy"><strong>路径</strong><span>X / Y mm，{f(maxX - minX, 1)} × {f(maxY - minY, 1)}，颜色越偏橙速度越低</span></figcaption>
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="XY 路径">
      {lines.map((pts, i) => <path key={i} className={styles.pathSeg} style={{ stroke: shade(plan.segs[i]!.vpeak) }}
        d={pts.map((p, k) => `${k ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('')} />)}
      {plan.segs.slice(1).filter(s => s.turn > 0.5).map(s => <g key={s.index}>
        <circle className={styles.pathCorner} cx={X(s.from.x)} cy={Y(s.from.y)} r={3} />
        <text x={X(s.from.x) + 5} y={Y(s.from.y) - 5}>{f(s.vin, 0)}</text></g>)}
      <circle className={styles.pathStart} cx={X(job.start.x)} cy={Y(job.start.y)} r={4} />
    </svg>
    <div className={styles.legendRow}><span data-kind="main">路径</span><span data-kind="accel">拐角（数字为通过速度 mm/s）</span><span data-kind="rated">起点</span></div>
  </figure>
}
