import { hmiText } from './locale.ts'
import { TextSearchIndex } from '../ui/text-search.ts'
import type { WorkbenchSnapshot } from './service.ts'
import { getWorkbenchInternal, type HmiWorkbenchService } from './service.ts'

export type HmiCommandContextName = 'canvas' | 'control' | 'page-tab' | 'project'
export interface HmiCommandContext { readonly id?: string; readonly controlId?: string; readonly controlIds?: readonly string[]; readonly pageId?: string; readonly projectId?: string }

export interface HmiCommand {
  readonly id: string
  readonly title: string
  readonly category?: string
  readonly contexts?: readonly HmiCommandContextName[]
  readonly global?: boolean
  readonly shortcuts?: readonly string[]
  readonly icon?: string
  readonly shortcut?: string | undefined
  readonly when?: (state: WorkbenchSnapshot, context?: HmiCommandContext) => boolean
  readonly run: (context?: HmiCommandContext) => unknown
}

export class HmiCommandsService {
  private commands = new Map<string, HmiCommand>()
  private snapshot: readonly HmiCommand[] = []
  private recent: string[] = []
  private listeners = new Set<() => void>()
  dispose = (): void => { this.commands.clear(); this.publish(); this.listeners.clear() }
  getSnapshot = (): readonly HmiCommand[] => this.snapshot
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener); return () => { this.listeners.delete(listener) }
  }
  private publish(): void {
    this.snapshot = [...this.commands.values()]
    for (const listener of this.listeners) listener()
  }
  register = (command: HmiCommand): (() => void) => {
    if (this.commands.has(command.id)) throw new Error(`Duplicate HMI command: ${command.id}`)
    const occupied = new Set([...this.commands.values()].flatMap(c => [c.shortcut, ...(c.shortcuts ?? [])]).filter(Boolean).map(key => key!.toLowerCase()))
    const accepted = [command.shortcut, ...(command.shortcuts ?? [])].filter((key): key is string => {
      if (!key) return false
      if (occupied.has(key.toLowerCase())) { console.warn(`Duplicate HMI shortcut: ${key}`); return false }
      occupied.add(key.toLowerCase()); return true
    })
    const registered = Object.freeze({ ...command, shortcut: accepted[0], shortcuts: accepted.slice(1) })
    this.commands.set(command.id, registered); this.publish()
    return () => {
      if (this.commands.get(command.id) !== registered) return
      this.commands.delete(command.id); this.publish()
    }
  }
  isEnabled = (id: string, state: WorkbenchSnapshot, context?: HmiCommandContext): boolean => {
    const command = this.commands.get(id)
    return Boolean(command && (!command.when || command.when(state, context)))
  }
  run = (id: string, state: WorkbenchSnapshot, context?: HmiCommandContext): unknown => {
    if (!this.isEnabled(id, state, context)) return
    this.recent = id === 'hmi.palette' ? this.recent : [id, ...this.recent.filter(value => value !== id)].slice(0, 5)
    this.publish()
    return this.commands.get(id)!.run(context)
  }
  getRecent = (): readonly string[] => this.recent
  forContext = (name: HmiCommandContextName, state: WorkbenchSnapshot, context?: HmiCommandContext): readonly HmiCommand[] =>
    this.snapshot.filter(command => command.contexts?.includes(name) && this.isEnabled(command.id, state, context))
  search = (query: string, state: WorkbenchSnapshot): readonly HmiCommand[] => {
    const rows = this.snapshot.filter(command => this.isEnabled(command.id, state))
    return new TextSearchIndex(rows, command => ({ fuzzy: [command.title, command.category ?? '', command.id] })).search(query)
  }
  dispatch = (event: KeyboardEvent, state: WorkbenchSnapshot): boolean => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.getModifierState('AltGraph')) return false
    const target = event.composedPath?.()[0] ?? event.target
    const editable = target instanceof Element && Boolean(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))
    const key = ({ Space: 'space', Quote: "'", BracketLeft: '[', BracketRight: ']' } as Record<string, string>)[event.code]
      ?? (event.key === ' ' ? 'space' : event.key === '=' || event.code === 'Equal' && !event.shiftKey ? '=' : event.key.toLowerCase())
    const binding = `${event.ctrlKey ? 'ctrl+' : ''}${event.altKey ? 'alt+' : ''}${event.shiftKey ? 'shift+' : ''}${key}`
    for (const command of this.snapshot) {
      if (editable && !command.global) continue
      if (![command.shortcut, ...(command.shortcuts ?? [])].some(shortcut => shortcut?.toLowerCase() === binding)) continue
      if (!this.isEnabled(command.id, state)) return false
      event.preventDefault(); if (!event.repeat) this.run(command.id, state); return true
    }
    return false
  }
}

/** Titles come from the registration owner's locale dictionary. */
export function registerCoreCommands(
  commands: HmiCommandsService,
  workbench: HmiWorkbenchService,
  titles: Record<'undo' | 'redo' | 'save' | 'grid' | 'snap' | 'simulate' | 'validate' | 'export', string>,
): () => void {
  const current = () => getWorkbenchInternal(workbench).controller.actions
  const entries: HmiCommand[] = [
    { id: 'hmi.undo', category: hmiText.categories.edit, icon: 'undo', title: titles.undo, shortcut: 'Ctrl+Z', when: s => Boolean(s.project) && s.mode === 'edit', run: () => current().undo() },
    { id: 'hmi.redo', category: hmiText.categories.edit, icon: 'redo', title: titles.redo, shortcut: 'Ctrl+Shift+Z', shortcuts: ['Ctrl+Y'], when: s => Boolean(s.project) && s.mode === 'edit', run: () => current().redo() },
    { id: 'hmi.save', category: hmiText.categories.file, icon: 'save', title: titles.save, shortcut: 'Ctrl+S', global: true, when: s => Boolean(s.project) && !s.saving, run: () => current().save() },
    { id: 'hmi.grid', category: hmiText.categories.view, icon: 'grid', title: titles.grid, shortcut: "Ctrl+'", contexts: ['canvas'], when: s => Boolean(s.project), run: () => current().setGrid(value => !value) },
    { id: 'hmi.snap', category: hmiText.categories.view, icon: 'snap', title: titles.snap, shortcut: "Ctrl+Shift+'", contexts: ['canvas'], when: s => Boolean(s.project), run: () => current().setSnap(value => !value) },
    { id: 'hmi.simulate', category: hmiText.categories.view, icon: 'play', title: titles.simulate, shortcut: "F5", when: s => Boolean(s.project) && s.editor.key === 'screen', run: () => current().setPreview(value => !value) },
    { id: 'hmi.validate', category: hmiText.categories.project, icon: 'validate', title: titles.validate, shortcut: "F8", when: s => Boolean(s.project), run: () => getWorkbenchInternal(workbench).validate() },
    { id: 'hmi.export', category: hmiText.categories.file, icon: 'download', title: titles.export, when: s => Boolean(s.project) && !s.saving
      && s.project?.targetPlatform !== 'siemens' && s.project?.targetPlatform !== 'flexem', run: () => workbench.openExport() },
  ]
  const disposers: Array<() => void> = []
  try {
    for (const entry of entries) disposers.push(commands.register(entry))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}

