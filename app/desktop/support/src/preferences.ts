import {
  getAppInfo, getCurrentPack, getPackStats, getSettings, listRecentPacks, openDataDir,
  packSlots, installPack, restoreRecentPack, removePack, removeRecentPack, setSetting, setZoom, workbenchStats,
} from './api'
import { invoke } from './host'
import { localIsoNow } from './time'
import type { PackInfoDto, PackLine, RecentPack } from './types'

export type SupportTab = 'general' | 'pack' | 'data'
export type SupportPreference = 'ui.zoom' | 'ui.startup' | 'ui.confirm_delete' | 'ui.side_width'

async function readPreferences() {
  const [settings, pack, recent, paths, info, summary, slots] = await Promise.all([
    getSettings('ui.'), getCurrentPack(), listRecentPacks(), getSettings('last_pack_path'),
    getAppInfo(), workbenchStats(localIsoNow()), packSlots(),
  ])
  const stats = pack ? await getPackStats() : null
  return { settings, pack, slots, recent, path: paths.last_pack_path ?? '', info, week: summary.week, stats }
}

export type SupportSnapshot = Awaited<ReturnType<typeof readPreferences>>
export type SupportClient = ReturnType<typeof createSupportClient>

// Operations run in the document that owns the selected project and its existing IPC guard.
export function createSupportClient(actions: {
  refresh(pack: PackInfoDto | null, path: string): void
  width(value: string): void
  resume(): void
  toolTarget(): { label: string; append(text: string): boolean } | undefined
  licenses(): void
}) {
  return {
    read: readPreferences,
    async change(key: SupportPreference, value: string) {
      await setSetting(key, value)
      if (key === 'ui.zoom') await setZoom(Number(value))
      if (key === 'ui.side_width') actions.width(value)
    },
    async choosePack(line: PackLine, recent?: RecentPack) {
      if (recent) {
        actions.refresh(await restoreRecentPack(line, recent), recent.path)
        return
      }
      const path = await invoke<string | null>('pick_pack')
      if (path) actions.refresh(await installPack(line, path), path)
    },
    async removePack(line: PackLine) { actions.refresh(await removePack(line), '') },
    removeRecent: removeRecentPack,
    openData: openDataDir,
    resume: actions.resume,
    toolTarget: actions.toolTarget,
    licenses: actions.licenses,
  }
}
