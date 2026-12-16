// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Connections from '../src/Connections.tsx'
import type { Management } from '../src/ProjectManagement.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const wid = 'a'.repeat(32)
const io = '1'.repeat(24), seq = '2'.repeat(24), sim = '3'.repeat(24)
const hub = () => ({ setBusy: vi.fn(), openLinked: vi.fn(), refreshKey: 1 } as unknown as Management)
const graph = (confirmed = false) => ({
  workspaceId: wid, revision: '5'.repeat(24), issues: [], broken: [],
  kinds: { io: 'IO 点', seq: '步序变量', sim: '仿真设备' },
  nodes: [
    { id: io, owner: 'controller', name: '到位输入', scope: '主控 / 现场表', detail: 'DI · I0.0', kind: 'io', issues: [],
      uses: ['IO 打点 · 通过'], links: [{ id: seq, mode: confirmed ? 'manual' : 'suggestion', reason: '地址相同' }] },
    { id: seq, owner: 'sequence', name: 'X_Ready', scope: '移载步序', detail: '输入 Bool · %I0.0', kind: 'seq', issues: [],
      uses: ['转移 · 10 等待到位 → 20 复位'], links: [{ id: sim, mode: 'source', reason: '设备反馈 · extended' }] },
    { id: sim, owner: 'simulation', name: '移载缸', scope: '取放站', detail: '气缸', kind: 'sim',
      issues: ['缺少反馈'], uses: [], links: [] },
  ],
})
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))

it('traces saved references, searches by usage and opens the owning engineering file', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(graph())))
  const management = hub()
  render(<Connections hub={management} workspaceId={wid} />)
  await screen.findByText('IO 打点 · 通过')
  click(/X_Ready ›/)
  expect(screen.getByText(/10 等待到位/)).toBeTruthy()
  click(/移载缸 ›/)
  click(/打开虚拟调试/)
  expect(management.openLinked).toHaveBeenCalledWith(wid, 'sim', 'simulation')
  click(/上一对象/)
  click(/打开步序/)
  expect(management.openLinked).toHaveBeenCalledWith(wid, 'seq', 'sequence')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '等待到位' } })
  expect(within(screen.getByRole('group', { name: '工程对象' })).getAllByRole('button')).toHaveLength(1)
})

it('requires explicit confirmation and sends only the reviewed pair with the project revision', async () => {
  let confirmed = false
  const fetch = vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') confirmed = true
    return Response.json(graph(confirmed))
  })
  vi.stubGlobal('fetch', fetch)
  render(<Connections hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '核对' }))
  expect(fetch).toHaveBeenCalledTimes(1)
  click('确认关联')
  await screen.findByText('已保存关联')
  const [path, init] = fetch.mock.calls[1]!
  expect(path).toBe('/api/hmi/plc/connections?workspaceId=' + wid)
  expect(JSON.parse(String(init?.body))).toEqual({ source: io, target: seq, revision: graph().revision, action: 'confirm' })
  await screen.findByRole('button', { name: '解除' })
  click('解除')
  click('取消')
  expect(fetch.mock.calls.filter(([, call]) => call?.method === 'POST')).toHaveLength(1)
})

it('stops when the project changed before compatible targets arrived', async () => {
  const fetch = vi.fn(async (url: string) => Response.json(url.includes('source=') ? { revision: 'another', ids: [seq] } : graph()))
  vi.stubGlobal('fetch', fetch)
  render(<Connections hub={hub()} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '添加关联' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('来源已变化'))
  expect(fetch.mock.calls[1]![0]).toContain('source=' + io + '&workspaceId=' + wid)
  expect(screen.queryByRole('radio')).toBeNull()
})
