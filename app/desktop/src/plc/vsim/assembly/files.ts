import { hmiFetch, workspacePath } from '../../../workbench/api/hmiApi.ts'
import type { Layout } from './engine.ts'

export type DesignRow = Pick<Layout, 'id' | 'revision' | 'name'> & { count: number }
const base = '/plc/assemblies'
export const listDesigns = (workspaceId: string, signal?: AbortSignal) =>
  hmiFetch<{ items: DesignRow[] }>(workspacePath(base, workspaceId), 'GET', undefined, signal)
export const readDesign = (id: string, workspaceId: string) => hmiFetch<Layout>(workspacePath(base + '/' + encodeURIComponent(id), workspaceId))
export const saveDesign = (doc: Layout, workspaceId: string) => hmiFetch<Layout>(workspacePath(base, workspaceId), 'POST', doc)
export const deleteDesign = ({ id, revision }: Pick<Layout, 'id' | 'revision'>, workspaceId: string, detach = false) =>
  hmiFetch<{ deleted: string }>(workspacePath(base + '/' + encodeURIComponent(id), workspaceId), 'DELETE', { revision, ...(detach && { detach }) })
/** Deletes the scene of a station that is already gone. */
export async function deleteSceneOf(workspaceId: string, id: string) {
  try {
    const design = (await listDesigns(workspaceId)).items.find(candidate => candidate.id === id)
    if (design) await deleteDesign(design, workspaceId)
  } catch (reason) { throw new Error('工站已删除，3D 场景没有删除。' + (reason instanceof Error ? reason.message : String(reason))) }
}
export const imageUrl = (kind: string) => new URL(`./models/${kind}.png`, import.meta.url).href
export const modelUrl = (kind: string, asset: string, workspaceId: string) => asset ? workspacePath('/api/hmi' + base + '/assets/' + encodeURIComponent(asset) + '.glb', workspaceId)
  : new URL(`./models/${kind}.glb`, import.meta.url).href

export async function storeModel(workspaceId: string, data: Blob, exportName = '') {
  if (data.size > 64 * 1024 * 1024) throw new Error('GLB 超过 64 MiB，请减少模型面数或贴图。')
  const url = '/api/hmi' + base + '/glb' + (exportName ? '?exportName=' + encodeURIComponent(exportName) : '')
  const res = await fetch(workspacePath(url, workspaceId), {
    method: 'POST', headers: { 'Content-Type': 'model/gltf-binary' }, body: data,
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new Error(typeof json?.detail === 'string' ? json.detail : '模型写入失败 (' + res.status + ')')
  }
  return await res.json() as { asset: string; file: string; warnings: string[] }
}
