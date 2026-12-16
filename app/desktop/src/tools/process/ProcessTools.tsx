import { useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import { ProjectParameters } from '../ProjectParameters.tsx'
import type { Cutter } from '../cutting.ts'
import type { Winder } from '../winder.ts'
import plc from '../../plc/Plc.module.css'
import tools from '../Tools.module.css'
import styles from './Process.module.css'
import { defaults, type Settings, type Values } from './model.ts'
import { markFields } from './registration.ts'
import { tensionFields, fromWinder } from './tension.ts'
import { axisFields } from './coordination.ts'
import { markReport, tensionReport, axisReport, type Report } from './reports.ts'
import { Traces } from './Traces.tsx'

export type ProcessKey = 'marks' | 'tension'
type Spec<S extends Settings> = {
  title: string; about: string; note: string; fields: S; run: (c: Values<S>) => Report
  groups: [string, keyof S & string][]
  presets: [string, Partial<Values<S>>][]
}
const marks: Spec<typeof markFields> = {
  title: '色标纠偏', fields: markFields, run: markReport,
  about: '逐件对比不纠偏、整量纠偏和限幅纠偏。检测到色标后，修正从下一件生效。',
  note: '正偏差表示色标晚到。整量纠偏一次补足测得残差，限幅纠偏按比例补偿并限制单次位移。漏标或窗口外保持相位。合格率按实际偏差判定。',
  groups: [['接料、变速与漏标', 'changeAt'], ['检测与延时补偿', 'initial']],
  presets: [['接料换卷', {}], ['升速未补偿', { compensate: 0, jump: 0, missing: 0, speedChange: 80 }],
    ['连续漏标', { missing: 6, missAt: 30, jump: 2, slip: 0.08 }], ['超出窗口', { jump: 12, missing: 0 }]],
}
const tension: Spec<typeof tensionFields> = {
  title: '张力闭环', fields: tensionFields, run: tensionReport,
  about: '加速、匀速、减速后保持 1 秒。比较转矩前馈与叠加 PI 反馈的张力响应。',
  note: '匀速段的 25% 至 50% 施加电机侧扰动，正值削弱张力。两组都使用速度阻尼和惯量前馈。按单跨弹性料带、单向旋转和双料段浮辊估算，初始已建张。',
  groups: [['加减速与负载扰动', 'load'], ['控制器与前馈', 'cycle'], ['浮辊参数', 'travel'],
    ['卷材与锥度', 'core'], ['传动与电机', 'coreInertia']],
  presets: [['收卷扰动', {}], ['放卷浮辊', { direction: 1, feedback: 1 }],
    ['转矩不足', { maxTorque: 2.5 }], ['浮辊触限', { feedback: 1, travel: 4 }]],
}
const axes: Spec<typeof axisFields> = {
  title: '多轴协同', fields: axisFields, run: axisReport,
  about: '虚拟主轴带动 A 送料辊、B 工艺辊、C 牵引辊。对比三轴独立跟随与轴间耦合。',
  note: '齿轮比为轴侧位移与料带位移之比。运动时长的 40% 至 60% 给中辊施加阻力，停后观察 1 秒。料段按预张力与相邻辊位移差计算，刚度为 0 时解除料段耦合。',
  groups: [['速度环与料段', 'gain'], ['A 送料辊', 'ratioA'], ['B 工艺辊', 'ratioB'], ['C 牵引辊', 'ratioC']],
  presets: [['中辊受阻', {}], ['三轴对齐', { drag: 0, delayB: 1, delayC: 1 }],
    ['中辊延时', { delayB: 15 }], ['速度限幅', { vmaxB: 950 }]],
}

interface Form {
  kind: ProcessKey | 'axes'; restore(values: Record<string, string>): void
  fields: Settings; texts: Record<string, string>; source: string
  update: (key: string, text: string) => void
  presets: [string, () => void][]
  groups: [string, string][]
  title: string; about: string; note: string
  calculate: () => Report
}

function useForm<S extends Settings>(kind: Form['kind'], s: Spec<S>) {
  const data = (values: Partial<Values<S>>) => Object.fromEntries(Object.entries({ ...defaults(s.fields), ...values }).map(([k, v]) => [k, String(v)]))
  const [texts, setTexts] = useState(() => data({}))
  const [source, setSource] = useState(s.presets[0]![0])
  const load = (values: Partial<Values<S>>, label: string) => { setTexts(data(values)); setSource(label) }
  const calculate = useMemo(() => () => s.run(Object.fromEntries(Object.entries(texts).map(([k, v]) => {
    const trimmed = v.trim().replace(',', '.')
    return [k, trimmed === '' ? NaN : Number(trimmed)]
  })) as Values<S>), [texts, s])
  const form: Form = {
    ...s, texts, source, calculate, kind,
    restore(values) { setTexts(Object.fromEntries(Object.keys(s.fields).map(k => [k, values[k]!]))); setSource('项目参数') },
    presets: s.presets.map(([name, values]) => [name, () => load(values, name)]),
    update(key, value) { setTexts(old => ({ ...old, [key]: value })); setSource('自定义') },
  }
  return { load, form }
}

// Keep both process experiments alive while switching between common tools.
export function useProcessTools(open: (key: ProcessKey) => void) {
  const m = useForm('marks', marks), t = useForm('tension', tension)
  const [roll, setRoll] = useState<Winder>()
  const [cutter, setCutter] = useState<Cutter>()
  return {
    roll, cutter,
    forms: { marks: m.form, tension: t.form },
    fromCut(c: Cutter) {
      setCutter(c)
      m.load({ pitch: c.length, speed: c.speed, limit: Math.min(1, c.length / 4), window: Math.min(10, c.length / 3),
        tolerance: Math.min(0.5, c.length / 10) }, c.kind === 'rotary' ? '来自旋切' : '来自追剪')
      open('marks')
    },
    fromRoll(w: Winder) { setRoll(w); t.load(fromWinder(w), '来自收放卷'); open('tension') },
  }
}

export function AxesTool() {
  const { form } = useForm('axes', axes)
  return <ProcessView form={form} />
}

export function ProcessView({ form: f }: { form: Form }) {
  const result = useMemo(() => {
    try { return f.calculate() } catch (e) { return e instanceof Error ? e.message : '无法完成仿真，请检查参数。' }
  }, [f.calculate])
  const keys = Object.keys(f.fields)
  const groups = f.groups.map(([title, start]) => ({ title, start: keys.indexOf(start) }))
  const fields = (start: number, end?: number) => <div className={styles.fields}>
    {keys.slice(start, end).map(key => {
      const item = f.fields[key]!
      const change = (v: string) => f.update(key, v)
      return <label className={tools.field} key={key}><span>{item.label}{item.unit && <small> · {item.unit}</small>}</span>
        {item.choices ? <Select label={item.label} value={f.texts[key]!} onChange={change}
          options={item.choices.map((name, i) => ({ value: String(i), label: name }))} />
          : <TextField label={item.label} value={f.texts[key]!} onChange={change} />}
      </label>
    })}
  </div>
  return <div className={tools.tool}>
    <div className={tools.toolHead}><h2>{f.title}</h2><span>{f.about}</span></div>
    <ProjectParameters key={f.kind} kind={f.kind} fields={f.texts} restore={({ fields }) => f.restore(fields)} />
    <div className={tools.codeTools} role="group" aria-label="示例工况">
      <span className={tools.hint}>载入工况</span>
      {f.presets.map(([name, load]) => <KitButton key={name} className={f.source === name ? plc.primary : plc.button} aria-pressed={f.source === name} onClick={load}>{name}</KitButton>)}
      {!f.presets.some(([name]) => name === f.source) && <span className={tools.note}>{f.source}</span>}
    </div>
    {fields(0, groups[0]!.start)}
    <div className={styles.more}>
      {groups.map(({ title, start }, i) => {
        const end = groups[i + 1]?.start
        const error = typeof result === 'string' && keys.slice(start, end).some(key => result.startsWith(f.fields[key]!.label))
        if (title === '浮辊参数' && f.texts.feedback !== '1' && !error) return null
        return <details key={title} ref={el => { if (el && error) el.open = true }}>
          <summary>{title}</summary>{fields(start, end)}
        </details>
      })}
    </div>
    {typeof result === 'string' ? <p role="alert" className={plc.error}>{result}</p> : <>
      <dl className={`${tools.facts} ${styles.facts}`}>{result.facts.map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <p className={styles.summary} role="status">{result.summary}</p>
      {result.warnings.length > 0 && <ul className={tools.checks}>{result.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
      <Traces report={result} />
    </>}
    <p className={tools.hint}>{f.note} 离线估算，参数仅在本次工具页保留。</p>
  </div>
}
