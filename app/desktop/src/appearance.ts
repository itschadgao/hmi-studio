// Appearance preference: follow the system by default, with a manual override.
export type Appearance = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export const appearanceKey = 'hmi-studio:desktop-theme'

export const appearanceOptions: readonly { id: Appearance; label: string }[] = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
]

/** Reads the stored preference; anything unknown (including no value) follows the system. */
export function readAppearance(storage: Pick<Storage, 'getItem'>): Appearance {
  const stored = storage.getItem(appearanceKey)
  return stored === 'light' || stored === 'dark' ? stored : 'system'
}

/** Persists the preference; 'system' clears the override so future launches track the OS. */
export function writeAppearance(storage: Pick<Storage, 'setItem' | 'removeItem'>, appearance: Appearance) {
  if (appearance === 'system') storage.removeItem(appearanceKey)
  else storage.setItem(appearanceKey, appearance)
}

export function resolveAppearance(appearance: Appearance, systemDark: boolean): ResolvedTheme {
  if (appearance === 'system') return systemDark ? 'dark' : 'light'
  return appearance
}
