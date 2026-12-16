import { createSnapshotStore } from '../snapshot.ts'

const key = 'hmi-studio:workbench-layout:v1'
export interface WorkbenchLayout {
  leftWidth: number
  rightWidth: number
  projectsShown: boolean
  panelShown: boolean
  panelHeight: number
  panelView: string
}
const minimum = { leftWidth: 180, rightWidth: 240, panelHeight: 100 }
const maximum = { leftWidth: 360, rightWidth: 400, panelHeight: 480 }
function defaults(): WorkbenchLayout {
  return { leftWidth: 200, rightWidth: 304,
    projectsShown: true,
    panelShown: false, panelHeight: 180, panelView: 'problems' }
}
function normalize(values: Partial<WorkbenchLayout>, fallback: WorkbenchLayout): WorkbenchLayout {
  const result = { ...fallback }
  for (const name of Object.keys(minimum) as (keyof typeof minimum)[]) {
    const value = values[name]
    if (typeof value === 'number' && Number.isFinite(value)) result[name] = Math.max(minimum[name], Math.min(maximum[name], value))
  }
  for (const name of ['projectsShown', 'panelShown'] as const) {
    if (typeof values[name] === 'boolean') result[name] = values[name]!
  }
  if (typeof values.panelView === 'string' && values.panelView.length <= 128) result.panelView = values.panelView
  return result
}
export function createWorkbenchLayoutStore() {
  const fallback = defaults()
  let initial = fallback
  try {
    const saved = localStorage.getItem(key)
    if (saved) initial = normalize(JSON.parse(saved) as Partial<WorkbenchLayout>, fallback)
  } catch { /* A missing or invalid preference uses defaults. */ }
  const store = createSnapshotStore(initial)
  const configureLayout = (patch: Partial<WorkbenchLayout>) => {
    const next = normalize(patch, store.getSnapshot())
    store.set(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* In-memory preferences remain available. */ }
  }
  return { ...store, actions: { configureLayout } }
}
