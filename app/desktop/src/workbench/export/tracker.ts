import type { Job, Project } from '../domain/model.ts'

type BackendJob = Job & { started?: string; finished?: string; logs?: string[] }
type Api = {
  startExport: (projectId: string, revision: number, validationOnly?: boolean) => Promise<{ id: string; status: string }>
  getExport: (id: string) => Promise<Job>
  listExports: (projectId: string) => Promise<Job[]>
}
export type ExportTask = { job: Job; startedAt: number; finishedAt?: number | undefined; logs: string[]; connectionFailed?: boolean; warnings?: readonly string[] }
const terminal = (job: Job) => job.status === 'succeeded' || job.status === 'failed'
const timestamp = (value?: string) => { const n = value ? Date.parse(value) : NaN; return Number.isFinite(n) ? n : undefined }

/** Tracks jobs regardless of whether the output panel is visible. */
export class ExportTracker {
  private tasks: ExportTask[] = []
  private listeners = new Set<() => void>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private polling = new Set<string>()
  private failures = new Map<string, number>()
  private disposed = false
  constructor(private api: Api, private interval = 400) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  snapshot = () => this.tasks
  private update(task: ExportTask) {
    if (this.disposed) return
    const previous = this.tasks.find(item => item.job.id === task.job.id)
    this.tasks = previous && previous.job.status === task.job.status
      ? this.tasks.map(item => item.job.id === task.job.id ? task : item)
      : [task, ...this.tasks.filter(item => item.job.id !== task.job.id)]
    this.listeners.forEach(listener => listener())
  }
  private merge(job: BackendJob, previous?: ExportTask): ExportTask {
    const logs = job.logs ?? (previous ? (previous.job.status === job.status ? previous.logs : [...previous.logs, job.status]) : [job.status])
    return { job, startedAt: timestamp(job.started) ?? previous?.startedAt ?? Date.now(), finishedAt: terminal(job) ? timestamp(job.finished) ?? previous?.finishedAt ?? Date.now() : undefined, logs, ...(previous?.warnings ? { warnings: previous.warnings } : {}) }
  }
  async hydrate(projectId: string): Promise<void> {
    const jobs = await this.api.listExports(projectId)
    if (this.disposed) return
    for (const job of [...jobs].reverse()) {
      this.update(this.merge(job, this.tasks.find(item => item.job.id === job.id)))
      if (!terminal(job)) this.schedule(job.id)
    }
  }
  record(job: Job, logs: string[] = []) {
    const now = Date.now()
    this.update({job, startedAt: now, finishedAt: terminal(job) ? now : undefined, logs})
  }
  async start(project: Project, warnings: readonly string[] = []) {
    const startedAt = Date.now()
    const result = await this.api.startExport(project.id, project.revision, project.targetPlatform === 'flexem')
    if (this.disposed) return result
    const job: Job = { id: result.id, projectId: project.id, projectName: project.name, revision: project.revision, status: 'queued' }
    this.update({ job, startedAt, logs: ['queued'], ...(warnings.length ? { warnings } : {}) })
    this.schedule(job.id)
    return result
  }
  private schedule(id: string) {
    if (this.disposed || this.timers.has(id) || this.polling.has(id)) return
    this.timers.set(id, setTimeout(() => { this.timers.delete(id); void this.poll(id) }, this.interval))
  }
  private async poll(id: string) {
    if (this.disposed) return
    this.polling.add(id)
    try {
      const job = await this.api.getExport(id)
      this.failures.delete(id)
      if (this.disposed) return
      const previous = this.tasks.find(task => task.job.id === id)
      if (previous) this.update(this.merge(job, previous))
      if (!terminal(job)) { this.polling.delete(id); this.schedule(id) }
    } catch {
      const failures = (this.failures.get(id) ?? 0) + 1
      this.failures.set(id, failures)
      this.polling.delete(id)
      if (failures >= 5) {
        const previous = this.tasks.find(task => task.job.id === id)
        if (previous) this.update({ ...previous, job: { ...previous.job, status: 'failed' }, finishedAt: Date.now(), connectionFailed: true })
      } else this.schedule(id)
    } finally { this.polling.delete(id) }
  }
  retry(id: string) {
    const task = this.tasks.find(item => item.job.id === id)
    if (!task?.connectionFailed || this.disposed) return
    this.failures.delete(id)
    this.update({ ...task, job: { ...task.job, status: 'queued' }, finishedAt: undefined, connectionFailed: false })
    this.schedule(id)
  }
  dispose() {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.listeners.clear()
  }
}
