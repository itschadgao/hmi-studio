import type { Expr } from '../../sequence/engine.ts'
import { test } from './expressions.ts'
import { keyOf, type Part, type PartAttributes, type QualityReport, type QualityRow, type QualityRule } from './model.ts'

export const QUALITY_ROW_LIMIT = 10_000
const labelSpeedRule = { id: 'builtin:label_speed', name: '标签速度匹配' }

export interface PartPredicate { expression: Expr; attrs: string[] }
export type CompiledRule = QualityRule & PartPredicate

export function partAttribute(attrs: PartAttributes | undefined, name: string) {
  if (!attrs) return undefined
  const key = keyOf(name)
  if (Object.hasOwn(attrs, key)) return attrs[key]
  const actual = Object.keys(attrs).find(attr => keyOf(attr) === key)
  return actual === undefined ? undefined : attrs[actual]
}

export function partMatches(condition: PartPredicate, part: Part): boolean {
  const attrs = part.attrs
  if (condition.attrs.some(attr => partAttribute(attrs, attr) === undefined)) return false
  return test(condition.expression, name => partAttribute(attrs, name.slice(5)))
}

export class QualityLog {
  private readonly rows: QualityRow[] = []
  private readonly failures = new Map<string, number>()
  private readonly attributes = new Map<string, QualityReport['attributes'][string]>()
  private readonly labelFailures: WeakSet<Part> | undefined
  private produced = 0
  private qualified = 0
  private rejected = 0
  private falseRejected = 0
  private trim = 0

  constructor(private readonly rules: CompiledRule[], labelSpeed = false) {
    if (labelSpeed) this.labelFailures = new WeakSet()
  }

  recordTrim() { this.trim++ }
  recordLabelFailure(part: Part) { this.labelFailures?.add(part) }

  record(part: Part, exit: QualityRow['exit'], t: number) {
    const failed = this.rules.filter(rule => !partMatches(rule, part))
    const labelFailed = this.labelFailures?.has(part) ?? false
    const passed = !failed.length && !labelFailed
    const falseReject = exit === 'reject' && this.rules.length > 0 && passed
    if (this.rows.length < QUALITY_ROW_LIMIT) this.rows.push({ part: part.id, t, exit, attrs: { ...part.attrs },
      failed: exit === 'output' ? [...failed.map(rule => rule.id), ...(labelFailed ? [labelSpeedRule.id] : [])] : [],
      ...(falseReject ? { falseReject: true } : {}) })
    if (exit === 'reject') {
      this.rejected++
      if (falseReject) this.falseRejected++
    } else {
      this.produced++
      if (passed) this.qualified++
      if (labelFailed) this.failures.set(labelSpeedRule.id, (this.failures.get(labelSpeedRule.id) ?? 0) + 1)
      for (const { id } of failed) this.failures.set(id, (this.failures.get(id) ?? 0) + 1)
      for (const [name, value] of Object.entries(part.attrs ?? {})) {
        if (typeof value !== 'number') continue
        const previous = this.attributes.get(name)
        if (!previous) this.attributes.set(name, { count: 1, min: value, max: value, mean: value })
        else {
          previous.min = Math.min(previous.min, value)
          previous.max = Math.max(previous.max, value)
          previous.mean += (value - previous.mean) / ++previous.count
        }
      }
    }
    return { failed: exit === 'output' ? failed : [], falseReject, labelFailed }
  }

  report(): QualityReport {
    const rules = this.rules.map(({ id, name }) => ({ id, name, failures: this.failures.get(id) ?? 0 }))
    if (this.labelFailures) rules.push({ ...labelSpeedRule, failures: this.failures.get(labelSpeedRule.id) ?? 0 })
    return { produced: this.produced, qualified: this.qualified, rejected: this.rejected, falseRejected: this.falseRejected,
      rows: this.rows.slice(), attributes: Object.fromEntries([...this.attributes].map(([name, stats]) => [name, { ...stats }])),
      rules,
      ...(this.trim ? { summary: '料头 ' + this.trim + ' 段' } : {}) }
  }
}
