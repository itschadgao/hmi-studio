import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blankProject } from '../src/workbench/domain/model.ts'
import { applyPlcImport, formatAddress, parsePlcPoints, planPlcImport, VARIABLE_LIMIT } from '../src/workbench/domain/plcPoints.ts'
import { applyVariableEdit } from '../src/workbench/variables/views.tsx'

const fixture = (name: string) =>
  readFileSync(new URL(`../../../hmi/tests/fixtures/plc/${name}`, import.meta.url), 'utf8')

describe('PLC point table import', () => {
  it('reads a TIA point table with canonical names, addresses and descriptions', () => {
    const { variables, skipped } = parsePlcPoints(fixture('sample-tia.points.json'))
    expect(variables).toHaveLength(64)
    expect(skipped).toEqual([])
    const first = variables[0]!
    expect(first).toMatchObject({ name: 'DI_Pmp1_Man', type: 'switch', address: '%I0.0', plcType: 'Bool' })
    expect(first.note).not.toBe('')
    expect(variables.filter(v => v.type === 'number')).toHaveLength(12)
    expect(variables.find(v => v.plcType === 'Int')?.address).toMatch(/^%[IQ]W\d+$/)
  })

  it('keeps CODESYS IEC addresses as written', () => {
    const { variables } = parsePlcPoints(fixture('sample-codesys.points.json'))
    expect(variables[0]).toMatchObject({ address: '%IX0.0', plcType: 'BOOL', type: 'switch' })
  })

  it('formats addresses and skips points that cannot become variables', () => {
    expect(formatAddress({ area: 'M', width: 'D', byte: 10, raw: 'MD10' })).toBe('%MD10')
    expect(formatAddress({ area: 'Q', width: 'X', byte: 2, bit: 9, raw: 'A2.9' })).toBe('')
    const text = JSON.stringify({ points: [
      { id: 'P1', name: 'DI_Ok', data_type: 'Bool', address: { area: 'I', width: 'X', byte: 0, bit: 1 } },
      { id: 'P2', name: '', data_type: 'Bool' },
      { id: 'P3', name: 'Spare_1', data_type: 'Bool', spare: true },
      { id: 'P4', name: '1Bad', data_type: 'Bool' },
      { id: 'P5', name: 'di_ok', data_type: 'Bool' },
      { id: 'P6', name: 'Txt', data_type: 'String' },
      { id: 'P7', name: 'AI_Level', signal: 'AI' },
    ] })
    const { variables, skipped } = parsePlcPoints(text)
    expect(variables.map(v => [v.name, v.type, v.address])).toEqual([['DI_Ok', 'switch', '%I0.1'], ['AI_Level', 'number', '']])
    expect(skipped.map(s => s.label)).toEqual(['P2', 'Spare_1', '1Bad', 'di_ok', 'Txt'])
    expect(() => parsePlcPoints('{"foo":1}')).toThrow(/points/)
    expect(() => parsePlcPoints('not json')).toThrow(/JSON/)
  })

  it('adds new names and updates existing ones without losing bindings', () => {
    const project = blankProject()
    project.variables = [{ id: 'v1', name: 'DI_Pmp1_Man', type: 'number', initial: 5, note: 'old' }]
    const imported = parsePlcPoints(fixture('sample-tia.points.json'))
    const plan = planPlcImport(project, imported)
    expect([plan.added.length, plan.updated.length, plan.overLimit]).toEqual([63, 1, false])
    applyPlcImport(project, imported)
    expect(project.variables).toHaveLength(64)
    expect(project.variables[0]).toMatchObject({ id: 'v1', type: 'switch', initial: 0, address: '%I0.0', plcType: 'Bool' })
    expect(new Set(project.variables.map(v => v.id)).size).toBe(64)
  })

  it('refuses an import that would exceed the variable limit', () => {
    const project = blankProject()
    project.variables = Array.from({ length: VARIABLE_LIMIT - 10 }, (_, i) => ({ id: 'v' + i, name: 'V' + i, type: 'number' as const, initial: 0, note: '' }))
    const imported = parsePlcPoints(fixture('sample-tia.points.json'))
    expect(planPlcImport(project, imported).overLimit).toBe(true)
    expect(() => applyPlcImport(project, imported)).toThrow(/1000/)
  })

  it('edits the PLC address of a variable', () => {
    const project = blankProject()
    project.variables = [{ id: 'v1', name: 'Speed', type: 'number', initial: 0, note: '' }]
    applyVariableEdit(project, 'v1', 'address', '  %MW10 ')
    expect(project.variables[0]!.address).toBe('%MW10')
  })
})
