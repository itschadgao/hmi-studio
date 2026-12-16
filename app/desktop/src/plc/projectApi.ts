import { hmiFetch, workspacePath } from '../workbench/api/hmiApi.ts'

export function projectFetch(workspaceId: string): typeof hmiFetch {
  return (path, method, body, signal) => hmiFetch(workspacePath(path, workspaceId), method, body, signal)
}
