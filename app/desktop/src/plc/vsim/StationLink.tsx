import { useEffect, useMemo, useState } from 'react'
import { useProjectApi } from '../../WorkbenchContext.tsx'
import { plcOf } from '../../projectTree.ts'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { createPlcProjectsApi, errorText, type PlcProject } from '../api.ts'
import { programSize, type Sequence } from '../sequence/engine.ts'
import { createSequenceApi, type SequenceSummary, type StoredSequence } from '../sequence/sequenceApi.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './VSim.module.css'
import { pendingSignals } from './deviceSignals.ts'
import { checkVSim } from './kernel/config.ts'
import { keyOf, type VSim } from './kernel/model.ts'
import { fits, relink, sameNames, stationSignals, type StationSignal } from './linkSignals.ts'
import { portNames } from './VSimConfig.tsx'

const added = '+'
/** What was chosen but not applied yet. The station keeps it while other stages are open. */
export type LinkDraft = { target: string; chosen: Record<string, string> }
type Props = {
  config: VSim; sequence: Sequence | null; logic: readonly SequenceSummary[]; linked: boolean; disabled: boolean
  /** Other stations that run the same logic. */
  others: readonly string[]
  draft: LinkDraft | null; setDraft(draft: LinkDraft | null): void
  /** `created` are variables the save adds to the logic. */
  apply(config: VSim, created: string[]): void
  /** Missing while edits of the station still have to be written. */
  unlink: (() => void) | undefined
  open: ((sequenceId: string) => void) | undefined
}
const place = ({ port }: StationSignal['places'][number]) => /^params\.sensors\.\d+\.input$/.test(port)
  ? '光电 ' + (Number(port.split('.')[2]) + 1) : portNames[port] ?? port

/** Links a station to logic of a PLC project: one choice for the program, and one variable per device signal. */
export function StationLink({ config, sequence, logic, linked, disabled, others, draft, setDraft, apply, unlink, open }: Props) {
  const sequenceApi = useProjectApi(createSequenceApi)
  const projectsApi = useProjectApi(createPlcProjectsApi)
  const [projects, setProjects] = useState<PlcProject[]>([])
  const [loaded, setLoaded] = useState<StoredSequence | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void projectsApi.list().then(result => { if (live) setProjects(result.projects) }, () => {})
    return () => { live = false }
  }, [projectsApi])
  const current = linked ? config.sequenceId : ''
  const target = draft?.target ?? current
  const switching = !!target && target !== current
  useEffect(() => {
    if (!switching) return
    const request = new AbortController()
    setError('')
    void sequenceApi.get(target, request.signal).then(value => { if (!request.signal.aborted) setLoaded(value) },
      reason => { if (!request.signal.aborted) setError('读取逻辑失败。' + errorText(reason)) })
    return () => request.abort()
  }, [target, switching, sequenceApi])
  const program = switching ? loaded?.id === target ? loaded : null : linked ? sequence : null
  const signals = useMemo(() => stationSignals(config), [config])
  const matched = useMemo(() => program ? sameNames(signals, program) : {}, [signals, program])
  const chosen = { ...matched, ...draft?.chosen }
  const name = (signal: StationSignal) => chosen[signal.id] === added ? signal.name : chosen[signal.id] ?? ''
  const missing = program ? signals.filter(signal => !chosen[signal.id]) : []
  const candidate = useMemo(() => {
    if (!program || missing.length) return null
    const names = Object.fromEntries(signals.map(signal => [signal.id, name(signal)]))
    const created = signals.filter(signal => chosen[signal.id] === added).map(signal => signal.name)
    const next = relink(config, { id: target, steps: program.steps }, names)
    const variables = [...program.variables, ...pendingSignals(next, program, new Set(created.map(keyOf)))]
    return { next, created, issues: checkVSim(next, { ...program, variables }).issues.filter(issue => issue.level === 'error') }
  }, [program, config, signals, draft, matched, target])
  const choose = (id: string, value: string) => setDraft({ target, chosen: { ...draft?.chosen, [id]: value } })
  const creatable = (signal: StationSignal) => !!signal.name && !!signal.dir && !signal.fixed && !program?.variables.some(variable => keyOf(variable.name) === keyOf(signal.name))
  const label = (row: SequenceSummary) => [plcOf(projects, row.plcId)?.name, row.name].filter(Boolean).join(' / ')
  const group = (signal: StationSignal) => signal.places[0]?.deviceName ?? '互锁与表达式'
  const groups = [...new Set(signals.map(group))]
  const changed = !!draft && (switching || signals.some(signal => name(signal) && name(signal) !== signal.name || chosen[signal.id] === added))

  return <section className={styles.linkPage} aria-label="关联 PLC 逻辑">
    <div className={styles.linkHead}>
      <label className={cam.field}><span>PLC 逻辑</span>
        <Select label="PLC 逻辑" value={target} disabled={disabled || !logic.length} onChange={value => setDraft({ target: value, chosen: {} })}
          options={[...(target && logic.some(row => row.id === target) ? [] : [{ value: target, label: logic.length ? '请选择' : 'PLC 下还没有逻辑' }]),
            ...logic.map(row => ({ value: row.id, label: label(row) }))]} /></label>
      {program && <span className={plc.muted}>{programSize(program)} · {program.variables.length} 个变量</span>}
      <div className={plc.toolbar}>
        {linked && !switching && open && <KitButton className={plc.button} onClick={() => open(config.sequenceId)}>打开逻辑</KitButton>}
        {linked && !draft && <KitButton className={plc.button} disabled={disabled || !unlink} onClick={() => unlink?.()}>取消关联</KitButton>}
        {draft && <KitButton className={plc.button} disabled={disabled} onClick={() => setDraft(null)}>放弃修改</KitButton>}
        <KitButton className={plc.primary} disabled={disabled || !changed || !candidate || candidate.issues.length > 0}
          onClick={() => { if (candidate) apply(candidate.next, candidate.created) }}>{linked && !switching ? '保存对应关系' : '关联'}</KitButton>
      </div>
    </div>
    {error && <p className={plc.error} role="alert">{error}</p>}
    {others.length > 0 && !switching && <p className={plc.muted}>另有 {others.length} 个工站也关联了这份逻辑（{others.join('、')}）。</p>}
    {!target ? <p className={styles.blank}>{logic.length ? '选择 PLC 下已建好的逻辑，再把设备信号对应到逻辑变量。' : '请先在左侧 PLC 工程上点右键「新建逻辑…」，建好后回到这里关联。'}
      不关联时，工站仍可由外部程序控制。</p>
      : !program ? !error && <p className={styles.blank} role="status">正在读取逻辑…</p>
      : !signals.length ? <p className={styles.blank}>还没有设备信号。请先在「搭建」中添加设备{switching ? '，也可以先关联逻辑' : ''}。</p>
      : <>
        <div className={styles.linkState}>
          <span role="status">{missing.length ? `${signals.length - missing.length} / ${signals.length} 个信号已对应，还有 ${missing.length} 个未选` : `${signals.length} 个信号已全部对应`}</span>
          {missing.some(creatable) && <KitButton className={plc.button} disabled={disabled}
            onClick={() => setDraft({ target, chosen: { ...draft?.chosen, ...Object.fromEntries(missing.filter(creatable).map(signal => [signal.id, added])) } })}>
            未对应的全部新建变量</KitButton>}
        </div>
        {candidate && candidate.issues.length > 0 && <div className={styles.linkIssues} role="alert"><strong>处理以下问题后才能{linked && !switching ? '保存' : '关联'}</strong><ul aria-label="关联检查">{candidate.issues.slice(0, 8).map((issue, index) =>
          <li key={index}>{issue.device ? issue.device + ' · ' : ''}{issue.text}</li>)}</ul></div>}
        <div className={styles.linkTable}><table aria-label="设备信号与逻辑变量">
          <thead><tr><th scope="col">设备信号</th><th scope="col">方向</th><th scope="col">逻辑变量</th></tr></thead>
          {groups.map(title => <tbody key={title}>
            <tr><th scope="rowgroup" colSpan={3}>{title}</th></tr>
            {signals.filter(signal => group(signal) === title).map(signal => {
              const text = signal.places.length ? signal.places.map((item, index) => (index ? item.deviceName + ' ' : '') + place(item)).join('、') : '表达式中的变量'
              return <tr key={signal.id} data-missing={!chosen[signal.id] || undefined}>
                <td><strong>{text}</strong>{signal.name && <small>{signal.name}</small>}</td>
                <td>{signal.dir === 'output' ? '逻辑 → 设备' : signal.dir === 'input' ? '设备 → 逻辑' : '读取'}</td>
                <td>{signal.fixed ? chosen[signal.id] ? <span title="名称在 3D 场景的检测点中设置">{signal.name}</span>
                  : <span className={plc.warn}>逻辑中没有输入变量 {signal.name}（{signal.types[0]}），请先在逻辑里新建</span>
                  : <Select label={title + ' ' + text + ' 的逻辑变量'} value={chosen[signal.id] ?? ''} disabled={disabled} onChange={value => choose(signal.id, value)}
                  options={[...(chosen[signal.id] ? [] : [{ value: '', label: '请选择' }]),
                    ...program.variables.filter(variable => fits(signal, variable)).map(variable =>
                      ({ value: variable.name, label: variable.name + (variable.comment ? ' · ' + variable.comment : '') })),
                    ...(creatable(signal) ? [{ value: added, label: '新建变量 ' + signal.name }] : [])]} />}</td>
              </tr>
            })}
          </tbody>)}
        </table></div>
      </>}
  </section>
}
