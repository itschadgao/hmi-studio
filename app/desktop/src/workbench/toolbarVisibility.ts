import type { HmiCommand } from './commands.ts'

/** Context metadata is also used by the workbench menus, but each surface chooses its own entries. */
export function toolbarVisibility(commands: readonly HmiCommand[], editor: string, selected: number) {
  const screen = editor === 'screen'
  const visible = new Set(commands.filter(command => {
    const alignment = command.contexts?.includes('control') && command.id.startsWith('hmi.arrange.')
    const canvas = alignment || command.contexts?.includes('canvas') || command.id.startsWith('hmi.zoom.')
      || command.id === 'hmi.simulate' || command.id === 'hmi.reset-simulation'
    return (!canvas || screen) && (!alignment || selected >= 2)
  }).map(command => command.id))
  return {
    screen, visible,
    canvasTools: screen && (visible.has('hmi.grid') || visible.has('hmi.zoom.fit')),
    alignment: [...visible].filter(id => id.startsWith('hmi.arrange.')),
  }
}
