// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createComposer } from '../src/composer'
import { placeDropdownPopup } from '../src/dropdownPopup'
import { createSelectMenu } from '../src/selectMenu'
import { createNativeSelect, replaceSelectOptions } from '../src/nativeSelect'

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('keeps a searchable selector in its modal and returns keyboard focus to the trigger', () => {
  const onChange = vi.fn()
  const menu = createSelectMenu({
    ariaLabel: '按产品系列筛选',
    value: 'actual',
    options: [
      { value: 'actual', label: '当前型号' },
      { value: 'blocked', label: '增量型号一', disabled: true },
      { value: 'target', label: '增量型号二' },
      { value: 'next', label: '增量型号三' },
      ...Array.from({ length: 8 }, (_, i) => ({ value: String(i), label: `备用型号${i + 1}` })),
    ],
    onChange,
  })
  const modal = document.createElement('dialog')
  modal.open = true
  modal.append(menu.element)
  document.body.append(modal)

  const trigger = screen.getByRole('combobox', { name: '按产品系列筛选' })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const search = within(modal).getByRole('combobox', { name: /输入关键字筛选/ })
  const list = within(modal).getByRole('listbox')
  expect(document.activeElement).toBe(search)
  expect(trigger.getAttribute('aria-controls')).toBe(list.id)
  expect(within(list).getByRole('option', { selected: true }).textContent).toContain('当前型号')
  fireEvent.input(search, { target: { value: '增量' } })
  const blocked = within(list).getByRole('option', { name: '增量型号一' })
  expect(blocked.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(blocked)
  expect(onChange).not.toHaveBeenCalled()
  expect(search.getAttribute('aria-activedescendant')).toBe(within(list).getByRole('option', { name: '增量型号二' }).id)
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(onChange).toHaveBeenCalledExactlyOnceWith('next')
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')

  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const reopened = within(modal).getByRole('combobox', { name: /输入关键字筛选/ })
  fireEvent.input(reopened, { target: { value: 'No results' } })
  expect(reopened.hasAttribute('aria-activedescendant')).toBe(false)
  fireEvent.keyDown(reopened, { key: 'Tab' })
  expect(document.activeElement).toBe(trigger)
  expect(within(modal).queryByRole('listbox')).toBeNull()
})

it('keeps a zoomed popup within a narrow iframe and anchors it above when space is limited', () => {
  vi.stubGlobal('innerWidth', 320)
  vi.stubGlobal('innerHeight', 380)
  const anchor = document.createElement('button')
  const popup = document.createElement('div')
  anchor.getBoundingClientRect = () => new DOMRect(245, 280, 64, 40)
  popup.getBoundingClientRect = () => new DOMRect(0, 0, Number.parseFloat(popup.style.width) * 1.25, 310)

  placeDropdownPopup(popup, anchor)

  expect(popup.style.width).toBe('144px')
  expect(popup.style.left).toBe('104px')
  expect(popup.style.top).toBe('8px')
  expect(popup.style.getPropertyValue('--dropdown-available-height')).toBe('212px')
})

it('keeps the native selected content and form value when the available options change', () => {
  vi.stubGlobal('HTMLSelectedContentElement', class {})
  const form = document.createElement('form')
  const select = createNativeSelect()
  select.name = 'series'
  form.append(select)
  document.body.append(form)
  const trigger = select.firstElementChild
  expect(trigger?.matches('button.hmi-native-value[type=button]')).toBe(true)
  expect(trigger?.firstElementChild?.localName).toBe('selectedcontent')

  replaceSelectOptions(select, new Option('原型号', 'old'))
  replaceSelectOptions(select, new Option('新型号', 'new'), new Option('备用型号', 'backup'))
  expect(select.firstElementChild).toBe(trigger)
  expect([...select.options].map(item => item.value)).toEqual(['new', 'backup'])
  select.value = 'backup'
  expect(new FormData(form).get('series')).toBe('backup')
})

it('lets a keyboard user pick and dismiss composer conditions', () => {
  const composer = createComposer({ initialKind: 'troubleshoot', onSubmit: vi.fn() })
  composer.setPackSeries(['GD350', 'DA200'])
  document.body.append(composer.element)
  const trigger = screen.getByRole('button', { name: '+ 型号' })
  fireEvent.click(trigger)

  const dialog = screen.getByRole('dialog', { name: '型号' })
  expect(document.activeElement).toBe(within(dialog).getByRole('option', { name: '不限' }))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(within(dialog).getByRole('option', { name: 'GD350' }))
  fireEvent.click(document.activeElement!)
  expect(screen.queryByRole('dialog')).toBeNull()

  const chosen = screen.getByRole('button', { name: '修改型号' })
  fireEvent.click(chosen)
  const selected = screen.getByRole('option', { selected: true })
  expect(selected.textContent).toBe('GD350')
  fireEvent.keyDown(selected, { key: 'Escape' })
  expect(document.activeElement).toBe(chosen)
  expect(screen.queryByRole('dialog')).toBeNull()
})
