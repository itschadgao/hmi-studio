import type { EnvironmentStatus, LicenseStatusView } from '../domain/live.ts'
import type { Project } from '../domain/model.ts'
import { platformForProject } from '../domain/platforms.ts'

export type ExportPrerequisite = 'weintek' | 'flexem' | 'license'
export function exportPrerequisites(project: Project, environment: EnvironmentStatus | null | undefined, license: LicenseStatusView | null): ExportPrerequisite[] {
  const missing: ExportPrerequisite[] = []
  const platform = platformForProject(project.nativeSource, project.targetPlatform).id
  if (platform === 'weintek' && !environment?.weintek?.available) missing.push('weintek')
  if (platform === 'flexem' && !environment?.flexem?.ready) missing.push('flexem')
  if (license && (!license.valid || (license.platforms.length > 0 && !license.platforms.includes(platform)))) missing.push('license')
  return missing
}

/** Variables the generator created as stand-ins for a real tag list. */
export const SAMPLE_VARIABLE_PREFIX = '示例_'

/** Notes shown with an export that still goes ahead. */
export function exportWarnings(project: Pick<Project, 'variables'>): string[] {
  const samples = project.variables.filter(variable => variable.name.startsWith(SAMPLE_VARIABLE_PREFIX))
  if (!samples.length) return []
  const shown = samples.slice(0, 3).map(variable => variable.name).join('、')
  return [`含示例变量：${shown}${samples.length > 3 ? ` 等 ${samples.length} 个` : ''}。导出的工程可以打开，但这些变量需要替换为实际点位。`]
}
