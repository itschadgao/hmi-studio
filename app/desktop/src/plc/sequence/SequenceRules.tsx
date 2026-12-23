import { useEffect, useRef, useState, type ReactNode } from 'react'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { IconPlusOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import {
  MAX_RULES, nextId, ruleModes, rulesOf, spoken, usesOff,
  type Check, type Expr, type Rule, type RuleMode, type Sequence, type Value, type Variable,
} from './engine.ts'
import type { EditSequence } from './sequenceEdits.ts'
import { NumberCommit, TextCommit } from './SequenceFields.tsx'
import { ConditionEditor, type RegisterInline } from './SequenceInlineEditors.tsx'
import styles from './Sequence.module.css'

export type LiveValues = Readonly<Record<string, Value>>

const joints: Record<string, string> = { AND: '且', OR: '或', XOR: '异或', '<>': '≠', '<=': '≤', '>=': '≥' }
const weight: Record<string, number> = { OR: 1, XOR: 2, AND: 3 }

const literalText = (e: Extract<Expr, { k: 'lit' }>) => e.time ? `${Number(e.v) / 1000} s` : e.text === 'TRUE' ? '始终' : e.text
/** StepTime is built in, so it has no comment of its own. */
const nameText = (name: string, variables: ReadonlyMap<string, Variable>) => name.toLowerCase() === 'steptime' ? '本步时间' : spoken(variables.get(name.toLowerCase()), name)
/** The same condition as plain text, for a drawing. */
export function conditionText(expr: Expr, variables: ReadonlyMap<string, Variable>, parent = 0): string {
  if (expr.k === 'lit') return literalText(expr)
  if (expr.k === 'var') return nameText(expr.name, variables)
  if (expr.k === 'un') return (expr.op === 'NOT' ? '非 ' : '-') + conditionText(expr.e, variables, 9)
  const own = weight[expr.op] ?? 4
  const text = `${conditionText(expr.l, variables, own)} ${joints[expr.op] ?? expr.op} ${conditionText(expr.r, variables, own + 1)}`
  return own < parent ? `（${text}）` : text
}

/** A condition in the engineer's words: variables by their comment, with the program name as a tooltip. */
export function Condition({ expr, variables, live }: { expr: Expr; variables: ReadonlyMap<string, Variable>; live?: LiveValues | undefined }) {
  const draw = (e: Expr, parent: number): ReactNode => {
    if (e.k === 'lit') return literalText(e)
    if (e.k === 'var') {
      const variable = variables.get(e.name.toLowerCase())
      return <span className={styles.ruleVariable} title={variable?.name ?? e.name} data-on={live?.[e.name.toLowerCase()] === true || undefined}>{nameText(e.name, variables)}</span>
    }
    if (e.k === 'un') return e.op === 'NOT' ? <><i>非</i> {draw(e.e, 9)}</> : <>-{draw(e.e, 9)}</>
    const own = weight[e.op] ?? 4
    const text = <>{draw(e.l, own)} <i>{joints[e.op] ?? e.op}</i> {draw(e.r, own + 1)}</>
    return own < parent ? <>（{text}）</> : text
  }
  return <>{draw(expr, 0)}</>
}

const modeText = (rule: Rule) => {
  const label = ruleModes.find(mode => mode.key === rule.mode)!.label
  return rule.mode === 'delay' ? `${label} ${rule.time / 1000} s` : rule.mode === 'count' ? `${label} ${rule.limit} 次` : label
}
export const variablesByName = (seq: Pick<Sequence, 'variables'>) => new Map(seq.variables.map(variable => [variable.name.toLowerCase(), variable]))

/** The always-on logic as a table. With live values it shows which outputs are on. */
export function RuleTable({ seq, chk, selected, onSelect, live, locked = true, onAdd }: {
  seq: Sequence; chk: Check; selected: string; onSelect?: ((id: string) => void) | undefined; live?: LiveValues | undefined
  locked?: boolean; onAdd?: () => void
}) {
  const chosenRow = useRef<HTMLTableRowElement>(null)
  // Newer browsers return a promise here, which must not reach React as a cleanup.
  useEffect(() => { chosenRow.current?.scrollIntoView?.({ block: 'nearest' }) }, [selected])
  const rules = rulesOf(seq), variables = variablesByName(seq)
  const broken = new Set(chk.issues.filter(issue => issue.level === 'error' && issue.where.kind === 'rule').map(issue => issue.where.id))
  const cell = (rule: Rule, part: 'on' | 'off') => {
    const source = rule[part].trim(), expr = chk.rules.get(rule.id + ':' + part)
    if (part === 'off' && !usesOff(rule.mode)) return <span className={styles.ruleMuted}>条件不成立时</span>
    if (!source) return <span className={styles.ruleMuted}>未填写</span>
    return expr ? <Condition expr={expr} variables={variables} live={live} /> : <code>{source}</code>
  }
  if (!rules.length) return <div className={styles.codeEmpty}>
    <strong>还没有常驻逻辑</strong>
    <p>启停自锁、指示灯、报警和延时这类不分步的逻辑写在这里，每个扫描周期都执行。</p>
    {onAdd && <KitButton className={plc.primary} disabled={locked} onClick={onAdd}><IconPlusOutlineRegular size={14} />添加规则</KitButton>}
  </div>
  return <div className={styles.rulePane}>
    <div className={styles.ruleScroll}>
      <table className={styles.rules} aria-label="常驻逻辑">
        <thead><tr><th scope="col">输出</th><th scope="col">方式</th><th scope="col">接通条件</th><th scope="col">断开条件</th></tr></thead>
        <tbody>{rules.map((rule, index) => {
          const variable = variables.get(rule.output.toLowerCase()), on = live?.[rule.output.toLowerCase()] === true
          const name = spoken(variable, rule.output || '未选输出')
          const body = <>
            {live && <i className={styles.ruleDot} data-on={on || undefined} />}
            <span><strong>{name}</strong><small>{[variable && variable.name !== name ? variable.name : '', variable?.address].filter(Boolean).join(' · ')}</small></span>
          </>
          const label = `第 ${index + 1} 条 ${name}${live ? on ? '，接通' : '，断开' : ''}${broken.has(rule.id) ? '，有错误' : ''}`
          return <tr key={rule.id} ref={rule.id === selected ? chosenRow : undefined} data-selected={onSelect && rule.id === selected || undefined} data-flagged={broken.has(rule.id) || undefined}
            onClick={() => onSelect?.(rule.id)}>
            <th scope="row">{onSelect
              ? <button type="button" className={styles.ruleOutput} aria-label={label} aria-current={rule.id === selected || undefined}>{body}</button>
              : <span className={styles.ruleOutput} aria-label={label} role="img">{body}</span>}</th>
            <td>{modeText(rule)}</td><td>{cell(rule, 'on')}</td><td>{cell(rule, 'off')}</td>
          </tr>
        })}</tbody>
      </table>
      {onAdd && <div className={styles.chartFoot}>
        <KitButton className={plc.button} disabled={locked || rules.length >= MAX_RULES} onClick={onAdd}><IconPlusOutlineRegular size={14} />添加规则</KitButton>
        <span className={cam.hint}>每个扫描周期按从上到下的顺序执行，之后才执行步序。</span>
      </div>}
    </div>
  </div>
}

/** A new rule on the first Bool output nothing writes yet. */
export function newRule(seq: Sequence): Rule {
  const written = new Set([...rulesOf(seq).map(rule => rule.output), ...seq.steps.flatMap(step => step.actions.map(action => action.target))].map(name => name.toLowerCase()))
  const free = seq.variables.filter(variable => variable.dir !== 'input' && variable.type === 'Bool' && !written.has(variable.name.toLowerCase()))
  return { id: nextId('r', [...rulesOf(seq)]), output: (free.find(variable => variable.dir === 'output') ?? free[0])?.name ?? '', mode: 'direct',
    on: '', off: '', time: 0, limit: 0, comment: '' }
}

/** Inspector of one rule. */
export function RulePanel({ seq, chk, id, locked, edit, register, finishInline, onSelect }: {
  seq: Sequence; chk: Check; id: string; locked: boolean; edit: EditSequence; register: RegisterInline; finishInline(): boolean; onSelect(id: string): void
}) {
  const rules = rulesOf(seq), index = rules.findIndex(rule => rule.id === id), rule = rules[index]
  const [editing, setEditing] = useState<{ id: string; part: 'on' | 'off' } | null>(null)
  if (!rule) return <p className={cam.hint}>在规则表中选中一条查看和修改，或用“添加规则”新建。</p>
  const variables = variablesByName(seq)
  const update = (change: (rules: Rule[]) => Rule[], added: Variable[] = []) => edit(current => ({ ...current,
    ...(added.length ? { variables: [...current.variables, ...added] } : {}), rules: change([...rulesOf(current)]) }))
  const set = (patch: Partial<Rule>, added?: Variable[]) => update(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row), added)
  const setMode = (mode: RuleMode) => {
    if (finishInline()) set({ mode, ...(mode === 'delay' && !rule.time ? { time: 1000 } : {}), ...(mode === 'count' && !rule.limit ? { limit: 1 } : {}) })
  }
  const move = (delta: number) => { if (finishInline()) update(rows => { const [row] = rows.splice(index, 1); rows.splice(index + delta, 0, row!); return rows }) }
  const remove = () => {
    if (!finishInline()) return
    onSelect((rules[index + 1] ?? rules[index - 1])?.id ?? '')
    update(rows => rows.filter(row => row.id !== id))
  }
  const writable = seq.variables.filter(variable => variable.dir !== 'input' && variable.type === 'Bool')
  const known = writable.find(variable => variable.name.toLowerCase() === rule.output.toLowerCase())
  const issues = chk.issues.filter(issue => issue.where.kind === 'rule' && issue.where.id === id)
  const condition = (part: 'on' | 'off', label: string) => {
    const expr = chk.rules.get(id + ':' + part)
    return <section className={styles.ruleCondition} aria-label={label}>
      <div><h3>{label}</h3>{!locked && !(editing?.id === id && editing.part === part) &&
        <KitButton className={plc.button} aria-label={'编辑' + label} onClick={() => { if (finishInline()) setEditing({ id, part }) }}>编辑</KitButton>}</div>
      {editing?.id === id && editing.part === part && !locked
        ? <ConditionEditor key={id + part} label={label} timed={false} value={rule[part]} variables={seq.variables} register={register}
          commit={(value, added) => { set({ [part]: value }, added); setEditing(null) }} close={() => setEditing(null)} />
        : rule[part].trim() ? <>{expr && <p><Condition expr={expr} variables={variables} /></p>}<code>{rule[part]}</code></>
          : <p className={styles.ruleMuted}>未填写</p>}
    </section>
  }
  return <>
    <div className={cam.panelHead}>
      <h3>第 {index + 1} 条</h3>
      <span>{ruleModes.find(mode => mode.key === rule.mode)!.hint}。</span>
    </div>
    {issues.length > 0 && <ul className={cam.issues}>{issues.map((issue, i) => <li key={i} data-kind={issue.level}>{issue.text}</li>)}</ul>}
    <label className={cam.field}><span>输出</span>
      <Select label="输出" value={known?.name ?? rule.output} disabled={locked} onChange={output => set({ output })}
        options={[...(known ? [] : [{ value: rule.output, label: rule.output || '选择变量' }]),
          ...writable.map(variable => ({ value: variable.name, label: variable.comment ? `${variable.comment} · ${variable.name}` : variable.name }))]} /></label>
    {!writable.length && <p className={cam.hint}>先在“变量”中添加 Bool 输出或内部变量。</p>}
    <div className={plc.segmented} role="group" aria-label="方式">
      {ruleModes.map(mode => <button key={mode.key} type="button" aria-pressed={rule.mode === mode.key} title={mode.hint} disabled={locked}
        onClick={() => setMode(mode.key)}>{mode.label}</button>)}
    </div>
    {rule.mode === 'delay' && <NumberCommit label="延时" value={rule.time / 1000} unit="s" min={0.001} max={86_400} disabled={locked}
      onCommit={seconds => set({ time: Math.round(seconds * 1000) })} />}
    {rule.mode === 'count' && <NumberCommit label="计数次数" value={rule.limit} min={1} max={1_000_000} disabled={locked}
      onCommit={limit => set({ limit: Math.round(limit) })} />}
    {condition('on', '接通条件')}
    {usesOff(rule.mode) && condition('off', rule.mode === 'latch' ? '断开条件' : '清零条件')}
    <TextCommit label="说明（写入程序注释）" value={rule.comment} maxLength={200} disabled={locked} onCommit={comment => set({ comment })} />
    {!locked && <div className={cam.segmentActions}>
      <KitButton className={plc.button} disabled={index === 0} onClick={() => move(-1)}>上移</KitButton>
      <KitButton className={plc.button} disabled={index === rules.length - 1} onClick={() => move(1)}>下移</KitButton>
      <KitButton className={plc.button} onClick={remove}><IconTrashOutlineRegular size={14} />删除规则</KitButton>
    </div>}
  </>
}
