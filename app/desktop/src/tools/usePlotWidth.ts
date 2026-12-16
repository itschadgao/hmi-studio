import { useLayoutEffect, useRef, useState } from 'react'

/** Keep chart coordinates in CSS pixels as the container grows, including after a hidden tab opens. */
export function usePlotWidth(initial: number) {
  const ref = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(initial)
  useLayoutEffect(() => {
    const svg = ref.current
    if (!svg || typeof ResizeObserver === 'undefined') return
    const measure = (value: number) => {
      if (value > 0) setWidth(Math.max(300, Math.floor(value)))
    }
    measure(svg.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => { if (entry) measure(entry.contentRect.width) })
    observer.observe(svg)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

/** Use the same vertical scale for paired charts without letting their height grow without bound. */
export function usePlotSize() {
  const { ref, width } = usePlotWidth(440)
  return { ref, width, height: Math.min(300, Math.max(200, Math.round(width / 2))) }
}
