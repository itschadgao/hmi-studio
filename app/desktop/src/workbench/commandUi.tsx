import { Menu, Tooltip } from '../ui-primitives.ts'
import type { HmiCommand, HmiCommandContext, HmiCommandContextName } from './commands.ts'
import { WorkbenchIcon, type IconView } from './components/WorkbenchIcon.tsx'
import { ControlKindIcon } from './components/icons.tsx'
import type { Kind } from './domain/model.ts'
import { hmiText } from './locale.ts'
import styles from './components/Workbench.module.css'

export interface CommandUiAccess {
  readonly run: (id: string, context?: HmiCommandContext) => unknown
  readonly enabled: (id: string, context?: HmiCommandContext) => boolean
  readonly menuCommands: (name: HmiCommandContextName, context: HmiCommandContext) => readonly HmiCommand[]
  readonly overlapControls?: (context: HmiCommandContext) => readonly { id: string; name: string; kind: Kind }[]
}
export interface CommandModel {
  readonly commands: readonly HmiCommand[]
  readonly recent: readonly string[]
}
export interface MenuTarget { readonly name: HmiCommandContextName; readonly context: HmiCommandContext; readonly x: number; readonly y: number }

export function commandTitle(command: HmiCommand): string {
  return command.title + (command.shortcut ? ' ' + command.shortcut : '')
}

export function CommandButton({ command, access, icon, label, pressed }: { command: HmiCommand | undefined; access: CommandUiAccess;
  icon: IconView; label?: string; pressed?: boolean }) {
  if (!command) return null
  return <Tooltip label={commandTitle(command)} side="bottom" portal>
    <button type="button" className={styles.btnIcon} aria-label={command.title} title={commandTitle(command)} aria-pressed={pressed}
      disabled={!access.enabled(command.id)} onClick={() => void access.run(command.id)}>
      <WorkbenchIcon view={icon} name={command.icon} />{label && <span>{label}</span>}
    </button>
  </Tooltip>
}

export function CommandContextMenu({ target, access, icon, onClose }: {
  target: MenuTarget | null; access: CommandUiAccess | undefined; icon: IconView | undefined; onClose(): void
}) {
  if (!target || !access) return null
  const rows = access.menuCommands(target.name, target.context)
  const overlapping = access.overlapControls?.(target.context) ?? []
  if (!rows.length && overlapping.length < 2) return null
  const entries = rows.map(command => ({
    id: command.id, label: command.title,
    ...(icon ? { icon: <WorkbenchIcon view={icon} name={command.icon} /> } : {}),
    ...(command.shortcut ? { shortcut: { keys: command.shortcut.split('+') } } : {}),
    danger: command.id.includes('delete') || command.id.includes('remove'),
  }))
  return <Menu open portal contextual autoFocus anchor={null} anchorPoint={{ x: target.x, y: target.y }} onClose={onClose}
    items={overlapping.length < 2 ? entries : [...entries, {
      id: 'overlap', label: hmiText.shell.chooseControl,
      submenu: overlapping.map(control => ({
        id: 'control:' + control.id, label: control.name, icon: <ControlKindIcon kind={control.kind} />,
      })),
    }]}
    onSelect={id => {
      onClose()
      if (id.startsWith('control:')) access.run('hmi.locate-control', { ...target.context, controlId: id.slice('control:'.length) })
      else access.run(id, target.context)
    }} />
}
