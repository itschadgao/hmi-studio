// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ToolsModule } from '../src/tools/ToolsModule.tsx'
import { ToolTransfer } from '../src/tools/CopyToolResult.tsx'
import { MotionModule } from '../src/plc/motion/MotionModule.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })

describe('everyday tools', () => {
  it('keeps support draft transfer available with motion planning removed from both tool menus', () => {
    const append = vi.fn()
    const back = vi.fn()
    render(<ToolTransfer.Provider value={{ label: '排障草稿', append }}><ToolsModule returnToSupport={back} /></ToolTransfer.Provider>)
    expect(screen.queryByRole('heading', { name: '运动规划' })).toBeNull()
    expect(screen.queryAllByRole('button', { name: /平面轨迹|多轴协同/ })).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '带回排障草稿' }))
    expect(append).toHaveBeenCalledWith(expect.stringContaining('模拟量标度'))
    fireEvent.click(screen.getByRole('button', { name: '返回技术支持' }))
    expect(back).toHaveBeenCalledOnce()
  })

  it('fits a plot to its panel after resizing and ignores the zero width of a hidden tab', () => {
    const plots = new Map<Element, (width: number) => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly update: (entries: { contentRect: { width: number } }[]) => void) {}
      private element?: Element
      observe(element: Element) {
        this.element = element
        plots.set(element, width => this.update([{ contentRect: { width } }]))
      }
      disconnect() { if (this.element) plots.delete(this.element) }
    })
    render(<ToolsModule />)
    const nav = within(screen.getByRole('navigation', { name: '工具列表' }))
    fireEvent.click(nav.getByRole('button', { name: /停车精度/ }))
    const plot = screen.getByRole('img', { name: /停车位置分布/ })
    const status = screen.getByRole('status').textContent
    for (const [width, expected] of [[680, 680], [1660, 1660], [0, 1660], [564, 564]] as const) {
      act(() => plots.get(plot)!(width))
      expect(plot.getAttribute('viewBox')).toBe(`0 0 ${expected} 150`)
      expect(screen.getByRole('status').textContent).toBe(status)
    }
    fireEvent.click(nav.getByRole('button', { name: /量程换算/ }))
    expect(plots.has(plot)).toBe(false)
  })

  it('links signal, raw and engineering values and writes code', () => {
    render(<ToolsModule />)
    expect(field('PLC 原始值当前值').value).toBe('13824')
    type('工程量上限', '1.6')
    expect(field('工程量当前值').value).toBe('0.8')
    type('工程量当前值', '0.4')
    expect(field('信号当前值').value).toBe('8')
    expect(field('PLC 原始值当前值').value).toBe('6912')
    expect(screen.getByRole('status').textContent).toContain('25 %')
    type('PLC 原始值当前值', '30000')
    expect(screen.getByRole('status').textContent).toContain('过冲区')
    expect(screen.getByLabelText('量程换算程序').textContent).toContain('SCALE_X(MIN := 0.0, VALUE := #tmpNorm, MAX := 1.6)')
    fireEvent.click(screen.getByRole('button', { name: 'ST 通用' }))
    fireEvent.click(screen.getByRole('button', { name: '输出 AO' }))
    expect(screen.getByLabelText('量程换算程序').textContent).toContain('AI_Raw := REAL_TO_INT(')
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('row')[5]!)
    expect(field('PLC 原始值当前值').value).toBe('27648')
    type('信号下限', '20')
    expect(screen.getByRole('alert').textContent).toContain('信号的上下限')
  })

  it('shows registers per byte order and finds the likely order of a reading', () => {
    render(<ToolsModule />)
    fireEvent.click(within(screen.getByRole('navigation', { name: '工具列表' })).getByRole('button', { name: /数据与字节序/ }))
    type('数值', '1')
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows[1]!.textContent).toContain('16#3F80')
    expect(rows[2]!.textContent).toMatch(/CDAB.*16#0000.*16#3F80/)
    expect(screen.getByText('16#3F80_0000')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '从寄存器反查数值' }))
    expect(screen.getByRole('status').textContent).toContain('CDAB')
    expect(screen.getByRole('status').textContent).toContain('123.456')
    type('寄存器 2', '70000')
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  const open = (name: RegExp) => fireEvent.click(within(screen.getByRole('navigation', { name: '工具列表' })).getByRole('button', { name }))

  it('links line speed, motor speed and frequency for a conveyor', () => {
    render(<ToolsModule />)
    open(/皮带与滚筒/)
    expect(field('电机转速').value).toBe('1273.2')
    expect(field('变频器频率').value).toBe('43.9')
    type('变频器频率', '50')
    expect(field('线速度').value).toBe('22.777')
    expect(field('电机转速').value).toBe('1450')
    type('变频器频率', '61')
    expect(screen.getByRole('status').textContent).toContain('转矩明显下降')
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('row')[3]!)
    expect(field('变频器频率').value).toBe('30')
  })

  it('checks a cylinder against its load and estimates its timing', () => {
    render(<ToolsModule />)
    open(/^气缸/)
    const [force, timing] = screen.getAllByRole('status')
    expect(force!.textContent).toContain('31.2 %')
    expect(force!.textContent).toContain('不超过 50% 的建议负载率')
    const suggested = () => screen.getByText('建议缸径').parentElement!.textContent
    expect(suggested()).toContain('ø32 mm')
    type('负载质量', '60')
    expect(screen.getAllByRole('status')[0]!.textContent).toContain('高于 50% 的建议负载率')
    expect(suggested()).toContain('ø63 mm')
    fireEvent.click(within(screen.getByRole('table')).getByText('ø63').closest('tr')!)
    expect(screen.getAllByRole('status')[0]!.textContent).toContain('37.8 %')
    expect(timing!.textContent).toContain('0.52 s')
    fireEvent.click(screen.getByRole('button', { name: '动作时间' }))
    type('动作时间', '0.3')
    expect(screen.getAllByRole('status')[1]!.textContent).toContain('357 mm/s')
    type('活塞杆径', '80')
    expect(screen.getByRole('alert').textContent).toContain('活塞杆径要小于缸径')
  })

  it('estimates stop accuracy and ranks the fixes', () => {
    render(<ToolsModule />)
    open(/停车精度/)
    expect(screen.getByRole('status').textContent).toContain('± 4.97 mm')
    expect(screen.getByRole('status').textContent).toContain('超出要求')
    const fixes = within(screen.getByRole('table', { name: '改进方案' })).getAllByRole('row')
    expect(fixes.find(r => r.textContent!.includes('爬行'))!.textContent).toContain('± 0.88 mm')
    fireEvent.click(screen.getByRole('button', { name: '硬件中断' }))
    expect(screen.getByRole('status').textContent).toContain('± 2.54 mm')
    type('变频器端子响应最大', '2')
    expect(screen.getByRole('status').textContent).toContain('± 1.04 mm')
    expect(screen.getByRole('status').textContent).toContain('满足')
  })

  it('sizes a winder across the roll and writes its function block', () => {
    render(<ToolsModule />)
    open(/收放卷与张力/)
    expect(screen.getByRole('status').textContent).toContain('电机够用')
    expect(screen.getByText('9213 m')).toBeTruthy()
    expect(within(screen.getByRole('table', { name: '各卷径' })).getAllByRole('row')).toHaveLength(10)
    expect(screen.getByLabelText('收放卷功能块').textContent).toContain('FUNCTION_BLOCK "FB_Winder"')
    expect(screen.getByText(/可行减速比/).textContent).toContain('最均衡的是 5.7')
    fireEvent.click(screen.getByRole('button', { name: '套用' }))
    expect((screen.getByRole('textbox', { name: '减速比（电机 : 卷轴）' }) as HTMLInputElement).value).toBe('5.7')
    fireEvent.click(screen.getByRole('button', { name: '放卷' }))
    expect(screen.getByText(/持续发电/)).toBeTruthy()
    type('减速比（电机 : 卷轴）', '10')
    expect(screen.getByRole('status').textContent).toContain('电机不够用')
    expect(screen.getByText(/超过最高转速/)).toBeTruthy()
    type('满卷直径', '50')
    expect(screen.getByRole('alert').textContent).toContain('满卷直径需要大于空卷直径')
  })

  it('plans a rotary knife and a flying saw and gives their limits', () => {
    render(<ToolsModule />)
    open(/定长切断/)
    expect(screen.getByRole('status').textContent).toContain('240')
    expect(screen.getByRole('status').textContent).toContain('短切')
    expect(screen.getByText(/最短可切/)).toBeTruthy()
    expect(screen.getByText(/最短可切/).textContent).not.toContain('切不了')
    expect(screen.getByLabelText('凸轮表数据').textContent).toContain('Cut_Master : ARRAY[0..180] OF REAL')
    fireEvent.click(screen.getByRole('button', { name: '追剪（滑台往复）' }))
    expect(screen.getByRole('status').textContent).toContain('追剪')
    type('切长', '250')
    expect(screen.getByRole('status').textContent).toContain('切不了')
    expect(screen.getByText(/放不下/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '套用' })[1]!)
    expect(screen.getByRole('status').textContent).not.toContain('切不了')
  })

  it('plans a path through its corners and lists the motion commands', () => {
    render(<MotionModule initial="path" />)
    expect(screen.getByRole('status').textContent).toContain('0 个拐角')
    expect(screen.getByLabelText('运动指令 CSV').textContent).toContain('MC_MoveCircularAbsolute,200,10,190,10,10,CCW')
    fireEvent.click(screen.getByRole('button', { name: '添加一段' }))
    expect(within(screen.getByRole('table', { name: '路径段' })).getAllByRole('row')).toHaveLength(10)
    expect(screen.getByRole('status').textContent).toContain('路径 632.8 mm') // the new line leaves the last arc on its tangent
    type('第 9 段终点 Y', '50')
    expect(screen.getByRole('status').textContent).toContain('1 个拐角')
    const before = screen.getByRole('status').textContent!
    fireEvent.click(screen.getByRole('button', { name: '停下' }))
    expect(screen.getByRole('status').textContent).not.toBe(before)
    type('第 9 段终点 X', 'abc')
    expect(screen.getByRole('alert').textContent).toContain('坐标需要是数字')
  })

  it('adds up a Modbus round and shows what an offline station costs', () => {
    render(<ToolsModule />)
    open(/Modbus/)
    expect(screen.getByRole('status').textContent).toContain('614.2 ms')
    expect(screen.getByRole('status').textContent).toContain('超过要求')
    fireEvent.click(screen.getByRole('checkbox', { name: '温控表 离线' }))
    expect(screen.getByRole('status').textContent).toContain('1591.7 ms')
    expect(screen.getByText(/一个离线站每轮要多等 1000 ms/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: '温控表 离线' }))
    type('电表 寄存器段数', '1')
    expect(screen.getByRole('status').textContent).toContain('506.7 ms')
    fireEvent.click(screen.getByRole('button', { name: '删除 电表' }))
    expect(within(screen.getByRole('list', { name: '各站时间构成' })).getAllByRole('listitem')).toHaveLength(4)
  })
})
