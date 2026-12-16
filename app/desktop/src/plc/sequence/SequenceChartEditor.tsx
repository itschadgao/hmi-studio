import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { IconPlusOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import { stepLabel, MAX_STEPS, MAX_TRANSITIONS, type Check, type Sequence, type Step, type StepAction, type Transition } from './engine.ts'
import { addVariables, changeStep, changeTransition, newTransition, orderedSteps, reorderTransition, type EditSequence } from './sequenceEdits.ts'
import { ActionEditor, ConditionEditor, useInlineDraft, type RegisterInline } from './SequenceInlineEditors.tsx'
import styles from './Sequence.module.css'

type Row = { kind: 'step' | 'transition'; id: string; stepId: string }
type Editor = { kind: 'name'; id: string } | { kind: 'condition'; id: string } | { kind: 'action'; id: string; index: number }
type Jump = { id: string; to: string; toNo: number }
type Rect = Pick<DOMRect, 'top' | 'right' | 'height'>
type Route = { id: string; no: number; path: string; labelX: number; labelY: number }

export function jumpRoutes(width: number, jumps: Jump[], bounds: (key: string) => Rect | undefined): Route[] {
  if (width < 460) return []
  const lanes: { start: number; end: number }[][] = [[], [], []]
  const ports = new Map<string, number>()
  return jumps.flatMap(jump => {
    const source = bounds(`transition:${jump.id}`)
    const target = bounds(`step:${jump.to}`)
    if (!source || !target || target.right > width - 51) return []
    const y = Math.round(source.top + Math.min(16, source.height / 2))
    const center = Math.round(target.top + Math.min(21, target.height / 2))
    const usedPorts = ports.get(jump.to) ?? 0
    const port = center + (y > center ? -8 : 8) * usedPorts
    const targetY = Math.max(Math.round(target.top + 6), Math.min(Math.round(target.top + target.height - 6), port))
    const start = Math.min(y, targetY), end = Math.max(y, targetY)
    if (end - start > 720 || end - start < 12) return []
    const lane = lanes.findIndex(segments => segments.every(segment => segment.end + 16 < start || segment.start - 16 > end))
    if (lane < 0) return []
    lanes[lane]!.push({ start, end })
    ports.set(jump.to, usedPorts + 1)
    const gutter = Math.round(width - 46 + lane * 13)
    const fromX = Math.round(source.right), toX = Math.round(target.right)
    return [{ id: jump.id, no: jump.toNo, path: `M ${fromX} ${y} H ${gutter} V ${targetY} H ${toX} m 5 -3 l -5 3 l 5 3`,
      labelX: gutter, labelY: targetY - 5 }]
  })
}

function StepName({ step, register, commit, close }: { step: Step; register: RegisterInline; commit(value: string, focus: boolean): void; close(): void }) {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(step.name)
  const done = useRef(false)
  const save = (focus = true) => {
    if (!done.current) { done.current = true; commit(value, focus) }
    return true
  }
  useLayoutEffect(() => { input.current?.focus(); input.current?.select() }, [])
  useInlineDraft(register, value !== step.name, save, close)
  return <input ref={input} className={styles.stepName} aria-label={`第 ${step.no} 步名称`} value={value} maxLength={40}
    onChange={event => setValue(event.target.value)} onBlur={() => save(false)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') { event.preventDefault(); save() }
      if (event.key === 'Escape') { event.preventDefault(); done.current = true; close() }
    }} />
}

export function SequenceChartEditor({ seq, chk, locked, selected, active, fault, focusStep, revealStep, inherited,
  edit, onSelect, onInsert, onFirst, onRemove, finishInline, register }: {
  seq: Sequence; chk: Check; locked: boolean; selected: string; active: string; fault: boolean; focusStep: string | undefined
  revealStep: { id: string; rename?: boolean } | null; inherited: WeakSet<StepAction>; edit: EditSequence; onSelect(id: string): void
  onInsert(id: string, along?: string): void; onFirst(): void; onRemove(id: string): void; finishInline(): boolean; register: RegisterInline
}) {
  const ordered = useMemo(() => orderedSteps(seq), [seq.steps])
  const stepById = useMemo(() => new Map(ordered.map(step => [step.id, step])), [ordered])
  const [editor, setEditor] = useState<Editor | null>(null)
  const [highlight, setHighlight] = useState('')
  const clearHighlight = useRef<number | undefined>(undefined)
  const restoreFocus = useRef('')
  const graph = useRef<HTMLDivElement>(null)
  const dragId = useRef('')
  const [dropAt, setDropAt] = useState('')
  const [routes, setRoutes] = useState<Route[]>([])

  const { incoming, outgoing, rows, jumps } = useMemo(() => {
    const incoming = new Map<string, Transition[]>()
    const outgoing = new Map<string, Transition[]>()
    for (const transition of seq.transitions) {
      const ins = incoming.get(transition.to) ?? []
      ins.push(transition); incoming.set(transition.to, ins)
      const outs = outgoing.get(transition.from) ?? []
      outs.push(transition); outgoing.set(transition.from, outs)
    }
    const rows: Row[] = []
    const jumps: Jump[] = []
    ordered.forEach((step, index) => {
      rows.push({ kind: 'step', id: step.id, stepId: step.id })
      for (const transition of outgoing.get(step.id) ?? []) {
        rows.push({ kind: 'transition', id: transition.id, stepId: step.id })
        const to = stepById.get(transition.to)
        if (to && to.id !== ordered[index + 1]?.id) jumps.push({ id: transition.id, to: to.id, toNo: to.no })
      }
    })
    return { incoming, outgoing, rows, jumps }
  }, [seq.transitions, ordered, stepById])

  const issues = useMemo(() => {
    const brokenSteps = new Set<string>(), brokenTransitions = new Set<string>()
    for (const issue of chk.issues) {
      if (issue.level !== 'error') continue
      if (issue.where.kind === 'step') brokenSteps.add(issue.where.id)
      if (issue.where.kind === 'transition') {
        brokenTransitions.add(issue.where.id)
        const from = seq.transitions.find(transition => transition.id === issue.where.id)?.from
        if (from) brokenSteps.add(from)
      }
    }
    return { brokenSteps, brokenTransitions }
  }, [chk, seq.transitions])

  function focus(key: string, scroll = false) {
    const button = Array.from(graph.current?.querySelectorAll<HTMLButtonElement>('[data-row-key]') ?? []).find(node => node.dataset.rowKey === key)
    if (scroll) button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    button?.focus({ preventScroll: scroll })
  }
  useLayoutEffect(() => { if (focusStep) focus(`step:${focusStep}`, true) }, [focusStep])
  useLayoutEffect(() => {
    if (!revealStep) return
    if (revealStep.rename) setEditor({ kind: 'name', id: revealStep.id })
    else focus(`step:${revealStep.id}`, true)
  }, [revealStep])
  useLayoutEffect(() => {
    if (editor || !restoreFocus.current) return
    focus(restoreFocus.current, true)
    restoreFocus.current = ''
  }, [editor, seq])
  useEffect(() => {
    if (active) Array.from(graph.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])
      .find(node => node.dataset.rowKey === `step:${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  useEffect(() => () => window.clearTimeout(clearHighlight.current), [])
  useEffect(() => {
    if (!editor) return
    const exists = editor.kind === 'condition' ? seq.transitions.some(transition => transition.id === editor.id) : stepById.has(editor.id)
    if (locked || !exists) setEditor(null)
  }, [editor, locked, seq.transitions, stepById])

  useLayoutEffect(() => {
    const surface = graph.current
    if (!surface || !jumps.length) { setRoutes(previous => previous.length ? [] : previous); return }
    const nodes = Array.from(surface.querySelectorAll<HTMLElement>('[data-route-key]'))
    const measure = () => {
      const origin = surface.getBoundingClientRect()
      const bounds = new Map(nodes.map(node => {
        const rect = node.getBoundingClientRect()
        return [node.dataset.routeKey!, { top: rect.top - origin.top, right: rect.right - origin.left, height: rect.height }]
      }))
      const next = jumpRoutes(origin.width, jumps, key => bounds.get(key))
      setRoutes(previous => previous.length === next.length && previous.every((route, index) => route.id === next[index]!.id &&
        route.no === next[index]!.no && route.path === next[index]!.path) ? previous : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    for (const node of nodes) observer.observe(node)
    return () => observer.disconnect()
  }, [jumps, editor, seq.steps])

  const close = (key: string) => { restoreFocus.current = key; setEditor(null) }
  const begin = (next: Editor, stepId: string) => {
    if (locked || !finishInline()) return
    restoreFocus.current = ''
    onSelect(stepId)
    setEditor(next)
  }
  const changeTarget = (id: string, to: string) => edit(current => changeTransition(current, id, { to }))
  const removeTransition = (id: string) => edit(current => ({ ...current, transitions: current.transitions.filter(transition => transition.id !== id) }))
  const goTo = (id: string) => {
    onSelect(id)
    const target = Array.from(graph.current?.querySelectorAll<HTMLElement>('[data-route-key]') ?? [])
      .find(node => node.dataset.routeKey === `step:${id}`)
    target?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    focus(`step:${id}`, true)
    window.clearTimeout(clearHighlight.current)
    setHighlight(id)
    clearHighlight.current = window.setTimeout(() => setHighlight(''), 900)
  }

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, row: Row) => {
    if (event.nativeEvent.isComposing || event.metaKey) return
    const arrow = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (arrow && !event.altKey && !event.ctrlKey) {
      const sibling = rows[rows.findIndex(item => item.id === row.id && item.kind === row.kind) + arrow]
      event.preventDefault()
      if (sibling) { onSelect(sibling.stepId); focus(`${sibling.kind}:${sibling.id}`) }
      return
    }
    if (locked) return
    if (arrow && event.altKey && row.kind === 'transition') {
      const branches = outgoing.get(row.stepId) ?? []
      const sibling = branches[branches.findIndex(item => item.id === row.id) + arrow]
      event.preventDefault()
      if (sibling) {
        restoreFocus.current = `transition:${row.id}`
        edit(current => reorderTransition(current, row.id, sibling.id))
      }
    } else if (event.key === 'Enter' && row.kind === 'step') {
      event.preventDefault()
      if (event.ctrlKey) { if (finishInline()) onInsert(row.id) }
      else begin({ kind: 'name', id: row.id }, row.id)
    } else if (event.key === 'Delete' && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      if (!finishInline()) return
      if (row.kind === 'step') onRemove(row.id)
      else {
        const index = rows.findIndex(item => item.kind === row.kind && item.id === row.id)
        const sibling = rows[index + 1] ?? rows[index - 1]
        if (sibling) { onSelect(sibling.stepId); restoreFocus.current = `${sibling.kind}:${sibling.id}` }
        removeTransition(row.id)
      }
    }
  }

  const dragOver = (event: DragEvent, transition: Transition) => {
    if (locked || dragId.current === transition.id || !outgoing.get(transition.from)?.some(item => item.id === dragId.current)) return false
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    return true
  }
  const stepChoices = ordered.map(step => ({ value: step.id, label: stepLabel(step) }))
  const routed = new Set(routes.map(route => route.id))

  return <div className={`${styles.chart} ${styles.editorChart}`} aria-label="步序图编辑区">
    <div ref={graph} className={styles.graph} data-testid="sequence-editable-graph">
      {routes.length > 0 && <svg className={styles.jumpRoutes} aria-hidden="true">
        {routes.map(route => <g key={route.id} data-jump-route={route.id}>
          <path d={route.path} /><text x={route.labelX} y={route.labelY}>{route.no}</text>
        </g>)}
      </svg>}
      <ol className={`${styles.steps} ${styles.editorSteps}`} aria-label="步序图">
        {ordered.map((step, index) => {
          const next = ordered[index + 1]
          const branches = outgoing.get(step.id) ?? []
          const entrances = incoming.get(step.id) ?? []
          const fromLabels = entrances.map(transition => stepLabel(stepById.get(transition.from)))
          const editingName = !locked && editor?.kind === 'name' && editor.id === step.id
          const editingAction = !locked && editor?.kind === 'action' && editor.id === step.id ? editor.index : null
          const stepKey = `step:${step.id}`
          const stepState = { 'data-initial': (step.id === seq.initial) || undefined, 'data-active': (step.id === active) || undefined,
            'data-fault': (step.id === active && fault) || undefined }
          const canInsert = seq.steps.length < MAX_STEPS && seq.transitions.length + (branches.length || !next ? 1 : 2) <= MAX_TRANSITIONS
          const insert = (along?: string) => { if (finishInline()) onInsert(step.id, along) }
          return <li className={styles.stepItem} key={step.id}>
            <div className={`${styles.step} ${styles.stepCard}`} data-route-key={stepKey} data-selected={(step.id === selected) || undefined}
              data-flagged={issues.brokenSteps.has(step.id) || undefined} data-unreachable={!chk.reachable.has(step.id) || undefined}
              data-jump-target={(highlight === step.id) || undefined} {...stepState}>
              <div className={styles.stepNo}>
                <span>{step.no}</span>
                {entrances.length > 1 && <span className={styles.entrances} title={`入口 ${entrances.length} 条，来自 ${fromLabels.join('、')}`}
                  aria-label={`入口 ${entrances.length} 条，来自 ${fromLabels.join('、')}`}>{entrances.length}</span>}
              </div>
              <div className={styles.stepBody}>
                <div className={styles.cardTop}>
                  {editingName ? <StepName step={step} register={register} commit={(name, returnFocus) => {
                    edit(current => changeStep(current, step.id, { name })); close(returnFocus ? stepKey : '')
                  }}
                    close={() => close(stepKey)} />
                    : <button type="button" className={styles.stepButton} data-row-key={stepKey} {...stepState}
                      aria-current={step.id === selected || undefined}
                      aria-label={`${stepLabel(step)}${step.id === seq.initial ? '，初始步' : ''}${step.id === active ? fault ? '，超时' : '，活动' : ''}`}
                      onClick={() => onSelect(step.id)} onDoubleClick={() => begin({ kind: 'name', id: step.id }, step.id)}
                      onKeyDown={event => keyDown(event, { kind: 'step', id: step.id, stepId: step.id })}>
                      <strong>{step.name || '（未命名）'}{step.timeout > 0 && <small> · 超时 {step.timeout / 1000} s</small>}</strong>
                    </button>}
                  {!locked && <div className={styles.stepTools}>
                    <KitButton className={styles.graphTool} aria-label={`第 ${step.no} 步添加动作`} title="添加动作" disabled={step.actions.length >= 40}
                      onClick={() => begin({ kind: 'action', id: step.id, index: step.actions.length }, step.id)}><IconPlusOutlineRegular size={13} />动作</KitButton>
                    <KitButton className={styles.graphTool} aria-label={`第 ${step.no} 步添加转移`} title="添加转移" disabled={seq.transitions.length >= MAX_TRANSITIONS}
                      onClick={() => {
                        if (!finishInline()) return
                        onSelect(step.id)
                        edit(current => {
                          if (current.transitions.length >= MAX_TRANSITIONS) return current
                          const transition = newTransition(current, step.id, next?.id ?? ordered[0]!.id)
                          restoreFocus.current = `transition:${transition.id}`
                          return { ...current, transitions: [...current.transitions, transition] }
                        })
                      }}><IconPlusOutlineRegular size={13} />转移</KitButton>
                    <KitButton className={styles.graphTool} aria-label={`在第 ${step.no} 步后插入步`} title="在此后插入步（Ctrl+Enter）" disabled={!canInsert}
                      onClick={() => insert()}><IconPlusOutlineRegular size={13} />步</KitButton>
                    <KitButton className={styles.graphTool} aria-label={`删除第 ${step.no} 步`} title="删除步" disabled={seq.steps.length <= 1}
                      onClick={() => { if (finishInline()) onRemove(step.id) }}><IconTrashOutlineRegular size={14} /></KitButton>
                  </div>}
                </div>
                {step.actions.length > 0 ? <div className={styles.actions}>
                  {step.actions.map((action, actionIndex) => {
                    const label = `${action.qualifier} ${action.target || '?'}${action.qualifier === 'P' ? ` := ${action.value}` : ''}`
                    const kept = inherited.has(action)
                    return <span className={`${styles.action} ${styles.actionChip}`} data-q={action.qualifier} key={actionIndex}>
                      {locked ? <span><b>{action.qualifier}</b> {label.slice(2)}</span>
                        : <button type="button" aria-label={`编辑第 ${step.no} 步动作 ${actionIndex + 1}，${label}`} aria-expanded={editingAction === actionIndex}
                          onClick={() => begin({ kind: 'action', id: step.id, index: actionIndex }, step.id)}><b>{action.qualifier}</b> {label.slice(2)}</button>}
                      {kept && <small>沿用上一步</small>}
                      {!locked && <button type="button" className={styles.chipDelete} aria-label={`删除第 ${step.no} 步动作 ${actionIndex + 1}`} title="删除动作"
                        onClick={() => {
                          if (!finishInline()) return
                          edit(current => {
                            const actions = current.steps.find(item => item.id === step.id)?.actions ?? []
                            return changeStep(current, step.id, { actions: actions.filter((_, position) => position !== actionIndex) })
                          })
                          focus(stepKey)
                        }}>×</button>}
                    </span>
                  })}
                  {!locked && step.actions.some(action => inherited.has(action)) && <button type="button" className={styles.clearInherited}
                    onClick={() => {
                      if (!finishInline()) return
                      edit(current => {
                        const actions = current.steps.find(item => item.id === step.id)?.actions ?? []
                        return changeStep(current, step.id, { actions: actions.filter(action => !inherited.has(action)) })
                      })
                      focus(stepKey)
                    }}>清除沿用动作</button>}
                </div> : <span className={styles.noAction}>无动作</span>}
                {editingAction !== null && <ActionEditor key={editingAction} action={step.actions[editingAction]} variables={seq.variables} register={register}
                  close={() => close(stepKey)} commit={(action, variables) => {
                    edit(current => {
                      const actions = current.steps.find(item => item.id === step.id)?.actions
                      if (!actions || editingAction > actions.length || (editingAction === actions.length && actions.length >= 40)) return current
                      const old = actions[editingAction]
                      const updated = addVariables(current, variables)
                      if (old?.qualifier === action.qualifier && old.target === action.target && old.value === action.value) return updated
                      const nextActions = [...actions]
                      nextActions[editingAction] = action
                      return changeStep(updated, step.id, { actions: nextActions })
                    })
                    close(stepKey)
                  }} />}
              </div>
            </div>
            {branches.length > 0 && <ul className={`${styles.transitions} ${styles.editorTransitions}`}>
              {branches.map((transition, priority) => {
                const target = stepById.get(transition.to)
                const jump = !target || target.id !== next?.id
                const hasRoute = routed.has(transition.id)
                const destination = `${jump ? '↪' : '↓'} ${target ? stepLabel(target) : '不存在的步'}`
                const editingCondition = !locked && editor?.kind === 'condition' && editor.id === transition.id
                const key = `transition:${transition.id}`
                const label = `编辑第 ${step.no} 步转移 ${priority + 1} 条件，${transition.condition.trim() || 'TRUE'}`
                return <li key={transition.id} data-bad={issues.brokenTransitions.has(transition.id) || undefined}>
                  <div className={styles.transitionLine} data-route-key={key} data-drop={(dropAt === transition.id) || undefined}
                    data-routed={hasRoute || undefined}
                    onDragOver={event => { if (dragOver(event, transition)) setDropAt(transition.id) }}
                    onDrop={event => {
                      if (!dragOver(event, transition)) return
                      if (finishInline()) edit(current => reorderTransition(current, dragId.current, transition.id))
                      dragId.current = ''; setDropAt('')
                    }}>
                    <span className={styles.bar} aria-hidden="true" />
                    {!locked && !jump && canInsert && <button type="button" className={styles.insertGap}
                      title="在线上插入步" aria-label={`在第 ${step.no} 步和第 ${target!.no} 步之间插入步`} onClick={() => insert(transition.id)}>+</button>}
                    {branches.length > 1 && <span className={styles.priority} draggable={!locked} data-grip={!locked || undefined}
                      title={locked ? `优先级 ${priority + 1}` : `优先级 ${priority + 1}，拖动调整`}
                      onDragStart={event => {
                        dragId.current = transition.id
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', transition.id)
                      }} onDragEnd={() => { dragId.current = ''; setDropAt('') }}>{priority + 1}</span>}
                    <button type="button" className={styles.conditionButton} data-row-key={key}
                      aria-label={locked ? `第 ${step.no} 步转移 ${priority + 1} 条件，${transition.condition.trim() || 'TRUE'}` : label}
                      aria-expanded={locked ? undefined : editingCondition} title={transition.condition.trim() || 'TRUE'}
                      onClick={() => locked ? onSelect(step.id) : begin({ kind: 'condition', id: transition.id }, step.id)}
                      onKeyDown={event => keyDown(event, { kind: 'transition', id: transition.id, stepId: step.id })}>
                      <code>{transition.condition.trim() || 'TRUE'}</code>
                    </button>
                    {!locked && <div className={styles.targetSelect}><Select label={`第 ${step.no} 步转移 ${priority + 1} 目标步`}
                      value={transition.to} options={target ? stepChoices : [{ value: transition.to, label: '不存在的步' }, ...stepChoices]}
                      onChange={to => changeTarget(transition.id, to)} /></div>}
                    <button type="button" className={styles.target} data-jump={jump || undefined} aria-label={destination} title={destination}
                      disabled={!target} onClick={() => target && goTo(target.id)}>
                      {hasRoute ? `↪ ${target!.no}` : !locked && !jump ? '↓' : destination}
                    </button>
                  </div>
                  {editingCondition && <ConditionEditor key={transition.id} value={transition.condition} variables={seq.variables} register={register}
                    close={() => close(key)} commit={(condition, variables) => {
                      edit(current => changeTransition(addVariables(current, variables), transition.id, { condition }))
                      close(key)
                    }} />}
                </li>
              })}
            </ul>}
            {branches.length === 0 && next && <div className={styles.emptyGap} aria-hidden="true" />}
          </li>
        })}
      </ol>
      {!locked && !ordered.length && <button type="button" className={styles.graphTool} onClick={onFirst}><IconPlusOutlineRegular size={14} />添加步</button>}
    </div>
  </div>
}
