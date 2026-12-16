import { describe, expect, it } from 'vitest'
import {
  bytesOfRegisters, fromWire, gainOffset, interpret, mapSpan, orders, parseRegister, parseValue, plcHex, rawZone,
  realFields, registersOf, scaleCode, toWire, trimNumber,
} from '../src/tools/convert.ts'

const bytes = (parsed: ReturnType<typeof parseValue>) => {
  if ('error' in parsed) throw new Error(parsed.error)
  return parsed.bytes
}

describe('analog scaling', () => {
  it('maps signal, raw and engineering spans linearly both ways', () => {
    expect(mapSpan(12, { lo: 4, hi: 20 }, { lo: 0, hi: 27648 })).toBe(13824)
    expect(mapSpan(13824, { lo: 0, hi: 27648 }, { lo: 0, hi: 1.6 })).toBeCloseTo(0.8)
    expect(mapSpan(0.4, { lo: 0, hi: 1.6 }, { lo: 4, hi: 20 })).toBeCloseTo(8)
    expect(mapSpan(1, { lo: 5, hi: 5 }, { lo: 0, hi: 1 })).toBeNaN()
    expect(gainOffset({ lo: 0, hi: 27648 }, { lo: -50, hi: 150 })).toEqual({ gain: 200 / 27648, offset: -50 })
  })

  it('classifies S7 overshoot, overflow and underflow', () => {
    const s7 = { lo: 0, hi: 27648, s7: 'unipolar' as const }
    expect(rawZone(27648, s7).level).toBe('ok')
    expect(rawZone(30000, s7).level).toBe('warn')
    expect(rawZone(32600, s7).text).toContain('上溢')
    expect(rawZone(-4865, s7).text).toContain('断线')
    expect(rawZone(-20000, { lo: -27648, hi: 27648, s7: 'bipolar' }).level).toBe('ok')
    expect(rawZone(4001, { lo: 0, hi: 4000 }).level).toBe('warn')
  })

  it('writes NORM_X / SCALE_X and gain-offset code', () => {
    const scl = scaleCode('scl', 'in', { lo: 0, hi: 27648 }, { lo: 0, hi: 1.6 }, { raw: 'PT101_Raw', eng: '#Pressure' })
    expect(scl).toContain('NORM_X(MIN := 0, VALUE := "PT101_Raw", MAX := 27648)')
    expect(scl).toContain('#Pressure := SCALE_X(MIN := 0.0, VALUE := #tmpNorm, MAX := 1.6)')
    expect(scaleCode('scl', 'out', { lo: 0, hi: 27648 }, { lo: 0, hi: 50 }, { raw: 'AO', eng: 'SP' })).toContain('LIMIT(MN := 0.0, IN := #tmpNorm, MX := 1.0)')
    const st = scaleCode('st', 'in', { lo: 0, hi: 27648 }, { lo: -50, hi: 150 }, { raw: 'iRaw', eng: 'rTemp' })
    expect(st).toContain('rTemp := INT_TO_REAL(iRaw) * 0.0072337963 - 50.0;')
    expect(scaleCode('st', 'out', { lo: 0, hi: 27648 }, { lo: -50, hi: 150 }, { raw: 'iAo', eng: 'rSp' })).toContain('iAo := REAL_TO_INT((LIMIT(-50.0, rSp, 150.0) + 50.0) / 0.0072337963);')
    expect(trimNumber(-0.00001)).toBe('0')
  })

  it('scales a full unsigned 16-bit channel in both directions', () => {
    const raw = { lo: 0, hi: 65535 }, eng = { lo: 0, hi: 100 }, names = { raw: 'Raw', eng: 'Value' }
    const input = scaleCode('st', 'in', raw, eng, names), output = scaleCode('st', 'out', raw, eng, names)
    expect(input).toContain('UINT_TO_REAL(Raw)')
    expect(output).toContain('REAL_TO_UINT(')
    // The signed bit pattern FFFF must represent 65535. Use the generated gain to check both ends.
    const gain = Number(/\* ([\d.E+-]+) \+/.exec(input)![1])
    const inverseGain = Number(/\/ ([\d.E+-]+)\);/.exec(output)![1])
    for (const count of [0, 65535]) {
      const engineering = count * 100 / 65535
      expect(count * gain).toBeCloseTo(engineering, 6)
      expect(Math.round(engineering / inverseGain)).toBe(count)
    }
    expect(scaleCode('st', 'in', { lo: -100, hi: 30000 }, eng, names)).toContain('INT_TO_REAL(Raw)')
    for (const direction of ['in', 'out'] as const) {
      expect(scaleCode('scl', direction, raw, eng, names)).toMatch(/MIN := UINT#0, VALUE := .*MAX := UINT#65535/)
    }
  })
})

describe('data types and byte order', () => {
  it('encodes values big-endian and reports Real rounding', () => {
    expect(plcHex(bytes(parseValue('Real', '1')))).toBe('16#3F80_0000')
    const tenth = parseValue('Real', '0.1')
    expect('note' in tenth && tenth.note).toContain('0.100000001')
    expect(plcHex(bytes(parseValue('DInt', '-1')))).toBe('16#FFFF_FFFF')
    expect(plcHex(bytes(parseValue('Int', '-2')))).toBe('16#FFFE')
    expect(plcHex(bytes(parseValue('DWord', '3f80 0000')))).toBe('16#3F80_0000')
    expect(plcHex(bytes(parseValue('UDInt', '16#10')))).toBe('16#0000_0010')
    expect(parseValue('Int', '40000')).toEqual({ error: 'Int 范围是 -32768 到 32767' })
    expect(parseValue('DInt', '1.5')).toEqual({ error: 'DInt 只能是整数' })
    expect(parseValue('Word', '16#12345')).toEqual({ error: '十六进制超过 16 位' })
  })

  it('places bytes per order and reads them back', () => {
    const value = bytes(parseValue('Real', '123.456'))
    const [abcd, cdab, badc, dcba] = orders[4]
    expect(abcd!.hint).toContain('请核对寄存器表')
    expect(registersOf(toWire(value, abcd!)).map(r => r.toString(16))).toEqual(['42f6', 'e979'])
    expect(registersOf(toWire(value, cdab!)).map(r => r.toString(16))).toEqual(['e979', '42f6'])
    expect(registersOf(toWire(value, badc!)).map(r => r.toString(16))).toEqual(['f642', '79e9'])
    expect(registersOf(toWire(value, dcba!)).map(r => r.toString(16))).toEqual(['79e9', 'f642'])
    for (const order of orders[4]) expect(fromWire(toWire(value, order), order)).toEqual(value)
  })

  it('finds the plausible reading of two registers read in the wrong order', () => {
    const wire = bytesOfRegisters([0xe979, 0x42f6])
    const readings = orders[4].map(order => interpret(fromWire(wire, order)))
    expect(readings[1]!.real).toBeCloseTo(123.456, 3)
    expect(readings.filter(r => r.plausible)).toHaveLength(1)
    expect(interpret([0, 0, 0x3f, 0x80]).denormal).toBe(true)
    expect(interpret([0x80, 0, 0, 0]).plausible).toBe(true)
  })

  it('parses registers in decimal or hex', () => {
    expect(parseRegister('-1')).toBe(0xffff)
    expect(parseRegister('16#42F6')).toBe(0x42f6)
    expect(parseRegister('0x42f6')).toBe(0x42f6)
    expect(parseRegister('42F6h')).toBe(0x42f6)
    expect(parseRegister('70000')).toBeNull()
    expect(parseRegister('abc')).toBeNull()
    expect(realFields([0x3f, 0x80, 0, 0])).toMatchObject({ sign: '0', exponent: '01111111', unbiased: 0 })
  })
})
