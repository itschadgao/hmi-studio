import type { Project } from '../domain/model.ts'

export interface VariableReference { variableId: string; pageId: string; pageName: string; controlId: string; controlName: string; kind: 'binding' | 'action.variable' }
const cache = new WeakMap<Readonly<Project>, readonly VariableReference[]>()
export function buildVariableReferences(project: Readonly<Project>): readonly VariableReference[] {
  const existing = cache.get(project)
  if (existing) return existing
  const refs: VariableReference[] = []
  for (const page of project.pages) for (const control of page.controls) {
    const base = { pageId: page.id, pageName: page.name, controlId: control.id, controlName: control.name }
    if (control.binding) refs.push({ ...base, variableId: project.variables.find(v => v.name === control.binding || v.id === control.binding)?.id ?? control.binding, kind: 'binding' })
    if (control.action.variable) refs.push({ ...base, variableId: project.variables.find(v => v.name === control.action.variable || v.id === control.action.variable)?.id ?? control.action.variable, kind: 'action.variable' })
  }
  const result = Object.freeze(refs.map(ref => Object.freeze(ref)))
  cache.set(project, result)
  return result
}

