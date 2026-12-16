import { hmiFetch, workspacePath } from './workbench/api/hmiApi.ts'

export type Target = { kind: string; id: string; label: string; step?: string; part?: string }
export type Finding = {
  id: string; level: 'error' | 'warning' | 'info'; area: string
  title: string; where: string; evidence: string; advice: string; targets: Target[]
}
export type Step = {
  id: string; title: string; detail: string; action: 'create' | 'open' | 'review' | 'simulation'
  component?: 'plc' | 'hmi'; target?: Target
}
export type Review = {
  workspaceId: string; name: string; revision: string; checkedAt: string; basis: string
  summary: Record<Finding['level'], number>
  areas: Record<string, string>; counts: Record<string, number>; findings: Finding[]
  steps?: Step[]
  draft: string; prompt: string
}

export function createAssistantApi(workspaceId: string) {
  const base = workspacePath('/plc/engineering-assistant', workspaceId)
  async function request(url: string, signal?: AbortSignal) {
    const result = await hmiFetch<Review>(url, 'GET', undefined, signal)
    if (result.workspaceId !== workspaceId || !result.revision) throw new Error('检查结果与当前项目不符，请重新检查。')
    return result
  }
  return {
    read: (signal?: AbortSignal) => request(base, signal),
    verify: (revision: string, signal?: AbortSignal) =>
      request(base + (base.includes('?') ? '&' : '?') + 'revision=' + encodeURIComponent(revision), signal),
  }
}
