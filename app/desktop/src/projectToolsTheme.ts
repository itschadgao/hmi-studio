import { useEffect, useState } from 'react'

function readTheme() {
  return { dark: document.body.hasAttribute('data-studio-dark-theme'),
    accent: getComputedStyle(document.body).getPropertyValue('--studio-specific-hmi-accent').trim() }
}

export function useProjectToolsTheme() {
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()))
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-studio-dark-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}
