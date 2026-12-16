// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { appearanceKey, readAppearance, resolveAppearance, writeAppearance } from '../src/appearance.ts'
import { placeInTitlebar } from '../src/workbench/components/titlebarSlot.ts'

function memoryStorage(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [[appearanceKey, initial]])
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    values,
  }
}

describe('desktop appearance', () => {
  it('follows the system unless a light or dark override is stored', () => {
    expect(readAppearance(memoryStorage())).toBe('system')
    expect(readAppearance(memoryStorage('sepia'))).toBe('system')
    expect(readAppearance(memoryStorage('dark'))).toBe('dark')
    expect(resolveAppearance('system', true)).toBe('dark')
    expect(resolveAppearance('system', false)).toBe('light')
    expect(resolveAppearance('light', true)).toBe('light')
  })

  it('stores overrides and clears them when returning to the system setting', () => {
    const storage = memoryStorage()
    writeAppearance(storage, 'light')
    expect(storage.values.get(appearanceKey)).toBe('light')
    writeAppearance(storage, 'system')
    expect(storage.values.has(appearanceKey)).toBe(false)
  })
})

describe('editor title bar placement', () => {
  it('renders into the host slot when offered and in place otherwise', () => {
    const slot = document.createElement('div')
    document.body.append(slot)
    const hosted = render(<div data-testid="root">{placeInTitlebar(<header>工程栏</header>, slot)}</div>)
    expect(slot.querySelector('header')?.textContent).toBe('工程栏')
    expect(hosted.getByTestId('root').querySelector('header')).toBeNull()
    hosted.unmount()

    const inline = render(<div data-testid="root">{placeInTitlebar(<header>工程栏</header>, null)}</div>)
    expect(inline.getByTestId('root').querySelector('header')?.textContent).toBe('工程栏')
  })
})
