import { evaluate, identifiers, parse, type Expr, type Value } from '../../sequence/engine.ts'

export type ReadValue = (name: string) => Value | undefined

/** Adapt device references at the boundary and keep the sequence lexer and evaluator unchanged. */
export function parseDeviceExpression(source: string): Expr {
  let prefix = '__vsim_ref_'
  while (source.toLowerCase().includes(prefix)) prefix += '_'
  const references = new Map<string, string>()
  const prepared = source.replace(/(?<![\w#.])[A-Za-z_]\w*\.[A-Za-z_]\w*(?![\w.])/g, match => {
    const key = prefix + references.size
    references.set(key, match)
    return key
  })
  const result = parse(prepared)
  function restore(expr: Expr): Expr {
    switch (expr.k) {
      case 'var': return { ...expr, name: references.get(expr.name) ?? expr.name }
      case 'un': return { ...expr, e: restore(expr.e) }
      case 'bin': return { ...expr, l: restore(expr.l), r: restore(expr.r) }
      case 'lit': return expr
    }
  }
  return references.size ? restore(result) : result
}

export function clauses(expr: Expr): Expr[] {
  if (expr.k === 'bin' && ['AND', 'OR', 'XOR'].includes(expr.op)) return [...clauses(expr.l), ...clauses(expr.r)]
  if (expr.k === 'un' && expr.op === 'NOT' && expr.e.k === 'bin' && ['AND', 'OR', 'XOR'].includes(expr.e.op)) {
    return clauses(expr.e).map(e => ({ k: 'un', op: 'NOT', e }))
  }
  return [expr]
}

export function test(expr: Expr, read: ReadValue): boolean {
  return Boolean(evaluate(expr, read))
}

type Linear = { rate: number; offset: number }
const isTime = (name: string) => name.toLowerCase() === 'steptime'

function linear(expr: Expr, read: ReadValue): Linear | null {
  if (expr.k === 'lit') return { rate: 0, offset: Number(expr.v) }
  if (expr.k === 'var') return isTime(expr.name) ? { rate: 1, offset: 0 } : { rate: 0, offset: Number(read(expr.name)) }
  if (expr.k === 'un' && expr.op === '-') {
    const inner = linear(expr.e, read)
    return inner && { rate: -inner.rate, offset: -inner.offset }
  }
  if (expr.k !== 'bin') return null
  const left = linear(expr.l, read), right = linear(expr.r, read)
  if (!left || !right) return null
  switch (expr.op) {
    case '+': return { rate: left.rate + right.rate, offset: left.offset + right.offset }
    case '-': return { rate: left.rate - right.rate, offset: left.offset - right.offset }
    case '*':
      if (left.rate && right.rate) return null
      return { rate: left.rate * right.offset + right.rate * left.offset, offset: left.offset * right.offset }
    case '/':
      if (right.rate) return null
      return right.offset ? { rate: left.rate / right.offset, offset: left.offset / right.offset } : { rate: 0, offset: 0 }
    default: return null
  }
}

/** Look for future timer-driven transitions with the other inputs held. For nonlinear terms, stay conservative. */
export function mayBecomeTrue(expr: Expr, read: ReadValue, dt: number, horizon: number): boolean {
  const times = [Number(read('StepTime')) + dt, horizon]
  if (times[0]! > horizon) return false
  const first = times[0]!
  function collect(node: Expr): boolean {
    if (![...identifiers(node)].some(isTime)) return true
    if (node.k === 'un' && node.op === 'NOT') return collect(node.e)
    if (node.k === 'bin' && ['AND', 'OR', 'XOR'].includes(node.op)) return collect(node.l) && collect(node.r)
    const compare = node.k === 'bin' && ['=', '<>', '<', '>', '<=', '>='].includes(node.op)
    const difference = compare && node.k === 'bin' ? linear({ k: 'bin', op: '-', l: node.l, r: node.r }, read) : linear(node, read)
    if (!difference || !Number.isFinite(difference.rate) || !Number.isFinite(difference.offset)) return false
    if (difference.rate) {
      const near = Math.floor((-difference.offset / difference.rate - first) / dt)
      for (const tick of [near - 1, near, near + 1, near + 2]) {
        const time = first + tick * dt
        if (time >= first && time <= horizon) times.push(time)
      }
    }
    return true
  }
  const known = collect(expr)
  if (known) return times.some(time => test(expr, id => isTime(id) ? time : read(id)))
  // A fixed false branch still makes a conjunction impossible even with an unknown timer term.
  function possibilities(node: Expr): [boolean, boolean] {
    if (![...identifiers(node)].some(isTime)) return test(node, read) ? [false, true] : [true, false]
    if (node.k === 'un' && node.op === 'NOT') {
      const [mayFalse, mayTrue] = possibilities(node.e)
      return [mayTrue, mayFalse]
    }
    if (node.k === 'bin' && ['AND', 'OR', 'XOR'].includes(node.op)) {
      const [lf, lt] = possibilities(node.l), [rf, rt] = possibilities(node.r)
      if (node.op === 'AND') return [lf || rf, lt && rt]
      if (node.op === 'OR') return [lf && rf, lt || rt]
      return [(lf && rf) || (lt && rt), (lf && rt) || (lt && rf)]
    }
    return [true, true]
  }
  return possibilities(expr)[1]
}
