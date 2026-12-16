import { describe, expect, it } from 'vitest'
import { blankProject } from '../src/workbench/domain/model.ts'
import { buildVariableReferences } from '../src/workbench/variables/references.ts'

describe('variable references', () => {
  it('shares the committed project cache and supports queries in both directions', () => {
    const project = blankProject()
    project.pages[0]!.controls = [{ id: 'control', name: 'Motor', binding: 'speed', action: { kind: 'set', variable: 'start', value: 1, pageId: '' } } as never]
    const refs = buildVariableReferences(project)
    expect(buildVariableReferences(project)).toBe(refs)
    expect(refs.filter(r => r.variableId === 'speed').map(r => r.kind)).toEqual(['binding'])
    expect(refs.filter(r => r.controlId === 'control').map(r => r.variableId)).toEqual(['speed', 'start'])
    const committed = structuredClone(project)
    committed.pages[0]!.controls[0]!.binding = ''
    expect(buildVariableReferences(committed)).toHaveLength(1)
    expect(buildVariableReferences(project)).toHaveLength(2)
  })
})
