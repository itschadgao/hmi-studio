import { beforeEach } from 'vitest'

beforeEach(() => {
  if (typeof CSS === 'undefined') Object.defineProperty(globalThis, 'CSS', { value: {}, configurable: true })
  if (typeof CSS.supports !== 'function') CSS.supports = () => false
  if (typeof CSS.escape !== 'function') CSS.escape = (value: string) => value.replace(/[^a-z0-9_-]/gi, '\\\\$&')
})
