import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExportTracker } from '../src/workbench/export/tracker.ts'
import type { Job } from '../src/workbench/domain/model.ts'
const job = (status: Job['status']): Job => ({ id: '1', projectId: 'p', projectName: 'P', revision: 1, status })
afterEach(() => vi.useRealTimers())
describe('ExportTracker', () => {
  it('hydrates persisted timestamps and completed jobs', async () => {
    const api = { listExports: vi.fn().mockResolvedValue([{...job('succeeded'), started: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:00:02Z'}]), getExport: vi.fn(), startExport: vi.fn() }
    const tracker = new ExportTracker(api)
    await tracker.hydrate('p')
    expect(tracker.snapshot()[0]?.finishedAt! - tracker.snapshot()[0]?.startedAt!).toBe(2000)
    expect(api.getExport).not.toHaveBeenCalled()
    tracker.dispose()
  })
  it('retries transient failures without falsely failing the job and stops at completion', async () => {
    vi.useFakeTimers()
    const api = { listExports: vi.fn().mockResolvedValue([job('running')]), getExport: vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(job('succeeded')), startExport: vi.fn() }
    const tracker = new ExportTracker(api, 10)
    await tracker.hydrate('p')
    await vi.advanceTimersByTimeAsync(10)
    expect(tracker.snapshot()[0]?.job.status).toBe('running')
    await vi.advanceTimersByTimeAsync(10)
    expect(tracker.snapshot()[0]?.job.status).toBe('succeeded')
    await vi.advanceTimersByTimeAsync(100)
    expect(api.getExport).toHaveBeenCalledTimes(2)
    tracker.dispose()
  })
  it('keeps the export warnings through status updates', async () => {
    vi.useFakeTimers()
    const api = { listExports: vi.fn(), getExport: vi.fn().mockResolvedValue(job('succeeded')), startExport: vi.fn().mockResolvedValue({ id: '1' }) }
    const tracker = new ExportTracker(api, 10)
    await tracker.start({ id: 'p', name: 'P', revision: 1, targetPlatform: 'mcgs' } as never, ['含示例变量'])
    await vi.advanceTimersByTimeAsync(10)
    expect(tracker.snapshot()[0]).toMatchObject({ job: { status: 'succeeded' }, warnings: ['含示例变量'] })
    tracker.dispose()
  })
  it('cancels polling on dispose', async () => {
    vi.useFakeTimers()
    const api = { listExports: vi.fn().mockResolvedValue([job('running')]), getExport: vi.fn(), startExport: vi.fn() }
    const tracker = new ExportTracker(api, 10)
    await tracker.hydrate('p')
    tracker.dispose()
    await vi.advanceTimersByTimeAsync(100)
    expect(api.getExport).not.toHaveBeenCalled()
  })
})

it('stops after five transport failures and resumes on retry', async () => {
 vi.useFakeTimers()
 const api={listExports:vi.fn().mockResolvedValue([job('running')]),getExport:vi.fn().mockRejectedValue(new Error('network')),startExport:vi.fn()}
 const tracker=new ExportTracker(api,10)
 await tracker.hydrate('p')
 await vi.advanceTimersByTimeAsync(100)
 expect(api.getExport).toHaveBeenCalledTimes(5)
 expect(tracker.snapshot()[0]?.connectionFailed).toBe(true)
 expect(tracker.snapshot()[0]?.job.status).toBe('failed')
 api.getExport.mockResolvedValue(job('succeeded'))
 tracker.retry('1')
 await vi.advanceTimersByTimeAsync(10)
 expect(tracker.snapshot()[0]?.job.status).toBe('succeeded')
 tracker.dispose()
})

it('keeps order when polling does not change task status', async()=>{
 vi.useFakeTimers()
 const jobs=[{...job('running'),id:'2'},job('running')]
 const api={listExports:vi.fn().mockResolvedValue(jobs),getExport:vi.fn(async(id:string)=>({...job('running'),id})),startExport:vi.fn()}
 const tracker=new ExportTracker(api,10)
 await tracker.hydrate('p')
 expect(tracker.snapshot().map(t=>t.job.id)).toEqual(['2','1'])
 await vi.advanceTimersByTimeAsync(10)
 expect(tracker.snapshot().map(t=>t.job.id)).toEqual(['2','1'])
 tracker.dispose()
})
