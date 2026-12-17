import { createSnapshotStore } from '../../snapshot.ts'
import { createHmiApi } from '../api/hmiApi.ts'
import { getWorkbenchInternal, type HmiWorkbenchService } from '../service.ts'
import type { Job } from '../domain/model.ts'
import type { PortalState } from '../api/hmiApi.ts'
import { ExportTracker, type ExportTask } from './tracker.ts'
import { exportPrerequisites, exportWarnings, type ExportPrerequisite } from './prerequisites.ts'

export function createExportWorkflow(workbench: HmiWorkbenchService) {
  const internal = getWorkbenchInternal(workbench)
  const tasks = createSnapshotStore<readonly ExportTask[]>([])
  const prerequisites = createSnapshotStore<readonly ExportPrerequisite[]>([])
  const busy = createSnapshotStore(false)
  const workspaces = new Map<string, { tracker: ExportTracker; unsubscribe: () => void }>()
  let activeWorkspace = ''
  let activeProject = ''
  let runningScope = ''
  let disposed = false

  function current() {
    const workspaceId = workbench.getSnapshot().workspaceId
    const project = internal.getSnapshot().project
    return { workspaceId, project, key: workspaceId + ':' + (project?.id ?? '') }
  }
  function trackerFor(workspaceId: string): ExportTracker {
    const existing = workspaces.get(workspaceId)
    if (existing) return existing.tracker
    const tracker = new ExportTracker(createHmiApi(workspaceId))
    const unsubscribe = tracker.subscribe(() => {
      if (workspaceId === activeWorkspace) tasks.set(tracker.snapshot().filter(task => task.job.projectId === activeProject))
    })
    workspaces.set(workspaceId, { tracker, unsubscribe })
    return tracker
  }
  function syncProject(): void {
    const { workspaceId, project } = current()
    const projectId = project?.id ?? ''
    if (activeWorkspace === workspaceId && activeProject === projectId) return
    activeWorkspace = workspaceId
    activeProject = projectId
    prerequisites.set([])
    busy.set(false)
    const tracker = trackerFor(workspaceId)
    tasks.set(tracker.snapshot().filter(task => task.job.projectId === projectId))
    if (projectId) void tracker.hydrate(projectId).catch(error => {
      if (!disposed && activeWorkspace === workspaceId && activeProject === projectId) internal.getSnapshot().setError(String(error))
    })
  }
  const unsubscribe = workbench.subscribe(syncProject)
  syncProject()
  async function begin(): Promise<void> {
    const { workspaceId, project, key } = current()
    if (!project || project.targetPlatform === 'siemens' || runningScope === key || disposed) return
    runningScope = key
    busy.set(true)
    try {
      const state = internal.getSnapshot()
      const missing = exportPrerequisites(project, state.environment, state.licenseStatus)
      prerequisites.set(missing)
      if (missing.length) return
      if (state.dirty && !await workbench.save()) return
      const saved = current()
      if (saved.key !== key || saved.project?.id !== project.id || disposed) return
      workbench.runCommand('hmi.show-output')
      await trackerFor(workspaceId).start(saved.project, exportWarnings(saved.project))
    } catch (error) {
      if (current().key === key && !disposed) internal.getSnapshot().setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (runningScope === key) runningScope = ''
      if (current().key === key && !disposed) busy.set(false)
    }
  }

  const dismiss = (): void => prerequisites.set([])
  async function enableWeintek(): Promise<void> {
    const { workspaceId, key } = current()
    const status = await createHmiApi(workspaceId).enableWeintek()
    if (!status.available) throw new Error(status.reason)
    if (current().key === key) await internal.getSnapshot().loadEnvironment(true)
  }
  async function installFlexem(source: string): Promise<void> {
    const { workspaceId, key } = current()
    await createHmiApi(workspaceId).installFlexemTemplate(source)
    if (current().key === key) await internal.getSnapshot().loadEnvironment(true)
  }
  function portalResult(projectId: string, result: PortalState): void {
    const { workspaceId, project } = current()
    if (!project || project.id !== projectId) return
    const job: Job = {
      id: 'portal-' + crypto.randomUUID(), projectId, projectName: project.name,
      revision: result.confirmedRevision ?? project.revision, status: result.state === 'paused' ? 'failed' : 'succeeded',
      ...(result.state === 'paused' ? { error: result.reason } : {}),
    }
    trackerFor(workspaceId).record(job, [result.reason || result.state])
  }
  return {
    tasks, prerequisites, busy, begin, dismiss, enableWeintek, installFlexem, portalResult,
    retry: (id: string) => workspaces.get(activeWorkspace)?.tracker.retry(id),
    reveal: (job: Job): void => {
      void createHmiApi(activeWorkspace || 'local').revealProject(job.projectId).catch(error =>
        internal.getSnapshot().setError(error instanceof Error ? error.message : String(error)))
    },
    downloadUrl: (job: Job) => createHmiApi(activeWorkspace || 'local').exportDownloadUrl(job),
    dispose() {
      disposed = true
      unsubscribe()
      for (const entry of workspaces.values()) { entry.unsubscribe(); entry.tracker.dispose() }
    },
  }
}
