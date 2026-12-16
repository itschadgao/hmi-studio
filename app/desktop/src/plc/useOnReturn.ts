import { useEffect, useRef } from 'react'

/**
 * Run `refresh` when the engineer comes back to the window, e.g. after an agent changed PLC data over MCP.
 * Focus and visibility often fire together, so calls within a second collapse into one.
 */
export function useOnReturn(refresh: () => void) {
  const latest = useRef(refresh)
  latest.current = refresh
  useEffect(() => {
    let last = 0
    const run = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 1000) return
      last = Date.now()
      latest.current()
    }
    window.addEventListener('focus', run)
    document.addEventListener('visibilitychange', run)
    return () => { window.removeEventListener('focus', run); document.removeEventListener('visibilitychange', run) }
  }, [])
}
