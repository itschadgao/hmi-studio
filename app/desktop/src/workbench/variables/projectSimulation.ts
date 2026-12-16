import { useMemo } from 'react'
import { useWorkspaceId } from '../../WorkbenchContext.tsx'
import { goodValue, qualityNames, type VariableLink } from '../../projectVariables/model.ts'
import { useVariableLinks } from '../../projectVariables/useVariables.ts'
import type { Project, Variable } from '../domain/model.ts'

export interface HmiProjectValue {
  readonly name: string
  readonly source: string
  readonly value: number | null
  readonly quality: string
}

function resolveLink(variable: Variable, link: VariableLink, unavailable: string): HmiProjectValue {
  const { target, value, quality, label } = link
  const identity = { name: link.variable.name, source: label }
  const validType = variable.type === 'switch' ? link.variable.type === 'bool' : link.variable.type !== 'bool'
  if (target.name !== variable.name || target.nativeType !== variable.type || target.address.trim() !== (variable.address??'').trim() || !validType) {
    return { ...identity, value: null, quality: '绑定不一致' }
  }
  if (unavailable) return { ...identity, value: null, quality: unavailable }
  if (quality !== 'good') return { ...identity, value: null, quality: qualityNames[quality] }
  if (!goodValue(link.variable.type, value)) return { ...identity, value: null, quality: qualityNames.bad }
  return { ...identity, value: Number(value), quality: qualityNames.good }
}

const noValues: ReadonlyMap<string, HmiProjectValue> = new Map()

export function useHmiProjectVariables(workspaceId: string, project: Readonly<Project> | null, enabled: boolean) {
  const activeWorkspace = useWorkspaceId()
  const { links, ready, error } = useVariableLinks()
  const active = enabled && workspaceId === activeWorkspace && Boolean(project?.id)
  const values = useMemo((): ReadonlyMap<string, HmiProjectValue> => {
    if (!active || !project || !links.length) return noValues
    const unavailable = error ? '来源读取失败' : ready ? '' : '等待项目变量'
    const byId = new Map(project.variables.map(variable => [variable.id, variable]))
    const resolved = new Map<string, HmiProjectValue>()
    for (const link of links) {
      const { target } = link
      if (target.kind !== 'hmi' || target.owner !== project.id) continue
      const variable = byId.get(target.ref)
      if (variable && variable.type !== 'string') {
        resolved.set(variable.name, resolveLink(variable, link, unavailable))
      }
    }
    return resolved
  }, [active, project, links, ready, error])
  return { values, error: active ? error : '' }
}

export function hmiProjectValueHint(value: HmiProjectValue): string {
  return `${value.name} · ${value.source} · ${value.quality}`
}
