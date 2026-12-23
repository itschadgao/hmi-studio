import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { KitButton } from '../../ui-kit/index.tsx'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import { logicOnly, rulesOf, spoken, stepLabel, type Check, type Expr, type Sequence, type StepAction, type Transition, type Value, type Variable } from './engine.ts'
import { orderedSteps } from './sequenceEdits.ts'
import { Condition, conditionText, variablesByName, type LiveValues } from './SequenceRules.tsx'
import { layoutStates } from './stateMap.ts'
import styles from './Sequence.module.css'

const actionText = (action: StepAction, variables: ReadonlyMap<string, Variable>) => {
  const name = spoken(variables.get(action.target.toLowerCase()), action.target || '未选变量')
  return action.qualifier === 'S' ? '置位 ' + name : action.qualifier === 'R' ? '复位 ' + name : action.qualifier === 'P' ? `${name} := ${action.value}` : name
}
const priority = (i: number) => i < 20 ? String.fromCharCode(0x2460 + i) : `(${i + 1})`

/** Every step and transition on one screen. Read only: a click selects the step. */
export function StateMapView({ seq, chk, selected, onSelect, active = '', fault = false, compact = false }: {
  seq: Sequence; chk: Check; selected: string; onSelect(id: string): void
  /** The step a run is in, empty without a run. */
  active?: string; fault?: boolean; compact?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(760)
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const measure = () => { if (element.clientWidth) setWidth(element.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const variables = useMemo(() => variablesByName(seq), [seq.variables])
  const steps = useMemo(() => orderedSteps(seq), [seq.steps])
  const map = useMemo(() => {
    const count = new Map<string, number>()
    const outs = Map.groupBy(seq.transitions, transition => transition.from)
    return layoutStates(steps.map(step => step.id), seq.initial, seq.transitions.map(transition => {
      const i = count.get(transition.from) ?? 0, expr = chk.parsed.get(transition.id)
      count.set(transition.from, i + 1)
      return { id: transition.id, from: transition.from, to: transition.to,
        text: (outs.get(transition.from)!.length > 1 ? priority(i) + ' ' : '') + (expr ? conditionText(expr, variables) : transition.condition.trim() || '始终') }
    }), Math.max(240, width - 24), compact)
  }, [steps, seq.initial, seq.transitions, chk, variables, width, compact])
  const flagged = useMemo(() => new Set(chk.issues.filter(issue => issue.level === 'error').map(issue => issue.where.kind === 'transition'
    ? seq.transitions.find(transition => transition.id === issue.where.id)?.from ?? '' : issue.where.kind === 'step' ? issue.where.id : '')), [chk, seq.transitions])
  // Follow the current step inside the drawing only, without moving the page around it.
  const follow = active || selected
  useEffect(() => {
    const view = box.current, node = map.nodes.find(item => item.id === follow)
    if (!view || !node) return
    const top = node.y + 12, bottom = top + map.nodeHeight
    if (top < view.scrollTop + 12) view.scrollTop = top - 12
    else if (view.clientHeight && bottom > view.scrollTop + view.clientHeight - 12) view.scrollTop = bottom - view.clientHeight + 12
  }, [follow, map])
  const place = new Map(map.nodes.map(node => [node.id, node]))
  const routes = [...map.routes].sort((a, b) => Number(a.from === selected) - Number(b.from === selected))
  return <div ref={box} className={styles.map} data-compact={map.nodeHeight < 50 || undefined}>
    <div className={styles.mapSheet} style={{ width: map.width, height: map.height }}>
      <svg width={map.width} height={map.height} aria-hidden="true">
        {map.start && <g className={styles.mapStart}><circle cx={map.start[0]} cy={map.start[1]} r="4.5" />
          <path d={`M${map.start[0] + 5} ${map.start[1]}h18m-6-4l6 4l-6 4`} /></g>}
        {routes.map(route => <g key={route.id} data-out={route.from === selected || undefined}>
          <path d={route.path} />
          {route.label && <text x={route.label.x} y={route.label.y}>{route.label.text}</text>}
        </g>)}
      </svg>
      <ol aria-label="状态图">{steps.map(step => {
        const node = place.get(step.id)!, now = step.id === active
        const actions = step.actions.map(action => actionText(action, variables)).join('、') || '无动作'
        const label = `${stepLabel(step)}${step.id === seq.initial ? '，初始步' : ''}${now ? fault ? '，超时' : '，当前' : ''}${flagged.has(step.id) ? '，有错误' : ''}`
        return <li key={step.id} style={{ left: node.x, top: node.y, width: map.nodeWidth, height: map.nodeHeight }}>
          <button type="button" aria-label={label} title={`${stepLabel(step)}\n${actions}`} aria-current={step.id === selected || undefined}
            data-active={now || undefined} data-fault={now && fault || undefined} data-flagged={flagged.has(step.id) || undefined}
            data-unreachable={!chk.reachable.has(step.id) || undefined} onClick={() => onSelect(step.id)}>
            <strong><span>{step.no}</span> {step.name || '未命名'}</strong>
            <small>{now && <b>{fault ? '超时 · ' : '当前 · '}</b>}{actions}</small>
          </button>
        </li>
      })}</ol>
    </div>
  </div>
}

/** The start page of a program: the rules in one strip, the steps as a state map. */
export function SequenceOverview({ seq, chk, selected, onSelect, onRule, active, fault, live }: {
  seq: Sequence; chk: Check; selected: string; onSelect(id: string): void; onRule(id: string): void
  active: string; fault: boolean; live?: LiveValues | undefined
}) {
  const now = seq.steps.find(step => step.id === active)
  const rules = rulesOf(seq), variables = variablesByName(seq), bare = logicOnly(seq)
  const broken = new Set(chk.issues.filter(issue => issue.level === 'error' && issue.where.kind === 'rule').map(issue => issue.where.id))
  return <div className={styles.overview}>
    {rules.length > 0 && <section className={styles.ruleStrip} aria-label="常驻逻辑概览">
      <span>常驻逻辑 · 每个周期都执行</span>
      <ul>{rules.map(rule => {
        const name = spoken(variables.get(rule.output.toLowerCase()), rule.output || '未选输出'), on = live?.[rule.output.toLowerCase()] === true
        return <li key={rule.id}><button type="button" aria-label={name + (live ? on ? '，接通' : '，断开' : '') + (broken.has(rule.id) ? '，有错误' : '')}
          data-flagged={broken.has(rule.id) || undefined} onClick={() => onRule(rule.id)}>
          {live && <i className={styles.ruleDot} data-on={on || undefined} />}{name}</button></li>
      })}</ul>
    </section>}
    {bare ? <div className={styles.codeEmpty}><p>这份逻辑没有分步的流程，上面的常驻逻辑每个周期都执行。</p></div>
      : <StateMapView seq={seq} chk={chk} selected={selected} onSelect={onSelect} active={active} fault={fault} />}
    {!bare && <p className={styles.mapLegend}>{now ? `当前步 ${stepLabel(now)}，用${fault ? '红' : '绿'}色标出。` : ''}蓝线为所选步的出口，完整条件见右侧。</p>}
  </div>
}

function Exit({ transition, expr, variables, live }: { transition: Transition; expr: Expr | null | undefined; variables: ReadonlyMap<string, Variable>; live?: Readonly<Record<string, Value>> | undefined }) {
  return expr ? <Condition expr={expr} variables={variables} live={live} /> : <code>{transition.condition.trim() || '始终成立'}</code>
}

/** What a step waits for, with the conditions in the engineer's words. */
export function StepExits({ seq, chk, id, live, onSelect }: { seq: Sequence; chk: Check; id: string; live?: LiveValues | undefined; onSelect?(id: string): void }) {
  const outs = seq.transitions.filter(transition => transition.from === id), variables = variablesByName(seq)
  if (!outs.length) return <p className={styles.ruleMuted}>没有出口，会停在这一步。</p>
  return <ol className={styles.exits}>{outs.map((transition, i) => {
    const to = seq.steps.find(step => step.id === transition.to)
    return <li key={transition.id}>
      {outs.length > 1 && <span aria-label={`优先级 ${i + 1}`}>{priority(i)}</span>}
      <div><p><Exit transition={transition} expr={chk.parsed.get(transition.id)} variables={variables} live={live} /></p>
        {to ? onSelect ? <button type="button" className={styles.inlineLink} onClick={() => onSelect(to.id)}>→ {stepLabel(to)}</button> : <small>→ {stepLabel(to)}</small>
          : <small>→ 不存在的步</small>}</div>
    </li>
  })}</ol>
}

/** Inspector of the overview: one step in plain words, with the way to its editor. */
export function StepSummary({ seq, chk, id, live, locked, onSelect, onEdit }: {
  seq: Sequence; chk: Check; id: string; live?: LiveValues | undefined; locked: boolean; onSelect(id: string): void; onEdit(): void
}) {
  const step = seq.steps.find(item => item.id === id), variables = variablesByName(seq)
  if (!step) return <p className={cam.hint}>在状态图上点一步，查看它做什么、怎样进来和怎样离开。</p>
  const ins = seq.transitions.filter(transition => transition.to === id)
  const issues = chk.issues.filter(issue => issue.where.id === id && issue.where.kind === 'step' ||
    issue.where.kind === 'transition' && seq.transitions.some(transition => transition.id === issue.where.id && transition.from === id))
  return <div className={styles.summary}>
    <div className={cam.panelHead}><h3>{stepLabel(step)}</h3>{step.comment && <span>{step.comment}</span>}</div>
    {issues.length > 0 && <ul className={cam.issues}>{issues.map((issue, i) => <li key={i} data-kind={issue.level}>{issue.text}</li>)}</ul>}
    <section><h4>做什么</h4>{step.actions.length ? <ul>{step.actions.map((action, i) => <li key={i}>{actionText(action, variables)}</li>)}</ul> : <p className={styles.ruleMuted}>无动作</p>}</section>
    <section><h4>怎样进来</h4>
      {id === seq.initial && <p>上电或复位后从这里开始</p>}
      {ins.length ? <ul>{ins.map(transition => {
        const from = seq.steps.find(item => item.id === transition.from)
        return <li key={transition.id}>{from && <button type="button" className={styles.inlineLink} onClick={() => onSelect(from.id)}>{stepLabel(from)}</button>}
          {'：'}<Exit transition={transition} expr={chk.parsed.get(transition.id)} variables={variables} /></li>
      })}</ul> : id !== seq.initial && <p className={styles.ruleMuted}>没有转移进入这一步</p>}</section>
    <section><h4>怎样离开</h4><StepExits seq={seq} chk={chk} id={id} live={live} onSelect={onSelect} /></section>
    <section><h4>超时</h4><p>{step.timeout ? `${step.timeout / 1000} s 未离开则报故障` : '不监视'}</p></section>
    <KitButton className={plc.button} onClick={onEdit}>{locked ? '在步序中查看' : '编辑这一步'}</KitButton>
  </div>
}
