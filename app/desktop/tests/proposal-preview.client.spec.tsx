// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { blankProject, newControl, type Project } from '../src/workbench/domain/model.ts'
import { ProposalPreview, changedControlIds } from '../src/workbench/components/ProposalPreview.tsx'

afterEach(cleanup)

function projects(): { original: Project; draft: Project } {
  const original = blankProject('泵站')
  const page = original.pages[0]!
  page.controls = ['a', 'b', 'c'].map((id, i) => ({ ...newControl('rectangle', []), id, name: id, x: i * 40, y: 0, w: 32, h: 32 }))
  const draft: Project = JSON.parse(JSON.stringify(original))
  const moved = draft.pages[0]!.controls[1]!
  moved.x += 200
  draft.pages[0]!.controls.push({ ...newControl('rectangle', []), id: 'd', name: 'd', x: 0, y: 100, w: 32, h: 32 })
  return { original, draft }
}

describe('draft preview', () => {
  it('finds the controls a draft adds or changes', () => {
    const { original, draft } = projects()
    expect([...changedControlIds(original, draft)].sort()).toEqual(['b', 'd'])
    expect([...changedControlIds(null, draft)].sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('outlines changed controls and marks the located one', () => {
    const { original, draft } = projects()
    const { container } = render(<ProposalPreview draft={draft} original={original} focusId="b" pageId={draft.pages[0]!.id} close={vi.fn()} />)
    const marked = Object.fromEntries([...container.querySelectorAll('[data-changed]')].map(node => [node.getAttribute('data-control-id'), node.getAttribute('data-changed')]))
    expect(marked).toEqual({ b: 'focus', d: 'true' })
    expect(screen.getByRole('region', { name: '草案画布' }).textContent).toContain('虚线框为改动的 2 个控件')
  })
})
