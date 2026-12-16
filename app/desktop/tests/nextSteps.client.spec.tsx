// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextSteps } from '../src/NextSteps.tsx'
import type { Step } from '../src/assistantApi.ts'
import type { Management } from '../src/ProjectManagement.tsx'

const wid = 'a'.repeat(32)
const target = { kind: 'io', id: 'b'.repeat(12), label: 'PLC 工程 · 主控' }
const framework: Step = { id: 'framework', title: '生成程序框架', detail: '主控 的点表已保存，还没有生成程序框架。', action: 'open', target }
const hub = (components?: string[]) => ({ refreshKey: 1, visit: 1, busy: false, openFinding: vi.fn(), setPage: vi.fn(), create: vi.fn(),
  project: components && { config: { components } } }) as unknown as Management
const serve = (steps?: Step[], workspaceId = wid) => vi.stubGlobal('fetch', vi.fn(async () =>
  Response.json({ workspaceId, revision: 'r1', steps })))
function stubStorage() {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
}
beforeEach(stubStorage)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('opens the exact PLC project and keeps ignored steps out until they are restored', async () => {
  serve([framework, { id: 'warnings', title: '核对 2 项待确认内容', detail: '需核对', action: 'review' }])
  const management = hub()
  const view = render(<NextSteps hub={management} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '打开工程' }))
  expect(management.openFinding).toHaveBeenCalledWith(wid, target)
  fireEvent.click(screen.getByRole('button', { name: '查看检查结果' }))
  expect(management.setPage).toHaveBeenCalledWith('assistant')
  fireEvent.click(screen.getByRole('button', { name: '忽略 生成程序框架' }))
  expect(screen.queryByText('生成程序框架')).toBeNull()
  view.unmount()
  render(<NextSteps hub={management} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: '显示已忽略的 1 项' }))
  expect(screen.getByText('生成程序框架')).toBeTruthy()
})

it('suggests a missing project kind only when the project definition includes it', async () => {
  const steps: Step[] = [{ id: 'plc', title: '添加 PLC 工程', detail: '', action: 'create', component: 'plc' }]
  serve(steps)
  const view = render(<NextSteps hub={hub(['hmi'])} workspaceId={wid} />)
  expect(await screen.findByText(/没有待办事项/)).toBeTruthy()
  view.unmount()
  const management = hub(['hmi', 'plc'])
  render(<NextSteps hub={management} workspaceId={wid} />)
  expect(await screen.findByText('添加 PLC 工程')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '新建画面工程' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '新建 PLC 工程' }))
  expect(management.create).toHaveBeenCalledWith('plc')
})

it('rejects a result that belongs to another project', async () => {
  serve([framework], 'c'.repeat(32))
  render(<NextSteps hub={hub()} workspaceId={wid} />)
  expect(await screen.findByText(/暂时无法读取下一步建议/)).toBeTruthy()
  expect(screen.queryByText('生成程序框架')).toBeNull()
})
