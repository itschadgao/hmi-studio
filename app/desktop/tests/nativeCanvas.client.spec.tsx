// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CanvasEditor } from '../src/workbench/components/CanvasEditor.tsx'
import { PageSwitcher } from '../src/workbench/components/PageSwitcher.tsx'
import { TemplateThumbnail } from '../src/workbench/components/TemplateThumbnail.tsx'
import { blankProject, newControl, type Control } from '../src/workbench/domain/model.ts'

afterEach(cleanup)

const box = (id: string, look: Partial<Control>): Control =>
  ({ ...newControl('rectangle', []), id, name: id, x: 10, y: 10, w: 80, h: 40, fill: '#112233', border: '#445566', ...look })

function imported() {
  const project = { ...blankProject('泵站'), nativeSource: 'mcgs-pro' as const }
  project.pages[0] = { ...project.pages[0]!, screen: { width: 400, height: 240 }, controls: [
    box('plain', {}), box('open', { noFill: true, noBorder: true }), box('lamp', { shape: 'ellipse' }),
  ] }
  return project
}

describe('imported native screens', () => {
  it('draws unfilled, unbordered and round controls as the original does', () => {
    const project = imported()
    const noop = vi.fn()
    const { container } = render(<CanvasEditor project={project} page={project.pages[0]} selectedId="" importedNative isWeintek={false}
      fromTemplate={false} preview={false} grid={false} snap={false} values={{}} resolution={project.pages[0]!.screen!}
      dragActiveRef={{ current: false }} onSelectPage={noop} onSelectControl={noop} onAddPage={noop} onCopyPage={noop}
      onRemovePage={noop} onAddControl={noop} onMutateControl={noop} onMutatePage={noop} onSnapshot={noop}
      onToggleGrid={noop} onToggleSnap={noop} onResetValues={noop} onTriggerValueChange={noop} />)
    const style = (id: string) => (container.querySelector(`[data-control-id="${id}"]`) as HTMLElement).style
    expect(style('plain').backgroundColor).toBe('rgb(17, 34, 51)')
    expect(style('plain').boxShadow).toContain('inset')
    expect(style('open').backgroundColor).toBe('transparent')
    expect(style('open').boxShadow).toBe('none')
    expect(style('lamp').borderRadius).toBe('50%')
    expect(style('plain').borderRadius).toBe('')
  })

  it('previews a window at its own size', () => {
    const { container } = render(<TemplateThumbnail project={imported()} />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 400 240')
    expect([...svg.querySelectorAll('rect')].some(rect => rect.getAttribute('fill') === 'none' && rect.getAttribute('stroke') === 'none')).toBe(true)
  })
})

describe('page switcher', () => {
  const pages = ['封面', '主画面', '报警'].map((name, i) => ({ id: `p${i + 1}`, name }))

  it('tells how many screens there are and steps through them', () => {
    const open = vi.fn()
    render(<PageSwitcher pages={pages} pageId="p1" open={open} />)
    expect(screen.getByText('1 / 3')).toBeTruthy()
    expect((screen.getByRole('button', { name: '上一个画面' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '下一个画面' }))
    expect(open).toHaveBeenLastCalledWith('p2')
    fireEvent.click(screen.getByRole('button', { name: /^画面 封面/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '报警' }))
    expect(open).toHaveBeenLastCalledWith('p3')
  })
})

describe('editor toolbar layout', () => {
  const css = readFileSync('src/workbench/components/Workbench.module.css', 'utf8').replaceAll('\r\n', '\n')
  const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0]!

  it('gives the edit and view tools rows of their own instead of laying them over the screen', () => {
    for (const selector of ['.canvasRegion > .stage2Toolbar', '.canvasRegion > .canvasViewBar']) {
      expect(rule(selector)).toContain('flex: none')
      expect(rule(selector)).not.toContain('position: absolute')
    }
    expect(rule('.canvasRegion > .stage2Toolbar')).toContain('overflow: visible')
  })
})
