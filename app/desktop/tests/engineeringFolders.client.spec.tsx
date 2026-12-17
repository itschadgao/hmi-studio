// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { hasDeliverables, revealDeliverables, type Item, type ProjectRow } from '../src/projectTree.ts'
import { ExportOutput } from '../src/workbench/export/ExportOutput.tsx'
import { hmiText } from '../src/workbench/locale.ts'
import type { Job } from '../src/workbench/domain/model.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const row = { id: 'w1', name: '包装线', path: 'C:\\包装线', available: true } as ProjectRow
const item = (kind: Item['kind'], rest: Partial<Item> = {}) => ({ id: 'i1', name: 'x', kind, ...rest }) as Item

it('offers the folder for PLC and HMI projects only', () => {
  expect(hasDeliverables(item('plc'))).toBe(true)
  expect(hasDeliverables(item('hmi'))).toBe(true)
  expect(hasDeliverables(item('sim'))).toBe(false)
  expect(hasDeliverables(item('plc', { missing: true }))).toBe(false)
})

it('opens the folder of the right project', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetch)
  await revealDeliverables(row)
  await revealDeliverables(row, item('plc'))
  await revealDeliverables(row, item('hmi'))
  const urls = fetch.mock.calls.map(call => String(call[0]))
  expect(urls[0]).toContain('/engineering-folders/reveal')
  expect(urls[1]).toContain('/plc/projects/i1/reveal')
  expect(urls[2]).toMatch(/hmi\/projects\/i1\/reveal/)
  expect(urls.every(url => url.includes('workspaceId=w1'))).toBe(true)
})

it('shows where an export was saved and keeps it downloadable when saving failed', () => {
  const job: Job = { id: '1', projectId: 'p', projectName: '画面', revision: 1, status: 'succeeded', download: '/d', saved: 'C:\\包装线\\工程\\HMI\\画面\\画面.mcp' }
  const onReveal = vi.fn()
  const view = (value: Job) => <ExportOutput tasks={[{ job: value, startedAt: 0, finishedAt: 1000, logs: [] }]} downloadUrl={() => '/d'}
    labels={hmiText.exportOutput} onReveal={onReveal} />
  const { rerender } = render(view(job))
  expect(screen.getByText(/工程\\HMI\\画面\\画面\.mcp/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '打开工程文件夹' }))
  expect(onReveal).toHaveBeenCalledWith(job)
  const { saved: _, ...rest } = job
  rerender(view({ ...rest, savedError: '未能放入工程文件夹：磁盘已满' }))
  expect(screen.getByText(/磁盘已满/)).toBeTruthy()
  expect(screen.getByRole('link', { name: '下载工程包' })).toBeTruthy()
})
