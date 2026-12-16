// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { HmiCommandsService, type HmiCommandContextName } from '../src/workbench/commands.ts'
import { CommandContextMenu, type CommandUiAccess, type MenuTarget } from '../src/workbench/commandUi.tsx'
import { CommandPalette } from '../src/workbench/commandPalette.tsx'
import type { WorkbenchSnapshot } from '../src/workbench/service.ts'

afterEach(cleanup)
const state = {} as WorkbenchSnapshot
const positions: HmiCommandContextName[] = ['canvas', 'control', 'page-tab', 'project']
describe('registry driven context menus', () => {
  it.each(positions)('filters %s commands and forwards target identity before closing', name => {
    const registry = new HmiCommandsService()
    const run = vi.fn(), close = vi.fn()
    for (const position of positions) registry.register({ id: position, title: position + ' action', contexts: [position], run })
    registry.register({ id: 'hidden', title: 'Hidden', contexts: [name], when: () => false, run })
    const context = { id: 'object-a', controlId: 'control-a', pageId: 'page-a', projectId: 'project-a' }
    const access: CommandUiAccess = {
      run: (id, target) => registry.run(id, state, target),
      enabled: (id, target) => registry.isEnabled(id, state, target),
      menuCommands: (position, target) => registry.forContext(position, state, target),
    }
    function Harness() {
      const [target, setTarget] = useState<MenuTarget | null>({ name, context, x: 20, y: 20 })
      return <CommandContextMenu target={target} access={access} icon={undefined} onClose={() => { close(); setTarget(null) }} />
    }
    render(<Harness />)
    expect(screen.queryByText('Hidden')).toBeNull()
    for (const other of positions.filter(value => value !== name)) expect(screen.queryByText(other + ' action')).toBeNull()
    fireEvent.click(screen.getByText(name + ' action'))
    expect(run).toHaveBeenCalledWith(context)
    expect(close).toHaveBeenCalledOnce()
    expect(screen.queryByText(name + ' action')).toBeNull()
  })
  it('renders category groups from registry commands', () => {
    const registry = new HmiCommandsService()
    registry.register({ id: 'save', title: 'Save', category: 'Files', run() {} })
    registry.register({ id: 'undo', title: 'Undo', category: 'Edit', run() {} })
    render(<CommandPalette open commands={registry.search('', state)} recent={[]} onRun={() => {}} onClose={() => {}} labels={{ search: 'Search', recent: 'Recent', other: 'Other', empty: 'Empty' }} />)
    expect(screen.getByRole('group', { name: 'Files' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Edit' })).toBeTruthy()
  })
})
