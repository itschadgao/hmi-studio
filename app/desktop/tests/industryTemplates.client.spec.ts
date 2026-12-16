import { expect, it } from 'vitest'
import { createIndustryProject, industryTemplates } from '../src/workbench/domain/industryTemplates.ts'
import { mcgsResolutions, projectIssues, type ProjectDesign } from '../src/workbench/domain/model.ts'

const screens = [...mcgsResolutions, { width: 320, height: 240 }, { width: 480, height: 800 }]
const styles = ['light', 'dark', 'contrast'] as const

for (const { id } of industryTemplates) {
  for (const style of styles) {
    it.each(screens)(id + '/' + style + ' renders at $width × $height', screen => {
      const design: ProjectDesign = { industry: id, style, deviceModel: '' }
      const project = createIndustryProject('工艺模板', design, screen, 'mcgs')
      expect(project.pages).toHaveLength(2)
      expect(projectIssues(project)).toEqual([])
      const ids = project.pages.flatMap(page => [page.id, ...page.controls.map(control => control.id)])
      expect(new Set(ids).size).toBe(ids.length)
      const other = createIndustryProject('另一份模板', design, screen)
      expect(other.pages.some(page => ids.includes(page.id))).toBe(false)
      const controls = project.pages.flatMap(page => page.controls)
      expect(controls.some(control => control.kind === 'status')).toBe(true)
      for (const page of project.pages) {
        const target = project.pages.find(candidate => candidate.id !== page.id)!
        expect(page.controls.some(control => control.action.kind === 'navigate' && control.action.pageId === target.id)).toBe(true)
        for (const control of page.controls) {
          expect(control.x).toBeGreaterThanOrEqual(0)
          expect(control.y).toBeGreaterThanOrEqual(0)
          expect(control.w).toBeGreaterThanOrEqual(2)
          expect(control.h).toBeGreaterThanOrEqual(2)
          expect(control.x + control.w).toBeLessThanOrEqual(screen.width)
          expect(control.y + control.h).toBeLessThanOrEqual(screen.height)
          expect(control.fontSize).toBeGreaterThanOrEqual(10)
          expect(control.fontSize).toBeLessThanOrEqual(96)
          if (control.kind === 'status') {
            expect(project.variables.find(variable => variable.name === control.binding)?.type).toBe('switch')
          }
        }
      }
    })
  }

  it(id + ' adapts to the two native template formats', () => {
    const design: ProjectDesign = { industry: id, style: 'light', deviceModel: '' }
    const screen = { width: 1024, height: 600 }
    const flexem = createIndustryProject('本地寄存器', design, screen, 'flexem')
    expect(flexem.variables.length).toBeGreaterThan(0)
    expect(flexem.variables.every(variable => variable.initial === 0)).toBe(true)
    for (const control of flexem.pages.flatMap(page => page.controls)) {
      if (control.kind.startsWith('numeric-')) {
        expect(control.decimals).toBe(0)
        expect(control.unit).toBe('')
      }
    }
    // EasyBuilder Pro gets live values on LW / LB local registers, which power up at zero.
    const weintek = createIndustryProject('本地寄存器', design, screen, 'weintek')
    expect(weintek.variables.length).toBeGreaterThan(0)
    expect(weintek.variables.every(variable => variable.initial === 0)).toBe(true)
    expect(projectIssues(weintek)).toEqual([])
    const kinds = new Set(weintek.pages.flatMap(page => page.controls).map(control => control.kind))
    expect(kinds.has('numeric-display') && kinds.has('numeric-input') && kinds.has('status')).toBe(true)
    for (const control of weintek.pages.flatMap(page => page.controls)) {
      if (control.kind.startsWith('numeric-')) expect(control.unit).toBe('')
      if (control.kind === 'button') expect(control.action.kind).not.toBe('none')
      if (control.kind === 'line') expect(control.h).toBeLessThanOrEqual(20)
    }
  })
}
