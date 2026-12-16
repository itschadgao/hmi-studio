// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import EngineeringAssistant from '../src/EngineeringAssistant.tsx'
import type { Management } from '../src/ProjectManagement.tsx'

const wid = 'a'.repeat(32), otherWid = 'b'.repeat(32)
const target = { kind: 'device', id: '1'.repeat(12), label: '送料轴' }
const review = (workspaceId = wid, revision = 'review-1') => ({
  workspaceId, name: '包装线', revision, checkedAt: '2026-12-13T00:00:00+08:00', basis: '已保存工程',
  summary: { error: 0, warning: 1, info: 1 }, areas: { devices: '设备', io: 'IO' },
  counts: { devices: 1, controllers: 1, points: 5, screens: 1, sequences: 1, simulations: 1, assemblies: 1, reports: 0, frameworks: 1 },
  findings: [
    { id: 'f1', level: 'warning', area: 'devices', title: '设备来源有变', where: '送料轴', evidence: '选型版本已变化', advice: '核对电机参数', targets: [target] },
    { id: 'f2', level: 'info', area: 'io', title: '点表待检查', where: '主控', evidence: '存在未测点', advice: '逐点复测', targets: [] },
  ], draft: '交接草稿：复核送料轴', prompt: '检查包装线的来源和报告。',
})
const hub = () => ({ refreshKey: 1, openFinding: vi.fn() } as unknown as Management)
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shows evidence and retest advice, filters findings and opens the specific project target', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(review()))
  vi.stubGlobal('fetch', fetch)
  const management = hub()
  render(<EngineeringAssistant hub={management} workspaceId={wid} />)
  await screen.findByRole('button', { name: '设备来源有变' })
  expect(screen.getByText('已保存工程')).toBeTruthy()
  expect(screen.getByText('选型版本已变化')).toBeTruthy()
  expect(screen.getByText('核对电机参数')).toBeTruthy()
  click('送料轴')
  await waitFor(() => expect(management.openFinding).toHaveBeenCalledWith(wid, target))
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索问题' }), { target: { value: '未测点' } })
  expect(screen.queryByRole('button', { name: '设备来源有变' })).toBeNull()
  expect(screen.getByRole('button', { name: '点表待检查' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('逐点复测')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('问题级别'), { target: { value: 'warning' } })
  expect(screen.getByText('没有匹配的问题')).toBeTruthy()
  expect(fetch.mock.calls).toHaveLength(2)
  click(/需核对 1/)
  expect(screen.getByText('逐点复测')).toBeTruthy()
})

it('does not navigate to a stale part when the saved assembly has changed', async () => {
  const management = hub()
  const saved = review()
  const part = { kind: 'part', id: '3'.repeat(12), label: '伺服直线模组 · 水平滑台', part: 'slide' }
  saved.findings[0]!.targets = [part]
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    Response.json(url.includes('revision=') ? review(wid, 'review-2') : saved)))
  render(<EngineeringAssistant hub={management} workspaceId={wid} />)
  fireEvent.click(await screen.findByRole('button', { name: part.label }))
  expect((await screen.findByRole('status')).textContent).toContain('工程内容已变化')
  expect(management.openFinding).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: part.label })).toBeNull()
})

it('previews the draft, verifies the revision, and copies only after verification', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(review()))
    vi.stubGlobal('fetch', fetch)
    render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '预览交接草稿' }))
    expect(screen.getByRole('dialog', { name: '交接草稿' })).toBeTruthy()
    expect(screen.getByText('交接草稿：复核送料轴')).toBeTruthy()
    expect(writeText).not.toHaveBeenCalled()
    click('复制交接草稿')
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(review().draft))
    expect(fetch.mock.calls[1]![0]).toBe('/api/hmi/plc/engineering-assistant?workspaceId=' + wid + '&revision=review-1')
    expect(fetch.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('blocks copying stale text and shows the updated result for review', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const updated = { ...review(wid, 'review-2'), draft: '新版草稿', prompt: '新版提示' }
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => Response.json(url.includes('&revision=') ? updated : review()))
    vi.stubGlobal('fetch', fetch)
    render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '预览交接草稿' }))
    click('复制交接草稿')
    expect((await screen.findByRole('status')).textContent).toContain('工程内容已变化')
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '交接草稿' })).toBeNull()
    click('预览交接草稿')
    expect(screen.getByText('新版草稿')).toBeTruthy()
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('reports verification failure without copying or hiding the draft', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.includes('&revision=')
      ? Response.json({ detail: '检查失败' }, { status: 500 }) : Response.json(review()))
    vi.stubGlobal('fetch', fetch)
    render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '预览交接草稿' }))
    click('复制交接草稿')
    expect((await screen.findByRole('alert')).textContent).toContain('检查失败')
    expect(screen.getByRole('dialog', { name: '交接草稿' })).toBeTruthy()
    expect(writeText).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('ignores a late response after project switching and rejects a mismatched project response', async () => {
  let resolveOld!: (response: Response) => void
  const fetch = vi.fn((url: string, _init?: RequestInit) => url.includes(otherWid)
    ? Promise.resolve(Response.json({ ...review(otherWid), name: '灌装线', findings: [] }))
    : new Promise<Response>(resolve => { resolveOld = resolve }))
  vi.stubGlobal('fetch', fetch)
  const management = hub()
  const { rerender } = render(<EngineeringAssistant hub={management} workspaceId={wid} />)
  rerender(<EngineeringAssistant hub={management} workspaceId={otherWid} />)
  await screen.findByText('灌装线')
  await act(async () => { resolveOld(Response.json(review())) })
  expect(screen.queryByText('包装线')).toBeNull()
  expect(screen.queryByRole('button', { name: '设备来源有变' })).toBeNull()
  expect(screen.getByText('已保存内容未发现此范围内的问题')).toBeTruthy()
})

it('rejects a response for a different workspace', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(review(otherWid))))
  render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
  expect((await screen.findByRole('alert')).textContent).toContain('当前项目不符')
  expect(screen.queryByRole('button', { name: '设备来源有变' })).toBeNull()
})

it('verifies the selected finding before copying an Agent prompt', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(review()))
    vi.stubGlobal('fetch', fetch)
    render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '点表待检查' }))
    click('复制 Agent 提示')
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(review().prompt + '\n优先检查问题编号 f2'))
    expect(fetch.mock.calls[1]![0]).toContain('workspaceId=' + wid + '&revision=review-1')
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('offers the verified text for manual copying if clipboard access fails', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
  try {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(review())))
    render(<EngineeringAssistant hub={hub()} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '复制 Agent 提示' }))
    const text = await screen.findByRole('textbox', { name: '手动复制文本' }) as HTMLTextAreaElement
    expect(text.readOnly).toBe(true)
    expect(text.value).toContain(review().prompt)
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('refreshes on request and prevents a pending old verification from copying', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    let resolveVerify!: (response: Response) => void
    const fetch = vi.fn((url: string, _init?: RequestInit) => url.includes('&revision=')
      ? new Promise<Response>(resolve => { resolveVerify = resolve })
      : Promise.resolve(Response.json(review())))
    vi.stubGlobal('fetch', fetch)
    const management = hub()
    const { rerender } = render(<EngineeringAssistant hub={management} workspaceId={wid} />)
    fireEvent.click(await screen.findByRole('button', { name: '复制 Agent 提示' }))
    rerender(<EngineeringAssistant hub={{ ...management, refreshKey: 2 }} workspaceId={wid} />)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await act(async () => { resolveVerify(Response.json(review())) })
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '复制 Agent 提示' }).hasAttribute('disabled')).toBe(false)
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
