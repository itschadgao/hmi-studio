export interface RecentProject { readonly workspaceId: string; readonly projectId: string }

const storageKey = 'hmi-studio:recent-projects'

export function readRecentProjects(): RecentProject[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(value)) {
      return value.filter((item): item is RecentProject =>
        typeof item?.workspaceId === 'string' && typeof item?.projectId === 'string').slice(0, 20)
    }
  } catch { /* The home can still list folder contents. */ }
  return []
}

function write(items: RecentProject[]): void {
  try { localStorage.setItem(storageKey, JSON.stringify(items.slice(0, 20))) } catch { /* Navigation is still available. */ }
}

export function recordRecentProject(workspaceId: string, projectId: string): void {
  write([{ workspaceId, projectId }, ...readRecentProjects().filter(row => row.workspaceId !== workspaceId || row.projectId !== projectId)])
  try { localStorage.setItem('hmi-studio:workspace', workspaceId) } catch { /* The current editor is still open. */ }
}

export function forgetRecentProject(workspaceId: string, projectId: string): void {
  write(readRecentProjects().filter(row => row.workspaceId !== workspaceId || row.projectId !== projectId))
  const key = workspaceId === 'local' ? 'hmi-studio:last' : `hmi-studio:last:${workspaceId}`
  try { if (localStorage.getItem(key) === projectId) localStorage.removeItem(key) } catch { /* Old entries are filtered by the catalog. */ }
}
