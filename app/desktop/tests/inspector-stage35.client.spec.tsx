// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PropertyInspector } from '../src/workbench/components/PropertyInspector.tsx'
import { blankProject, newControl } from '../src/workbench/domain/model.ts'

afterEach(cleanup)
it('shows page properties without selection and separates name, text, ratio and alignment', () => {
  const project = blankProject('检查器')
  const page = project.pages[0]!
  const control = newControl('label', [])
  const props = { project, page, selected: undefined, importedNative: false, isWeintek: false, fromTemplate: false, importInfo: null, preview: false,
    onUpdatePage: vi.fn(), onResizeScreen: vi.fn(), onUpdateControl: vi.fn(), onDuplicateControl: vi.fn(), onRemoveControl: vi.fn(), onLayerControl: vi.fn(), onOpenVariables: vi.fn(), onSnapshot: vi.fn() }
  const view = render(<PropertyInspector {...props} />)
  expect(screen.getByRole('textbox', { name: '画面名称' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /变量/ })).toBeNull()
  view.rerender(<PropertyInspector {...props} selected={control} />)
  expect(screen.getByRole('textbox', { name: '名称' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: '显示文字' })).toBeTruthy()
  const lock = screen.getByRole('button', { name: '锁定宽高比' })
  fireEvent.click(lock)
  expect(lock.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: '左对齐' })).toBeTruthy()
})
