// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, screen, cleanup } from '@testing-library/react'
import { HmiCommandsService } from '../src/workbench/commands.ts'
import { CommandPalette } from '../src/workbench/commandPalette.tsx'
import type { WorkbenchSnapshot } from '../src/workbench/service.ts'
const state = {} as WorkbenchSnapshot

describe('command input and presentation', () => {
  it('dispatches the application sidebar and home shortcuts independently of the editor pane', () => {
    const commands = new HmiCommandsService()
    const fold = vi.fn(), home = vi.fn(), editorPane = vi.fn()
    commands.register({ id: 'sidebar', title: '侧栏', shortcut: 'Ctrl+\\', global: true, run: fold })
    commands.register({ id: 'home', title: '工程主页', shortcut: 'Alt+Home', global: true, run: home })
    commands.register({ id: 'project-pane', title: '工程栏', shortcut: 'Ctrl+B', run: editorPane })
    for (const init of [{ key: '\\', ctrlKey: true }, { key: 'Home', altKey: true }, { key: 'b', ctrlKey: true }]) {
      expect(commands.dispatch(new KeyboardEvent('keydown', { ...init, cancelable: true }), state)).toBe(true)
    }
    expect(fold).toHaveBeenCalledOnce()
    expect(home).toHaveBeenCalledOnce()
    expect(editorPane).toHaveBeenCalledOnce()
  })
  it('preserves editor undo, global save, contexts, collisions and shifted quote', () => {
    const commands = new HmiCommandsService()
    const undo = vi.fn(), save = vi.fn(), snap = vi.fn(), remove = vi.fn()
    commands.register({ id: 'undo', title: 'Undo', shortcut: 'Ctrl+Z', run: undo })
    commands.register({ id: 'save', title: 'Save', shortcut: 'Ctrl+S', global: true, run: save })
    commands.register({ id: 'snap', title: 'Snap', shortcut: "Ctrl+Shift+'", run: snap })
    commands.register({ id: 'remove', title: 'Remove', contexts: ['control'], when: (_, context) => context?.controlId === 'a', run: remove })
    const input = document.createElement('input'); document.body.append(input)
    input.addEventListener('keydown', event => commands.dispatch(event, state))
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    expect(undo).not.toHaveBeenCalled(); expect(save).toHaveBeenCalledOnce()
    expect(commands.dispatch(new KeyboardEvent('keydown', { key: '"', code: 'Quote', ctrlKey: true, shiftKey: true }), state)).toBe(true)
    expect(snap).toHaveBeenCalledOnce()
    expect(commands.forContext('control', state, { controlId: 'a' }).map(row => row.id)).toEqual(['remove'])
    commands.run('remove', state, { controlId: 'a' }); expect(remove).toHaveBeenCalledWith({ controlId: 'a' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    commands.register({ id: 'collision', title: 'Collision', shortcut: 'Ctrl+S', run() {} })
    expect(commands.getSnapshot().at(-1)?.shortcut).toBeUndefined(); expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore(); input.remove()
  })
  it('groups recent commands, searches ids and supports keyboard execution', () => {
    const run = vi.fn(), close = vi.fn()
    render(<CommandPalette open commands={[{ id: 'file.save', title: 'Save', category: 'Files', shortcut: 'Ctrl+S', run() {} }, { id: 'edit.undo', title: 'Undo', category: 'Edit', run() {} }]} recent={['edit.undo']} onRun={run} onClose={close} labels={{ search: 'Search', recent: 'Recent', other: 'Other', empty: 'Empty' }} />)
    expect(screen.getByRole('group', { name: 'Recent' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(run).toHaveBeenCalledWith('file.save')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edit.undo' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' }); expect(close).toHaveBeenCalled()
    cleanup()
  })
})
