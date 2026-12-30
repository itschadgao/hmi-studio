// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ScenePicker } from '../src/plc/vsim/scene/ScenePicker.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('deletes a scene no station shows and leaves the ones in use alone', async () => {
  const deleted: string[] = []
  const row = (id: string, name: string) => ({ id, name, revision: 'r-' + id, count: 3 })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') { deleted.push(url + ' ' + String(init.body)); return { ok: true, json: async () => ({}) } }
    return { ok: true, json: async () => ({ items: [row('a1', '当前'), row('b2', '共用'), row('c3', '废弃')] }) }
  }))
  const onDeleted = vi.fn()
  render(<ScenePicker disabled={false} current="a1" usedBy={id => id === 'b2' ? '二号工站' : ''} use={vi.fn()} create={vi.fn()} onDeleted={onDeleted}>{null}</ScenePicker>)
  const button = await screen.findByRole('button', { name: '删除场景 废弃' })
  expect(screen.getAllByRole('button', { name: /^删除场景/ })).toHaveLength(1)
  fireEvent.click(button)
  expect(deleted).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce())
  expect(deleted).toHaveLength(1)
  expect(deleted[0]).toContain('/plc/assemblies/c3')
  expect(deleted[0]).toContain('{"revision":"r-c3"}')
  expect(screen.queryByText('废弃')).toBeNull()
})
