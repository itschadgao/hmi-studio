import type { VariableLink } from '../projectVariables/useVariables.ts'

export const qualityText: Record<VariableLink['quality'], string> = {
  good: '有效', missing: '缺值', stale: '已过期', bad: '坏值',
}

export function valueText(value: number | boolean, unit: string) {
  return typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : `${value}${unit ? ` ${unit}` : ''}`
}
