import type { VariableLink } from '../../projectVariables/useVariables.ts'
import { qualityText } from '../projectValues.ts'
import type { Sequence, Value, Variable, VarType } from './engine.ts'

export interface ProjectInput {
  link: VariableLink
  value: Value | null
  problem: string
}

function fitsInput(type: VarType, value: Value) {
  if (type === 'Bool') return typeof value === 'boolean'
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (type === 'Real') return Math.abs(value) <= 3.4028234663852886e38
  const min = type === 'Int' ? -32768 : -2147483648
  const max = type === 'Int' ? 32767 : 2147483647
  return Number.isInteger(value) && value >= min && value <= max
}

function matchesVariable(variable: Variable, target: VariableLink['target']) {
  return !target.disabled && target.name === variable.name && target.nativeType === variable.type &&
    target.direction === variable.dir && target.address.trim() === variable.address.trim()
}

export function sequenceBindings(seq: Sequence, sequenceId: string, links: readonly VariableLink[]) {
  const byName = new Map(links.filter(({ target, variable }) => target.kind === 'seq' && target.owner === sequenceId
    // A station run fills these from the sequence itself, so they are not inputs for it.
    && variable.source !== 'station')
    .map(link => [link.target.ref, link]))
  const outputs = new Set<string>()
  const ownSignals = new Set<string>()
  for (const [name, link] of byName) {
    if (!['output', 'static'].includes(link.target.direction) || link.variable.source !== 'sequence') continue
    ownSignals.add(link.variable.id)
    const variable = seq.variables.find(v => v.name.toLowerCase() === name)
    if (variable && matchesVariable(variable, link.target)) outputs.add(name)
  }

  const inputs = new Map<string, ProjectInput>()
  for (const variable of seq.variables) {
    if (variable.dir !== 'input') continue
    const name = variable.name.toLowerCase()
    const link = byName.get(name)
    if (!link) continue
    let problem = ''
    if (!matchesVariable(variable, link.target)) problem = '逻辑声明已变更，请重新核对绑定'
    else if (link.variable.source === 'sequence' && ownSignals.has(link.variable.id)) problem = '来源为本逻辑的输出，请更换来源'
    else if (link.quality !== 'good') problem = qualityText[link.quality]
    else if (link.value === null || !fitsInput(variable.type, link.value)) problem = `值超出 ${variable.type} 范围或类型不符`
    inputs.set(name, { link, value: problem ? null : link.value, problem })
  }
  const unmatchedInputs = [...byName.values()].filter(({ target }) => target.direction === 'input' && !inputs.has(target.ref))
  return { inputs, outputs, unmatchedInputs }
}
