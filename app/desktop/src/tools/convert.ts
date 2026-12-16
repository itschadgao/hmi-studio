/** Pure helpers for the everyday tools: analog scaling and data type / byte order conversion. */

// ---------- Analog scaling ----------

export type Span = { lo: number; hi: number }
export type Preset = Span & { key: string; label: string; unit?: string; s7?: 'unipolar' | 'bipolar' }

export function parseToolNumber(text: string) {
  const value = text.trim().replace(',', '.')
  return value === '' ? NaN : Number(value)
}

export const signalPresets: Preset[] = [
  { key: '4-20mA', label: '4–20 mA', lo: 4, hi: 20, unit: 'mA' },
  { key: '0-20mA', label: '0–20 mA', lo: 0, hi: 20, unit: 'mA' },
  { key: '0-10V', label: '0–10 V', lo: 0, hi: 10, unit: 'V' },
  { key: '±10V', label: '±10 V', lo: -10, hi: 10, unit: 'V' },
  { key: '1-5V', label: '1–5 V', lo: 1, hi: 5, unit: 'V' },
  { key: '0-5V', label: '0–5 V', lo: 0, hi: 5, unit: 'V' },
]
export const rawPresets: Preset[] = [
  { key: 's7', label: '西门子 0–27648', lo: 0, hi: 27648, s7: 'unipolar' },
  { key: 's7bi', label: '西门子 ±27648', lo: -27648, hi: 27648, s7: 'bipolar' },
  { key: '32000', label: '0–32000', lo: 0, hi: 32000 },
  { key: '10000', label: '0–10000', lo: 0, hi: 10000 },
  { key: '4000', label: '0–4000（12 位）', lo: 0, hi: 4000 },
  { key: '4095', label: '0–4095（12 位）', lo: 0, hi: 4095 },
  { key: '65535', label: '0–65535', lo: 0, hi: 65535 },
]

/** Linear map between two spans; returns NaN for a zero-width source span. */
export function mapSpan(value: number, from: Span, to: Span) {
  if (from.hi === from.lo) return NaN
  return to.lo + (value - from.lo) * (to.hi - to.lo) / (from.hi - from.lo)
}
export const percentOf = (value: number, span: Span) => mapSpan(value, span, { lo: 0, hi: 100 })

/** Gain and offset so that eng = raw * gain + offset. */
export function gainOffset(raw: Span, eng: Span) {
  const gain = (eng.hi - eng.lo) / (raw.hi - raw.lo)
  return { gain, offset: eng.lo - raw.lo * gain }
}

export type Zone = { level: 'ok' | 'warn' | 'error'; text: string }
/** Where a raw value sits: nominal, overshoot or overflow (S7 analog modules), or simply out of span. */
export function rawZone(raw: number, preset: Span & { s7?: 'unipolar' | 'bipolar' | undefined }): Zone {
  const rounded = Math.round(raw)
  if (preset.s7) {
    const low = preset.s7 === 'unipolar' ? -4864 : -32512
    if (rounded > 32511) return { level: 'error', text: '上溢：模块报 32767，超出可测范围' }
    if (rounded < low) return { level: 'error', text: '下溢：模块报 −32768（4–20 mA 时多为断线）' }
    if (rounded > 27648) return { level: 'warn', text: '过冲区（27649–32511）：仍可测量，但已超额定量程' }
    if (rounded < preset.lo) return { level: 'warn', text: `下冲区（${low}–${preset.lo - 1}）：仍可测量，但已低于额定量程` }
    return { level: 'ok', text: '额定范围内' }
  }
  const lo = Math.min(preset.lo, preset.hi), hi = Math.max(preset.lo, preset.hi)
  if (rounded < lo || rounded > hi) return { level: 'warn', text: '超出额定量程' }
  return { level: 'ok', text: '额定范围内' }
}

/** Trim a number to at most `digits` decimals without trailing zeros. */
export function trimNumber(value: number, digits = 4) {
  if (!Number.isFinite(value)) return '—'
  const fixed = value.toFixed(digits)
  const trimmed = fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed
  return trimmed === '-0' ? '0' : trimmed
}

/** A float literal for PLC code: always carries a decimal point. */
export function realLiteral(value: number) {
  const text = String(Number(value.toPrecision(9)))
  if (text.includes('.')) return text
  return text.includes('e') ? text.replace('e', '.0E') : text + '.0'
}
/** "+ 50.0" or "- 50.0" for appending a term. */
const signed = (value: number) => (value < 0 ? '- ' : '+ ') + realLiteral(Math.abs(value))

export type ScaleCode = { lang: 'scl' | 'st'; direction: 'in' | 'out'; text: string }
/** Code for an input (raw → engineering) or output (engineering → raw) channel. */
export function scaleCode(lang: 'scl' | 'st', direction: 'in' | 'out', raw: Span, eng: Span, names: { raw: string; eng: string }) {
  const r = names.raw.trim() || 'AI_Raw', e = names.eng.trim() || 'Value'
  const rawType = Math.min(raw.lo, raw.hi) >= 0 && Math.max(raw.lo, raw.hi) > 32767 ? 'UINT' : 'INT'
  const note = rawType === 'UINT' ? `。${r} 用 UINT。WORD 变量需显式转换` : ''
  if (lang === 'scl') {
    const q = (name: string) => name.startsWith('#') || name.startsWith('"') ? name : `"${name}"`
    const rawLiteral = (value: number) => `${rawType === 'UINT' ? 'UINT#' : ''}${Math.round(value)}`
    return direction === 'in'
      ? `// ${trimNumber(raw.lo)}…${trimNumber(raw.hi)} → ${trimNumber(eng.lo)}…${trimNumber(eng.hi)}${note}\n` +
        `#tmpNorm := NORM_X(MIN := ${rawLiteral(raw.lo)}, VALUE := ${q(r)}, MAX := ${rawLiteral(raw.hi)});\n` +
        `${q(e)} := SCALE_X(MIN := ${realLiteral(eng.lo)}, VALUE := #tmpNorm, MAX := ${realLiteral(eng.hi)});`
      : `// ${trimNumber(eng.lo)}…${trimNumber(eng.hi)} → ${trimNumber(raw.lo)}…${trimNumber(raw.hi)}${note}\n` +
        `#tmpNorm := NORM_X(MIN := ${realLiteral(eng.lo)}, VALUE := ${q(e)}, MAX := ${realLiteral(eng.hi)});\n` +
        `${q(r)} := SCALE_X(MIN := ${rawLiteral(raw.lo)}, VALUE := LIMIT(MN := 0.0, IN := #tmpNorm, MX := 1.0), MAX := ${rawLiteral(raw.hi)});`
  }
  const { gain, offset } = gainOffset(raw, eng)
  return direction === 'in'
    ? `(* ${trimNumber(raw.lo)}…${trimNumber(raw.hi)} → ${trimNumber(eng.lo)}…${trimNumber(eng.hi)}${note} *)\n` +
      `${e} := ${rawType}_TO_REAL(${r}) * ${realLiteral(gain)} ${signed(offset)};`
    : `(* ${trimNumber(eng.lo)}…${trimNumber(eng.hi)} → ${trimNumber(raw.lo)}…${trimNumber(raw.hi)}${note} *)\n` +
      `${r} := REAL_TO_${rawType}((LIMIT(${realLiteral(Math.min(eng.lo, eng.hi))}, ${e}, ${realLiteral(Math.max(eng.lo, eng.hi))}) ${signed(-offset)}) / ${realLiteral(gain)});`
}

// ---------- Data types and byte order ----------

export type DataType = 'Real' | 'DInt' | 'UDInt' | 'DWord' | 'Int' | 'UInt' | 'Word'
export const dataTypes: { key: DataType; label: string; width: 2 | 4 }[] = [
  { key: 'Real', label: 'Real（32 位浮点）', width: 4 },
  { key: 'DInt', label: 'DInt（32 位有符号）', width: 4 },
  { key: 'UDInt', label: 'UDInt（32 位无符号）', width: 4 },
  { key: 'DWord', label: 'DWord（32 位十六进制）', width: 4 },
  { key: 'Int', label: 'Int（16 位有符号）', width: 2 },
  { key: 'UInt', label: 'UInt（16 位无符号）', width: 2 },
  { key: 'Word', label: 'Word（16 位十六进制）', width: 2 },
]
export const widthOf = (type: DataType) => dataTypes.find(t => t.key === type)!.width

export type ByteOrder = { key: string; perm: number[]; name: string; hint: string }
export const orders: Record<2 | 4, ByteOrder[]> = {
  4: [
    { key: 'ABCD', perm: [0, 1, 2, 3], name: '大端', hint: '设备常用的一种顺序，请核对寄存器表' },
    { key: 'CDAB', perm: [2, 3, 0, 1], name: '字交换', hint: '低字在前，常见于 Modbus 仪表和变频器' },
    { key: 'BADC', perm: [1, 0, 3, 2], name: '字节交换', hint: '每个字内高低字节对调' },
    { key: 'DCBA', perm: [3, 2, 1, 0], name: '小端', hint: 'PC 和 CODESYS 内存顺序' },
  ],
  2: [
    { key: 'AB', perm: [0, 1], name: '大端', hint: '西门子 S7、Modbus 标准顺序' },
    { key: 'BA', perm: [1, 0], name: '字节交换', hint: '高低字节对调' },
  ],
}

export type Parsed = { bytes: number[]; note?: string } | { error: string }

const HEX = /^(?:16#|0x|\$)?([0-9a-f_\s]+)h?$/i
function hexBits(text: string, width: number): Parsed | null {
  const t = text.trim()
  if (!/^(16#|0x|\$)/i.test(t) && !/h$/i.test(t)) return null
  const m = HEX.exec(t)
  const digits = m?.[1]?.replace(/[_\s]/g, '') ?? ''
  if (!digits) return { error: '十六进制格式不对，例如 16#3F80_0000' }
  if (digits.length > width * 2) return { error: `十六进制超过 ${width * 8} 位` }
  const padded = digits.padStart(width * 2, '0')
  return { bytes: Array.from({ length: width }, (_, i) => parseInt(padded.slice(i * 2, i * 2 + 2), 16)) }
}

/** Parse a value of the given type into its big-endian (ABCD) bytes. */
export function parseValue(type: DataType, text: string): Parsed {
  const width = widthOf(type), t = text.trim()
  if (!t) return { error: '请输入数值' }
  if (type === 'DWord' || type === 'Word') {
    return hexBits(t.match(/^(16#|0x|\$)/i) || /h$/i.test(t) ? t : '16#' + t, width) ?? { error: '十六进制格式不对' }
  }
  const asHex = hexBits(t, width)
  if (asHex) return asHex
  const view = new DataView(new ArrayBuffer(width))
  const value = Number(t.replace(/[,\s_]/g, ''))
  if (!Number.isFinite(value)) return { error: '不是有效数字' }
  if (type === 'Real') {
    if (Math.abs(value) > 3.4028234663852886e38) return { error: 'Real 超出范围（±3.4028235e38）' }
    view.setFloat32(0, value)
    const stored = view.getFloat32(0)
    const bytes = [...new Uint8Array(view.buffer)]
    return stored === value ? { bytes } : { bytes, note: `Real 无法精确表示 ${t}，实际存储为 ${formatReal(stored)}` }
  }
  if (!Number.isInteger(value)) return { error: `${type} 只能是整数` }
  const ranges: Record<string, [number, number]> = { DInt: [-2147483648, 2147483647], UDInt: [0, 4294967295], Int: [-32768, 32767], UInt: [0, 65535] }
  const [lo, hi] = ranges[type]!
  if (value < lo || value > hi) return { error: `${type} 范围是 ${lo} 到 ${hi}` }
  if (width === 4) view.setUint32(0, value >>> 0)
  else view.setUint16(0, value & 0xffff)
  return { bytes: [...new Uint8Array(view.buffer)] }
}

/** Parse one 16-bit register as read by an HMI: decimal (−32768…65535) or hex (16#, 0x, h). */
export function parseRegister(text: string): number | null {
  const t = text.trim()
  if (!t) return null
  const hex = hexBits(t, 2)
  if (hex) return 'error' in hex ? null : (hex.bytes[0]! << 8) | hex.bytes[1]!
  if (!/^-?\d+$/.test(t)) return null
  const value = Number(t)
  if (value < -32768 || value > 65535) return null
  return value & 0xffff
}

/** Bytes as they sit in the device for a byte order, starting from canonical ABCD bytes. */
export const toWire = (bytes: number[], order: ByteOrder) => order.perm.map(i => bytes[i]!)
/** Canonical ABCD bytes from the bytes read off the device in a given order. */
export function fromWire(wire: number[], order: ByteOrder) {
  const out = new Array<number>(wire.length)
  order.perm.forEach((src, i) => { out[src] = wire[i]! })
  return out
}
/** Group bytes into big-endian 16-bit registers. */
export const registersOf = (bytes: number[]) =>
  Array.from({ length: bytes.length / 2 }, (_, i) => (bytes[i * 2]! << 8) | bytes[i * 2 + 1]!)
export const bytesOfRegisters = (regs: number[]) => regs.flatMap(r => [(r >> 8) & 0xff, r & 0xff])

export const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, '0')
export function plcHex(bytes: number[]) {
  const h = bytes.map(b => hex(b, 2)).join('')
  return '16#' + (h.length === 8 ? h.slice(0, 4) + '_' + h.slice(4) : h)
}

export function formatReal(value: number) {
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? '+Inf' : '−Inf'
  return String(Number(value.toPrecision(9)))
}

export type Reading = { real?: number; dint?: number; udint?: number; int?: number; uint?: number; hex: string; plausible: boolean; denormal: boolean }
/** Interpret canonical bytes as every type of the same width. */
export function interpret(bytes: number[]): Reading {
  const view = new DataView(new Uint8Array(bytes).buffer)
  if (bytes.length === 2) return { int: view.getInt16(0), uint: view.getUint16(0), hex: plcHex(bytes), plausible: true, denormal: false }
  const real = view.getFloat32(0), bits = view.getUint32(0)
  const exponent = (bits >>> 23) & 0xff, mantissa = bits & 0x7fffff
  const denormal = exponent === 0 && mantissa !== 0
  const magnitude = Math.abs(real)
  // A float a process value would plausibly hold: finite, not denormal, between 1e-6 and 1e9, or exactly zero.
  const plausible = Number.isFinite(real) && !denormal && (real === 0 || (magnitude >= 1e-6 && magnitude < 1e9))
  return { real, dint: view.getInt32(0), udint: bits, hex: plcHex(bytes), plausible, denormal }
}

/** Sign, exponent and mantissa bit groups of a Real. */
export function realFields(bytes: number[]) {
  const bits = bytes.map(b => b.toString(2).padStart(8, '0')).join('')
  const exponent = parseInt(bits.slice(1, 9), 2)
  return { sign: bits[0]!, exponent: bits.slice(1, 9), mantissa: bits.slice(9), unbiased: exponent === 0 ? -126 : exponent - 127 }
}
