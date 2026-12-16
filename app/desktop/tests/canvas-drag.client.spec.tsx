// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { blankProject, newControl } from '../src/workbench/domain/model.ts'
import { CanvasEditor } from '../src/workbench/components/CanvasEditor.tsx'

afterEach(cleanup)
beforeAll(() => {
  // jsdom has no PointerEvent; a MouseEvent carries the button and coordinates the canvas reads.
  if (!('PointerEvent' in window)) Object.assign(window, { PointerEvent: class extends MouseEvent {} })
})

function canvas() {
  const project = blankProject('泵站')
  const page = project.pages[0]!
  page.controls = [{ ...newControl('rectangle', []), id: 'box', name: 'box', x: 40, y: 40, w: 80, h: 80 }]
  const onSnapshot = vi.fn()
  const onMutateControl = vi.fn()
  const noop = vi.fn()
  const view = render(<CanvasEditor project={project} page={page} selectedId="" importedNative={false} isWeintek={false}
    fromTemplate={false} preview={false} grid={false} snap={false} values={{}} resolution={project.screen}
    dragActiveRef={{ current: false }} onSelectPage={noop} onSelectControl={noop} onAddPage={noop} onCopyPage={noop}
    onRemovePage={noop} onAddControl={noop} onMutateControl={onMutateControl} onMutatePage={noop} onSnapshot={onSnapshot}
    onToggleGrid={noop} onToggleSnap={noop} onResetValues={noop} onTriggerValueChange={noop} />)
  const control = view.container.querySelector('[data-control-id="box"]')!
  return { control, onSnapshot, onMutateControl }
}

describe('canvas drag history', () => {
  it('does not record an undo step for a click that only selects', () => {
    const { control, onSnapshot, onMutateControl } = canvas()
    fireEvent.pointerDown(control, { button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 100, clientY: 100 })
    fireEvent.pointerUp(window)
    expect(onSnapshot).not.toHaveBeenCalled()
    expect(onMutateControl).not.toHaveBeenCalled()
  })

  it('records one undo step when the drag first moves', () => {
    const { control, onSnapshot, onMutateControl } = canvas()
    fireEvent.pointerDown(control, { button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 120, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 140, clientY: 110 })
    fireEvent.pointerUp(window)
    expect(onSnapshot).toHaveBeenCalledTimes(1)
    expect(onMutateControl).toHaveBeenCalledTimes(2)
  })
})
