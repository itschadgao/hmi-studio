import type { ProjectStart } from './NewProject.tsx'
import { createPlcProjectsApi } from './plc/api.ts'
import { createHmiApi } from './workbench/api/hmiApi.ts'
import { blankProject } from './workbench/domain/model.ts'

/** Create the first engineering files of a new project. The project itself exists by now, so a failure is reported, not thrown.
 *  Weintek is left out: its screens start from an official template that the engineer picks in the wizard. */
export async function startEngineering(workspaceId: string, name: string, { hmi, plc }: ProjectStart) {
  const result: { plcId?: string; hmiId?: string; failed?: string } = {}
  const attempt = async (label: string, run: () => Promise<void>) => {
    try { await run() }
    catch (reason) {
      result.failed = (result.failed ?? '项目已建好。') + label + '没有建成：' + (reason instanceof Error ? reason.message : String(reason))
        + '。可以右键该项目，从「添加工程」重试。'
    }
  }
  if (plc) await attempt('PLC 工程', async () => {
    result.plcId = (await createPlcProjectsApi(workspaceId).create({
      name, platform: plc.platform, cpu: plc.cpu, platform_version: '', address: '', station: '', description: '' })).id
  })
  if (hmi && hmi.platform !== 'weintek') await attempt('画面工程', async () => {
    const design = { deviceModel: '', industry: 'general', style: 'light' } as const
    result.hmiId = (await createHmiApi(workspaceId).createProject({ ...blankProject(name, design, hmi.screen), targetPlatform: hmi.platform })).id
  })
  return result
}
