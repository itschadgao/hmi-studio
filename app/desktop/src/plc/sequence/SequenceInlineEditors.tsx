import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { KitButton } from '../../ui-kit/index.tsx'
import plc from '../Plc.module.css'
import { expressionType, IDENT, identifiers, MAX_VARIABLES, parse, qualifiers, RESERVED, typeHint, varDirs, variableType, type ExpressionType, type StepAction, type Variable, type VarDir } from './engine.ts'
import styles from './Sequence.module.css'

export type InlineDraft = { save(): boolean; cancel(): void }
export type RegisterInline = (draft: InlineDraft) => () => void

export function useInlineDraft(register: RegisterInline, dirty: boolean, save: () => boolean, cancel: () => void) {
  useLayoutEffect(() => {
    if (dirty) return register({ save, cancel })
  }, [register, dirty, save, cancel])
}

type Span = { start: number; end: number; text: string }
type Diagnostic = Span & { reason: string }
type Choice = { text: string; label: string; detail?: string; dir?: VarDir }
type Completions = { span: Span; choices: Choice[] }
const operators = ['AND', 'OR', 'NOT', 'XOR', '=', '<>', '>=', '<=', '>', '<', '+', '-', '*', '/', 'TRUE', 'FALSE']
const stepTime = 'steptime'
const matches = (value: string, prefix: string) => value.toLowerCase().startsWith(prefix.toLowerCase())

// These spans locate text in the editor. The engine decides whether the expression is valid.
function spans(text: string): Span[] {
  return Array.from(text.matchAll(/(?:T|TIME)#-?[0-9A-Za-z_.]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|<=|>=|<>|\S/gi), span =>
    ({ start: span.index, end: span.index + span[0].length, text: span[0] }))
}

function tokenAt(text: string, caret: number): Span {
  return spans(text).find(token => token.start < caret && caret <= token.end) ?? { start: caret, end: caret, text: '' }
}

function isNewVariable(name: string, variables: readonly Variable[]) {
  if (name.length > 64 || !IDENT.test(name) || variables.length >= MAX_VARIABLES) return false
  const key = name.toLowerCase()
  if (RESERVED.some(value => value.toLowerCase() === key) || variables.some(value => value.name.toLowerCase() === key)) return false
  try { return parse(name).k === 'var' } catch { return false }
}

function newVariable(name: string, dir: VarDir): Variable {
  return { name, dir, type: 'Bool', comment: '', address: '' }
}

function expressionDiagnostic(text: string, variables: readonly Variable[], expected?: ExpressionType, timed = true): Diagnostic | null {
  if (!text.trim()) return null
  try {
    const types = new Map(variables.map(v => [v.name.toLowerCase(), variableType(v.type)]))
    const parsed = parse(text)
    const clock = !timed && spans(text).find(token => token.text.toLowerCase() === stepTime)
    if (clock) return { ...clock, reason: 'StepTime 只用于步的转移，请改用延时方式' }
    const unknown = [...identifiers(parsed)].find(name => name.toLowerCase() !== stepTime && !types.has(name.toLowerCase()))
    if (unknown) {
      const span = spans(text).find(token => token.text.toLowerCase() === unknown.toLowerCase())!
      return { ...span, reason: `变量 ${unknown} 尚未定义` }
    }
    return expected && expressionType(parsed, name => types.get(name)) !== expected
      ? { start: 0, end: text.length, text, reason: typeHint(expected) } : null
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    const tokens = spans(text)
    const quoted = /“(.+?)”/.exec(error.message)?.[1]?.toLowerCase()
    const candidates = quoted ? tokens.filter(token => token.text.toLowerCase() === quoted) : []
    // A partial time literal can be drawn as one span even when the engine rejected its #.
    const at = quoted && text.indexOf(quoted)
    let target = candidates[0] ?? (typeof at === 'number' && at >= 0 ? { start: at, end: at + quoted!.length, text: quoted! } : null)
    if (candidates.length > 1) {
      target = candidates.find(token => {
        try { parse(text.slice(0, token.end)); return false }
        catch (reason) { return reason instanceof SyntaxError && reason.message === error.message }
      }) ?? target
    }
    if (error.message === '缺少右括号') {
      const repaired = tokens.find(token => {
        try { parse(text.slice(0, token.start) + ')' + text.slice(token.start)); return true } catch { return false }
      })
      if (repaired) target = { start: repaired.start, end: repaired.start, text: '' }
    }
    const end = text.trimEnd().length
    return { ...(target ?? { start: end, end, text: '' }), reason: error.message }
  }
}

function choicesForCondition(text: string, caret: number, variables: readonly Variable[], timed: boolean): Completions {
  const span = tokenAt(text, caret)
  const prefix = span.text.slice(0, caret - span.start)
  const choices: Choice[] = varDirs.flatMap(dir => variables.filter(variable => variable.dir === dir.key)
    .map(variable => ({ text: variable.name, label: variable.name, detail: `${dir.label} · ${variable.type}` })))
  if (timed) choices.push({ text: 'StepTime', label: 'StepTime', detail: '本步时间' },
    { text: 'T#2S', label: 'T#2S', detail: '时间常量' }, { text: 'T#500MS', label: 'T#500MS', detail: '时间常量' })
  choices.push(...operators.map(op => ({ text: op, label: op, detail: '表达式' })))
  const filtered = choices.filter(choice => matches(choice.text, prefix))
  if (isNewVariable(span.text, variables)) filtered.push(
    { text: span.text, label: `新建输入变量 ${span.text}`, detail: 'Bool', dir: 'input' },
    { text: span.text, label: `新建内部变量 ${span.text}`, detail: 'Bool', dir: 'static' })
  return { span, choices: filtered }
}

function CompletionInput({ label, value, change, options, adopt, accept, cancel, diagnostic, maxLength, initialFocus = true }: {
  label: string; value: string; change(value: string): void; options(text: string, caret: number): Completions
  adopt?(choice: Choice): void; accept(): void; cancel(): void; diagnostic: Diagnostic | null; maxLength: number; initialFocus?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const [caret, setCaret] = useState(value.length)
  const [offset, setOffset] = useState(0)
  const [show, setShow] = useState(false)
  const [selected, setSelected] = useState(0)
  const { span, choices } = options(value, caret)
  const index = Math.min(selected, choices.length - 1)
  const open = show && choices.length > 0
  const optionId = (position: number) => `${id}-option-${position}`

  useLayoutEffect(() => {
    if (!initialFocus) return
    input.current?.focus()
    input.current?.select()
  }, [initialFocus])
  useLayoutEffect(() => {
    if (open) document.getElementById(`${id}-option-${index}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [id, index, open])

  const choose = (choice: Choice) => {
    const text = value.slice(0, span.start) + choice.text + value.slice(span.end)
    const cursor = span.start + choice.text.length
    adopt?.(choice)
    change(text)
    setCaret(cursor)
    setShow(false)
    input.current?.focus()
    requestAnimationFrame(() => {
      input.current?.setSelectionRange(cursor, cursor)
      setOffset(input.current?.scrollLeft ?? 0)
    })
  }

  return <div className={styles.completion}>
    <label htmlFor={id}>{label}</label>
    <div className={styles.expressionField}>
      <input ref={input} id={id} type="text" role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={open ? `${id}-choices` : undefined} aria-activedescendant={open ? optionId(index) : undefined}
        aria-invalid={!!diagnostic} aria-describedby={diagnostic ? `${id}-issue` : undefined}
        value={value} maxLength={maxLength} autoComplete="off" spellCheck={false}
        onChange={event => {
          change(event.currentTarget.value)
          setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)
          setOffset(event.currentTarget.scrollLeft)
          setSelected(0); setShow(true)
        }}
        onSelect={event => {
          const position = event.currentTarget.selectionStart ?? value.length
          if (position !== caret) { setCaret(position); setSelected(0) }
          setOffset(event.currentTarget.scrollLeft)
        }}
        onScroll={event => setOffset(event.currentTarget.scrollLeft)}
        onBlur={event => {
          // Keep the save and cancel buttons in place while the pointer moves focus to them.
          const editor = event.currentTarget.closest('form')
          if (!(event.relatedTarget instanceof Node) || !editor?.contains(event.relatedTarget)) setShow(false)
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && choices.length) {
            event.preventDefault()
            setSelected(open ? (index + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length : event.key === 'ArrowDown' ? 0 : choices.length - 1)
            setShow(true)
          } else if ((event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) && open) {
            event.preventDefault()
            choose(choices[index]!)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            accept()
          } else if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation()
            if (open) setShow(false)
            else cancel()
          }
        }} />
      {diagnostic && <span className={styles.expressionMark} aria-hidden="true">
        <span style={{ transform: `translateX(${-offset}px)` }}>{value.slice(0, diagnostic.start)}
          <mark>{value.slice(diagnostic.start, diagnostic.end) || '\u00a0'}</mark></span>
      </span>}
    </div>
    {diagnostic && <p className={styles.editorIssue} id={`${id}-issue`} role="status">
      第 {diagnostic.start + 1} 列 · {diagnostic.reason}
    </p>}
    {open && <ul id={`${id}-choices`} className={styles.suggestions} aria-label={`${label}补全`} role="listbox">
      {choices.map((choice, position) => <li key={`${choice.text}-${choice.dir ?? ''}`} id={optionId(position)} role="option"
        aria-selected={position === index} onPointerMove={() => setSelected(position)}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(choice)}>
        <code>{choice.label}</code>{choice.detail && <small>{choice.detail}</small>}
      </li>)}
    </ul>}
  </div>
}

function EditorActions({ label, disabled, close }: { label: string; disabled: boolean; close(): void }) {
  return <div className={styles.editorActions}>
    <KitButton className={plc.primary} type="submit" disabled={disabled}>{label}</KitButton>
    <KitButton className={plc.button} onClick={close}>取消</KitButton>
  </div>
}

export function ConditionEditor({ value, variables, register, commit, close, label = '转移条件', timed = true }: {
  label?: string
  /** Whether the condition belongs to a step and can use its time. */
  timed?: boolean
  value: string; variables: readonly Variable[]; register: RegisterInline; commit(value: string, added: Variable[]): void; close(): void
}) {
  const [text, setText] = useState(value)
  const [added, setAdded] = useState<Variable[]>([])
  const available = [...variables, ...added]
  const diagnostic = expressionDiagnostic(text, available, 'boolean', timed)
  const done = useRef(false)
  const save = () => {
    if (diagnostic) return false
    if (done.current) return true
    done.current = true
    const used = text.trim() ? new Set([...identifiers(parse(text))].map(name => name.toLowerCase())) : new Set<string>()
    commit(text, added.filter(variable => used.has(variable.name.toLowerCase())))
    return true
  }
  useInlineDraft(register, text !== value || added.length > 0, save, close)
  return <form className={styles.inlineEditor} aria-label={'编辑' + label} onSubmit={event => { event.preventDefault(); save() }}>
    <CompletionInput label={label} value={text} change={setText} options={(input, position) => choicesForCondition(input, position, available, timed)}
      adopt={choice => { if (choice.dir) setAdded(current => [...current, newVariable(choice.text, choice.dir!)]) }}
      accept={save} cancel={close} diagnostic={diagnostic} maxLength={1000} />
    <EditorActions label="保存条件" disabled={!!diagnostic} close={close} />
  </form>
}

export function ActionEditor({ action, variables, register, commit, close }: {
  action: StepAction | undefined; variables: readonly Variable[]; register: RegisterInline; commit(action: StepAction, added: Variable[]): void; close(): void
}) {
  const [draft, setDraft] = useState<StepAction>(action ?? { qualifier: 'N', target: '', value: '' })
  const [added, setAdded] = useState<Variable>()
  const group = useId()
  const available = added ? [...variables, added] : variables
  const writable = available.filter(variable => variable.dir !== 'input' && (draft.qualifier === 'P' || variable.type === 'Bool'))
  const target = writable.find(variable => variable.name.toLowerCase() === draft.target.trim().toLowerCase())
  const valueIssue = draft.qualifier === 'P' && draft.value.trim() ? expressionDiagnostic(draft.value, available, target && variableType(target.type)) : null
  const diagnostic = !target && draft.target ? { start: 0, end: draft.target.length, text: draft.target,
    reason: available.some(variable => variable.name.toLowerCase() === draft.target.trim().toLowerCase())
      ? `请选择${draft.qualifier === 'P' ? '' : ' Bool'} 输出或内部变量` : `输出变量 ${draft.target.trim()} 尚未定义` } : null
  const invalid = !target || !!valueIssue
  const done = useRef(false)
  const save = () => {
    if (!target || invalid) return false
    if (done.current) return true
    done.current = true
    commit({ ...draft, target: target.name }, target === added ? [added] : [])
    return true
  }
  const submit = (event: FormEvent) => { event.preventDefault(); save() }
  useInlineDraft(register, draft !== action && (action !== undefined || !!draft.target || draft.qualifier !== 'N' || !!draft.value), save, close)
  return <form className={styles.inlineEditor} aria-label="编辑步动作" onSubmit={submit}
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); close() } }}>
    <fieldset className={styles.qualifiers}>
      <legend>限定符</legend>
      <div>{qualifiers.map(item => <label key={item.key} title={item.hint}>
        <input type="radio" name={group} value={item.key} checked={draft.qualifier === item.key} aria-label={item.label} aria-describedby={`${group}-hint`}
          onChange={() => setDraft(current => ({ ...current, qualifier: item.key }))} />
        <span>{item.key}</span>
      </label>)}</div>
      <small id={`${group}-hint`}>{qualifiers.find(item => item.key === draft.qualifier)?.hint}</small>
    </fieldset>
    <CompletionInput label="动作变量" value={draft.target} change={targetName => setDraft(current => ({ ...current, target: targetName }))}
      options={(text, caret) => {
        const prefix = text.slice(0, caret).trim()
        const choices: Choice[] = writable.filter(variable => matches(variable.name, prefix))
          .map(variable => ({ text: variable.name, label: variable.name, detail: variable.type }))
        const name = text.trim()
        if (isNewVariable(name, available)) choices.push({ text: name, label: `新建输出变量 ${name}`, detail: 'Bool', dir: 'output' })
        return { span: { start: 0, end: text.length, text }, choices }
      }}
      adopt={choice => { if (choice.dir) setAdded(newVariable(choice.text, choice.dir)) }} accept={save} cancel={close} diagnostic={diagnostic} maxLength={64} />
    {draft.qualifier === 'P' && <label className={styles.assignment}>
      赋值表达式
      <input value={draft.value} onChange={event => setDraft(current => ({ ...current, value: event.target.value }))}
        maxLength={500} aria-invalid={!!valueIssue} aria-describedby={valueIssue ? `${group}-value` : undefined} />
    </label>}
    {valueIssue && <p className={styles.editorIssue} id={`${group}-value`} role="status">第 {valueIssue.start + 1} 列 · {valueIssue.reason}</p>}
    <EditorActions label="保存动作" disabled={invalid} close={close} />
  </form>
}
