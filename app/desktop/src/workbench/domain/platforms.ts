import type { Project } from './model.ts'

export const platforms = [
  { id: 'mcgs', name: '昆仑通态', editor: 'MCGS Pro', formats: ['.mcp'], mark: 'M', color: 'blue', mode: 'blank', nativeSync: true },
  { id: 'weintek', name: '威纶通', editor: 'EasyBuilder Pro', formats: ['.emtp', '.cmtp'], mark: 'W', color: 'teal', mode: 'template', nativeSync: false },
  { id: 'flexem', name: '繁易', editor: 'FStudio', formats: [], mark: 'F', color: 'teal', mode: 'canvas', nativeSync: false },
  { id: 'kinco', name: '步科', mark: 'K', color: 'slate', mode: null },
  { id: 'siemens', name: '西门子', editor: 'WinCC Unified V21.0', formats: [], mark: 'S', color: 'teal', mode: 'connected', nativeSync: true },
] as const

export type Platform = (typeof platforms)[number]
export type ReadyPlatform = Exclude<Platform, { mode: null }>
export const readyPlatforms = platforms.filter((platform): platform is ReadyPlatform => platform.mode !== null)

const nativePlatforms: Record<NonNullable<Project['nativeSource']>, ReadyPlatform> = {
  'mcgs-pro': platforms[0],
  'weintek-ebpro': platforms[1],
}

export function platformForProject(source: Project['nativeSource'], target?: Project['targetPlatform']): ReadyPlatform {
  if (target) {
    const platform = readyPlatforms.find(item => item.id === target)
    if (platform) return platform
  }
  return source ? nativePlatforms[source] : platforms[0]
}

export interface ProjectSummary {
  targetPlatform?: Project['targetPlatform']
  id: string
  name: string
  pages: number
  updated: number
  nativeSource?: Project['nativeSource']
}
