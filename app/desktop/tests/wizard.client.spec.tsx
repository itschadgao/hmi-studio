// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProjectWizard } from '../src/workbench/components/ProjectWizard.tsx'
import { createHmiApi, localWorkspace } from '../src/workbench/api/hmiApi.ts'

beforeAll(() => { Object.defineProperty(globalThis, 'CSS', { configurable:true, value:{escape:(value:string)=>value} }); HTMLDialogElement.prototype.showModal = function () { this.open = true } })
describe('project wizard starting pages', () => {
  it('keeps the name and the Weintek platform chosen on the new project page', () => {
    render(<ProjectWizard workspace={localWorkspace} api={createHmiApi()} weintekAvailable weintekName="包装机" onEnableWeintek={async () => {}} onClose={() => {}} onCreated={() => {}} />)
    expect(screen.getByLabelText<HTMLInputElement>('工程名称').value).toBe('包装机')
    expect(screen.getByRole('button', { name: /平台/ }).textContent).toContain('威纶通')
    cleanup()
  })
  it.each([false, true])('creates selected blank or industry project (%s)', async industry => {
    const api = createHmiApi()
    const create = vi.spyOn(api, 'createProject').mockImplementation(async project => project)
    const created = vi.fn()
    render(<ProjectWizard workspace={localWorkspace} api={api} weintekAvailable onEnableWeintek={async () => {}} onClose={() => {}} onCreated={created} />)
    fireEvent.change(screen.getByLabelText('工程名称'), { target: { value: '测试工程' } })
    fireEvent.click(screen.getByText('下一步'))
    await screen.findByText('起始画面')
    if (industry) fireEvent.click(screen.getByRole('radio', { name: /离散制造/ }))
    fireEvent.click(screen.getByText('下一步'))
    await screen.findByText('确认创建', { selector: 'li[aria-current="step"]' })
    fireEvent.click(screen.getByText('创建工程'))
    await waitFor(() => expect(created).toHaveBeenCalledOnce())
    const project = create.mock.calls[0]![0]
    expect(project.name).toBe('测试工程')
    expect(project.pages.length).toBe(industry ? 2 : 1)
    expect(project.design?.style).toBe(industry ? 'dark' : 'light')
    cleanup()
  })
})
