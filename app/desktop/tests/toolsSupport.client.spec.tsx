// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ToolsModule } from '../src/tools/ToolsModule.tsx'
import { modbusCrc, rtuRegisterRequest } from '../src/tools/modbus.ts'

const clipboardBefore = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
afterEach(() => {
  cleanup()
  if (clipboardBefore) Object.defineProperty(navigator, 'clipboard', clipboardBefore)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

const setClipboard = (writeText: (text: string) => Promise<void>) => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
}
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const open = (name: RegExp) => fireEvent.click(within(screen.getByRole('navigation', { name: '工具列表' })).getByRole('button', { name }))
const copy = (name = '复制结果摘要') => screen.getByRole('button', { name }) as HTMLButtonElement

describe('integrated commissioning calculators', () => {
  it('copies a motor estimate and disables copying for out-of-range data', async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined)
    setClipboard(clipboard)
    render(<ToolsModule />)
    open(/三相电机换算/)
    expect(screen.getByText('29.8').textContent).toContain('29.8 A')
    type('运行频率（Hz）', '25')
    expect(screen.getByText('750').textContent).toContain('750 rpm')
    fireEvent.click(copy())
    await screen.findByText('已复制')
    expect(clipboard).toHaveBeenCalledWith(expect.stringContaining('25 Hz 同步转速 750 rpm'))
    type('效率 η（0–1）', '1.001')
    expect(screen.getByRole('alert').textContent).toContain('效率须在 (0, 1] 内')
    expect(copy().disabled).toBe(true)
  })

  it('includes assumptions with the brake estimate and provides manual copy on denial', async () => {
    setClipboard(vi.fn().mockRejectedValue(new Error('clipboard denied')))
    render(<ToolsModule />)
    open(/制动电阻参考估算/)
    expect(screen.getByText('28.01 – 44.81').textContent).toContain('28.01 – 44.81 Ω')
    expect(screen.getByText('2116.8').textContent).toContain('2116.8 W')
    fireEvent.click(copy())
    const summary = await screen.findByRole('textbox', { name: '复制结果摘要的内容' }) as HTMLTextAreaElement
    expect(summary.value).toContain('示例导通电压 770 V DC')
    expect(summary.value).toContain('最终选型务必核对对应机型手册')
    type('制动使用率（%）', '100.1')
    expect(screen.getByRole('alert').textContent).toContain('(0, 100]')
    expect(copy().disabled).toBe(true)
  })

  it('extends scaling with a slider, wire-break guidance and a traceable summary', async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined)
    setClipboard(clipboard)
    render(<ToolsModule />)
    const slider = screen.getByRole('slider', { name: '量程位置（%）' })
    fireEvent.change(slider, { target: { value: '25' } })
    expect(field('信号当前值').value).toBe('8')
    expect(field('工程量当前值').value).toBe('25')
    type('信号当前值', '3.5')
    expect(screen.getByText(/疑似断线/)).toBeTruthy()
    fireEvent.click(copy())
    await screen.findByText('已复制')
    expect(clipboard).toHaveBeenCalledWith(expect.stringMatching(/信号量程 4 至 20 mA.*信号 3\.5 mA.*量程位置 -3\.13%.*疑似断线/))
    fireEvent.click(screen.getByRole('button', { name: /信号量程/ }))
    fireEvent.click(await screen.findByRole('option', { name: '0–10 V' }))
    expect(field('工程量当前值').value).toBe('35')
    expect(screen.queryByText(/疑似断线/)).toBeNull()
    type('工程量上限', '0')
    expect(copy().disabled).toBe(true)
  })

  it('copies the RTU frame and summary and retains polling edits across the tabs', async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined)
    setClipboard(clipboard)
    render(<ToolsModule />)
    open(/Modbus/)
    type('要求刷新周期', '1200')
    fireEvent.click(screen.getByRole('button', { name: 'RTU 报文与 CRC' }))
    expect(screen.getByLabelText('完整 RTU 报文').textContent).toBe('01 03 00 00 00 01 84 0A')
    fireEvent.click(copy('复制报文'))
    await screen.findByText('已复制')
    expect(clipboard).toHaveBeenLastCalledWith('01 03 00 00 00 01 84 0A')
    fireEvent.click(copy())
    await waitFor(() => expect(screen.getAllByText('已复制')).toHaveLength(2))
    expect(clipboard).toHaveBeenLastCalledWith(expect.stringContaining('CRC-16 低字节在前'))
    type('寄存器地址（4 位 Hex）', 'FFFF')
    type('寄存器个数（Dec）', '2')
    expect(screen.getByRole('alert').textContent).toContain('读取范围超出')
    expect(copy('复制报文').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /功能码/ }))
    fireEvent.click(await screen.findByRole('option', { name: '06 写单个寄存器' }))
    type('寄存器地址（4 位 Hex）', '0001')
    type('写入数值（Dec）', '3')
    expect(screen.getByLabelText('完整 RTU 报文').textContent).toBe('01 06 00 01 00 03 98 0B')
    fireEvent.click(screen.getByRole('button', { name: '通讯周期', exact: true }))
    expect(field('要求刷新周期').value).toBe('1200')
  })

  it('validates Modbus addresses, signed and unsigned bounds and CRC byte order', () => {
    expect(modbusCrc([...new TextEncoder().encode('123456789')])).toBe(0x4b37)
    expect(rtuRegisterRequest(1, 6, '0001', 3).bytes).toEqual([1, 6, 0, 1, 0, 3, 0x98, 0x0b])
    expect(rtuRegisterRequest(247, 3, 'FFFF', 1).bytes?.slice(0, 6)).toEqual([247, 3, 0xff, 0xff, 0, 1])
    expect(rtuRegisterRequest(1, 3, 'FF83', 125).bytes).toHaveLength(8)
    expect(rtuRegisterRequest(0, 3, '0000', 1).error).toContain('从站地址')
    expect(rtuRegisterRequest(1, 3, 'G000', 1).error).toContain('十六进制')
    expect(rtuRegisterRequest(1, 3, '0000', 126).error).toContain('读取个数')
    expect(rtuRegisterRequest(1, 6, '0000', -1).error).toContain('写入数值')
    expect(rtuRegisterRequest(1, 6, '0000', 65536).error).toContain('写入数值')
  })
})
