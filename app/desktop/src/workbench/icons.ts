import type { ComponentType } from 'react'
import {
  IconFolderOpenOutlineRegular,
  IconLayersOutlineRegular,
  IconSparkleRegular,
  IconInspectOutlineRegular,
  IconWarningTriangleOutlineRegular,
  IconShieldOutlineRegular,
  IconCodeOutlineRegular,
  IconBrowseOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconPlusOutlineRegular,
  IconFullscreenOutlineRegular,
  IconSaveOutlineRegular,
  IconPlayOutlineRegular,
  IconDownloadOutlineRegular,
  IconCopyOutlineRegular,
  IconTrashOutlineRegular,
  IconChevronUpOutlineRegular,
  IconChevronDownOutlineRegular,
  IconEditOutlineRegular,
  IconChecklistOutlineRegular,
  IconDatabaseOutlineRegular,
  IconLinkOutlineRegular,
  IconDeliverDocRegular,
  IconFlatListOutlineRegular,
} from '../ui-primitives.ts'
import { lineIcon } from './components/icons.tsx'
import { createSnapshotStore } from '../snapshot.ts'

export interface WorkbenchIconDefinition { readonly viewBox: string; readonly paths: readonly string[] }
export type WorkbenchIconSource = ComponentType<{ size?: number }> | WorkbenchIconDefinition

const builtins = {
  "folder": IconFolderOpenOutlineRegular,
  "layers": IconLayersOutlineRegular,
  "sparkle": IconSparkleRegular,
  "inspect": IconInspectOutlineRegular,
  "warning": IconWarningTriangleOutlineRegular,
  "validate": IconShieldOutlineRegular,
  "output": IconCodeOutlineRegular,
  "screen": IconBrowseOutlineRegular,
  "properties": IconSlidersTwoOutlineRegular,
  "plus": IconPlusOutlineRegular,
  "zoom": IconFullscreenOutlineRegular,
  "save": IconSaveOutlineRegular,
  "play": IconPlayOutlineRegular,
  "download": IconDownloadOutlineRegular,
  "copy": IconCopyOutlineRegular,
  "trash": IconTrashOutlineRegular,
  "up": IconChevronUpOutlineRegular,
  "down": IconChevronDownOutlineRegular,
  "edit": IconEditOutlineRegular,
  "command": IconChecklistOutlineRegular,
  "variables": IconDatabaseOutlineRegular,
  "reference": IconLinkOutlineRegular,
  "file": IconDeliverDocRegular,
  "align": IconFlatListOutlineRegular,
  "undo": lineIcon("undo"),
  "redo": lineIcon("redo"),
  "minus": lineIcon("minus"),
  "grid": lineIcon("grid"),
  "snap": lineIcon("snap"),
  "align-left": lineIcon("left"),
  "align-right": lineIcon("right"),
  "align-center": lineIcon("center"),
  "align-top": lineIcon("top"),
  "align-bottom": lineIcon("bottom"),
  "align-middle": lineIcon("middle"),
  "align-horizontal": lineIcon("horizontal"),
  "align-vertical": lineIcon("vertical"),
} satisfies Readonly<Record<string, WorkbenchIconSource>>

export function createWorkbenchIcons() {
  const entries = new Map<string, WorkbenchIconSource>(Object.entries(builtins))
  const fallback = lineIcon('rectangle')
  const snapshot = createSnapshotStore<ReadonlyMap<string, WorkbenchIconSource>>(new Map(entries))
  const missing = new Set<string>()
  const register = (name: string, definition: WorkbenchIconDefinition): (() => void) => {
    if (!name.trim() || entries.has(name)) throw new Error('Invalid or duplicate HMI icon name: ' + name)
    const parts = definition.viewBox.trim().split(/[\s,]+/)
    const bounds = parts.map(Number)
    if (parts.length !== 4 || bounds.some(n => !Number.isFinite(n)) || bounds[2]! <= 0 || bounds[3]! <= 0
      || !definition.paths.length || definition.paths.some(path => !/^\s*[mM][MmZzLlHhVvCcSsQqTtAa0-9.eE,+\-\s]*$/.test(path))) {
      throw new Error('Invalid HMI SVG path data')
    }
    const entry = Object.freeze({ viewBox: bounds.join(' '), paths: Object.freeze([...definition.paths]) })
    entries.set(name, entry)
    snapshot.set(new Map(entries))
    return () => {
      if (entries.get(name) !== entry) return
      entries.delete(name)
      snapshot.set(new Map(entries))
    }
  }
  return { ...snapshot, getSnapshot: snapshot.getSnapshot, subscribe: snapshot.subscribe, register, fallback,
    warnMissing(name: string) {
      if (missing.has(name) || entries.has(name)) return
      missing.add(name)
      console.warn('Unknown HMI icon: ' + name)
    },
  }
}
