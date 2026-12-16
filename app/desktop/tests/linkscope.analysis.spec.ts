import { describe, expect, it } from 'vitest'
import { analyzeSignals } from '../src/linkscope/analysis.ts'
import type { Frame, Reading, Signal } from '../src/linkscope/source.ts'

const epoch = 1797120000000
const signal = (key: string, unit: string, type: Signal['type'] = 'real'): Signal => ({ key, name: key, type, unit })
const point = (value: number | boolean | null, elapsedMs: number, q: Reading['q'] = 'good'): Reading =>
  ({ value, timeMs: epoch + elapsedMs, q })
const frame = (seq: number, elapsedMs: number, values: Frame['values']): Frame => ({ seq, timeMs: epoch + elapsedMs, values })

function metric(result: ReturnType<typeof analyzeSignals>, label: string) {
  const row = result.metrics.find(value => value.label === label)
  expect(row, label).toBeDefined()
  return row!
}

describe('LinkScope field measurement', () => {
  it('counts unique samples and measures observed duty over irregular times and local quality gaps', () => {
    const captured = [
      frame(30, 0, { A: point(10, 0), B: point(false, 0) }),
      frame(31, 80, { A: point(10, 0), B: point(true, 80) }),
      frame(32, 210, { A: point(20, 210), B: point(true, 80) }),
      frame(33, 300, { A: point(null, 210, 'stale'), B: point(null, 300, 'bad') }),
      frame(34, 410, { A: point(0, 410), B: point(false, 410) }),
      frame(35, 510, { A: point(-5, 510), B: point(true, 510) }),
      frame(36, 610, { B: point(true, 610) }),
    ]
    const original = structuredClone(captured)
    const result = analyzeSignals(captured, [signal('A', 'kg'), signal('B', '', 'bool')], 100, 'scope', { a: 'A', b: 'B' })
    expect(metric(result, 'A 有效样本').value).toBe(4)
    expect(metric(result, 'A 最小值')).toMatchObject({ value: -5, unit: 'kg' })
    expect(metric(result, 'A 最大值').value).toBe(20)
    expect(metric(result, 'A 峰峰值').value).toBe(25)
    expect(metric(result, 'A 样本均值').value).toBeCloseTo(6.25)
    expect(metric(result, 'B 开关次数').value).toBe(2)
    expect(metric(result, 'B 有效区间').value).toBeCloseTo(.28)
    expect(metric(result, 'B 占空比').value).toBeCloseTo(100 * .1 / .28)
    const warnings = result.warnings.join('\n')
    expect(warnings).toMatch(/重复快照/)
    expect(warnings).toMatch(/缺失点/)
    expect(warnings).toMatch(/过期值/)
    expect(warnings).toMatch(/坏值/)
    expect(warnings).not.toMatch(/缺失帧/)
    expect(captured).toEqual(original)
  })

  it('calculates PID IAE from real synchronized intervals without extrapolating across a bad setpoint', () => {
    const captured = [
      frame(1, 0, { SP: point(10, 0), PV: point(8, 0), U: point(60, 0) }),
      frame(2, 80, { SP: point(10, 80), PV: point(9, 80), U: point(55, 80) }),
      frame(3, 210, { SP: point(10, 210), PV: point(11, 210), U: point(null, 210, 'stale') }),
      frame(4, 310, { SP: point(null, 310, 'bad'), PV: point(13, 310), U: point(24, 310) }),
      frame(5, 430, { SP: point(10, 430), PV: point(6, 430), U: point(100, 430) }),
      frame(6, 540, { SP: point(10, 540), PV: point(10, 540), U: point(2, 540) }),
    ]
    const result = analyzeSignals(captured, [signal('SP', '℃'), signal('PV', '°C'), signal('U', '%')], 100,
      'pid', { sp: 'SP', pv: 'PV', out: 'U' })
    expect(metric(result, '同步样本').value).toBe(5)
    expect(metric(result, '同步覆盖时间').value).toBeCloseTo(.32)
    const { value, unit } = metric(result, '绝对误差积分（IAE）')
    expect(value).toBeCloseTo(.73)
    expect(unit).toBe('°C·s')
    expect(metric(result, '时间加权绝对偏差').value).toBeCloseTo(.73 / .32)
    expect(metric(result, '末次同步偏差').value).toBe(0)
    expect(metric(result, '最大绝对偏差').value).toBe(4)
    expect(metric(result, '输出最小值')).toMatchObject({ value: 2, unit: '%' })
    expect(metric(result, '输出最大值')).toMatchObject({ value: 100, unit: '%' })
  })

  it('aligns late arrivals by original point time and excludes intervening unpaired points from integration', () => {
    const captured = [
      frame(1, 110, { SP: point(10, 100), PV: point(2, 80) }),
      frame(2, 125, { SP: point(10, 100), PV: point(8, 100) }),
      frame(3, 160, { SP: point(20, 150), PV: point(14, 160) }),
      frame(4, 200, { SP: point(20, 200), PV: point(16, 200) }),
    ]
    const result = analyzeSignals(captured, [signal('SP', 'bar'), signal('PV', 'bar')], 50, 'pid', { sp: 'SP', pv: 'PV' })
    expect(metric(result, '同步样本').value).toBe(2)
    expect(metric(result, '末次同步偏差').value).toBe(4)
    expect(metric(result, '最大绝对偏差').value).toBe(4)
    expect(metric(result, '同步覆盖时间').value).toBe(0)
    expect(metric(result, '绝对误差积分（IAE）').value).toBeNull()
    expect(result.warnings.join(' ')).toMatch(/不同步/)
  })

  it('measures travel only inside continuous position segments and separates measured from derived speed', () => {
    const captured = [
      frame(1, 0, { T: point(0, 0), P: point(0, 0), V: point(-2, 0) }),
      frame(2, 80, { T: point(10, 80), P: point(8, 80), V: point(-150, 80) }),
      frame(3, 210, { T: point(0, 210), P: point(-5, 210), V: point(null, 210, 'bad') }),
      frame(5, 310, { T: point(70, 310), P: point(70, 310), V: point(100, 310) }),
      frame(6, 410, { T: point(80, 410), P: point(80, 410), V: point(20, 410) }),
    ]
    const catalog = [signal('T', 'mm'), signal('P', 'mm'), signal('V', 'mm/s')]
    const measured = analyzeSignals(captured, catalog, 100, 'motion', { target: 'T', position: 'P', speed: 'V' })
    expect(metric(measured, '观测位置范围')).toMatchObject({ value: 85, unit: 'mm' })
    expect(metric(measured, '累计行程（有效区间）')).toMatchObject({ value: 31, unit: 'mm' })
    expect(metric(measured, '跟随误差峰值')).toMatchObject({ value: 5, unit: 'mm' })
    expect(metric(measured, '同步覆盖时间').value).toBeCloseTo(.31)
    expect(metric(measured, '实测速度峰值')).toMatchObject({ value: 150, unit: 'mm/s' })
    expect(measured.warnings.join(' ')).toMatch(/1 个缺失帧/)

    const computed = analyzeSignals(captured, catalog, 100, 'motion', { target: 'T', position: 'P' })
    expect(metric(computed, '差分估算速度峰值').value).toBeCloseTo(100)
    expect(computed.metrics.some(row => row.label === '实测速度峰值')).toBe(false)
  })

  it('keeps unrelated measurements but does not coerce units, unknown keys or output types', () => {
    const captured = [frame(1, 0, { T: point(10, 0), P: point(80, 0), V: point(500, 0), B: point(true, 0) }),
      frame(2, 100, { T: point(11, 100), P: point(100, 100), V: point(650, 100), B: point(false, 100) })]
    const signals = [signal('T', 'cm'), signal('P', 'mm'), signal('V', 'rpm'), signal('B', '', 'bool')]
    const mismatch = analyzeSignals(captured, signals, 100, 'motion', { target: 'T', position: 'P', speed: 'V' })
    expect(metric(mismatch, '跟随误差峰值').value).toBeNull()
    expect(metric(mismatch, '累计行程（有效区间）').value).toBe(20)
    expect(metric(mismatch, '实测速度峰值').value).toBeNull()
    expect(mismatch.warnings.join(' ')).toMatch(/一致的已知单位.*速度单位/)
    const bad = analyzeSignals(captured, signals, 100, 'pid', { sp: 'P', pv: 'P', out: 'B' })
    expect(metric(bad, '同步样本').value).toBe(0)
    expect(bad.warnings.join(' ')).toMatch(/输出需要数值信号.*两路映射重复/)
    expect(analyzeSignals(captured, signals, 100, 'scope', { d: 'missing' }).warnings[0]).toMatch(/不在当前目录/)
  })

  it('drops conflicting timestamps and rejects duplicate frames and expired source times', () => {
    const captured = [
      frame(7, 0, { R: point(2, 0) }),
      frame(8, 100, { R: point(20, 100) }),
      frame(9, 200, { R: point(999, 100) }),
      frame(9, 250, { R: point(5000, 250) }),
      frame(10, 2900, { R: point(100, 0) }),
      frame(11, 3000, { R: point(4, 2950) }),
    ]
    const result = analyzeSignals(captured, [signal('R', 'N')], 100, 'scope', { c: 'R' })
    expect(metric(result, 'C 有效样本').value).toBe(2)
    expect(metric(result, 'C 最大值').value).toBe(4)
    expect(metric(result, 'C 样本均值').value).toBe(3)
    const warnings = result.warnings.join(' ')
    expect(warnings).toMatch(/重复、回退或时间无效的帧/)
    expect(warnings).toMatch(/帧时间间隔/)
    expect(warnings).toMatch(/同时间冲突点/)
    expect(warnings).toMatch(/过期值/)
    expect(analyzeSignals([], [], 0, 'scope', {}).warnings[0]).toMatch(/周期无效/)
  })
})
