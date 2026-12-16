// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { blankProject, newControl, projectIssues, renameReferences } from '../src/workbench/domain/model.ts'
import { remoteDecision, remoteValues } from '../src/workbench/domain/live.ts'
import { boundedZoom, computeFitZoom } from '../src/workbench/hooks/useCanvasViewport.ts'
import { PropertyInspector } from '../src/workbench/components/PropertyInspector.tsx'

describe('ui-workbench domain & React components', () => {
  it('validates variable bindings and rename references', () => {
    const project = blankProject('泵站监控')
    project.id = 'p1'
    project.variables.push({ id: 'v1', name: 'pressure', type: 'number', initial: 2.5, note: '' })
    const ctrl = newControl('numeric-display', project.variables)
    ctrl.binding = 'pressure'
    project.pages[0]!.controls.push(ctrl)

    expect(projectIssues(project)).toEqual([])
    renameReferences(project, 'pressure', 'main_pressure')
    expect(ctrl.binding).toBe('main_pressure')

    ctrl.binding = 'missing'
    expect(projectIssues(project).length).toBe(1)
  })

  it('computes viewport fit zoom and remote sync decisions', () => {
    expect(boundedZoom(0.05)).toBe(0.25)
    expect(boundedZoom(5)).toBe(3)
    expect(computeFitZoom(896, 592, 800, 480)).toBe(1)
    expect(computeFitZoom(496, 352, 800, 480)).toBeLessThan(1)

    const p1 = { ...blankProject('A'), id: '1', revision: 2 }
    const p2 = { ...p1, revision: 3 }
    expect(remoteDecision(p1, p2, false)).toBe('apply')
    expect(remoteDecision(p1, p2, true)).toBe('defer')
    expect(remoteDecision(p2, p1, false)).toBe('ignore')

    const next = { ...p2, variables: [{ id: 'v1', name: 'temp', type: 'number' as const, initial: 10, note: '' }] }
    const prev = { ...p1, variables: [{ id: 'v1', name: 'temp', type: 'number' as const, initial: 5, note: '' }] }
    expect(remoteValues(prev, next, { temp: 42 })).toEqual({ temp: 42 })
  })

  it('respects imported native field restrictions in PropertyInspector', () => {
    const project = blankProject('威纶通导入工程')
    project.nativeSource = 'weintek-ebpro'
    const ctrl = newControl('label', [])
    ctrl.text = '原始文字'
    project.pages[0]!.controls.push(ctrl)

    render(
      <PropertyInspector
        project={project}
        page={project.pages[0]}
        selected={ctrl}
        importedNative
        isWeintek
        fromTemplate={false}
        importInfo={{
          filename: 'demo.emtp',
          editable_controls: 1,
          native_controls: 1,
          hidden_controls: 0,
          mode: 'import',
          skipped_pages: [],
          variables_read: false,
          controls: {
            [ctrl.id]: { kind: 'label', name: ctrl.name, fields: ['text'] },
          },
        }}
        preview={false}
        onUpdatePage={vi.fn()}
        onUpdateControl={vi.fn()}
        onDuplicateControl={vi.fn()}
        onRemoveControl={vi.fn()}
        onLayerControl={vi.fn()}
        onOpenVariables={vi.fn()}
        onSnapshot={vi.fn()}
      />,
    )

    expect(screen.getByDisplayValue('原始文字').hasAttribute('disabled')).toBe(false)
    expect(screen.getByDisplayValue(String(ctrl.x)).hasAttribute('disabled')).toBe(true)
  })
})
