import { expect, it, vi } from 'vitest'
import { createWorkbenchIcons } from '../src/workbench/icons.ts'

it('registers, snapshots and unregisters path-only plugin icons', () => {
  const icons = createWorkbenchIcons()
  const before = icons.getSnapshot()
  const source = { viewBox: '0,0,20,20', paths: ['M0 0h20v20z'] }
  const unregister = icons.register('plugin-shape', source)
  expect(before.has('plugin-shape')).toBe(false)
  expect(icons.getSnapshot().get('plugin-shape')).toEqual({ viewBox: '0 0 20 20', paths: source.paths })
  source.paths.push('M0 0z')
  const plugin = icons.getSnapshot().get('plugin-shape')
  expect(plugin && 'paths' in plugin ? plugin.paths : []).toHaveLength(1)
  expect(() => icons.register('bad', { ...source, paths: ['<svg onload="example">'] })).toThrow()
  expect(() => icons.register('bad', { viewBox: '0 0 0 20', paths: ['M0 0z'] })).toThrow()
  unregister()
  expect(icons.getSnapshot().has('plugin-shape')).toBe(false)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    icons.warnMissing('plugin-shape')
    icons.warnMissing('plugin-shape')
    expect(warn).toHaveBeenCalledTimes(1)
  } finally { warn.mockRestore() }
})
