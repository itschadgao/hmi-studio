import { describe, expect, it } from 'vitest'
import { exportPrerequisites, exportWarnings } from '../src/workbench/export/prerequisites.ts'
import type { Project } from '../src/workbench/domain/model.ts'
import type { EnvironmentStatus } from '../src/workbench/domain/live.ts'

const environment = { weintek: {available: true, version: '', reason: ''}, flexem: {ready: true, vendor_validated: true} } as EnvironmentStatus
const project = (targetPlatform: string) => ({targetPlatform} as Project)
describe('exportPrerequisites', () => {
  it('allows an available platform', () => expect(exportPrerequisites(project('flexem'), environment, null)).toEqual([]))
  it('identifies missing platform components', () => {
    expect(exportPrerequisites(project('flexem'), {...environment, flexem: {ready: false, vendor_validated: false}}, null)).toEqual(['flexem'])
    expect(exportPrerequisites(project('weintek'), {...environment, weintek: {...environment.weintek, available: false}}, null)).toEqual(['weintek'])
  })
})


describe('exportWarnings', () => {
  const variables = (names: string[]) => ({ variables: names.map(name => ({ id: name, name, type: 'number', initial: 0, note: '' })) }) as unknown as Project
  it('notes sample variables without blocking the export', () => {
    expect(exportWarnings(variables(['出口压力']))).toEqual([])
    expect(exportWarnings(variables(['示例_出口压力', '泵1']))).toEqual([expect.stringMatching(/^含示例变量：示例_出口压力。/)])
    expect(exportWarnings(variables(['示例_a', '示例_b', '示例_c', '示例_d']))[0]).toContain('示例_a、示例_b、示例_c 等 4 个')
  })
})
