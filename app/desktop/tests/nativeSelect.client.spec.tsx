// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeSelect } from '../src/ui-kit/NativeSelect.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function enableCustomPicker() {
  vi.stubGlobal('HTMLSelectedContentElement', HTMLElement)
  vi.stubGlobal('CSS', { ...CSS, supports: () => true })
}

it('preserves option identities, grouped choices, form data and the original ref', () => {
  enableCustomPicker()
  const ref = createRef<HTMLSelectElement>()
  const change = vi.fn()
  const project = '装配与连续称重系统'.repeat(7)
  const form = (value: string) => <form>
    <label>所属工作区<NativeSelect ref={ref} name="workspace" value={value} onChange={e => change(e.currentTarget.value)}>
      <option value="local">本机工作区</option>
      <optgroup label="工厂"><option value="line">{project}</option></optgroup>
    </NativeSelect></label>
  </form>
  const view = render(form('local'))
  const select = screen.getByRole('combobox', { name: '所属工作区' }) as HTMLSelectElement
  expect(ref.current).toBe(select)
  expect(select.firstElementChild?.querySelector('selectedcontent')).toBeTruthy()
  expect(select.options).toHaveLength(2)
  fireEvent.change(select, { target: { value: 'line' } })
  expect(change).toHaveBeenCalledWith('line')
  view.rerender(form('line'))
  expect(select.selectedOptions[0]?.text).toBe(project)
  expect(new FormData(select.form!).get('workspace')).toBe('line')
})

it('keeps the first Escape inside an open picker and leaves the next one for its dialog', () => {
  enableCustomPicker()
  const parent = vi.fn()
  render(<div onKeyDown={parent}><NativeSelect aria-label="类型"><option>开关</option></NativeSelect></div>)
  fireEvent.keyDown(screen.getByRole('option'), { key: 'Escape' })
  expect(parent).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
  expect(parent).toHaveBeenCalledOnce()
})

it('leaves older webviews, multiple selections and list boxes on the system control', () => {
  vi.stubGlobal('CSS', { ...CSS, supports: () => false })
  const view = render(<NativeSelect><option>本机</option></NativeSelect>)
  expect(view.container.querySelector('button')).toBeNull()
  enableCustomPicker()
  view.rerender(<><NativeSelect multiple><option>一</option></NativeSelect>
    <NativeSelect size={3}><option>二</option></NativeSelect></>)
  expect(view.container.querySelector('button')).toBeNull()
})
