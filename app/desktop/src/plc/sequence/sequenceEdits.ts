import { MAX_STEPS, MAX_TRANSITIONS, MAX_VARIABLES, nextId, nextStepNo, type Sequence, type Step, type Transition, type Variable } from './engine.ts'

export type EditSequence = (value: Sequence | ((sequence: Sequence) => Sequence)) => void
export const orderedSteps = (sequence: Sequence) => [...sequence.steps].sort((left, right) => left.no - right.no)

export function changeStep(sequence: Sequence, id: string, patch: Partial<Step>) {
  const step = sequence.steps.find(item => item.id === id)
  return !step || (Object.keys(patch) as (keyof Step)[]).every(key => step[key] === patch[key]) ? sequence
    : { ...sequence, steps: sequence.steps.map(item => item === step ? { ...step, ...patch } : item) }
}

export function changeTransition(sequence: Sequence, id: string, patch: Partial<Transition>) {
  const row = sequence.transitions.find(item => item.id === id)
  return !row || (Object.keys(patch) as (keyof Transition)[]).every(key => row[key] === patch[key]) ? sequence
    : { ...sequence, transitions: sequence.transitions.map(item => item === row ? { ...row, ...patch } : item) }
}

export function addVariables(sequence: Sequence, additions: readonly Variable[]) {
  if (!additions.length) return sequence
  const names = new Set(sequence.variables.map(variable => variable.name.toLowerCase()))
  const variables = [...sequence.variables]
  for (const variable of additions) {
    const key = variable.name.toLowerCase()
    if (variables.length === MAX_VARIABLES) break
    if (names.has(key)) continue
    names.add(key)
    variables.push(variable)
  }
  return variables.length === sequence.variables.length ? sequence : { ...sequence, variables }
}

export function newTransition(sequence: Sequence, from: string, to: string): Transition {
  return { id: nextId('t', sequence.transitions), from, to, condition: '', comment: '' }
}

/** Keep transitions belonging to other source steps in their original positions. */
export function reorderTransition(sequence: Sequence, sourceId: string, targetId: string) {
  const source = sequence.transitions.find(item => item.id === sourceId)
  const target = sequence.transitions.find(item => item.id === targetId)
  if (!source || !target || source === target || source.from !== target.from) return sequence
  const rows = sequence.transitions.filter(item => item.from === source.from)
  const targetIndex = rows.indexOf(target)
  rows.splice(rows.indexOf(source), 1)
  rows.splice(targetIndex, 0, source)
  let index = 0
  return { ...sequence, transitions: sequence.transitions.map(item => item.from === source.from ? rows[index++]! : item) }
}

export function insertStepAfter(sequence: Sequence, after: string, inherit: boolean, along?: string) {
  if (sequence.steps.length >= MAX_STEPS) return null
  const steps = orderedSteps(sequence)
  const index = steps.findIndex(step => step.id === after)
  const previous = steps[index]
  if (!previous) return null
  const next = steps[index + 1]
  const id = nextId('s', sequence.steps)
  const outgoing = sequence.transitions.filter(item => item.from === previous.id)
  const edge = along ? outgoing.find(item => item.id === along)
    : outgoing.find(item => item.to === next?.id) ?? outgoing[0]
  const count = edge || !next ? 1 : 2
  if (sequence.transitions.length + count > MAX_TRANSITIONS || (along && !edge)) return null

  // Prefer an unused number between adjacent steps. If the numbers abut, propose
  // shifting the smallest contiguous run on one side, after confirmation in the editor.
  const used = new Set(steps.map(step => step.no))
  let no = nextStepNo(sequence, previous.no)
  const shifted = new Map<string, number>()
  if (no <= previous.no || (next && no >= next.no)) {
    let right = previous.no + 1
    let left = previous.no - 1
    while (used.has(right)) right++
    while (used.has(left)) left--
    const shiftRight = right <= 9999 && (left < 1 || right - previous.no <= previous.no - left + 1)
    no = shiftRight ? previous.no + 1 : previous.no
    for (const step of steps) {
      if (shiftRight && step.no >= no && step.no < right) shifted.set(step.id, step.no + 1)
      if (!shiftRight && step.no > left && step.no <= no) shifted.set(step.id, step.no - 1)
    }
  }
  const added: Step = { id, no, name: '新步', comment: '', timeout: 0,
    actions: inherit ? previous.actions.filter(action => action.qualifier === 'N').map(action => ({ ...action })) : [] }
  let result: Sequence = {
    ...sequence, steps: [...sequence.steps.map(step => shifted.has(step.id) ? { ...step, no: shifted.get(step.id)! } : step), added],
    transitions: edge ? sequence.transitions.map(item => item === edge ? { ...edge, to: id } : item)
      : [...sequence.transitions, newTransition(sequence, previous.id, id)],
  }
  const destination = edge?.to ?? next?.id
  if (destination) result = { ...result, transitions: [...result.transitions, newTransition(result, id, destination)] }
  return { result, added, shifted }
}
