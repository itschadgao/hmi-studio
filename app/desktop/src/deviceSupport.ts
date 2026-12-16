import { hmiFetch } from './workbench/api/hmiApi.ts'
import { supportRoot, type ProjectRow } from './projectCatalog.ts'
import { registryApi, type Data, type Device } from './deviceRegistry.ts'
import type { DeviceRoute, DeviceSource } from '../support/src/types.ts'

export type SupportVisit = { project: ProjectRow; route: DeviceRoute }
interface Link { workspaceId: string; supportId: string }
const linkPath = (workspace: string) => supportRoot + '/workspace/' + encodeURIComponent(workspace)

export async function readLink(workspaceId: string, signal?: AbortSignal) {
  const link = await hmiFetch<Link>(linkPath(workspaceId), 'GET', undefined, signal)
  if (link.workspaceId !== workspaceId) throw new Error('技术支持关联不属于当前项目。')
  return link.supportId
}

export async function writeLink(workspaceId: string, previous: string, supportId: string) {
  const link = await hmiFetch<Link>(linkPath(workspaceId), 'POST', { workspaceId, previous, supportId })
  if (link.workspaceId !== workspaceId || link.supportId !== supportId) throw new Error('项目关联已变化，请刷新。')
}

export function deviceSource(data: Data, row: ProjectRow, device: Device, evidence: string): DeviceSource {
  if (data.workspaceId !== row.id || row.projectOnly || !row.available) throw new Error('请重新选择可用的自动化项目。')
  if (Array.from(evidence).length > 4000) throw new Error('附件合计超过 4,000 字符，请缩短时间范围或减少信号。')
  return {
    workspaceId: row.id, workspaceName: row.id === 'local' ? '本机项目' : row.name, revision: data.revision,
    deviceId: device.id, code: device.code, name: device.name, brand: device.brand, model: device.model,
    ...(evidence ? { evidence } : {}),
  }
}

// Revalidate the persisted selection before entry and again before committing a new ticket.
export async function verifySource(source: DeviceSource, supportId: string) {
  const [link, data] = await Promise.all([readLink(source.workspaceId), registryApi(source.workspaceId).read()])
  if (!link || link !== supportId) throw new Error('技术支持项目关联已变化，请返回台账重新选择。')
  const device = data.devices.find(item => item.id === source.deviceId)
  if (!device || data.revision !== source.revision || device.code !== source.code ||
      device.name !== source.name || device.brand !== source.brand || device.model !== source.model) {
    throw new Error('设备台账已变化。请保留输入，返回台账核对设备后再受理。')
  }
}

export function deviceArgs(route: DeviceRoute, args?: Record<string, unknown>) {
  const attached = args?.source as Partial<DeviceSource> | undefined
  const { evidence, ...identity } = route.source
  if (attached?.workspaceId !== identity.workspaceId || attached.deviceId !== identity.deviceId ||
      attached.revision !== identity.revision || attached.evidence && attached.evidence !== evidence) {
    throw new Error('设备或片段发生变化，请重新核对。')
  }
  return { ...args, source: { ...identity, ...(attached.evidence ? { evidence } : {}),
    ...(attached.reference ? { reference: attached.reference } : {}) } }
}
