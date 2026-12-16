import type { Control, Project } from './domain/model.ts'
import { platformForProject } from './domain/platforms.ts'
import { inspectorText } from './locale.ts'

/** Shipped export behavior, kept separate from the editable document schema. */
export function fieldCompatibility(project: Project, controls: readonly Control[], field: keyof Control): string | undefined {
  const platform = platformForProject(project.nativeSource, project.targetPlatform).id
  if (platform === 'mcgs' && field === 'border' && controls.some(control => control.kind.startsWith('numeric-'))) {
    return inspectorText.mcgsNumericBorder
  }
  if (platform === 'siemens' && (field === 'fontSize' || field === 'align') &&
    controls.some(control => control.kind === 'label' || control.kind === 'button')) {
    return inspectorText.siemensTypography
  }
  return undefined
}
