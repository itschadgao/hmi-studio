import type { SupportClient, SupportSnapshot } from '../support/src/preferences.ts'
import type { PackLine, RecentPack } from '../support/src/types.ts'

// Serialize activation and teardown even when switching straight back to the same store.
let transition = Promise.resolve<unknown>(undefined)
export function selectStore(id: string, command: 'open_project' | 'close_project') {
  const change = transition.then(() => window.hmiDesktop.supportCall(id, command))
  transition = change.catch(() => {})
  return change
}

export type PackSnapshot = Pick<SupportSnapshot, 'slots' | 'recent'>
/** What the pack list needs. An open support project provides the same operations for its own page. */
export type PackClient = Pick<SupportClient, 'choosePack' | 'removePack' | 'removeRecent'> & { read(): Promise<PackSnapshot> }

/** The packs of this computer. An empty store id needs no support project. */
export function openPackLibrary(): PackClient & { close(): void } {
  const call = <T>(command: string, args?: Record<string, unknown>) =>
    window.hmiDesktop.supportCall('', command, args) as Promise<T>
  const opened = selectStore('', 'open_project').then(() => call('restore_last_pack'))
  opened.catch(() => {})
  return {
    async read() {
      await opened
      const [slots, recent] = await Promise.all([
        call<PackSnapshot['slots']>('pack_slots'), call<PackSnapshot['recent']>('list_recent_packs')])
      return { slots, recent }
    },
    async choosePack(line: PackLine, recent?: RecentPack) {
      if (recent) {
        await call('restore_recent_pack', { line, path: recent.path, packId: recent.pack_id, packVersion: recent.pack_version })
        return
      }
      const path = await call<string | null>('pick_pack')
      if (path) await call('install_pack', { line, path })
    },
    async removePack(line: PackLine) { await call('remove_pack', { line }) },
    async removeRecent(path: string) { await call('remove_recent_pack', { path }) },
    close() { void selectStore('', 'close_project') },
  }
}
