// Small offline executor for the subset of IEC ST used in the exported examples.
// It consumes the emitted text, without calling the application's expression evaluator.
const rank = { OR: 1, XOR: 2, AND: 3, '&': 3, '=': 4, '<>': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7 }
const timeUnit = { D: 86400000, H: 3600000, M: 60000, S: 1000, MS: 1 }
const clean = text => text.replace(/\(\*[\s\S]*?\*\)|\/\/[^\r\n]*/g, '')
const tokenize = text => text.toUpperCase().match(/(?:T|TIME)#-?[0-9A-Z_.]+|\d+(?:\.\d+)?(?:E[+-]?\d+)?|#?[A-Z_][A-Z_0-9]*|:=|<>|>=|<=|\S/g) ?? []

function timeValue(token) {
  const [, body] = token.split('#')
  const parts = [...body.matchAll(/(\d+(?:\.\d+)?)(MS|S|M|H|D)/g)]
  if (parts.map(part => part[0]).join('') !== body.replace(/^-/, '')) throw Error(`TIME literal ${token}`)
  return (body.startsWith('-') ? -1 : 1) * parts.reduce((sum, [,number,unit]) => sum + Number(number)*timeUnit[unit], 0)
}

export function parseBlock(source) {
  const text = clean(source)
  const endVar = [...text.matchAll(/\bEND_VAR\b/g)].at(-1)
  if (!endVar) throw Error('missing variable sections')
  const inputs = {}, header = text.slice(0, endVar.index)
  for (const [, name, type] of header.matchAll(/^\s*([A-Z_]\w*)\s*:\s*([^;\r\n]+);/gim)) {
    const bounds = /ARRAY\[(\d+)\.\.(\d+)\]/i.exec(type)
    if (bounds && Number(bounds[1]) > Number(bounds[2])) throw Error(`invalid ARRAY bounds for ${name}: ${bounds[1]}..${bounds[2]}`)
    inputs[name] = /^Bool\b/i.test(type) ? false : 0
  }
  const tokens = tokenize(text.slice(endVar.index + endVar[0].length).replace(/^\s*BEGIN\b/, ''))
  let pos = 0
  const peek = () => tokens[pos]
  const take = expected => {
    const value = tokens[pos++]
    if (value === undefined || expected && value !== expected) throw Error(`expected ${expected ?? 'token'}, got ${value} at ${pos}`)
    return value
  }
  const eat = token => peek() === token && !!take()
  const identifier = () => {
    const name = take().replace(/^#/, '')
    if (!/^[A-Z_]\w*$/.test(name)) throw Error(`invalid identifier ${name}`)
    return name
  }
  const reference = () => {
    const root = identifier()
    const index = eat('[') ? expression() : null
    if (index) take(']')
    const field = eat('.') ? identifier() : null
    return { root, index, field }
  }
  function expression(min = 0) {
    let left
    if (eat('NOT')) left = { op: 'NOT', a: expression(8) }
    else if (eat('-')) left = { op: 'NEG', a: expression(8) }
    else if (eat('(')) { left = expression(); take(')') }
    else if (peek() === 'TRUE' || peek() === 'FALSE') left = { literal: take() === 'TRUE' }
    else if (/^(?:T|TIME)#/.test(peek() ?? '')) left = { literal: timeValue(take()) }
    else if (/^\d/.test(peek() ?? '')) left = { literal: Number(take()) }
    else left = { ref: reference() }
    while (rank[peek()] && rank[peek()] >= min) {
      const op = take()
      left = { op, a: left, b: expression(rank[op] + 1) }
    }
    return left
  }
  function readUntil(end) {
    const statements = []
    while (!end(peek())) statements.push(statement())
    return statements
  }
  function statement() {
    if (eat('IF')) {
      const branches = []
      do {
        const cond = expression()
        take('THEN')
        branches.push({ cond, body: readUntil(token => ['ELSIF', 'ELSE', 'END_IF'].includes(token)) })
      } while (eat('ELSIF'))
      const otherwise = eat('ELSE') ? readUntil(token => token === 'END_IF') : []
      take('END_IF'); take(';')
      return { branches, otherwise }
    }
    if (eat('CASE')) {
      const selector = expression(), arms = new Map()
      take('OF')
      while (!eat('END_CASE')) {
        const label = Number(take())
        take(':')
        arms.set(label, readUntil(token => token === 'END_CASE' || /^\d+$/.test(token ?? '') && tokens[pos+1] === ':'))
      }
      take(';')
      return { case: selector, arms }
    }
    if (eat('FOR')) {
      const index = reference()
      take(':='); const start = expression(); take('TO'); const end = expression(); take('DO')
      const body = readUntil(token => token === 'END_FOR')
      take('END_FOR'); take(';')
      return { loop: { index, start, end, body } }
    }
    const target = reference()
    if (eat(':=')) {
      const value = expression()
      take(';')
      return { target, value }
    }
    take('('); take('IN'); take(':='); const en = expression()
    take(','); take('PT'); take(':='); const preset = expression()
    take(')'); take(';')
    return { timer: target, en, preset }
  }
  return { inputs, statements: readUntil(token => token === 'END_FUNCTION_BLOCK') }
}

const condition = val => {
  if (typeof val !== 'boolean') throw Error('expected BOOL in IF, got ' + JSON.stringify(val))
  return val
}

export function newBlock(source) {
  const { inputs, statements } = parseBlock(source)
  const memory = Object.fromEntries(Object.entries(inputs).map(([key,val])=>[key.toUpperCase(), val]))
  const timers = new Map()
  let now = 0
  function key({ root, index, field }) {
    return root + (index ? `[${evalExpr(index)}]` : '') + (field ? `.${field}` : '')
  }
  function evalExpr(node) {
    if ('literal' in node) return node.literal
    if (node.ref) return memory[key(node.ref)] ?? (node.ref.field === 'Q' ? false : 0)
    const a = evalExpr(node.a)
    if (node.op === 'NOT') return !condition(a)
    if (node.op === 'NEG') return -a
    const b = evalExpr(node.b)
    switch (node.op) {
      case '+': return a + b
      case '-': return a - b
      case '*': return a * b
      case '/': return a / b
      case '=': return a === b
      case '<>': return a !== b
      case '<': return a < b
      case '>': return a > b
      case '<=': return a <= b
      case '>=': return a >= b
      case '&': case 'AND': return condition(a) && condition(b)
      case 'OR': return condition(a) || condition(b)
      case 'XOR': return condition(a) !== condition(b)
    }
    throw Error('operator ' + node.op)
  }
  function exec(list) {
    for (const op of list) {
      if (op.branches) {
        const branch = op.branches.find(branch => condition(evalExpr(branch.cond)))
        exec(branch?.body ?? op.otherwise)
      } else if (op.case) exec(op.arms.get(evalExpr(op.case)) ?? [])
      else if (op.loop) {
        const { index, start, end, body } = op.loop
        for (let value = evalExpr(start); value <= evalExpr(end); value++) { memory[key(index)] = value; exec(body) }
      } else if (op.timer) {
        const timer = key(op.timer), pt = evalExpr(op.preset), en = condition(evalExpr(op.en))
        if (en && !timers.has(timer)) timers.set(timer, now)
        if (!en) timers.delete(timer)
        const et = en ? Math.min(pt, now - timers.get(timer)) : 0
        memory[`${timer}.ET`] = et
        memory[`${timer}.Q`] = en && et >= pt
      } else memory[key(op.target)] = evalExpr(op.value)
    }
  }
  return {
    scan(values, stamp) {
      now = stamp
      for (const [key, value] of Object.entries(values)) memory[key.toUpperCase()] = value
      exec(statements)
      return { ...memory }
    },
  }
}
